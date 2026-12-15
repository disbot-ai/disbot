import Combine
import Foundation
import UIKit

public enum DisbotStoreError: LocalizedError {
    case invalidAddress(String)
    case invalidQRUrl
    case serverError(String)
    case notConnected

    public var errorDescription: String? {
        switch self {
        case .invalidAddress(let raw):
            return "Mac 地址格式无效：\(raw)"
        case .invalidQRUrl:
            return "无法识别配对二维码，请扫描 Mac 端 Disbot 的配对码"
        case .serverError(let msg):
            return msg
        case .notConnected:
            return "尚未连接到 Mac 工作台"
        }
    }
}

@MainActor
public final class DisbotStore: ObservableObject {
    public static let shared = DisbotStore()

    // MARK: - Published State (Public Contract for Views)

    @Published public var selectedTab: DisbotTab = .chats
    @Published public var isPaired: Bool = false
    @Published public var connectionState: ConnectionState = .unpaired
    @Published public var savedHost: String {
        didSet {
            UserDefaults.standard.set(savedHost, forKey: Keys.savedHost)
        }
    }
    @Published public var threads: [ThreadSummary] = []
    @Published public var activeThreadId: String? = nil
    @Published public var messagesByThread: [String: [ChatMessageItem]] = [:]
    @Published public var approvals: [ApprovalItem] = []
    @Published public var remoteWindows: [RemoteWindowItem] = []
    @Published public var selectedWindowId: Int? = nil {
        didSet {
            if oldValue != selectedWindowId, isMacStreamRequested {
                restartMacStream()
            }
        }
    }
    @Published public var latestMacFrame: UIImage? = nil
    @Published public var macScreenSize: CGSize = CGSize(width: 1440, height: 900)
    @Published public var macStreamFps: Double = 0
    @Published public var isPiPActive: Bool = false
    @Published public var lastErrorBanner: String? = nil
    @Published public var presentConsumerSetupSheet: Bool = false

    public let consumerClient = AWDLConsumerClient.shared
    public private(set) var defaultCwd: String = ""
    public private(set) var currentConfig: MacConnectionConfig?

    // MARK: - Private Runtime State

    private enum Keys {
        static let savedHost = "disbot.ios.savedHost"
        static let savedConfig = "disbot.ios.connectionConfig"
    }

    private let urlSession: URLSession
    private let pipController = MacScreenPiPController()
    private var mjpegClient: MacMjpegStreamClient?
    private var isMacStreamRequested = false
    private var mjpegReconnectTask: Task<Void, Never>?

    private var wsTask: URLSessionWebSocketTask?
    private var wsReceiveTask: Task<Void, Never>?
    private var wsReconnectTask: Task<Void, Never>?
    private var isWsDesired = false

    private var rawThreadsById: [String: DaemonRawThread] = [:]
    private var rawApprovalsById: [String: DaemonRawApproval] = [:]
    private var rawEventsByThread: [String: [DaemonStoredEvent]] = [:]
    private var frameTimestamps: [CFTimeInterval] = []

    // MARK: - Init

    private init() {
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 15
        cfg.timeoutIntervalForResource = 60
        cfg.waitsForConnectivity = false
        self.urlSession = URLSession(configuration: cfg)

        let storedHost = UserDefaults.standard.string(forKey: Keys.savedHost)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        self.savedHost = storedHost

        if let data = UserDefaults.standard.data(forKey: Keys.savedConfig),
           let decoded = try? JSONDecoder().decode(MacConnectionConfig.self, from: data) {
            self.currentConfig = decoded
            self.savedHost = decoded.hostPort
        }

        if let startTabRaw = ProcessInfo.processInfo.environment["DISBOT_START_TAB"],
           let startTab = DisbotTab(rawValue: startTabRaw) {
            self.selectedTab = startTab
        }

        pipController.onPiPStateChanged = { [weak self] active in
            self?.isPiPActive = active
        }

        let autoConnectEnv = ProcessInfo.processInfo.environment["DISBOT_AUTO_CONNECT"] == "1"
        if currentConfig != nil || autoConnectEnv {
            Task { @MainActor [weak self] in
                await self?.connectDirectLocalhostOrSaved()
            }
        }
    }

    // MARK: - Incoming URL / Deep-Link (`disbot://pair?...`) / AirDrop `.disbot` Card Handoff

    public func handleIncomingURL(_ url: URL) async {
        let raw = url.absoluteString
        let isDisbotFile = url.isFileURL || url.pathExtension.lowercased() == "disbot"

        if isDisbotFile {
            if let card = consumerClient.importDisbotCard(from: url) {
                if isPaired {
                    selectedTab = .consumer
                } else {
                    presentConsumerSetupSheet = true
                }
                if let lanHost = card.lanHost, !lanHost.isEmpty {
                    let port = card.daemonPort ?? 4310
                    savedHost = "\(lanHost):\(port)"
                    if !isPaired {
                        Task { @MainActor [weak self] in
                            await self?.connectDirectLocalhostOrSaved()
                        }
                    }
                }
            }
            return
        }

        let lower = raw.lowercased()
        if url.scheme?.lowercased() == "disbot" {
            let host = (url.host ?? "").lowercased()
            let path = url.path.lowercased()
            if host == "release-control" || path.contains("release-control") {
                let targetHost = consumerClient.savedDirectHost.isEmpty ? savedHost : consumerClient.savedDirectHost
                _ = await consumerClient.releaseControlToPhone(daemonHostPort: targetHost, abortAgent: true)
                return
            }
            if host == "open-consumer" || path.contains("open-consumer") {
                if isPaired {
                    selectedTab = .consumer
                } else {
                    presentConsumerSetupSheet = true
                }
                return
            }
        }

        if lower.hasPrefix("disbot://") || lower.contains("/connect") || lower.contains("pair=") || lower.contains("code=") {
            do {
                try await pairWithQRUrl(raw)
            } catch {
                // Even if HTTP workbench pairing failed/expired, keep Consumer setup open if bridge was bound
                lastErrorBanner = error.localizedDescription
            }
        }
    }

    // MARK: - Pairing & Connection (Supports `disbot://pair`, `http://.../connect`, `/m?pair=...`, and JSON QR)

    public func pairWithQRUrl(_ urlString: String) async throws {
        let trimmed = urlString.trimmingCharacters(in: .whitespacesAndNewlines)

        // Format 1: JSON QR payload (e.g. `{"host":"192.168.x.x:4315","code":"123456","bridgeIp":"...","bridgePort":19202,"btName":"..."}`)
        if trimmed.hasPrefix("{"), let data = trimmed.data(using: .utf8),
           let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
            let rawHost = (obj["host"] as? String) ?? (obj["lanHost"] as? String) ?? ""
            let daemonPort = (obj["daemonPort"] as? NSNumber)?.intValue ?? (obj["port"] as? NSNumber)?.intValue ?? 4310
            let pairToken = (obj["pair"] as? String) ?? (obj["token"] as? String)
            let pairCode = (obj["code"] as? String) ?? (obj["pairCode"] as? String)
            let bridgeIp = (obj["bridgeIp"] as? String) ?? (obj["lanHost"] as? String)
            let bridgePort = (obj["bridgePort"] as? NSNumber)?.intValue ?? (obj["bridgeTcpPort"] as? NSNumber)?.intValue ?? 19202
            let btName = (obj["btName"] as? String) ?? (obj["btHostName"] as? String) ?? (obj["macName"] as? String)

            var host = ""
            var port = daemonPort
            if !rawHost.isEmpty, let parsed = try? parseHostPort(rawHost) {
                host = parsed.host
                port = rawHost.contains(":") ? parsed.port : daemonPort
            } else if let bridgeIp, !bridgeIp.isEmpty {
                host = bridgeIp
            }

            let effectiveBridgeIp = (bridgeIp?.isEmpty == false ? bridgeIp! : host)
            let daemonHostPort = host.isEmpty ? nil : "\(host):\(port)"
            if !effectiveBridgeIp.isEmpty {
                if let daemonHostPort { savedHost = daemonHostPort }
                consumerClient.bindAndConnectFromQR(
                    bridgeIp: effectiveBridgeIp,
                    bridgePort: bridgePort,
                    btName: btName,
                    daemonHostPort: daemonHostPort
                )
            }

            if !host.isEmpty, let pairToken, !pairToken.isEmpty {
                try await claimPairing(host: host, port: port, token: pairToken, code: nil)
                openConsumerExperienceAfterQR(hadConsumerInfo: bridgeIp != nil || btName != nil)
                return
            }
            if !host.isEmpty, let pairCode, !pairCode.isEmpty {
                try await claimPairing(host: host, port: port, token: nil, code: pairCode)
                openConsumerExperienceAfterQR(hadConsumerInfo: bridgeIp != nil || btName != nil)
                return
            }
            if !effectiveBridgeIp.isEmpty {
                openConsumerExperienceAfterQR(hadConsumerInfo: true)
                return
            }
            throw DisbotStoreError.invalidQRUrl
        }

        // Format 2 & 3: `disbot://pair?...`, `http://<host>/connect?...`, and legacy `http://<host>/m?pair=...`
        guard let components = URLComponents(string: trimmed) else {
            throw DisbotStoreError.invalidQRUrl
        }

        let queryItems = components.queryItems ?? []
        let queryValue: ([String]) -> String? = { names in
            queryItems.first(where: { names.contains($0.name) })?.value
        }

        let pairToken = queryValue(["pair", "token"])
        let pairCode = queryValue(["code", "pairCode"])
        let bridgeIpParam = queryValue(["bridgeIp", "lanIp"])
        let bridgePortParam = Int(queryValue(["bridgePort", "tcpPort"]) ?? "") ?? 19202
        let btNameParam = queryValue(["btName", "btHostName", "macName"])

        let isCustomScheme = components.scheme?.lowercased() == "disbot"
        var host = ""
        var port = components.port ?? 4310

        if !isCustomScheme, let compHost = components.host, !compHost.isEmpty {
            host = compHost
        }

        if let hostParam = queryValue(["host"]), !hostParam.isEmpty {
            let parsed = try parseHostPort(hostParam)
            host = parsed.host
            port = parsed.port
        }

        if host.isEmpty, let bridgeIpParam, !bridgeIpParam.isEmpty {
            host = bridgeIpParam
        }

        if host.isEmpty {
            let fallback = try parseHostPort(savedHost)
            host = fallback.host
            port = fallback.port
        }

        let effectiveBridgeIp = (bridgeIpParam?.isEmpty == false ? bridgeIpParam! : host)
        let daemonHostPort = host.isEmpty ? nil : "\(host):\(port)"
        let hasConsumerParams = (bridgeIpParam != nil || btNameParam != nil || isCustomScheme || components.path.lowercased().contains("connect"))

        if hasConsumerParams && !effectiveBridgeIp.isEmpty {
            if let daemonHostPort { savedHost = daemonHostPort }
            consumerClient.bindAndConnectFromQR(
                bridgeIp: effectiveBridgeIp,
                bridgePort: bridgePortParam,
                btName: btNameParam,
                daemonHostPort: daemonHostPort
            )
            // Kick off immediate HTTP status sync for btConnected / streaming state
            if let daemonHostPort {
                Task { @MainActor [weak self] in
                    await self?.consumerClient.refreshStatusViaHTTP(hostPort: daemonHostPort)
                }
            }
        }

        if let pairToken, !pairToken.isEmpty {
            try await claimPairing(host: host, port: port, token: pairToken, code: nil)
            openConsumerExperienceAfterQR(hadConsumerInfo: hasConsumerParams)
            return
        }
        if let pairCode, !pairCode.isEmpty {
            try await claimPairing(host: host, port: port, token: nil, code: pairCode)
            openConsumerExperienceAfterQR(hadConsumerInfo: hasConsumerParams)
            return
        }
        if hasConsumerParams && !effectiveBridgeIp.isEmpty {
            openConsumerExperienceAfterQR(hadConsumerInfo: true)
            return
        }
        throw DisbotStoreError.invalidQRUrl
    }

    private func openConsumerExperienceAfterQR(hadConsumerInfo: Bool) {
        guard hadConsumerInfo else { return }
        if isPaired {
            selectedTab = .consumer
        } else {
            presentConsumerSetupSheet = true
        }
    }

    public func pairWithCode(hostPort: String, code: String) async throws {
        let parsed = try parseHostPort(hostPort.isEmpty ? savedHost : hostPort)
        let cleanCode = code.replacingOccurrences(of: " ", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard cleanCode.count >= 4 else {
            throw DisbotStoreError.serverError("请输入完整的 6 位数字配对码")
        }
        try await claimPairing(host: parsed.host, port: parsed.port, token: nil, code: cleanCode)
    }

    public func connectDirectLocalhostOrSaved() async {
        lastErrorBanner = nil
        connectionState = .connecting

        var candidates: [MacConnectionConfig] = []

        if let saved = currentConfig {
            candidates.append(saved)
        }

        if let parsedSaved = try? parseHostPort(savedHost) {
            let token = (currentConfig?.host == parsedSaved.host && currentConfig?.port == parsedSaved.port)
                ? (currentConfig?.token ?? "")
                : ""
            let cfg = MacConnectionConfig(
                host: parsedSaved.host,
                port: parsedSaved.port,
                token: token,
                hostName: currentConfig?.hostName ?? parsedSaved.host
            )
            if !candidates.contains(where: { $0.host == cfg.host && $0.port == cfg.port && $0.token == cfg.token }) {
                candidates.append(cfg)
            }
        }

        #if targetEnvironment(simulator)
        let simLocal = MacConnectionConfig(host: "127.0.0.1", port: 4310, token: "", hostName: "Local Mac")
        if !candidates.contains(where: { $0.host == simLocal.host && $0.port == simLocal.port }) {
            candidates.append(simLocal)
        }
        #else
        if candidates.isEmpty {
            candidates.append(MacConnectionConfig(host: "127.0.0.1", port: 4310, token: "", hostName: "Disbot Mac"))
        }
        #endif

        var lastFailure = "无法连接到 Mac 端 Disbot（请确认在同一 Wi-Fi 且已启动 Mac 端）"

        for candidate in candidates {
            do {
                let start = CFAbsoluteTimeGetCurrent()
                let session: DaemonMobileSessionResponse = try await requestJSON(
                    config: candidate,
                    path: "/api/mobile/session",
                    method: "GET"
                )
                let latencyMs = max(1, Int(((CFAbsoluteTimeGetCurrent() - start) * 1000.0).rounded()))

                if session.authenticated {
                    let resolvedHostName = session.host?.name?.trimmingCharacters(in: .whitespacesAndNewlines)
                    let finalConfig = MacConnectionConfig(
                        host: candidate.host,
                        port: candidate.port,
                        token: candidate.token,
                        hostName: (resolvedHostName?.isEmpty == false ? resolvedHostName! : candidate.host)
                    )
                    applyConnectedConfig(finalConfig, latencyMs: latencyMs)
                    await refreshAll()
                    startWebSocket()
                    return
                } else {
                    lastFailure = "该 Mac 需要扫码或输入 6 位配对码完成授权"
                }
            } catch {
                lastFailure = error.localizedDescription
            }
        }

        isPaired = false
        connectionState = .error(lastFailure)
        lastErrorBanner = lastFailure
    }

    public func disconnectAndUnpair() {
        stopMacStream()
        stopWebSocket()
        pipController.stopPiP()

        currentConfig = nil
        UserDefaults.standard.removeObject(forKey: Keys.savedConfig)

        isPaired = false
        connectionState = .unpaired
        threads = []
        activeThreadId = nil
        messagesByThread = [:]
        approvals = []
        remoteWindows = []
        selectedWindowId = nil
        latestMacFrame = nil
        macStreamFps = 0
        rawThreadsById = [:]
        rawApprovalsById = [:]
        rawEventsByThread = [:]
        lastErrorBanner = nil
    }

    // MARK: - Workspace Sync & Agent Operations

    public func refreshAll() async {
        guard let config = currentConfig else { return }

        do {
            let start = CFAbsoluteTimeGetCurrent()
            let boot: DaemonBootstrapResponse = try await requestJSON(
                config: config,
                path: "/api/bootstrap",
                method: "GET"
            )
            let latencyMs = max(1, Int(((CFAbsoluteTimeGetCurrent() - start) * 1000.0).rounded()))

            if let cwd = boot.defaultCwd, !cwd.isEmpty {
                defaultCwd = cwd
            }
            applyWorkspaceSnapshot(
                rawThreads: boot.threads ?? [],
                rawApprovals: boot.pendingApprovals ?? []
            )
            connectionState = .connected(hostName: config.hostName, latencyMs: latencyMs)
            lastErrorBanner = nil

            if let tid = activeThreadId {
                await fetchThreadEvents(threadId: tid)
            }
            await refreshRemoteWindows()
        } catch {
            lastErrorBanner = "同步工作台失败：\(error.localizedDescription)"
        }
    }

    public func refreshRemoteWindows() async {
        guard let config = currentConfig else { return }
        do {
            let resp: DaemonRemoteWindowsResponse = try await requestJSON(
                config: config,
                path: "/api/remote/windows",
                method: "GET"
            )
            let mapped = (resp.windows ?? [])
                .map { $0.toItem() }
                .filter { $0.width >= 60 && $0.height >= 60 }
            self.remoteWindows = mapped
        } catch {
            // Non-fatal: full Mac desktop display stream still works even if window list fails
        }
    }

    public func selectThread(_ threadId: String) {
        activeThreadId = threadId
        Task { @MainActor [weak self] in
            await self?.fetchThreadEvents(threadId: threadId)
        }
    }

    public func createThread(provider: String, cwd: String, prompt: String) async throws -> String {
        guard let config = currentConfig else {
            throw DisbotStoreError.notConnected
        }
        let cleanCwd = cwd.trimmingCharacters(in: .whitespacesAndNewlines)
        let targetRepo = cleanCwd.isEmpty ? (defaultCwd.isEmpty ? "~" : defaultCwd) : cleanCwd
        let cleanPrompt = prompt.trimmingCharacters(in: .whitespacesAndNewlines)

        var body: [String: Any] = [
            "kind": "project",
            "provider": provider.isEmpty ? "claude" : provider,
            "repoRoot": targetRepo,
            "createWorktree": false,
        ]
        if !cleanPrompt.isEmpty {
            body["initialPrompt"] = cleanPrompt
        }

        let resp: DaemonThreadResponse = try await requestJSON(
            config: config,
            path: "/api/threads",
            method: "POST",
            bodyObject: body
        )

        rawThreadsById[resp.thread.id] = resp.thread
        rebuildPublishedLists()
        activeThreadId = resp.thread.id
        await fetchThreadEvents(threadId: resp.thread.id)
        return resp.thread.id
    }

    public func sendMessage(threadId: String, text: String) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let config = currentConfig else { return }

        // Optimistic local echo so UI feels instantaneous before WS turn.started arrives
        var current = messagesByThread[threadId] ?? []
        let optimisticId = "optimistic-\(UUID().uuidString)"
        current.append(
            ChatMessageItem(
                id: optimisticId,
                role: "user",
                text: trimmed,
                timestamp: Date().timeIntervalSince1970,
                isStreaming: false
            )
        )
        messagesByThread[threadId] = current

        do {
            let _: [String: Bool] = try await requestJSON(
                config: config,
                path: "/api/threads/\(encodePathSegment(threadId))/messages",
                method: "POST",
                bodyObject: ["prompt": trimmed]
            )
            lastErrorBanner = nil
        } catch {
            lastErrorBanner = "发送失败：\(error.localizedDescription)"
            if var list = messagesByThread[threadId] {
                list.removeAll { $0.id == optimisticId }
                messagesByThread[threadId] = list
            }
        }
    }

    public func stopThread(threadId: String) async {
        guard let config = currentConfig else { return }
        do {
            let _: [String: Bool] = try await requestJSON(
                config: config,
                path: "/api/threads/\(encodePathSegment(threadId))/interrupt",
                method: "POST"
            )
        } catch {
            lastErrorBanner = "中断任务失败：\(error.localizedDescription)"
        }
    }

    public func resolveApproval(id: String, approved: Bool) async {
        guard let config = currentConfig else { return }
        let removedBackup = rawApprovalsById.removeValue(forKey: id)
        rebuildPublishedLists()

        do {
            let _: [String: Bool] = try await requestJSON(
                config: config,
                path: "/api/approvals/\(encodePathSegment(id))",
                method: "POST",
                bodyObject: ["decision": approved ? "approve" : "deny"]
            )
            lastErrorBanner = nil
        } catch {
            if let removedBackup {
                rawApprovalsById[id] = removedBackup
                rebuildPublishedLists()
            }
            lastErrorBanner = "审批操作失败：\(error.localizedDescription)"
        }
    }

    // MARK: - Mac Live Stream & Remote Input

    public func startMacStream() {
        isMacStreamRequested = true
        pipController.prepareIfNeeded()
        Task { @MainActor [weak self] in
            await self?.refreshRemoteWindows()
        }
        restartMacStream()
    }

    public func stopMacStream() {
        isMacStreamRequested = false
        mjpegReconnectTask?.cancel()
        mjpegReconnectTask = nil
        mjpegClient?.stop()
        mjpegClient = nil
        frameTimestamps.removeAll()
        macStreamFps = 0
    }

    public func sendMacMouse(
        type: String,
        normX: Double,
        normY: Double,
        deltaX: Double = 0,
        deltaY: Double = 0
    ) {
        guard let config = currentConfig else { return }
        let clampedX = min(1.0, max(0.0, normX))
        let clampedY = min(1.0, max(0.0, normY))
        let mappedType = normalizeMacMouseType(type)

        var payload: [String: Any] = [
            "type": mappedType,
            "x": clampedX,
            "y": clampedY,
        ]
        if mappedType == "scroll" {
            payload["deltaX"] = Int(deltaX.rounded())
            payload["deltaY"] = Int(deltaY.rounded())
        }

        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let res = try await self.sendRemoteDesktopInput(config: config, payload: payload)
                if let err = res.error, !res.ok {
                    self.lastErrorBanner = err
                }
            } catch {
                self.lastErrorBanner = "远程鼠标操作失败：\(error.localizedDescription)"
            }
        }
    }

    public func sendMacText(_ text: String) {
        guard !text.isEmpty, let config = currentConfig else { return }
        let payload: [String: Any] = [
            "type": "text",
            "text": text,
            "submit": false,
        ]
        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let res = try await self.sendRemoteDesktopInput(config: config, payload: payload)
                if let err = res.error, !res.ok {
                    self.lastErrorBanner = err
                }
            } catch {
                self.lastErrorBanner = "远程文本输入失败：\(error.localizedDescription)"
            }
        }
    }

    public func sendMacKey(_ key: String, modifiers: [String] = []) {
        guard !key.isEmpty, let config = currentConfig else { return }
        let mapped = mapMacKeyName(key: key, modifiers: modifiers)

        let payload: [String: Any]
        if let mappedKey = mapped.keyName {
            payload = ["type": "key", "name": mappedKey]
        } else if let textFallback = mapped.textFallback {
            payload = ["type": "text", "text": textFallback, "submit": false]
        } else {
            return
        }

        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let res = try await self.sendRemoteDesktopInput(config: config, payload: payload)
                if let err = res.error, !res.ok {
                    self.lastErrorBanner = err
                }
            } catch {
                self.lastErrorBanner = "远程按键失败：\(error.localizedDescription)"
            }
        }
    }

    public func togglePiP() {
        if !isMacStreamRequested {
            startMacStream()
        }
        pipController.togglePiP()
    }

    // MARK: - Private Networking & Stream Helpers

    private func claimPairing(host: String, port: Int, token: String?, code: String?) async throws {
        lastErrorBanner = nil
        connectionState = .connecting

        let tempConfig = MacConnectionConfig(host: host, port: port, token: "", hostName: host)
        var body: [String: Any] = [
            "deviceName": UIDevice.current.name,
        ]
        if let token, !token.isEmpty {
            body["token"] = token
        }
        if let code, !code.isEmpty {
            body["code"] = code
        }

        let start = CFAbsoluteTimeGetCurrent()
        let resp: DaemonPairClaimResponse = try await requestJSON(
            config: tempConfig,
            path: "/api/mobile/pair/claim",
            method: "POST",
            bodyObject: body
        )
        let latencyMs = max(1, Int(((CFAbsoluteTimeGetCurrent() - start) * 1000.0).rounded()))

        guard let deviceToken = resp.deviceToken, !deviceToken.isEmpty else {
            let errMsg = resp.error ?? "配对失败，未返回设备令牌"
            connectionState = .error(errMsg)
            lastErrorBanner = errMsg
            throw DisbotStoreError.serverError(errMsg)
        }

        let hostName = resp.host?.name?.trimmingCharacters(in: .whitespacesAndNewlines)
        let finalConfig = MacConnectionConfig(
            host: host,
            port: port,
            token: deviceToken,
            hostName: (hostName?.isEmpty == false ? hostName! : host)
        )

        applyConnectedConfig(finalConfig, latencyMs: latencyMs)
        await refreshAll()
        startWebSocket()
    }

    private func applyConnectedConfig(_ config: MacConnectionConfig, latencyMs: Int) {
        currentConfig = config
        savedHost = config.hostPort
        isPaired = true
        connectionState = .connected(hostName: config.hostName, latencyMs: latencyMs)
        lastErrorBanner = nil

        if let encoded = try? JSONEncoder().encode(config) {
            UserDefaults.standard.set(encoded, forKey: Keys.savedConfig)
        }
    }

    private func parseHostPort(_ raw: String) throws -> (host: String, port: Int) {
        let cleaned = raw
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "http://", with: "")
            .replacingOccurrences(of: "https://", with: "")
            .split(separator: "/")
            .first
            .map(String.init) ?? ""

        guard !cleaned.isEmpty else {
            throw DisbotStoreError.invalidAddress(raw)
        }

        if let colonIdx = cleaned.lastIndex(of: ":"), !cleaned.contains("]") {
            let hostPart = String(cleaned[..<colonIdx]).trimmingCharacters(in: .whitespaces)
            let portStr = String(cleaned[cleaned.index(after: colonIdx)...])
            if let portNum = Int(portStr), portNum > 0, portNum <= 65535, !hostPart.isEmpty {
                return (hostPart, portNum)
            }
        }
        return (cleaned, 4310)
    }

    private func buildRequest(
        config: MacConnectionConfig,
        path: String,
        method: String,
        bodyObject: Any? = nil
    ) throws -> URLRequest {
        let urlString = config.baseURLString + path
        guard let url = URL(string: urlString) else {
            throw DisbotStoreError.invalidAddress(urlString)
        }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("Disbot-iOS/1.0 (\(UIDevice.current.model))", forHTTPHeaderField: "User-Agent")
        if !config.token.isEmpty {
            req.setValue("Bearer \(config.token)", forHTTPHeaderField: "Authorization")
        }
        if let bodyObject {
            req.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: bodyObject, options: [])
        }
        return req
    }

    private func requestJSON<T: Decodable>(
        config: MacConnectionConfig,
        path: String,
        method: String,
        bodyObject: Any? = nil
    ) async throws -> T {
        let req = try buildRequest(config: config, path: path, method: method, bodyObject: bodyObject)
        let (data, response) = try await urlSession.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw DisbotStoreError.serverError("网络响应无效")
        }
        if !(200...299).contains(http.statusCode) {
            if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let msg = obj["error"] as? String, !msg.isEmpty {
                throw DisbotStoreError.serverError(msg)
            }
            throw DisbotStoreError.serverError("HTTP \(http.statusCode)")
        }
        return try JSONDecoder().decode(T.self, from: data)
    }

    private struct RemoteInputReply: Decodable {
        let ok: Bool
        let error: String?
    }

    private func sendRemoteDesktopInput(
        config: MacConnectionConfig,
        payload: [String: Any]
    ) async throws -> RemoteInputReply {
        let req = try buildRequest(
            config: config,
            path: "/api/remote/display/input",
            method: "POST",
            bodyObject: payload
        )
        let (data, response) = try await urlSession.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            return RemoteInputReply(ok: false, error: "无响应")
        }
        if let decoded = try? JSONDecoder().decode(RemoteInputReply.self, from: data) {
            return decoded
        }
        return RemoteInputReply(ok: (200...299).contains(http.statusCode), error: nil)
    }

    private func fetchThreadEvents(threadId: String) async {
        guard let config = currentConfig else { return }
        do {
            let resp: DaemonThreadEventsResponse = try await requestJSON(
                config: config,
                path: "/api/threads/\(encodePathSegment(threadId))/events",
                method: "GET"
            )
            rawEventsByThread[threadId] = resp.events ?? []
            rebuildMessages(for: threadId)
        } catch {
            // Keep existing messages if fetch transiently fails
        }
    }

    // MARK: - WebSocket Real-Time Sync

    private func startWebSocket() {
        stopWebSocket()
        guard let config = currentConfig else { return }
        isWsDesired = true
        openWebSocketConnection(config: config)
    }

    private func stopWebSocket() {
        isWsDesired = false
        wsReconnectTask?.cancel()
        wsReconnectTask = nil
        wsReceiveTask?.cancel()
        wsReceiveTask = nil
        wsTask?.cancel(with: .normalClosure, reason: nil)
        wsTask = nil
    }

    private func openWebSocketConnection(config: MacConnectionConfig) {
        guard isWsDesired else { return }
        var wsString = config.wsURLString
        if !config.token.isEmpty,
           let encoded = config.token.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) {
            wsString += "?deviceToken=\(encoded)"
        }
        guard let url = URL(string: wsString) else { return }

        var req = URLRequest(url: url)
        if !config.token.isEmpty {
            req.setValue("Bearer \(config.token)", forHTTPHeaderField: "Authorization")
        }

        let task = urlSession.webSocketTask(with: req)
        self.wsTask = task
        task.resume()

        wsReceiveTask?.cancel()
        wsReceiveTask = Task { @MainActor [weak self] in
            guard let self else { return }
            while !Task.isCancelled && self.isWsDesired {
                do {
                    let message = try await task.receive()
                    switch message {
                    case .string(let text):
                        if let data = text.data(using: .utf8) {
                            self.handleWsPayload(data)
                        }
                    case .data(let data):
                        self.handleWsPayload(data)
                    @unknown default:
                        break
                    }
                } catch {
                    if !Task.isCancelled && self.isWsDesired {
                        self.scheduleWsReconnect()
                    }
                    return
                }
            }
        }
    }

    private func scheduleWsReconnect() {
        wsReconnectTask?.cancel()
        wsReconnectTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 1_800_000_000)
            guard !Task.isCancelled, let self, self.isWsDesired, let config = self.currentConfig else {
                return
            }
            self.openWebSocketConnection(config: config)
        }
    }

    private func handleWsPayload(_ data: Data) {
        guard let env = try? JSONDecoder().decode(DaemonWsEnvelope.self, from: data) else {
            return
        }

        switch env.type {
        case "hello":
            applyWorkspaceSnapshot(
                rawThreads: env.threads ?? [],
                rawApprovals: env.pendingApprovals ?? []
            )

        case "thread.updated":
            if let thread = env.thread, thread.kind != "personal" {
                rawThreadsById[thread.id] = thread
                rebuildPublishedLists()
                if rawEventsByThread[thread.id] != nil {
                    rebuildMessages(for: thread.id)
                }
            }

        case "thread.deleted":
            if let tid = env.threadId {
                rawThreadsById.removeValue(forKey: tid)
                rawEventsByThread.removeValue(forKey: tid)
                messagesByThread.removeValue(forKey: tid)
                if activeThreadId == tid {
                    activeThreadId = nil
                }
                rebuildPublishedLists()
            }

        case "thread.event":
            if let ev = env.event {
                upsertRawEvent(ev)
                rebuildMessages(for: ev.threadId)
            }

        case "approval.created":
            if let ap = env.approval, (ap.status ?? "pending") == "pending" {
                rawApprovalsById[ap.id] = ap
                rebuildPublishedLists()
            }

        case "approval.updated":
            if let ap = env.approval {
                if (ap.status ?? "") == "pending" {
                    rawApprovalsById[ap.id] = ap
                } else {
                    rawApprovalsById.removeValue(forKey: ap.id)
                }
                rebuildPublishedLists()
            }

        default:
            break
        }
    }

    // MARK: - State Projection Helpers

    private func applyWorkspaceSnapshot(
        rawThreads: [DaemonRawThread],
        rawApprovals: [DaemonRawApproval]
    ) {
        var threadMap: [String: DaemonRawThread] = [:]
        for t in rawThreads where t.kind != "personal" {
            threadMap[t.id] = t
        }
        self.rawThreadsById = threadMap

        var approvalMap: [String: DaemonRawApproval] = [:]
        for ap in rawApprovals where (ap.status ?? "pending") == "pending" {
            approvalMap[ap.id] = ap
        }
        self.rawApprovalsById = approvalMap

        rebuildPublishedLists()
    }

    private func rebuildPublishedLists() {
        var unreadCountByThread: [String: Int] = [:]
        for ap in rawApprovalsById.values {
            unreadCountByThread[ap.threadId, default: 0] += 1
        }

        let summaries = rawThreadsById.values
            .map { $0.toSummary(unreadApprovals: unreadCountByThread[$0.id] ?? 0) }
            .sorted { lhs, rhs in
                let lRun = lhs.status == "running" ? 1 : 0
                let rRun = rhs.status == "running" ? 1 : 0
                if lRun != rRun { return lRun > rRun }
                return lhs.updatedAt > rhs.updatedAt
            }

        self.threads = summaries

        let lookup = Dictionary(uniqueKeysWithValues: summaries.map { ($0.id, $0) })
        self.approvals = rawApprovalsById.values
            .map { $0.toItem(threadLookup: lookup) }
            .sorted { $0.createdAt > $1.createdAt }
    }

    private func upsertRawEvent(_ ev: DaemonStoredEvent) {
        var list = rawEventsByThread[ev.threadId] ?? []
        if let last = list.last, last.seq == ev.seq {
            if (last.event.type == "message.delta" && ev.event.type == "message.delta" && (ev.event.text?.count ?? 0) < (last.event.text?.count ?? 0)) ||
               (last.event.type == "thinking.delta" && ev.event.type == "thinking.delta" && (ev.event.text?.count ?? 0) < (last.event.text?.count ?? 0)) {
                return
            }
            list[list.count - 1] = ev
        } else if let idx = list.firstIndex(where: { $0.seq == ev.seq }) {
            let existing = list[idx]
            if (existing.event.type == "message.delta" && ev.event.type == "message.delta" && (ev.event.text?.count ?? 0) <= (existing.event.text?.count ?? 0)) ||
               (existing.event.type == "thinking.delta" && ev.event.type == "thinking.delta" && (ev.event.text?.count ?? 0) <= (existing.event.text?.count ?? 0)) {
                return
            }
            list[idx] = ev
        } else {
            list.append(ev)
        }
        rawEventsByThread[ev.threadId] = list
    }

    private func rebuildMessages(for threadId: String) {
        let events = (rawEventsByThread[threadId] ?? []).sorted { $0.seq < $1.seq }
        let threadIsRunning = rawThreadsById[threadId]?.status == "running"

        var items: [ChatMessageItem] = []
        var assistantIndexByKey: [String: Int] = [:]
        var thinkingIndexByKey: [String: Int] = [:]
        var toolIndexByKey: [String: Int] = [:]
        var completedTurns: Set<String> = []

        for row in events {
            if row.event.type == "turn.completed" || row.event.type == "turn.failed" {
                if let turnId = row.event.turnId {
                    completedTurns.insert(turnId)
                }
            }
        }

        for row in events {
            let ev = row.event
            let ts = TimestampNormalizer.toSeconds(row.ts)

            switch ev.type {
            case "turn.started":
                let prompt = (ev.prompt ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                if !prompt.isEmpty {
                    items.append(ChatMessageItem(
                        id: "u-\(row.seq)",
                        role: "user",
                        text: prompt,
                        timestamp: ts,
                        isStreaming: false
                    ))
                }

            case "user.message":
                let txt = (ev.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                if !txt.isEmpty {
                    items.append(ChatMessageItem(
                        id: "u-\(row.seq)",
                        role: "user",
                        text: txt,
                        timestamp: ts,
                        isStreaming: false
                    ))
                }

            case "message.delta", "message.final":
                let textChunk = ev.text ?? ""
                let turnId = ev.turnId ?? "turn"
                let itemId = ev.itemId ?? "msg-\(row.seq)"
                let key = "\(turnId):\(itemId)"
                let activeStream = threadIsRunning && !completedTurns.contains(turnId) && ev.type == "message.delta"

                if let idx = assistantIndexByKey[key] {
                    items[idx].text += textChunk
                    items[idx].timestamp = ts
                    items[idx].isStreaming = activeStream
                } else {
                    assistantIndexByKey[key] = items.count
                    items.append(ChatMessageItem(
                        id: "a-\(row.seq)",
                        role: "assistant",
                        text: textChunk,
                        timestamp: ts,
                        isStreaming: activeStream
                    ))
                }

            case "thinking.delta":
                let textChunk = ev.text ?? ""
                let key = "\(ev.turnId ?? "turn"):\(ev.itemId ?? "th-\(row.seq)")"
                if let idx = thinkingIndexByKey[key] {
                    items[idx].text += textChunk
                    items[idx].timestamp = ts
                } else {
                    thinkingIndexByKey[key] = items.count
                    items.append(ChatMessageItem(
                        id: "th-\(row.seq)",
                        role: "thinking",
                        text: textChunk,
                        timestamp: ts,
                        isStreaming: false
                    ))
                }

            case "tool.started":
                let key = "\(ev.turnId ?? "turn"):\(ev.toolId ?? "tool-\(row.seq)")"
                let summary = ev.inputSummary ?? ev.summary ?? ""
                toolIndexByKey[key] = items.count
                items.append(ChatMessageItem(
                    id: "tool-\(row.seq)",
                    role: "tool",
                    text: summary,
                    toolName: ev.name ?? "Tool",
                    toolStatus: "running",
                    timestamp: ts,
                    isStreaming: true
                ))

            case "tool.updated":
                let key = "\(ev.turnId ?? "turn"):\(ev.toolId ?? "")"
                if let idx = toolIndexByKey[key], let delta = ev.outputDelta, !delta.isEmpty {
                    let combined = items[idx].text.isEmpty ? delta : (items[idx].text + "\n" + delta)
                    items[idx].text = String(combined.suffix(1200))
                    items[idx].timestamp = ts
                }

            case "tool.completed", "tool.finished":
                let key = "\(ev.turnId ?? "turn"):\(ev.toolId ?? "")"
                let ok = ev.ok ?? true
                if let idx = toolIndexByKey[key] {
                    items[idx].toolStatus = ok ? "done" : "error"
                    items[idx].isStreaming = false
                    if let out = ev.outputSummary ?? ev.summary, !out.isEmpty {
                        items[idx].text = out
                    }
                    items[idx].timestamp = ts
                } else {
                    items.append(ChatMessageItem(
                        id: "tool-\(row.seq)",
                        role: "tool",
                        text: ev.outputSummary ?? ev.summary ?? "",
                        toolName: ev.name ?? "Tool",
                        toolStatus: ok ? "done" : "error",
                        timestamp: ts,
                        isStreaming: false
                    ))
                }

            case "turn.failed", "run.failed":
                let errText = ev.error ?? "执行失败"
                items.append(ChatMessageItem(
                    id: "err-\(row.seq)",
                    role: "error",
                    text: errText,
                    timestamp: ts,
                    isStreaming: false
                ))

            case "system.log":
                if (ev.level ?? "info") == "error", let msg = ev.message, !msg.isEmpty {
                    items.append(ChatMessageItem(
                        id: "log-\(row.seq)",
                        role: "system",
                        text: msg,
                        timestamp: ts,
                        isStreaming: false
                    ))
                }

            default:
                break
            }
        }

        // Only keep streaming flag on the very last assistant message if thread is actively running
        if !threadIsRunning {
            for i in items.indices {
                items[i].isStreaming = false
            }
        }

        messagesByThread[threadId] = items
    }

    // MARK: - MJPEG Mac Stream Management

    private func restartMacStream() {
        mjpegReconnectTask?.cancel()
        mjpegReconnectTask = nil
        mjpegClient?.stop()
        mjpegClient = nil

        guard isMacStreamRequested, let config = currentConfig else { return }

        let tokenParam: String
        if !config.token.isEmpty,
           let encoded = config.token.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) {
            tokenParam = "&deviceToken=\(encoded)"
        } else {
            tokenParam = ""
        }

        let path: String
        if let wid = selectedWindowId {
            path = "/api/surfaces/cua-desktop/stream?windowId=\(wid)&scale=1&slot=ios-window\(tokenParam)"
        } else {
            path = "/api/remote/display/stream?scale=1&slot=ios-display\(tokenParam)"
        }

        guard let url = URL(string: config.baseURLString + path) else { return }
        var req = URLRequest(url: url)
        req.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        if !config.token.isEmpty {
            req.setValue("Bearer \(config.token)", forHTTPHeaderField: "Authorization")
        }

        let client = MacMjpegStreamClient(
            onFrame: { [weak self] image in
                Task { @MainActor [weak self] in
                    self?.handleIncomingMacFrame(image)
                }
            },
            onEnded: { [weak self] _ in
                Task { @MainActor [weak self] in
                    self?.scheduleMacStreamReconnect()
                }
            }
        )
        self.mjpegClient = client
        client.start(request: req)
    }

    private func scheduleMacStreamReconnect() {
        guard isMacStreamRequested else { return }
        mjpegReconnectTask?.cancel()
        mjpegReconnectTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 1_200_000_000)
            guard !Task.isCancelled, let self, self.isMacStreamRequested else { return }
            self.restartMacStream()
        }
    }

    private func handleIncomingMacFrame(_ image: UIImage) {
        self.latestMacFrame = image
        if let cg = image.cgImage, cg.width > 0, cg.height > 0 {
            self.macScreenSize = CGSize(width: cg.width, height: cg.height)
        } else if image.size.width > 0, image.size.height > 0 {
            self.macScreenSize = image.size
        }

        let now = CFAbsoluteTimeGetCurrent()
        frameTimestamps.append(now)
        let cutoff = now - 2.0
        while let first = frameTimestamps.first, first < cutoff {
            frameTimestamps.removeFirst()
        }
        if frameTimestamps.count >= 2, let first = frameTimestamps.first, now > first {
            let span = max(0.25, now - first)
            let fps = Double(frameTimestamps.count - 1) / span
            self.macStreamFps = (fps * 10).rounded() / 10
        } else {
            self.macStreamFps = Double(frameTimestamps.count)
        }

        pipController.enqueueFrame(image)
    }

    // MARK: - Input Normalization Helpers

    private func normalizeMacMouseType(_ raw: String) -> String {
        switch raw.lowercased() {
        case "click", "left", "left_click", "leftclick", "tap":
            return "click"
        case "double_click", "doubleclick", "double_tap", "doubletap":
            return "double_click"
        case "right_click", "rightclick", "right", "secondary", "long_press", "longpress":
            return "right_click"
        case "scroll", "wheel", "pan":
            return "scroll"
        default:
            return raw.lowercased()
        }
    }

    private func mapMacKeyName(key: String, modifiers: [String]) -> (keyName: String?, textFallback: String?) {
        let lowerKey = key.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let lowerMods = Set(modifiers.map { $0.lowercased() })
        let hasCommand = lowerMods.contains("command") || lowerMods.contains("cmd") || lowerMods.contains("meta") || lowerMods.contains("⌘")

        if hasCommand {
            switch lowerKey {
            case "c": return ("copy", nil)
            case "v": return ("paste", nil)
            case "space", " ": return ("spotlight", nil)
            default: break
            }
        }

        switch lowerKey {
        case "return", "enter", "↵": return ("return", nil)
        case "escape", "esc": return ("escape", nil)
        case "backspace", "delete", "⌫": return ("backspace", nil)
        case "tab", "⇥": return ("tab", nil)
        case "space", " ": return ("space", nil)
        case "up", "arrowup", "↑": return ("up", nil)
        case "down", "arrowdown", "↓": return ("down", nil)
        case "left", "arrowleft", "←": return ("left", nil)
        case "right", "arrowright", "→": return ("right", nil)
        case "spotlight", "⌘space": return ("spotlight", nil)
        case "copy", "⌘c": return ("copy", nil)
        case "paste", "⌘v": return ("paste", nil)
        default:
            if key.count == 1 && lowerMods.isEmpty {
                return (nil, key)
            }
            return (lowerKey, nil)
        }
    }

    private func encodePathSegment(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? value
    }
}

// MARK: - Real-Time Multipart MJPEG Stream Parser

private final class MacMjpegStreamClient: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let onFrame: @Sendable (UIImage) -> Void
    private let onEnded: @Sendable (Error?) -> Void
    private let parseQueue = DispatchQueue(label: "com.disbot.ios.mjpeg.parser", qos: .userInitiated)

    private var session: URLSession?
    private var dataTask: URLSessionDataTask?
    private var buffer = Data()
    private var isStopped = false

    private static let headerEndMarker = Data("\r\n\r\n".utf8)
    private static let jpegSOI = Data([0xFF, 0xD8])
    private static let jpegEOI = Data([0xFF, 0xD9])

    init(
        onFrame: @escaping @Sendable (UIImage) -> Void,
        onEnded: @escaping @Sendable (Error?) -> Void
    ) {
        self.onFrame = onFrame
        self.onEnded = onEnded
        super.init()
    }

    func start(request: URLRequest) {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 30
        cfg.timeoutIntervalForResource = 0
        cfg.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData

        let opQueue = OperationQueue()
        opQueue.maxConcurrentOperationCount = 1
        opQueue.underlyingQueue = parseQueue

        let sess = URLSession(configuration: cfg, delegate: self, delegateQueue: opQueue)
        self.session = sess
        let task = sess.dataTask(with: request)
        self.dataTask = task
        task.resume()
    }

    func stop() {
        parseQueue.async { [weak self] in
            guard let self else { return }
            self.isStopped = true
            self.dataTask?.cancel()
            self.dataTask = nil
            self.session?.invalidateAndCancel()
            self.session = nil
            self.buffer.removeAll(keepingCapacity: false)
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard !isStopped else { return }
        buffer.append(data)
        drainFrames()

        // Cap buffer against runaway corrupted stream data
        if buffer.count > 12 * 1024 * 1024 {
            buffer.removeAll(keepingCapacity: false)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard !isStopped else { return }
        onEnded(error)
    }

    private func drainFrames() {
        var latestJpeg: Data?

        while true {
            // 1. Prefer exact Content-Length framing (emitted by Disbot livecapDaemon)
            if let headerRange = buffer.range(of: Self.headerEndMarker) {
                let headerSlice = buffer[buffer.startIndex..<headerRange.lowerBound]
                if let contentLength = parseContentLength(from: headerSlice), contentLength > 0, contentLength <= 10 * 1024 * 1024 {
                    let bodyStart = headerRange.upperBound
                    let bodyEnd = bodyStart + contentLength
                    if buffer.count < bodyEnd {
                        break // Wait for more bytes of this frame
                    }
                    latestJpeg = Data(buffer[bodyStart..<bodyEnd])
                    buffer.removeSubrange(buffer.startIndex..<bodyEnd)
                    continue
                }
            }

            // 2. Fallback: scan JPEG SOI (0xFF 0xD8) .. EOI (0xFF 0xD9)
            guard let soiRange = buffer.range(of: Self.jpegSOI) else {
                if buffer.count > 4096 {
                    buffer.removeFirst(buffer.count - 128)
                }
                break
            }
            let searchStart = soiRange.upperBound
            guard searchStart < buffer.endIndex,
                  let eoiRange = buffer.range(of: Self.jpegEOI, in: searchStart..<buffer.endIndex) else {
                if soiRange.lowerBound > buffer.startIndex {
                    buffer.removeSubrange(buffer.startIndex..<soiRange.lowerBound)
                }
                break
            }
            latestJpeg = Data(buffer[soiRange.lowerBound..<eoiRange.upperBound])
            buffer.removeSubrange(buffer.startIndex..<eoiRange.upperBound)
        }

        // Only decode the newest complete frame in the burst to keep latency zero!
        if let jpegData = latestJpeg, let image = UIImage(data: jpegData) {
            onFrame(image)
        }
    }

    private func parseContentLength(from headerData: Data) -> Int? {
        guard let headerStr = String(data: headerData, encoding: .utf8) ?? String(data: headerData, encoding: .ascii) else {
            return nil
        }
        for line in headerStr.split(whereSeparator: \.isNewline) {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.lowercased().hasPrefix("content-length:") {
                let valuePart = trimmed.dropFirst("content-length:".count).trimmingCharacters(in: .whitespaces)
                if let length = Int(valuePart) {
                    return length
                }
            }
        }
        return nil
    }
}
