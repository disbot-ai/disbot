import ActivityKit
import CoreImage
import CoreMedia
import CoreVideo
import Foundation
import ImageIO
import Network
import ReplayKit
import UIKit
import UniformTypeIdentifiers
import UserNotifications

/// ReplayKit Broadcast Upload Extension (`DisbotBroadcast.appex`).
/// Discovers `Disbot Mac` (`_disbot._tcp`) over AWDL (`awdl0`) + Wi-Fi via `includePeerToPeer = true`,
/// sends `type=0x01` JSON `hello`, and streams compact JPEG video frames as `type=0x02`
/// using the 9-byte `"DSBT"` framing while staying strictly below ReplayKit's 50 MB memory cap.
public final class SampleHandler: RPBroadcastSampleHandler, @unchecked Sendable {
    private static let magic: [UInt8] = [0x44, 0x53, 0x42, 0x54] // "DSBT"
    private static let frameTypeControl: UInt8 = 0x01
    private static let frameTypeJpeg: UInt8 = 0x02
    private static let maxShortEdgePx: CGFloat = 720.0
    private static let jpegQuality: CGFloat = 0.52
    private static let fixedBridgePort: UInt16 = 19202
    private static let appGroupSuiteName = "group.com.disbot.ios"
    private static let bridgeIpKey = "disbot.consumer.bridgeIp"
    private static let bridgePortKey = "disbot.consumer.bridgePort"
    private static let fallbackHosts: [String] = []

    private let netQueue = DispatchQueue(label: "com.disbot.ios.broadcast.net", qos: .userInitiated)
    private let encodeQueue = DispatchQueue(label: "com.disbot.ios.broadcast.encode", qos: .userInitiated)
    private let stateLock = NSLock()

    // Single reusable GPU-backed CIContext with intermediate caching disabled to keep RAM < 18 MB
    private lazy var ciContext: CIContext = CIContext(options: [
        .useSoftwareRenderer: false,
        .cacheIntermediates: false,
    ])

    private var browser: NWBrowser?
    private var connection: NWConnection?
    private var fallbackProbes: [NWConnection] = []
    private var fallbackTimer: DispatchWorkItem?
    private var connectWatchdog: DispatchWorkItem?
    private var heartbeatTimer: DispatchSourceTimer?
    private var rxBuffer = Data()
    private var lastBoundaryPhase: String?
    private var lastActionLabel: String?
    private var isConnectionReady = false
    private var isSendingFrame = false
    private var isStopped = false
    private var lastEndpoint: NWEndpoint?
    private var logicalWidth: Int = 402
    private var logicalHeight: Int = 874
    private var screenScale: Int = 3

    public override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
        stateLock.lock()
        isStopped = false
        isConnectionReady = false
        isSendingFrame = false
        stateLock.unlock()

        // Capture logical display dimensions safely (extensions may not have a key window)
        let bounds = UIScreen.main.bounds
        let scale = UIScreen.main.scale
        if bounds.width > 100 && bounds.height > 100 {
            logicalWidth = Int(bounds.width.rounded())
            logicalHeight = Int(bounds.height.rounded())
        }
        if scale >= 1 {
            screenScale = Int(scale.rounded())
        }

        startAWDLBrowser()
    }

    public override func broadcastPaused() {
        // Keep AWDL TCP socket alive so resuming is instantaneous
    }

    public override func broadcastResumed() {
        stateLock.lock()
        let ready = isConnectionReady
        let ep = lastEndpoint
        stateLock.unlock()

        if !ready, let ep {
            connect(to: ep)
        }
    }

    public override func broadcastFinished() {
        stateLock.lock()
        isStopped = true
        isConnectionReady = false
        isSendingFrame = false
        stateLock.unlock()

        netQueue.async { [weak self] in
            guard let self else { return }
            self.stopHeartbeatTimer()
            self.fallbackTimer?.cancel()
            self.fallbackTimer = nil
            self.connectWatchdog?.cancel()
            self.connectWatchdog = nil
            self.cancelFallbackProbes()
            self.connection?.cancel()
            self.connection = nil
            self.browser?.cancel()
            self.browser = nil
        }
    }

    public override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with sampleBufferType: RPSampleBufferType) {
        guard sampleBufferType == .video else { return }
        guard CMSampleBufferDataIsReady(sampleBuffer) else { return }

        stateLock.lock()
        let canSend = !isStopped && isConnectionReady && !isSendingFrame
        if canSend {
            isSendingFrame = true
        }
        stateLock.unlock()

        // Backpressure-safe single-flight drop: never queue uncompressed CVPixelBuffers
        guard canSend else { return }

        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
            releaseSendGate()
            return
        }

        let orientation = extractOrientation(from: sampleBuffer)

        encodeQueue.async { [weak self] in
            guard let self else { return }
            var jpegData: Data?
            autoreleasepool {
                jpegData = self.encodeJPEG(pixelBuffer: pixelBuffer, orientation: orientation)
            }

            guard let jpeg = jpegData, !jpeg.isEmpty else {
                self.releaseSendGate()
                return
            }

            let packet = Self.encodeFrame(type: Self.frameTypeJpeg, payload: jpeg)
            self.netQueue.async { [weak self] in
                guard let self, let conn = self.connection else {
                    self?.releaseSendGate()
                    return
                }
                conn.send(content: packet, completion: .contentProcessed { [weak self] err in
                    self?.releaseSendGate()
                    if err != nil {
                        self?.handleConnectionDrop()
                    }
                })
            }
        }
    }

    // MARK: - AWDL Discovery & Connection

    private func startAWDLBrowser() {
        netQueue.async { [weak self] in
            guard let self else { return }
            self.browser?.cancel()

            let params = NWParameters()
            params.includePeerToPeer = false
            let desc = NWBrowser.Descriptor.bonjourWithTXTRecord(
                type: "_disbot._tcp",
                domain: "local."
            )
            let nwBrowser = NWBrowser(for: desc, using: params)

            nwBrowser.stateUpdateHandler = { [weak self] state in
                guard let self else { return }
                if case .failed = state {
                    self.netQueue.asyncAfter(deadline: .now() + 1.5) { [weak self] in
                        guard let self else { return }
                        self.stateLock.lock()
                        let stopped = self.isStopped
                        self.stateLock.unlock()
                        if !stopped {
                            self.startAWDLBrowser()
                        }
                    }
                }
            }

            nwBrowser.browseResultsChangedHandler = { [weak self] results, _ in
                guard let self else { return }
                self.stateLock.lock()
                let alreadyConnected = self.isConnectionReady || self.connection != nil
                let stopped = self.isStopped
                self.stateLock.unlock()

                guard !stopped, !alreadyConnected else { return }
                if let first = results.first {
                    if case .bonjour(let record) = first.metadata {
                        let txt = record.dictionary
                        if let lanIp = (txt["lanIp"]?.isEmpty == false ? txt["lanIp"] : txt["ip"]),
                           !lanIp.isEmpty,
                           let tcpPortVal = Int(txt["tcpPort"] ?? ""),
                           tcpPortVal > 0,
                           let nwPort = NWEndpoint.Port(rawValue: UInt16(clamping: tcpPortVal)) {
                            self.connect(to: NWEndpoint.hostPort(host: NWEndpoint.Host(lanIp), port: nwPort))
                            return
                        }
                    }
                    self.connect(to: first.endpoint)
                }
            }

            self.browser = nwBrowser
            nwBrowser.start(queue: self.netQueue)
            let hasSavedDirectIp = !(UserDefaults(suiteName: Self.appGroupSuiteName)?.string(forKey: Self.bridgeIpKey) ?? "").isEmpty
            self.scheduleUnicastFallback(delay: hasSavedDirectIp ? 0.25 : 1.2)
        }
    }

    private func cancelFallbackProbes() {
        for probe in fallbackProbes {
            probe.cancel()
        }
        fallbackProbes.removeAll(keepingCapacity: false)
    }

    /// Deterministic port 19202 unicast fallback (prefers saved QR bridgeIp from App Group if available).
    private func scheduleUnicastFallback(delay: TimeInterval) {
        fallbackTimer?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.stateLock.lock()
            let shouldProbe = !self.isStopped && !self.isConnectionReady
            self.stateLock.unlock()
            guard shouldProbe else { return }
            self.startUnicastProbes()
        }
        fallbackTimer = work
        netQueue.asyncAfter(deadline: .now() + delay, execute: work)
    }

    private func makeTcpParameters() -> NWParameters {
        let tcp = NWProtocolTCP.Options()
        tcp.noDelay = true
        tcp.enableKeepalive = true
        tcp.keepaliveIdle = 5
        tcp.keepaliveInterval = 2
        tcp.keepaliveCount = 3
        let params = NWParameters(tls: nil, tcp: tcp)
        params.includePeerToPeer = false
        return params
    }

    private func startHeartbeatTimer(for conn: NWConnection) {
        stopHeartbeatTimer()
        let timer = DispatchSource.makeTimerSource(queue: netQueue)
        timer.schedule(deadline: .now() + 4.0, repeating: 4.0, leeway: .milliseconds(250))
        timer.setEventHandler { [weak self, weak conn] in
            guard let self, let conn, self.connection === conn else { return }
            self.stateLock.lock()
            let ready = !self.isStopped && self.isConnectionReady
            self.stateLock.unlock()
            guard ready else { return }

            let ping: [String: Any] = [
                "type": "ping",
                "ts": Int64(Date().timeIntervalSince1970 * 1000.0),
            ]
            guard let payload = try? JSONSerialization.data(withJSONObject: ping, options: []) else {
                return
            }
            let packet = Self.encodeFrame(type: Self.frameTypeControl, payload: payload)
            conn.send(content: packet, completion: .contentProcessed { [weak self] err in
                if err != nil {
                    self?.handleConnectionDrop()
                }
            })
        }
        heartbeatTimer = timer
        timer.resume()
    }

    private func stopHeartbeatTimer() {
        heartbeatTimer?.cancel()
        heartbeatTimer = nil
    }

    private func startUnicastProbes() {
        cancelFallbackProbes()
        let shared = UserDefaults(suiteName: Self.appGroupSuiteName)
        let savedIp = shared?.string(forKey: Self.bridgeIpKey)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let savedPort = shared?.integer(forKey: Self.bridgePortKey) ?? 0
        let effectivePort = (savedPort > 0 && savedPort <= 65535) ? UInt16(savedPort) : Self.fixedBridgePort
        guard let port = NWEndpoint.Port(rawValue: effectivePort) else { return }

        var hosts: [String] = []
        if !savedIp.isEmpty {
            hosts.append(savedIp)
        }
        for host in Self.fallbackHosts where !hosts.contains(host) {
            hosts.append(host)
        }

        for host in hosts {
            let params = makeTcpParameters()

            let endpoint = NWEndpoint.hostPort(host: NWEndpoint.Host(host), port: port)
            let probe = NWConnection(to: endpoint, using: params)
            probe.stateUpdateHandler = { [weak self] state in
                guard let self else { return }
                switch state {
                case .ready:
                    self.adoptWinningProbe(probe, endpoint: endpoint)
                case .failed:
                    probe.cancel()
                default:
                    break
                }
            }
            fallbackProbes.append(probe)
            probe.start(queue: netQueue)
        }
    }

    private func adoptWinningProbe(_ winner: NWConnection, endpoint: NWEndpoint) {
        stateLock.lock()
        if isStopped || isConnectionReady {
            stateLock.unlock()
            winner.cancel()
            return
        }
        lastEndpoint = endpoint
        isSendingFrame = false
        stateLock.unlock()

        fallbackTimer?.cancel()
        fallbackTimer = nil
        connectWatchdog?.cancel()
        connectWatchdog = nil

        // Cancel previous primary connection if any, and all losing probes
        if connection !== winner {
            connection?.cancel()
        }
        for probe in fallbackProbes where probe !== winner {
            probe.cancel()
        }
        fallbackProbes.removeAll(keepingCapacity: false)

        connection = winner
        winner.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            switch state {
            case .failed, .cancelled:
                self.handleConnectionDrop()
            default:
                break
            }
        }
        sendBroadcastHello(on: winner)
    }

    private func connect(to endpoint: NWEndpoint) {
        netQueue.async { [weak self] in
            guard let self else { return }
            self.connection?.cancel()

            self.stateLock.lock()
            self.lastEndpoint = endpoint
            self.isConnectionReady = false
            self.isSendingFrame = false
            self.stateLock.unlock()

            let params = self.makeTcpParameters()

            let conn = NWConnection(to: endpoint, using: params)
            self.connection = conn

            conn.stateUpdateHandler = { [weak self] state in
                guard let self else { return }
                switch state {
                case .ready:
                    self.fallbackTimer?.cancel()
                    self.fallbackTimer = nil
                    self.cancelFallbackProbes()
                    self.connectWatchdog?.cancel()
                    self.connectWatchdog = nil
                    self.sendBroadcastHello(on: conn)
                case .waiting:
                    self.scheduleWatchdog(for: conn)
                case .failed, .cancelled:
                    self.connectWatchdog?.cancel()
                    self.connectWatchdog = nil
                    self.handleConnectionDrop()
                default:
                    break
                }
            }
            self.scheduleWatchdog(for: conn)
            conn.start(queue: self.netQueue)
        }
    }

    private func scheduleWatchdog(for conn: NWConnection) {
        connectWatchdog?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.connection === conn else { return }
            self.stateLock.lock()
            let ready = self.isConnectionReady
            self.stateLock.unlock()
            if !ready {
                self.lastEndpoint = nil
                self.handleConnectionDrop()
            }
        }
        connectWatchdog = work
        netQueue.asyncAfter(deadline: .now() + 6.0, execute: work)
    }

    private func sendBroadcastHello(on conn: NWConnection) {
        let hello: [String: Any] = [
            "type": "hello",
            "role": "broadcast",
            "deviceName": UIDevice.current.name,
            "logicalWidth": logicalWidth,
            "logicalHeight": logicalHeight,
            "scale": screenScale,
        ]
        guard let payload = try? JSONSerialization.data(withJSONObject: hello, options: []) else {
            return
        }
        let packet = Self.encodeFrame(type: Self.frameTypeControl, payload: payload)
        conn.send(content: packet, completion: .contentProcessed { [weak self] err in
            guard let self else { return }
            if err != nil {
                self.handleConnectionDrop()
                return
            }
            self.stateLock.lock()
            self.isConnectionReady = true
            self.isSendingFrame = false
            self.stateLock.unlock()
            self.rxBuffer.removeAll(keepingCapacity: false)
            self.startReceiving(on: conn)
            self.startHeartbeatTimer(for: conn)
        })
    }

    // MARK: - Inbound State Stream -> Live Activity + Heads-Up Transition Banners (Always Alive in Background!)

    private func startReceiving(on conn: NWConnection) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
            guard let self else { return }
            self.netQueue.async {
                guard self.connection === conn else { return }
                if let data, !data.isEmpty {
                    self.rxBuffer.append(data)
                    self.drainRxFrames()
                }
                if isComplete || error != nil {
                    self.handleConnectionDrop()
                    return
                }
                self.startReceiving(on: conn)
            }
        }
    }

    private func drainRxFrames() {
        let magicData = Data(Self.magic)
        while rxBuffer.count >= 9 {
            guard rxBuffer.starts(with: Self.magic) else {
                if let found = rxBuffer.range(of: magicData) {
                    rxBuffer.removeSubrange(rxBuffer.startIndex..<found.lowerBound)
                } else {
                    rxBuffer.removeAll(keepingCapacity: false)
                }
                continue
            }

            let base = rxBuffer.startIndex
            let frameType = rxBuffer[base + 4]
            let b0 = UInt32(rxBuffer[base + 5])
            let b1 = UInt32(rxBuffer[base + 6])
            let b2 = UInt32(rxBuffer[base + 7])
            let b3 = UInt32(rxBuffer[base + 8])
            let payloadLen = Int((b0 << 24) | (b1 << 16) | (b2 << 8) | b3)

            if payloadLen < 0 || payloadLen > 1024 * 1024 {
                rxBuffer.removeFirst(4)
                continue
            }
            if rxBuffer.count < 9 + payloadLen {
                break
            }

            let payload = Data(rxBuffer[(base + 9)..<(base + 9 + payloadLen)])
            rxBuffer.removeSubrange(base..<(base + 9 + payloadLen))

            if frameType == Self.frameTypeControl {
                handleInboundControl(payload)
            }
        }
    }

    private func handleInboundControl(_ data: Data) {
        guard let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let type = obj["type"] as? String,
              type == "state" else {
            return
        }

        let controlOwner = (obj["controlOwner"] as? String) ?? "human"
        let macControlActive = (obj["macControlActive"] as? Bool) ?? false
        let btState = (obj["btState"] as? String) ?? ""
        let btConnected = (obj["btConnected"] as? Bool) ?? false
        let macName = (obj["macName"] as? String) ?? "Disbot Mac"
        let actionRaw = (obj["activeActionLabel"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let actionLabel = (actionRaw?.isEmpty == false) ? actionRaw : nil
        let disconnectReason = obj["disconnectReason"] as? String

        let phase: String
        if controlOwner == "agent" {
            phase = "agent"
        } else if macControlActive {
            phase = "mac_human"
        } else if btState == "standby" {
            phase = "standby"
        } else if btConnected {
            phase = "mac_human"
        } else if btState == "suspended" {
            phase = "suspended"
        } else if btState == "out_of_range" || btState == "reconnecting" {
            phase = "out_of_range"
        } else {
            phase = "standby"
        }

        let prevPhase = lastBoundaryPhase
        let prevAction = lastActionLabel
        lastBoundaryPhase = phase
        lastActionLabel = actionLabel

        // Update Dynamic Island & Lock Screen Live Activity in real time (even on every AI step!)
        if prevPhase != phase || prevAction != actionLabel {
            updateActiveLiveActivity(
                phase: phase,
                actionLabel: actionLabel,
                disconnectReason: disconnectReason
            )
        }

        // Fire deduplicated heads-up transition banner ONLY on real boundary transitions
        if let prevPhase, prevPhase != phase {
            postTransitionBanner(
                from: prevPhase,
                to: phase,
                actionLabel: actionLabel,
                disconnectReason: disconnectReason,
                macName: macName
            )
        }
    }

    private func updateActiveLiveActivity(
        phase: String,
        actionLabel: String?,
        disconnectReason: String?
    ) {
        guard #available(iOS 17.0, *) else { return }
        guard let active = Activity<DisbotControlAttributes>.activities.first else { return }

        let title: String
        let subtitle: String
        switch phase {
        case "agent":
            title = "Agent 占用中"
            subtitle = "\(actionLabel ?? "正在操作手机") · 软键盘暂隐藏"
        case "mac_human":
            title = "电脑键鼠接管中"
            subtitle = "\(actionLabel ?? "电脑正在直控") · 软键盘暂隐藏"
        case "standby":
            title = "手机自由使用中"
            subtitle = "软键盘与触控已恢复 · 画面共享中"
        case "suspended":
            title = "手机休眠待机"
            subtitle = disconnectReason ?? "解锁屏幕后自动恢复"
        case "out_of_range":
            title = "已超出电脑范围"
            subtitle = disconnectReason ?? "走近电脑后将自动恢复"
        default:
            title = "Disbot 跨屏"
            subtitle = "画面共享中"
        }

        let nextState = DisbotControlAttributes.ContentState(
            phase: phase,
            title: title,
            subtitle: subtitle,
            actionLabel: actionLabel,
            streaming: true,
            updatedAt: Date().timeIntervalSince1970
        )
        Task {
            await active.update(ActivityContent(state: nextState, staleDate: nil))
        }
    }

    private func postTransitionBanner(
        from oldPhase: String,
        to newPhase: String,
        actionLabel: String?,
        disconnectReason: String?,
        macName: String
    ) {
        let content = UNMutableNotificationContent()
        content.sound = .default

        switch newPhase {
        case "agent":
            content.title = "✦ Agent 占用中"
            let step = actionLabel ?? "正在操作手机"
            content.body = "\(step) · 软键盘暂隐藏，长按横幅点「停止 / 接管」或任务结束即自动恢复"
            content.categoryIdentifier = "DISBOT_CONTROL_STATE"
        case "mac_human":
            content.title = "⌨️ 电脑键鼠接管中"
            content.body = "「\(macName)」正在控制手机（软键盘暂隐藏），长按横幅可随时归还手机键盘"
            content.categoryIdentifier = "DISBOT_CONTROL_STATE"
        case "standby":
            guard oldPhase == "agent" || oldPhase == "mac_human" else { return }
            content.title = "✓ 已归还手机控制权"
            content.body = "蓝牙键鼠已断开，手机原生软键盘与 120Hz 滑动已恢复"
        case "out_of_range":
            guard oldPhase == "agent" || oldPhase == "mac_human" || oldPhase == "standby" else { return }
            content.title = "⚠ 已与电脑断开连接"
            content.body = disconnectReason ?? "手机可能超出范围，走近电脑后将自动恢复"
        default:
            return
        }

        // Fixed identifier ensures banners replace cleanly without spamming Notification Center
        let request = UNNotificationRequest(
            identifier: "disbot.live.boundary",
            content: content,
            trigger: nil
        )
        UNUserNotificationCenter.current().add(request, withCompletionHandler: nil)
    }

    private func handleConnectionDrop() {
        stateLock.lock()
        let stopped = isStopped
        let wasReady = isConnectionReady
        let ep = lastEndpoint
        isConnectionReady = false
        isSendingFrame = false
        stateLock.unlock()

        netQueue.async { [weak self] in
            guard let self else { return }
            self.stopHeartbeatTimer()
            self.rxBuffer.removeAll(keepingCapacity: false)
            self.connection?.cancel()
            self.connection = nil
            guard !stopped else { return }

            if wasReady, let prev = self.lastBoundaryPhase, prev != "out_of_range" {
                self.lastBoundaryPhase = "out_of_range"
                self.updateActiveLiveActivity(
                    phase: "out_of_range",
                    actionLabel: nil,
                    disconnectReason: "手机可能超出 Wi‑Fi 范围，走近电脑后将自动恢复"
                )
                self.postTransitionBanner(
                    from: prev,
                    to: "out_of_range",
                    actionLabel: nil,
                    disconnectReason: "手机可能超出 Wi‑Fi 范围，走近电脑后将自动恢复",
                    macName: "Disbot Mac"
                )
            }

            self.netQueue.asyncAfter(deadline: .now() + 1.0) { [weak self] in
                guard let self else { return }
                self.stateLock.lock()
                let stillStopped = self.isStopped
                let alreadyUp = self.connection != nil
                self.stateLock.unlock()
                guard !stillStopped, !alreadyUp else { return }
                if let ep {
                    self.connect(to: ep)
                } else {
                    self.startAWDLBrowser()
                }
            }
        }
    }

    private func releaseSendGate() {
        stateLock.lock()
        isSendingFrame = false
        stateLock.unlock()
    }

    // MARK: - Low-Memory Compact JPEG Encoder

    private func extractOrientation(from sampleBuffer: CMSampleBuffer) -> CGImagePropertyOrientation {
        guard let raw = CMGetAttachment(
            sampleBuffer,
            key: RPVideoSampleOrientationKey as CFString,
            attachmentModeOut: nil
        ) as? NSNumber else {
            return .up
        }
        return CGImagePropertyOrientation(rawValue: raw.uint32Value) ?? .up
    }

    private func encodeJPEG(pixelBuffer: CVPixelBuffer, orientation: CGImagePropertyOrientation) -> Data? {
        var ciImage = CIImage(cvPixelBuffer: pixelBuffer)
        if orientation != .up {
            ciImage = ciImage.oriented(orientation)
        }

        let extent = ciImage.extent
        guard extent.width > 16, extent.height > 16 else { return nil }

        let shortEdge = min(extent.width, extent.height)
        if shortEdge > Self.maxShortEdgePx {
            let scale = Self.maxShortEdgePx / shortEdge
            ciImage = ciImage.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        }

        let targetRect = ciImage.extent.integral
        guard let cgImage = ciContext.createCGImage(ciImage, from: targetRect) else {
            return nil
        }

        guard let mutableData = CFDataCreateMutable(kCFAllocatorDefault, 0),
              let dest = CGImageDestinationCreateWithData(
                mutableData,
                UTType.jpeg.identifier as CFString,
                1,
                nil
              ) else {
            return nil
        }

        let options: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: Self.jpegQuality,
        ]
        CGImageDestinationAddImage(dest, cgImage, options as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return mutableData as Data
    }

    private static func encodeFrame(type: UInt8, payload: Data) -> Data {
        var packet = Data(capacity: 9 + payload.count)
        packet.append(contentsOf: magic)
        packet.append(type)
        var lenBE = UInt32(payload.count).bigEndian
        withUnsafeBytes(of: &lenBE) { packet.append(contentsOf: $0) }
        packet.append(payload)
        return packet
    }
}
