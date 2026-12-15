import ActivityKit
import Foundation

/// Shared Live Activity attributes compiled into `Disbot.app`, `DisbotLiveActivity.appex`,
/// and `DisbotBroadcast.appex` so both the main app and the always-alive ReplayKit broadcast
/// extension can keep the iPhone 17 Pro Dynamic Island & Lock Screen synced in real time.
@available(iOS 17.0, *)
public struct DisbotControlAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable, Sendable {
        /// One of: "agent", "mac_human", "standby", "out_of_range", "suspended"
        public var phase: String
        /// Headline displayed on Lock Screen & Expanded Dynamic Island (e.g. "Agent 占用中")
        public var title: String
        /// Secondary guidance copy
        public var subtitle: String
        /// Live step label pushed by Mac daemon (e.g. "正在打开微信", "正在输入文字")
        public var actionLabel: String?
        /// Whether ReplayKit screen sharing is currently streaming
        public var streaming: Bool
        /// Epoch seconds of last state update
        public var updatedAt: Double

        public init(
            phase: String,
            title: String,
            subtitle: String,
            actionLabel: String? = nil,
            streaming: Bool = false,
            updatedAt: Double = Date().timeIntervalSince1970
        ) {
            self.phase = phase
            self.title = title
            self.subtitle = subtitle
            self.actionLabel = actionLabel
            self.streaming = streaming
            self.updatedAt = updatedAt
        }
    }

    public var macName: String

    public init(macName: String) {
        self.macName = macName
    }
}
