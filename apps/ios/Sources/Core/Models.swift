import Foundation

public enum DisbotTab: String, CaseIterable, Hashable, Sendable {
    case chats
    case inbox
    case remote
    case consumer
}

public struct DiscoveredMacPeer: Identifiable, Equatable, Hashable, Sendable {
    public var id: String
    public var serviceName: String
    public var macName: String
    public var btName: String
    public var btAddr: String
    public var httpPort: Int
    public var hidReady: Bool
    public var btConnected: Bool
    public var lanHost: String?
    public var bridgeTcpPort: Int?

    public init(
        id: String,
        serviceName: String,
        macName: String,
        btName: String,
        btAddr: String = "",
        httpPort: Int = 4310,
        hidReady: Bool = false,
        btConnected: Bool = false,
        lanHost: String? = nil,
        bridgeTcpPort: Int? = nil
    ) {
        self.id = id
        self.serviceName = serviceName
        self.macName = macName
        self.btName = btName
        self.btAddr = btAddr
        self.httpPort = httpPort
        self.hidReady = hidReady
        self.btConnected = btConnected
        self.lanHost = lanHost
        self.bridgeTcpPort = bridgeTcpPort
    }
}

public struct ConsumerBridgeState: Equatable, Sendable {
    public var macName: String
    public var btName: String
    public var discoverable: Bool
    public var blePairingAdvertising: Bool
    public var hidReady: Bool
    public var btConnected: Bool
    public var btState: String
    public var hasPairedDevice: Bool
    public var macControlActive: Bool
    public var streaming: Bool
    public var screenState: String
    public var controlOwner: String
    public var agentOwner: String?
    public var activeActionLabel: String?
    public var assistiveTouchVerified: Bool?
    public var disconnectReason: String?
    public var fps: Double

    public static let empty = ConsumerBridgeState(
        macName: "",
        btName: "",
        discoverable: false,
        blePairingAdvertising: false,
        hidReady: false,
        btConnected: false,
        btState: "",
        hasPairedDevice: false,
        macControlActive: false,
        streaming: false,
        screenState: "",
        controlOwner: "human",
        agentOwner: nil,
        activeActionLabel: nil,
        assistiveTouchVerified: nil,
        disconnectReason: nil,
        fps: 0
    )

    public init(
        macName: String,
        btName: String,
        discoverable: Bool,
        blePairingAdvertising: Bool = false,
        hidReady: Bool,
        btConnected: Bool,
        btState: String = "",
        hasPairedDevice: Bool = false,
        macControlActive: Bool = false,
        streaming: Bool,
        screenState: String = "",
        controlOwner: String,
        agentOwner: String? = nil,
        activeActionLabel: String? = nil,
        assistiveTouchVerified: Bool? = nil,
        disconnectReason: String? = nil,
        fps: Double = 0
    ) {
        self.macName = macName
        self.btName = btName
        self.discoverable = discoverable
        self.blePairingAdvertising = blePairingAdvertising
        self.hidReady = hidReady
        self.btConnected = btConnected
        self.btState = btState
        self.hasPairedDevice = hasPairedDevice
        self.macControlActive = macControlActive
        self.streaming = streaming
        self.screenState = screenState
        self.controlOwner = controlOwner
        self.agentOwner = agentOwner
        self.activeActionLabel = activeActionLabel
        self.assistiveTouchVerified = assistiveTouchVerified
        self.disconnectReason = disconnectReason
        self.fps = fps
    }
}

public struct DisbotPairingCard: Codable, Equatable, Sendable {
    public var version: Int?
    public var serviceType: String?
    public var macName: String?
    public var btName: String?
    public var lanHost: String?
    public var daemonPort: Int?
    public var bridgeTcpPort: Int?
    public var createdAt: Double?

    public init(
        version: Int? = 1,
        serviceType: String? = "_disbot._tcp",
        macName: String? = nil,
        btName: String? = nil,
        lanHost: String? = nil,
        daemonPort: Int? = 4310,
        bridgeTcpPort: Int? = nil,
        createdAt: Double? = nil
    ) {
        self.version = version
        self.serviceType = serviceType
        self.macName = macName
        self.btName = btName
        self.lanHost = lanHost
        self.daemonPort = daemonPort
        self.bridgeTcpPort = bridgeTcpPort
        self.createdAt = createdAt
    }
}

public enum ConnectionState: Equatable, Sendable {
    case unpaired
    case connecting
    case connected(hostName: String, latencyMs: Int)
    case error(String)
}

public struct MacConnectionConfig: Codable, Equatable, Sendable {
    public var host: String
    public var port: Int
    public var token: String
    public var hostName: String

    public init(host: String, port: Int, token: String, hostName: String) {
        self.host = host
        self.port = port
        self.token = token
        self.hostName = hostName
    }

    public var hostPort: String {
        "\(host):\(port)"
    }

    public var baseURLString: String {
        "http://\(host):\(port)"
    }

    public var wsURLString: String {
        "ws://\(host):\(port)/ws"
    }
}

public struct ThreadSummary: Identifiable, Codable, Equatable, Hashable, Sendable {
    public var id: String
    public var title: String
    public var provider: String
    public var model: String?
    public var cwd: String
    public var status: String
    public var updatedAt: Double
    public var unreadApprovals: Int

    public init(
        id: String,
        title: String,
        provider: String,
        model: String? = nil,
        cwd: String,
        status: String,
        updatedAt: Double,
        unreadApprovals: Int = 0
    ) {
        self.id = id
        self.title = title
        self.provider = provider
        self.model = model
        self.cwd = cwd
        self.status = status
        self.updatedAt = updatedAt
        self.unreadApprovals = unreadApprovals
    }
}

public struct ChatMessageItem: Identifiable, Equatable, Hashable, Sendable {
    public var id: String
    public var role: String
    public var text: String
    public var toolName: String?
    public var toolStatus: String?
    public var timestamp: Double
    public var isStreaming: Bool

    public init(
        id: String,
        role: String,
        text: String,
        toolName: String? = nil,
        toolStatus: String? = nil,
        timestamp: Double,
        isStreaming: Bool = false
    ) {
        self.id = id
        self.role = role
        self.text = text
        self.toolName = toolName
        self.toolStatus = toolStatus
        self.timestamp = timestamp
        self.isStreaming = isStreaming
    }
}

public struct ApprovalItem: Identifiable, Equatable, Hashable, Sendable {
    public var id: String
    public var threadId: String
    public var threadTitle: String
    public var provider: String
    public var title: String
    public var commandOrPath: String
    public var detail: String
    public var createdAt: Double

    public init(
        id: String,
        threadId: String,
        threadTitle: String,
        provider: String,
        title: String,
        commandOrPath: String,
        detail: String,
        createdAt: Double
    ) {
        self.id = id
        self.threadId = threadId
        self.threadTitle = threadTitle
        self.provider = provider
        self.title = title
        self.commandOrPath = commandOrPath
        self.detail = detail
        self.createdAt = createdAt
    }
}

public struct RemoteWindowItem: Identifiable, Codable, Equatable, Hashable, Sendable {
    public var id: Int
    public var appName: String
    public var title: String
    public var width: Int
    public var height: Int

    public init(
        id: Int,
        appName: String,
        title: String,
        width: Int,
        height: Int
    ) {
        self.id = id
        self.appName = appName
        self.title = title
        self.width = width
        self.height = height
    }
}

// MARK: - Daemon Wire Models (Internal)

enum TimestampNormalizer {
    /// Converts millisecond Unix timestamps from the Node daemon into seconds for Swift `Date`.
    static func toSeconds(_ raw: Double?) -> Double {
        guard let raw, raw.isFinite, raw > 0 else {
            return Date().timeIntervalSince1970
        }
        return raw > 10_000_000_000 ? raw / 1000.0 : raw
    }
}

struct DaemonHostDevice: Decodable {
    let id: String?
    let name: String?
    let platform: String?
}

struct DaemonMobileSessionResponse: Decodable {
    let authenticated: Bool
    let host: DaemonHostDevice?
}

struct DaemonPairClaimResponse: Decodable {
    let ok: Bool?
    let deviceToken: String?
    let host: DaemonHostDevice?
    let error: String?
}

struct DaemonRawThread: Decodable {
    let id: String
    let kind: String?
    let title: String?
    let provider: String?
    let model: String?
    let repoRoot: String?
    let cwd: String?
    let status: String?
    let updatedAt: Double?
    let createdAt: Double?

    func toSummary(unreadApprovals: Int) -> ThreadSummary {
        ThreadSummary(
            id: id,
            title: (title?.isEmpty == false ? title! : "未命名任务"),
            provider: provider ?? "claude",
            model: model,
            cwd: cwd ?? repoRoot ?? "",
            status: status ?? "idle",
            updatedAt: TimestampNormalizer.toSeconds(updatedAt ?? createdAt),
            unreadApprovals: unreadApprovals
        )
    }
}

struct DaemonRawApproval: Decodable {
    let id: String
    let threadId: String
    let turnId: String?
    let kind: String?
    let title: String?
    let detail: String?
    let status: String?
    let createdAt: Double?

    func toItem(threadLookup: [String: ThreadSummary]) -> ApprovalItem {
        let owner = threadLookup[threadId]
        let rawDetail = (detail ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let rawTitle = (title ?? "权限审批").trimmingCharacters(in: .whitespacesAndNewlines)
        let firstLine = rawDetail
            .split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .first(where: { !$0.isEmpty }) ?? rawTitle

        return ApprovalItem(
            id: id,
            threadId: threadId,
            threadTitle: owner?.title ?? "Agent 会话",
            provider: owner?.provider ?? "claude",
            title: rawTitle,
            commandOrPath: String(firstLine.prefix(240)),
            detail: rawDetail,
            createdAt: TimestampNormalizer.toSeconds(createdAt)
        )
    }
}

struct DaemonBootstrapResponse: Decodable {
    let version: String?
    let defaultCwd: String?
    let threads: [DaemonRawThread]?
    let pendingApprovals: [DaemonRawApproval]?
}

struct DaemonThreadResponse: Decodable {
    let thread: DaemonRawThread
}

struct DaemonRawEventPayload: Decodable {
    let type: String
    let turnId: String?
    let itemId: String?
    let toolId: String?
    let prompt: String?
    let text: String?
    let name: String?
    let inputSummary: String?
    let summary: String?
    let outputDelta: String?
    let outputSummary: String?
    let ok: Bool?
    let error: String?
    let message: String?
    let level: String?
}

struct DaemonStoredEvent: Decodable {
    let seq: Int
    let threadId: String
    let ts: Double?
    let event: DaemonRawEventPayload
}

struct DaemonThreadEventsResponse: Decodable {
    let events: [DaemonStoredEvent]?
}

struct DaemonRemoteWindowBounds: Decodable {
    let x: Double?
    let y: Double?
    let width: Double?
    let height: Double?
}

struct DaemonRawRemoteWindow: Decodable {
    let window_id: Int
    let pid: Int?
    let app_name: String?
    let title: String?
    let bounds: DaemonRemoteWindowBounds?

    func toItem() -> RemoteWindowItem {
        RemoteWindowItem(
            id: window_id,
            appName: app_name ?? "App",
            title: title ?? "",
            width: Int(bounds?.width ?? 0),
            height: Int(bounds?.height ?? 0)
        )
    }
}

struct DaemonRemoteWindowsResponse: Decodable {
    let windows: [DaemonRawRemoteWindow]?
}

struct DaemonWsEnvelope: Decodable {
    let type: String
    let threads: [DaemonRawThread]?
    let pendingApprovals: [DaemonRawApproval]?
    let thread: DaemonRawThread?
    let threadId: String?
    let event: DaemonStoredEvent?
    let approval: DaemonRawApproval?
}
