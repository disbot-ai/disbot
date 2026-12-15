import Combine
import Foundation
import Network
import UIKit

/// Zero-router AWDL (`awdl0`) + Bonjour (`_disbot._tcp`) client speaking the 9-byte `"DSBT"`
/// framed TCP protocol with `disbot-consumer-bridge` on Mac.
/// 100% App Store compliant (`Network.framework` public APIs only).
@MainActor
public final class AWDLConsumerClient: ObservableObject {
    public static let shared = AWDLConsumerClient()

    @Published public var isBrowsing: Bool = false
    @Published public var discoveredPeers: [DiscoveredMacPeer] = []
    @Published public var connectedPeerId: String? = nil
    @Published public var isConnected: Bool = false
    @Published public var bridgeState: ConsumerBridgeState = .empty
    @Published public var lastError: String? = nil
    @Published public var importedCard: DisbotPairingCard? = nil
    @Published public var statusMessage: String? = nil

    private static let magic: [UInt8] = [0x44, 0x53, 0x42, 0x54] // "DSBT"
    private static let frameTypeControl: UInt8 = 0x01
    private static let fixedBridgePort: UInt16 = 19202
    private static let appGroupSuiteName = "group.com.disbot.ios"
    private static let bridgeIpKey = "disbot.consumer.bridgeIp"
    private static let bridgePortKey = "disbot.consumer.bridgePort"
    private static let hasEverPairedBtKey = "disbot.consumer.hasEverPairedBluetooth"
    private static let assistiveTouchVerifiedKey = "disbot.consumer.assistiveTouchVerified"
    private static let fallbackHosts: [String] = []

    private let netQueue = DispatchQueue(label: "com.disbot.ios.awdl.consumer", qos: .userInitiated)
    private var browser: NWBrowser?
    private var endpointsById: [String: NWEndpoint] = [:]
    private var connection: NWConnection?
    private var fallbackProbes: [NWConnection] = []
    private var fallbackTimer: DispatchWorkItem?
    private var rxBuffer = Data()
    private var pingTimer: Timer?
    private var pendingAutoConnectMacName: String?
    private var userManuallyDisconnected = false
    private var foregroundObserver: NSObjectProtocol?
    private var connectWatchdogWork: DispatchWorkItem?
    private let lastMacKey = "disbot.consumer.lastMacName"
    private let lastDirectHostKey = "disbot.consumer.lastDirectHost"

    @Published public var savedDirectHost: String = UserDefaults.standard.string(forKey: "disbot.consumer.lastDirectHost") ?? ""
    @Published public var hasEverPairedBluetooth: Bool = UserDefaults.standard.bool(forKey: "disbot.consumer.hasEverPairedBluetooth")
    @Published public var hasVerifiedAssistiveTouch: Bool = UserDefaults.standard.bool(forKey: "disbot.consumer.assistiveTouchVerified")
    @Published public var lastHttpReachable: Bool = false

    /// Positive-only AssistiveTouch proof: returns `true` ONLY when `UIAccessibility.isAssistiveTouchRunning == true`,
    /// a `UIHoverGestureRecognizer` observed a live AssistiveTouch pointer, or Mac visually verified the cursor.
    /// Never returns `false` because iOS 26/27 has a known false-negative bug in `isAssistiveTouchRunning`.
    public var positiveAssistiveTouchProof: Bool? {
        if UIAccessibility.isAssistiveTouchRunning || hasVerifiedAssistiveTouch {
            return true
        }
        return nil
    }

    public func markAssistiveTouchVerified() {
        if !hasVerifiedAssistiveTouch {
            hasVerifiedAssistiveTouch = true
            UserDefaults.standard.set(true, forKey: Self.assistiveTouchVerifiedKey)
        }
        if bridgeState.assistiveTouchVerified != true {
            bridgeState.assistiveTouchVerified = true
        }
    }

    public func markBluetoothPaired() {
        if !hasEverPairedBluetooth {
            hasEverPairedBluetooth = true
            UserDefaults.standard.set(true, forKey: Self.hasEverPairedBtKey)
        }
    }

    public func resetBluetoothPairingHistory() {
        hasEverPairedBluetooth = false
        UserDefaults.standard.set(false, forKey: Self.hasEverPairedBtKey)
    }

    private init() {
        DisbotLiveStatusCoordinator.shared.configureNotificationCenter()
        foregroundObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didBecomeActiveNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                if !self.isConnected && !self.userManuallyDisconnected {
                    self.restartBrowsing()
                }
            }
        }
    }

    // MARK: - AWDL / Bonjour Discovery

    public func startBrowsing() {
        if browser != nil { return }
        lastError = nil

        let params = NWParameters()
        params.includePeerToPeer = false

        let descriptor = NWBrowser.Descriptor.bonjourWithTXTRecord(
            type: "_disbot._tcp",
            domain: "local."
        )
        let nwBrowser = NWBrowser(for: descriptor, using: params)

        nwBrowser.stateUpdateHandler = { [weak self] state in
            Task { @MainActor [weak self] in
                guard let self, self.browser === nwBrowser else { return }
                switch state {
                case .ready:
                    self.isBrowsing = true
                    if self.lastError?.contains("本地网络") == true {
                        self.lastError = nil
                    }
                case .waiting(let err):
                    self.isBrowsing = false
                    self.lastError = "等待本地网络权限或局域网就绪（请在 iPhone「设置 → Disbot」开启「本地网络」）：\(err.localizedDescription)"
                case .failed(let err):
                    self.isBrowsing = false
                    self.browser = nil
                    self.lastError = "局域网发现异常：\(err.localizedDescription)"
                case .cancelled:
                    self.isBrowsing = false
                default:
                    break
                }
            }
        }

        nwBrowser.browseResultsChangedHandler = { [weak self] results, _ in
            Task { @MainActor [weak self] in
                self?.handleBrowseResults(results)
            }
        }

        self.browser = nwBrowser
        nwBrowser.start(queue: netQueue)
        isBrowsing = true
        scheduleUnicastFallback(delay: 1.8)
    }

    public func restartBrowsing() {
        userManuallyDisconnected = false
        fallbackTimer?.cancel()
        fallbackTimer = nil
        cancelFallbackProbes()
        browser?.cancel()
        browser = nil
        isBrowsing = false
        startBrowsing()
    }

    public func stopBrowsing() {
        fallbackTimer?.cancel()
        fallbackTimer = nil
        cancelFallbackProbes()
        browser?.cancel()
        browser = nil
        isBrowsing = false
    }

    private func cancelFallbackProbes() {
        for probe in fallbackProbes {
            probe.cancel()
        }
        fallbackProbes.removeAll(keepingCapacity: false)
    }

    /// Parallel unicast TCP probe to deterministic port 19202 if mDNS Bonjour hasn't connected yet.
    private func scheduleUnicastFallback(delay: TimeInterval) {
        fallbackTimer?.cancel()
        let work = DispatchWorkItem { [weak self] in
            Task { @MainActor [weak self] in
                guard let self, !self.isConnected, !self.userManuallyDisconnected else { return }
                self.startUnicastProbes()
            }
        }
        fallbackTimer = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    /// Persist Mac bridge endpoint from 1-scan QR / deep-link and connect immediately over LAN TCP.
    public func bindAndConnectFromQR(
        bridgeIp: String,
        bridgePort: Int = 19202,
        btName: String? = nil,
        daemonHostPort: String? = nil
    ) {
        let cleanIp = bridgeIp.trimmingCharacters(in: .whitespacesAndNewlines)
        let effectivePort = (bridgePort > 0 && bridgePort <= 65535) ? bridgePort : Int(Self.fixedBridgePort)
        let cleanBt = btName?.trimmingCharacters(in: .whitespacesAndNewlines)

        if !cleanIp.isEmpty {
            UserDefaults.standard.set(cleanIp, forKey: Self.bridgeIpKey)
            UserDefaults.standard.set(effectivePort, forKey: Self.bridgePortKey)
            // Best-effort App Group sync when signed with an explicit App Group profile
            if let shared = UserDefaults(suiteName: Self.appGroupSuiteName) {
                shared.set(cleanIp, forKey: Self.bridgeIpKey)
                shared.set(effectivePort, forKey: Self.bridgePortKey)
            }
        }
        if let daemonHostPort, !daemonHostPort.isEmpty {
            savedDirectHost = daemonHostPort
            UserDefaults.standard.set(daemonHostPort, forKey: lastDirectHostKey)
        }
        if let cleanBt, !cleanBt.isEmpty {
            bridgeState.btName = cleanBt
            if bridgeState.macName.isEmpty {
                bridgeState.macName = cleanBt
            }
            UserDefaults.standard.set(cleanBt, forKey: lastMacKey)
        }

        userManuallyDisconnected = false
        startBrowsing()

        if !cleanIp.isEmpty {
            let label = (cleanBt?.isEmpty == false ? cleanBt! : cleanIp)
            connectDirect(host: cleanIp, port: effectivePort, macName: label, btName: label)
        }
    }

    /// Best available Mac daemon `host:port` discovered via Bonjour `_disbot._tcp` or QR pairing.
    public func effectiveDaemonHostPort(fallbackStoreHost: String = "") -> String {
        let direct = savedDirectHost.trimmingCharacters(in: .whitespacesAndNewlines)
        if !direct.isEmpty {
            return direct
        }
        if let peer = discoveredPeers.first(where: { ($0.lanHost ?? "").isEmpty == false }),
           let lanHost = peer.lanHost, !lanHost.isEmpty {
            let port = peer.httpPort > 0 ? peer.httpPort : 4315
            return "\(lanHost):\(port)"
        }
        let storeCandidate = fallbackStoreHost.trimmingCharacters(in: .whitespacesAndNewlines)
        if !storeCandidate.isEmpty {
            return storeCandidate
        }
        if let savedIp = UserDefaults.standard.string(forKey: Self.bridgeIpKey)?.trimmingCharacters(in: .whitespacesAndNewlines),
           !savedIp.isEmpty {
            return "\(savedIp):4315"
        }
        return ""
    }

    /// Persist a discovered Mac LAN host and probe its live daemon HTTP port (`4315` preferred, fallback `preferredHttpPort` / `4310`).
    private func syncDiscoveredDaemonHost(host rawHost: String, preferredHttpPort: Int? = nil) {
        let cleanHost = rawHost.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanHost.isEmpty else { return }

        UserDefaults.standard.set(cleanHost, forKey: Self.bridgeIpKey)
        if let shared = UserDefaults(suiteName: Self.appGroupSuiteName) {
            shared.set(cleanHost, forKey: Self.bridgeIpKey)
        }

        let initialPort = (preferredHttpPort ?? 0) > 0 ? preferredHttpPort! : 4315
        if savedDirectHost.isEmpty {
            savedDirectHost = "\(cleanHost):\(initialPort)"
            UserDefaults.standard.set(savedDirectHost, forKey: lastDirectHostKey)
        }

        Task { @MainActor [weak self] in
            guard let self else { return }
            var candidatePorts: [Int] = [4315]
            if let p = preferredHttpPort, p > 0, !candidatePorts.contains(p) {
                candidatePorts.append(p)
            }
            if !candidatePorts.contains(4310) {
                candidatePorts.append(4310)
            }

            for port in candidatePorts {
                guard let url = URL(string: "http://\(cleanHost):\(port)/api/phone/consumer/status") else { continue }
                var req = URLRequest(url: url)
                req.timeoutInterval = 2.5
                if let (data, resp) = try? await URLSession.shared.data(for: req),
                   let http = resp as? HTTPURLResponse,
                   (200..<300).contains(http.statusCode),
                   let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                   obj["bridgeRunning"] != nil || obj["btState"] != nil {
                    let resolved = "\(cleanHost):\(port)"
                    if self.savedDirectHost != resolved {
                        self.savedDirectHost = resolved
                        UserDefaults.standard.set(resolved, forKey: self.lastDirectHostKey)
                    }
                    await self.refreshStatusViaHTTP(hostPort: resolved)
                    return
                }
            }
        }
    }

    /// Lightweight HTTP fallback to refresh `btConnected` / `streaming` / `btName` from Mac daemon `:4315`/`:4310`.
    public func refreshStatusViaHTTP(hostPort rawInput: String) async {
        let trimmed = rawInput
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "http://", with: "")
            .replacingOccurrences(of: "https://", with: "")
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !trimmed.isEmpty else { return }

        let parts = trimmed.split(separator: ":", maxSplits: 1).map(String.init)
        let host = parts[0]
        let httpPort = (parts.count > 1 ? Int(parts[1]) : nil) ?? 4315
        guard !host.isEmpty, let url = URL(string: "http://\(host):\(httpPort)/api/phone/consumer/status") else { return }

        var req = URLRequest(url: url)
        req.timeoutInterval = 3.0
        if let token = DisbotStore.shared.currentConfig?.token, !token.isEmpty {
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        guard let (data, resp) = try? await URLSession.shared.data(for: req),
              let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            lastHttpReachable = false
            syncLiveStatusCoordinator()
            return
        }
        lastHttpReachable = true

        let macName = (obj["macName"] as? String) ?? bridgeState.macName
        let btName = (obj["btName"] as? String) ?? (obj["btHostName"] as? String) ?? (macName.isEmpty ? bridgeState.btName : macName)
        let discoverable = (obj["btDiscoverable"] as? Bool) ?? bridgeState.discoverable
        let blePairingAdvertising = (obj["blePairingAdvertising"] as? Bool) ?? bridgeState.blePairingAdvertising
        let hidReady = (obj["hidPublished"] as? Bool) ?? bridgeState.hidReady
        let btConnected = (obj["btHidConnected"] as? Bool) ?? bridgeState.btConnected
        let btState = (obj["btState"] as? String) ?? bridgeState.btState
        let hasPairedDevice = (obj["hasPairedDevice"] as? Bool) ?? bridgeState.hasPairedDevice
        let macControlActive = (obj["macControlActive"] as? Bool) ?? bridgeState.macControlActive
        let screenState = (obj["screenState"] as? String) ?? bridgeState.screenState
        let disconnectReason = obj["disconnectReason"] as? String
        let activeActionLabel = obj["activeActionLabel"] as? String
        let assistiveTouchVerified: Bool? =
            (obj["assistiveTouchVerified"] as? Bool) ??
            (obj["iosAssistiveTouchRunning"] as? Bool)
        if assistiveTouchVerified == true {
            markAssistiveTouchVerified()
        }

        if btConnected || hasPairedDevice || btState == "standby" || btState == "suspended" || btState == "out_of_range" || btState == "reconnecting" {
            markBluetoothPaired()
        } else if let explicitPaired = obj["hasPairedDevice"] as? Bool, !explicitPaired, btState == "never_paired" {
            resetBluetoothPairingHistory()
        }

        let streaming = (obj["iosBroadcastStreaming"] as? Bool) ?? bridgeState.streaming
        let controlOwner = (obj["controlOwner"] as? String) ?? bridgeState.controlOwner
        let agentOwner = obj["agentOwner"] as? String
        let fps = (obj["fps"] as? NSNumber)?.doubleValue ?? bridgeState.fps

        bridgeState = ConsumerBridgeState(
            macName: macName,
            btName: btName,
            discoverable: discoverable,
            blePairingAdvertising: blePairingAdvertising,
            hidReady: hidReady,
            btConnected: btConnected,
            btState: btState,
            hasPairedDevice: hasPairedDevice,
            macControlActive: macControlActive,
            streaming: streaming,
            screenState: screenState,
            controlOwner: controlOwner,
            agentOwner: agentOwner,
            activeActionLabel: activeActionLabel,
            assistiveTouchVerified: assistiveTouchVerified ?? (hasVerifiedAssistiveTouch ? true : nil),
            disconnectReason: disconnectReason,
            fps: fps
        )
        syncLiveStatusCoordinator()

        let tcpPort = (obj["awdlTcpPort"] as? NSNumber)?.intValue ?? Int(Self.fixedBridgePort)
        if !isConnected && !userManuallyDisconnected && connection == nil && tcpPort > 0 {
            connectDirect(host: host, port: tcpPort, macName: macName.isEmpty ? host : macName, btName: btName.isEmpty ? host : btName)
        }
    }

    private func startUnicastProbes() {
        cancelFallbackProbes()
        let savedPortVal = UserDefaults.standard.integer(forKey: Self.bridgePortKey)
        let probePortNum = (savedPortVal > 0 && savedPortVal <= 65535) ? UInt16(savedPortVal) : Self.fixedBridgePort
        guard let port = NWEndpoint.Port(rawValue: probePortNum) else { return }

        var hosts: [String] = []
        if let savedBridgeIp = UserDefaults.standard.string(forKey: Self.bridgeIpKey), !savedBridgeIp.isEmpty {
            hosts.append(savedBridgeIp)
        }
        let savedHostOnly = savedDirectHost
            .replacingOccurrences(of: "http://", with: "")
            .replacingOccurrences(of: "https://", with: "")
            .split(separator: ":", maxSplits: 1)
            .first
            .map(String.init) ?? ""
        if !savedHostOnly.isEmpty, !hosts.contains(savedHostOnly) {
            hosts.append(savedHostOnly)
        }
        for h in Self.fallbackHosts where !hosts.contains(h) {
            hosts.append(h)
        }

        for host in hosts {
            let tcpOptions = NWProtocolTCP.Options()
            tcpOptions.noDelay = true
            let params = NWParameters(tls: nil, tcp: tcpOptions)
            params.includePeerToPeer = false

            let endpoint = NWEndpoint.hostPort(host: NWEndpoint.Host(host), port: port)
            let probe = NWConnection(to: endpoint, using: params)
            probe.stateUpdateHandler = { [weak self] state in
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    switch state {
                    case .ready:
                        self.adoptWinningFallbackProbe(probe, host: host, port: Int(Self.fixedBridgePort))
                    case .failed:
                        probe.cancel()
                    default:
                        break
                    }
                }
            }
            fallbackProbes.append(probe)
            probe.start(queue: netQueue)
        }
    }

    private func adoptWinningFallbackProbe(_ winner: NWConnection, host: String, port: Int) {
        guard !isConnected, !userManuallyDisconnected else {
            winner.cancel()
            return
        }
        fallbackTimer?.cancel()
        fallbackTimer = nil
        connectWatchdogWork?.cancel()
        connectWatchdogWork = nil

        if connection !== winner {
            connection?.cancel()
        }
        for probe in fallbackProbes where probe !== winner {
            probe.cancel()
        }
        fallbackProbes.removeAll(keepingCapacity: false)

        connection = winner
        connectedPeerId = "unicast-\(host):\(port)"
        isConnected = true
        lastError = nil
        statusMessage = "已通过局域网直连 \(host):\(port)"
        syncDiscoveredDaemonHost(host: host, preferredHttpPort: 4315)

        winner.stateUpdateHandler = { [weak self] state in
            Task { @MainActor [weak self] in
                guard let self, self.connection === winner else { return }
                switch state {
                case .failed(let err):
                    self.isConnected = false
                    self.connection = nil
                    self.connectedPeerId = nil
                    self.lastError = "局域网连接断开：\(err.localizedDescription)"
                    self.statusMessage = nil
                case .cancelled:
                    self.isConnected = false
                    self.connection = nil
                default:
                    break
                }
            }
        }

        sendHello()
        startReceiving(on: winner)
        startPingTimer()
    }

    /// Direct LAN fallback when mDNS multicast is filtered by a router or dual-NIC host:
    /// queries `GET http://<host>:4310/api/phone/consumer/status` to discover `awdlTcpPort` and connects TCP directly.
    public func connectViaDaemonHTTP(hostPort rawInput: String) async {
        let trimmed = rawInput
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "http://", with: "")
            .replacingOccurrences(of: "https://", with: "")
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !trimmed.isEmpty else {
            lastError = "请输入 Mac 局域网地址（例如 192.168.x.x:4315）"
            return
        }

        let parts = trimmed.split(separator: ":", maxSplits: 1).map(String.init)
        let host = parts[0]
        let httpPort = (parts.count > 1 ? Int(parts[1]) : nil) ?? 4315
        guard let url = URL(string: "http://\(host):\(httpPort)/api/phone/consumer/status") else {
            lastError = "Mac 地址格式无效：\(trimmed)"
            return
        }

        savedDirectHost = "\(host):\(httpPort)"
        UserDefaults.standard.set(savedDirectHost, forKey: lastDirectHostKey)
        lastError = nil
        statusMessage = "正在直连 \(host):\(httpPort) 获取画面端口…"

        var req = URLRequest(url: url)
        req.timeoutInterval = 5.0
        do {
            let (data, resp) = try await URLSession.shared.data(for: req)
            guard let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode),
                  let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                lastError = "无法连接到 \(host):\(httpPort)，请确认 Mac Disbot 已运行且在同一 Wi-Fi"
                statusMessage = nil
                return
            }
            let tcpPort = (obj["awdlTcpPort"] as? NSNumber)?.intValue ?? 0
            let macName = (obj["macName"] as? String) ?? host
            let btName = (obj["btName"] as? String) ?? macName
            guard tcpPort > 0 else {
                lastError = "Mac 消费级桥接尚未开启监听端口，请先在 Mac 端打开「跨屏直连」"
                statusMessage = nil
                return
            }
            connectDirect(host: host, port: tcpPort, macName: macName, btName: btName)
        } catch {
            lastError = "直连 \(host):\(httpPort) 失败：\(error.localizedDescription)"
            statusMessage = nil
        }
    }

    private func handleBrowseResults(_ results: Set<NWBrowser.Result>) {
        var nextPeers: [DiscoveredMacPeer] = []
        var nextEndpoints: [String: NWEndpoint] = [:]

        for result in results {
            guard case .service(let name, _, _, _) = result.endpoint else { continue }
            var txt: [String: String] = [:]
            if case .bonjour(let record) = result.metadata {
                txt = record.dictionary
            }

            let macName = (txt["mac"]?.isEmpty == false ? txt["mac"]! : name)
            let btName = (txt["btName"]?.isEmpty == false ? txt["btName"]! : macName)
            let btAddr = txt["btAddr"] ?? ""
            let httpPort = Int(txt["httpPort"] ?? "4310") ?? 4310
            let hidReady = txt["hidReady"] == "1" || txt["hidReady"]?.lowercased() == "true"
            let btConnected = txt["btConnected"] == "1" || txt["btConnected"]?.lowercased() == "true"
            let txtLanIp = (txt["lanIp"]?.isEmpty == false ? txt["lanIp"] : txt["ip"])
            let txtTcpPort = Int(txt["tcpPort"] ?? "")

            let peer = DiscoveredMacPeer(
                id: name,
                serviceName: name,
                macName: macName,
                btName: btName,
                btAddr: btAddr,
                httpPort: httpPort,
                hidReady: hidReady,
                btConnected: btConnected,
                lanHost: txtLanIp,
                bridgeTcpPort: txtTcpPort
            )
            nextPeers.append(peer)
            nextEndpoints[peer.id] = result.endpoint
        }

        // Keep any AirDropped card fallback peer visible if not yet seen via Bonjour
        if let card = importedCard,
           let host = card.lanHost, !host.isEmpty,
           let port = card.bridgeTcpPort, port > 0 {
            let fallbackId = "card-\(host):\(port)"
            let alreadyMatched = nextPeers.contains { $0.macName == card.macName }
            if !alreadyMatched {
                nextPeers.append(
                    DiscoveredMacPeer(
                        id: fallbackId,
                        serviceName: card.macName ?? host,
                        macName: card.macName ?? host,
                        btName: card.btName ?? card.macName ?? host,
                        httpPort: card.daemonPort ?? 4310,
                        lanHost: host,
                        bridgeTcpPort: port
                    )
                )
            }
        }

        nextPeers.sort { lhs, rhs in
            if lhs.id == connectedPeerId { return true }
            if rhs.id == connectedPeerId { return false }
            return lhs.macName.localizedCaseInsensitiveCompare(rhs.macName) == .orderedAscending
        }

        self.endpointsById = nextEndpoints
        self.discoveredPeers = nextPeers

        if let firstWithLan = nextPeers.first(where: { ($0.lanHost ?? "").isEmpty == false }),
           let lanHost = firstWithLan.lanHost, !lanHost.isEmpty {
            syncDiscoveredDaemonHost(host: lanHost, preferredHttpPort: firstWithLan.httpPort)
        }

        // Zero-tap auto-connect on LAN:
        // 1) Explicit AirDrop card target
        // 2) Any Mac already Bluetooth-HID paired with this iPhone
        // 3) Previously connected Mac name
        // 4) Single Disbot Mac discovered on the LAN
        if !isConnected, connection == nil, !userManuallyDisconnected {
            if let targetName = pendingAutoConnectMacName,
               let match = nextPeers.first(where: { $0.macName == targetName || $0.serviceName == targetName }) {
                pendingAutoConnectMacName = nil
                connect(to: match)
            } else if let btMatch = nextPeers.first(where: { $0.btConnected }) {
                connect(to: btMatch)
            } else if let lastMac = UserDefaults.standard.string(forKey: lastMacKey),
                      !lastMac.isEmpty,
                      let savedMatch = nextPeers.first(where: { $0.macName == lastMac || $0.serviceName == lastMac }) {
                connect(to: savedMatch)
            } else if nextPeers.count == 1, let onlyPeer = nextPeers.first {
                connect(to: onlyPeer)
            }
        }
    }

    // MARK: - Connection Management

    public func connect(to peer: DiscoveredMacPeer) {
        userManuallyDisconnected = false
        // Prefer explicit TXT IPv4 LAN host if advertised (avoids dual-NIC/bridge mDNS ambiguity)
        if let lanHost = peer.lanHost, !lanHost.isEmpty, let portVal = peer.bridgeTcpPort, portVal > 0, let nwPort = NWEndpoint.Port(rawValue: UInt16(clamping: portVal)) {
            syncDiscoveredDaemonHost(host: lanHost, preferredHttpPort: peer.httpPort)
            let endpoint = NWEndpoint.hostPort(host: NWEndpoint.Host(lanHost), port: nwPort)
            openConnection(endpoint: endpoint, peerId: peer.id, macName: peer.macName, btName: peer.btName)
            return
        }
        if let endpoint = endpointsById[peer.id] {
            openConnection(endpoint: endpoint, peerId: peer.id, macName: peer.macName, btName: peer.btName)
            return
        }
        lastError = "未找到 \(peer.macName) 的局域网端点，请确认与电脑在同一 Wi-Fi 下"
    }

    public func connectDirect(host: String, port: Int, macName: String, btName: String) {
        userManuallyDisconnected = false
        guard port > 0, port <= 65535, let nwPort = NWEndpoint.Port(rawValue: UInt16(port)) else {
            lastError = "桥接端口无效：\(port)"
            return
        }
        syncDiscoveredDaemonHost(host: host, preferredHttpPort: 4315)
        let endpoint = NWEndpoint.hostPort(host: NWEndpoint.Host(host), port: nwPort)
        openConnection(endpoint: endpoint, peerId: "card-\(host):\(port)", macName: macName, btName: btName)
    }

    public func disconnect() {
        userManuallyDisconnected = true
        resetConnectionState()
    }

    private func resetConnectionState() {
        fallbackTimer?.cancel()
        fallbackTimer = nil
        cancelFallbackProbes()
        connectWatchdogWork?.cancel()
        connectWatchdogWork = nil
        pingTimer?.invalidate()
        pingTimer = nil
        connection?.cancel()
        connection = nil
        rxBuffer.removeAll(keepingCapacity: false)
        isConnected = false
        connectedPeerId = nil
        bridgeState = .empty
        statusMessage = nil
    }

    private func openConnection(endpoint: NWEndpoint, peerId: String, macName: String, btName: String) {
        resetConnectionState()
        lastError = nil
        statusMessage = "正在通过 Wi-Fi 连接 \(macName)…"
        connectedPeerId = peerId
        bridgeState.macName = macName
        bridgeState.btName = btName

        let tcpOptions = NWProtocolTCP.Options()
        tcpOptions.noDelay = true
        tcpOptions.enableKeepalive = true
        tcpOptions.keepaliveIdle = 5
        tcpOptions.keepaliveInterval = 2
        tcpOptions.keepaliveCount = 3
        let params = NWParameters(tls: nil, tcp: tcpOptions)
        params.includePeerToPeer = false

        let conn = NWConnection(to: endpoint, using: params)
        self.connection = conn

        conn.stateUpdateHandler = { [weak self] state in
            Task { @MainActor [weak self] in
                guard let self, self.connection === conn else { return }
                switch state {
                case .ready:
                    self.fallbackTimer?.cancel()
                    self.fallbackTimer = nil
                    self.cancelFallbackProbes()
                    self.connectWatchdogWork?.cancel()
                    self.connectWatchdogWork = nil
                    self.isConnected = true
                    self.lastError = nil
                    let activeName = self.bridgeState.macName.isEmpty ? macName : self.bridgeState.macName
                    UserDefaults.standard.set(activeName, forKey: self.lastMacKey)
                    self.statusMessage = "已通过局域网 Wi-Fi 连接 \(activeName)"
                    self.sendHello()
                    self.startReceiving(on: conn)
                    self.startPingTimer()
                case .failed(let err):
                    self.connectWatchdogWork?.cancel()
                    self.connectWatchdogWork = nil
                    self.isConnected = false
                    self.connection = nil
                    self.connectedPeerId = nil
                    self.lastError = "局域网连接断开：\(err.localizedDescription)"
                    self.statusMessage = nil
                    self.syncLiveStatusCoordinator()
                case .waiting(let err):
                    self.statusMessage = "等待局域网连接 Mac（\(err.localizedDescription)）…"
                    self.scheduleConnectWatchdog(for: conn)
                case .cancelled:
                    self.connectWatchdogWork?.cancel()
                    self.connectWatchdogWork = nil
                    self.isConnected = false
                    self.connection = nil
                default:
                    break
                }
            }
        }

        scheduleConnectWatchdog(for: conn)
        conn.start(queue: netQueue)
    }

    private func scheduleConnectWatchdog(for conn: NWConnection) {
        connectWatchdogWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            Task { @MainActor [weak self] in
                guard let self, self.connection === conn, !self.isConnected else { return }
                conn.cancel()
                self.connection = nil
                self.connectedPeerId = nil
                self.lastError = "局域网 Wi-Fi 连接超时，请点「重新扫描」或输入 Mac IP 直连"
                self.statusMessage = nil
            }
        }
        connectWatchdogWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 7.0, execute: work)
    }

    // MARK: - Control Commands (DSBT Framing)

    public func prepareMacBluetooth(cleanStale: Bool = false) {
        sendControlJSON([
            "type": "prepare_bt",
            "cleanStale": cleanStale,
        ])
        statusMessage = "已通知 Mac 开启蓝牙可被发现…"
    }

    /// Notify Mac to purge stale bonds and start its role-reversed `CBCentralManager` scan for iOS's
    /// `D15B0700-1124-4B7E-9A55-D15B07000010` pairing peripheral (sends via both `"DSBT"` TCP and HTTP).
    @discardableResult
    public func sendStartInAppPair(daemonHostPort: String?) async -> Bool {
        var reachedMac = false
        var payload: [String: Any] = [
            "type": "start_in_app_pair",
            "deviceName": UIDevice.current.name,
        ]
        if positiveAssistiveTouchProof == true {
            payload["assistiveTouchRunning"] = true
        }
        if isConnected {
            sendControlJSON(payload)
            reachedMac = true
        }

        var candidateHostPorts: [String] = []
        if let daemonHostPort, !daemonHostPort.isEmpty {
            candidateHostPorts.append(daemonHostPort)
        }
        if !savedDirectHost.isEmpty, !candidateHostPorts.contains(savedDirectHost) {
            candidateHostPorts.append(savedDirectHost)
        }
        if let savedBridgeIp = UserDefaults.standard.string(forKey: Self.bridgeIpKey), !savedBridgeIp.isEmpty {
            let candidate4315 = "\(savedBridgeIp):4315"
            if !candidateHostPorts.contains(candidate4315) {
                candidateHostPorts.append(candidate4315)
            }
        }

        for rawInput in candidateHostPorts {
            let trimmed = rawInput
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .replacingOccurrences(of: "http://", with: "")
                .replacingOccurrences(of: "https://", with: "")
                .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            let parts = trimmed.split(separator: ":", maxSplits: 1).map(String.init)
            guard let host = parts.first, !host.isEmpty else { continue }
            let httpPort = (parts.count > 1 ? Int(parts[1]) : nil) ?? 4315
            guard let url = URL(string: "http://\(host):\(httpPort)/api/phone/consumer/start-in-app-pair") else {
                continue
            }

            var req = URLRequest(url: url)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.timeoutInterval = 3.5
            var httpBodyObj: [String: Any] = [
                "deviceName": UIDevice.current.name,
            ]
            if positiveAssistiveTouchProof == true {
                httpBodyObj["assistiveTouchRunning"] = true
            }
            req.httpBody = try? JSONSerialization.data(withJSONObject: httpBodyObj)
            if let (_, resp) = try? await URLSession.shared.data(for: req),
               let http = resp as? HTTPURLResponse,
               (200..<300).contains(http.statusCode) {
                reachedMac = true
                break
            }
        }
        return reachedMac
    }

    /// Ask Mac's Bluetooth HID keyboard to open iOS Spotlight and type "辅助触控" so the inline toggle appears at top of screen.
    @discardableResult
    public func sendPopAssistiveTouch(daemonHostPort: String?, openSettings: Bool = false) async -> Bool {
        if isConnected {
            sendControlJSON([
                "type": "pop_assistive_touch",
                "openSettings": openSettings,
            ])
        }

        guard let rawInput = daemonHostPort, !rawInput.isEmpty else {
            return isConnected
        }
        let trimmed = rawInput
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "http://", with: "")
            .replacingOccurrences(of: "https://", with: "")
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let parts = trimmed.split(separator: ":", maxSplits: 1).map(String.init)
        guard let host = parts.first, !host.isEmpty else { return isConnected }
        let httpPort = (parts.count > 1 ? Int(parts[1]) : nil) ?? 4310
        guard let url = URL(string: "http://\(host):\(httpPort)/api/phone/consumer/pop-assistive-touch") else {
            return isConnected
        }

        // Only call HTTP if TCP isn't connected, so we never fire Spotlight twice
        if isConnected {
            return true
        }

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.timeoutInterval = 4.0
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["openSettings": openSettings])
        if let (_, resp) = try? await URLSession.shared.data(for: req),
           let http = resp as? HTTPURLResponse,
           (200..<300).contains(http.statusCode) {
            return true
        }
        return false
    }

    /// Report live iOS device telemetry to Mac daemon over public LAN HTTP route (and TCP if connected).
    /// Only sends `assistiveTouchRunning: true` on positive proof (`UIAccessibility.isAssistiveTouchRunning == true`
    /// or `UIHoverGestureRecognizer` proof) — NEVER sends `false` due to iOS 26/27 false-negative API bug.
    public func reportIOSTelemetry(daemonHostPort rawInput: String, assistiveTouchRunning: Bool?) async {
        let verifiedTrue = (assistiveTouchRunning == true) || (positiveAssistiveTouchProof == true)
        if verifiedTrue {
            markAssistiveTouchVerified()
        }

        if isConnected {
            var pingPayload: [String: Any] = [
                "type": "ping",
                "deviceName": UIDevice.current.name,
            ]
            if verifiedTrue {
                pingPayload["assistiveTouchRunning"] = true
            }
            sendControlJSON(pingPayload)
        }

        let trimmed = rawInput
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "http://", with: "")
            .replacingOccurrences(of: "https://", with: "")
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !trimmed.isEmpty else { return }
        let parts = trimmed.split(separator: ":", maxSplits: 1).map(String.init)
        guard let host = parts.first, !host.isEmpty else { return }
        let httpPort = (parts.count > 1 ? Int(parts[1]) : nil) ?? 4315
        guard let url = URL(string: "http://\(host):\(httpPort)/api/phone/consumer/ios-telemetry") else { return }

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.timeoutInterval = 3.0
        var bodyObj: [String: Any] = [
            "deviceName": UIDevice.current.name,
        ]
        if verifiedTrue {
            bodyObj["assistiveTouchRunning"] = true
        }
        req.httpBody = try? JSONSerialization.data(withJSONObject: bodyObj)
        _ = try? await URLSession.shared.data(for: req)
    }

    public func sendTakeover(action: String) {
        let lower = action.lowercased()
        let normalized: String
        switch lower {
        case "handback", "release", "takeover":
            normalized = lower
        default:
            normalized = "takeover"
        }
        sendControlJSON([
            "type": "takeover",
            "action": normalized,
        ])
    }

    /// Release active AI or Mac desk control immediately and drop BLE HID back to `"standby"`
    /// so the iPhone's native soft keyboard & 120Hz touch return within milliseconds.
    @discardableResult
    public func releaseControlToPhone(daemonHostPort: String?, abortAgent: Bool = false) async -> Bool {
        var reachedMac = false
        if isConnected {
            sendControlJSON(["type": "release_control"])
            sendControlJSON([
                "type": "takeover",
                "action": "release",
            ])
            reachedMac = true
        }

        var candidateHostPorts: [String] = []
        if let daemonHostPort, !daemonHostPort.isEmpty {
            candidateHostPorts.append(daemonHostPort)
        }
        if !savedDirectHost.isEmpty, !candidateHostPorts.contains(savedDirectHost) {
            candidateHostPorts.append(savedDirectHost)
        }
        if let savedBridgeIp = UserDefaults.standard.string(forKey: Self.bridgeIpKey), !savedBridgeIp.isEmpty {
            let candidate4315 = "\(savedBridgeIp):4315"
            if !candidateHostPorts.contains(candidate4315) {
                candidateHostPorts.append(candidate4315)
            }
        }

        let authToken = DisbotStore.shared.currentConfig?.token ?? ""

        for rawInput in candidateHostPorts {
            let trimmed = rawInput
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .replacingOccurrences(of: "http://", with: "")
                .replacingOccurrences(of: "https://", with: "")
                .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            let parts = trimmed.split(separator: ":", maxSplits: 1).map(String.init)
            guard let host = parts.first, !host.isEmpty else { continue }
            let httpPort = (parts.count > 1 ? Int(parts[1]) : nil) ?? 4315

            var macControlOk = false
            if let mcUrl = URL(string: "http://\(host):\(httpPort)/api/phone/consumer/mac-control") {
                var req = URLRequest(url: mcUrl)
                req.httpMethod = "POST"
                req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                if !authToken.isEmpty {
                    req.setValue("Bearer \(authToken)", forHTTPHeaderField: "Authorization")
                }
                req.timeoutInterval = 3.5
                req.httpBody = try? JSONSerialization.data(withJSONObject: ["enabled": false])
                if let (_, resp) = try? await URLSession.shared.data(for: req),
                   let http = resp as? HTTPURLResponse,
                   (200..<300).contains(http.statusCode) {
                    macControlOk = true
                    reachedMac = true
                }
            }

            if let tkUrl = URL(string: "http://\(host):\(httpPort)/api/phone/consumer/takeover") {
                var req = URLRequest(url: tkUrl)
                req.httpMethod = "POST"
                req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                if !authToken.isEmpty {
                    req.setValue("Bearer \(authToken)", forHTTPHeaderField: "Authorization")
                }
                req.timeoutInterval = 3.5
                let action = (abortAgent || bridgeState.controlOwner == "agent") ? "stop" : "release"
                req.httpBody = try? JSONSerialization.data(withJSONObject: ["action": action])
                if let (_, resp) = try? await URLSession.shared.data(for: req),
                   let http = resp as? HTTPURLResponse,
                   (200..<300).contains(http.statusCode) {
                    reachedMac = true
                }
            }

            if macControlOk || reachedMac {
                await refreshStatusViaHTTP(hostPort: "\(host):\(httpPort)")
                break
            }
        }

        if reachedMac {
            bridgeState.controlOwner = "human"
            bridgeState.agentOwner = nil
            bridgeState.activeActionLabel = nil
            bridgeState.macControlActive = false
            if hasEverPairedBluetooth && !bridgeState.btConnected {
                bridgeState.btState = "standby"
            }
            syncLiveStatusCoordinator()
        }
        return reachedMac
    }

    private func syncLiveStatusCoordinator() {
        DisbotLiveStatusCoordinator.shared.sync(
            state: bridgeState,
            isReachable: isConnected || lastHttpReachable,
            hasEverPaired: hasEverPairedBluetooth
        )
    }

    public func sendPing() {
        var payload: [String: Any] = [
            "type": "ping",
            "deviceName": UIDevice.current.name,
        ]
        if positiveAssistiveTouchProof == true {
            payload["assistiveTouchRunning"] = true
        }
        sendControlJSON(payload)
    }

    private func sendHello() {
        let bounds = UIScreen.main.bounds
        let scale = Int(UIScreen.main.scale.rounded())
        var payload: [String: Any] = [
            "type": "hello",
            "role": "app",
            "deviceName": UIDevice.current.name,
            "logicalWidth": Int(bounds.width.rounded()),
            "logicalHeight": Int(bounds.height.rounded()),
            "scale": max(1, scale),
        ]
        if positiveAssistiveTouchProof == true {
            payload["assistiveTouchRunning"] = true
        }
        sendControlJSON(payload)
    }

    private func startPingTimer() {
        pingTimer?.invalidate()
        pingTimer = Timer.scheduledTimer(withTimeInterval: 5.0, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.isConnected else { return }
                self.sendPing()
            }
        }
    }

    private func sendControlJSON(_ dict: [String: Any]) {
        guard let conn = connection,
              let payload = try? JSONSerialization.data(withJSONObject: dict, options: []) else {
            return
        }
        let packet = Self.encodeFrame(type: Self.frameTypeControl, payload: payload)
        conn.send(content: packet, completion: .contentProcessed { [weak self] err in
            if let err {
                Task { @MainActor [weak self] in
                    self?.lastError = "指令发送失败：\(err.localizedDescription)"
                }
            }
        })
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

    // MARK: - Inbound Framed Stream Reader

    private func startReceiving(on conn: NWConnection) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
            Task { @MainActor [weak self] in
                guard let self, self.connection === conn else { return }
                if let data, !data.isEmpty {
                    self.rxBuffer.append(data)
                    self.drainRxFrames()
                }
                if isComplete || error != nil {
                    self.isConnected = false
                    if let error {
                        self.lastError = "连接已关闭：\(error.localizedDescription)"
                    }
                    self.syncLiveStatusCoordinator()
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

            if payloadLen < 0 || payloadLen > 4 * 1024 * 1024 {
                rxBuffer.removeFirst(4)
                continue
            }
            if rxBuffer.count < 9 + payloadLen {
                break
            }

            let payload = Data(rxBuffer[(base + 9)..<(base + 9 + payloadLen)])
            rxBuffer.removeSubrange(base..<(base + 9 + payloadLen))

            if frameType == Self.frameTypeControl {
                handleControlPayload(payload)
            }
        }
    }

    private func handleControlPayload(_ data: Data) {
        guard let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let type = obj["type"] as? String else {
            return
        }

        if type == "clipboard" {
            if let text = obj["text"] as? String {
                UIPasteboard.general.string = text
            }
            return
        }

        guard type == "state" else { return }

        let macName = (obj["macName"] as? String) ?? bridgeState.macName
        let btName = (obj["btName"] as? String) ?? (macName.isEmpty ? bridgeState.btName : macName)
        if let pushedHttpPort = (obj["httpPort"] as? NSNumber)?.intValue, pushedHttpPort > 0 {
            if let savedIp = UserDefaults.standard.string(forKey: Self.bridgeIpKey), !savedIp.isEmpty {
                let nextDirect = "\(savedIp):\(pushedHttpPort)"
                if savedDirectHost != nextDirect {
                    savedDirectHost = nextDirect
                    UserDefaults.standard.set(nextDirect, forKey: lastDirectHostKey)
                }
            }
        }
        let discoverable = (obj["discoverable"] as? Bool) ?? false
        let blePairingAdvertising = (obj["blePairingAdvertising"] as? Bool) ?? discoverable
        let hidReady = (obj["hidReady"] as? Bool) ?? false
        let btConnected = (obj["btConnected"] as? Bool) ?? false
        let btState = (obj["btState"] as? String) ?? bridgeState.btState
        let hasPairedDevice = (obj["hasPairedDevice"] as? Bool) ?? bridgeState.hasPairedDevice
        let macControlActive = (obj["macControlActive"] as? Bool) ?? bridgeState.macControlActive
        let screenState = (obj["screenState"] as? String) ?? bridgeState.screenState
        let disconnectReason: String? = obj.keys.contains("disconnectReason")
            ? (obj["disconnectReason"] as? String)
            : bridgeState.disconnectReason
        let activeActionLabel: String? = obj.keys.contains("activeActionLabel")
            ? (obj["activeActionLabel"] as? String)
            : bridgeState.activeActionLabel
        let incomingAtVerified: Bool? =
            (obj["assistiveTouchVerified"] as? Bool) ??
            (obj["iosAssistiveTouchRunning"] as? Bool)
        if incomingAtVerified == true {
            markAssistiveTouchVerified()
        }
        let resolvedAtVerified = incomingAtVerified ?? bridgeState.assistiveTouchVerified ?? (hasVerifiedAssistiveTouch ? true : nil)

        if btConnected || hasPairedDevice || btState == "standby" || btState == "suspended" {
            markBluetoothPaired()
        }
        let streaming = (obj["streaming"] as? Bool) ?? false
        let controlOwner = (obj["controlOwner"] as? String) ?? "human"
        let agentOwner = obj["agentOwner"] as? String
        let fps = (obj["fps"] as? NSNumber)?.doubleValue ?? 0

        bridgeState = ConsumerBridgeState(
            macName: macName,
            btName: btName,
            discoverable: discoverable,
            blePairingAdvertising: blePairingAdvertising,
            hidReady: hidReady,
            btConnected: btConnected,
            btState: btState,
            hasPairedDevice: hasPairedDevice,
            macControlActive: macControlActive,
            streaming: streaming,
            screenState: screenState,
            controlOwner: controlOwner,
            agentOwner: agentOwner,
            activeActionLabel: activeActionLabel,
            assistiveTouchVerified: resolvedAtVerified,
            disconnectReason: disconnectReason,
            fps: fps
        )
        syncLiveStatusCoordinator()
    }

    // MARK: - AirDrop `.disbot` Card Import

    @discardableResult
    public func importDisbotCard(from fileURL: URL) -> DisbotPairingCard? {
        let accessed = fileURL.startAccessingSecurityScopedResource()
        defer {
            if accessed {
                fileURL.stopAccessingSecurityScopedResource()
            }
        }

        guard let data = try? Data(contentsOf: fileURL),
              let card = try? JSONDecoder().decode(DisbotPairingCard.self, from: data) else {
            lastError = "无法解析 Disbot 配对卡"
            return nil
        }

        self.importedCard = card
        self.lastError = nil
        let targetMac = card.macName ?? card.btName ?? "Disbot Mac"
        let targetBt = card.btName ?? targetMac
        self.statusMessage = "已导入「\(targetMac)」配对卡，正在建立直连…"

        startBrowsing()

        if let match = discoveredPeers.first(where: { $0.macName == targetMac || $0.serviceName == targetMac }) {
            connect(to: match)
        } else if let host = card.lanHost, !host.isEmpty, let port = card.bridgeTcpPort, port > 0 {
            pendingAutoConnectMacName = targetMac
            connectDirect(host: host, port: port, macName: targetMac, btName: targetBt)
        } else {
            pendingAutoConnectMacName = targetMac
        }

        return card
    }
}
