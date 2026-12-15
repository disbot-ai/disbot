import ActivityKit
import Foundation
import UIKit
import UserNotifications

/// Coordinates iPhone-side system visibility across:
/// - Layer 2: Dynamic Island & Lock Screen Live Activity (`ActivityKit`)
/// - Layer 3: Deduplicated Heads-Up System Transition Banners (`UNUserNotificationCenter`)
/// Strictly 100% App Store compliant public APIs.
@MainActor
public final class DisbotLiveStatusCoordinator: NSObject, UNUserNotificationCenterDelegate {
    public static let shared = DisbotLiveStatusCoordinator()

    public static let notificationCategoryId = "DISBOT_CONTROL_STATE"
    public static let releaseActionId = "RELEASE_CONTROL"
    public static let fixedNotificationId = "disbot.live.boundary"

    private var didConfigureNotifications = false
    private var didRequestNotificationPermission = false
    private var lastTransitionPhase: String? = nil
    private var lastActivityState: DisbotControlAttributes.ContentState? = nil
    private var lastActivityMacName: String = ""

    private override init() {
        super.init()
        configureNotificationCenter()
    }

    public func configureNotificationCenter() {
        guard !didConfigureNotifications else { return }
        didConfigureNotifications = true

        let center = UNUserNotificationCenter.current()
        center.delegate = self

        // Non-foreground destructive action allows the user to tap "停止 / 接管" directly
        // from the heads-up banner while staying inside WeChat/Bilibili!
        let releaseAction = UNNotificationAction(
            identifier: Self.releaseActionId,
            title: "停止 / 接管（恢复软键盘）",
            options: [.destructive]
        )
        let category = UNNotificationCategory(
            identifier: Self.notificationCategoryId,
            actions: [releaseAction],
            intentIdentifiers: [],
            options: []
        )
        center.setNotificationCategories([category])
    }

    public func requestNotificationAuthorizationIfNeeded() {
        configureNotificationCenter()
        guard !didRequestNotificationPermission else { return }
        didRequestNotificationPermission = true

        UNUserNotificationCenter.current().getNotificationSettings { settings in
            guard settings.authorizationStatus == .notDetermined else { return }
            UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
        }
    }

    // MARK: - Unified Sync Entry Point

    public func sync(
        state: ConsumerBridgeState,
        isReachable: Bool,
        hasEverPaired: Bool
    ) {
        configureNotificationCenter()

        let effectivePaired = hasEverPaired || state.hasPairedDevice || state.btConnected || state.btState == "standby"
        guard effectivePaired || isReachable else {
            return
        }

        if effectivePaired {
            requestNotificationAuthorizationIfNeeded()
        }

        let phase = Self.resolvePhase(state: state, isReachable: isReachable, hasEverPaired: effectivePaired)
        let macLabel = state.macName.isEmpty ? "Disbot Mac" : state.macName
        let cleanAction = state.activeActionLabel?.trimmingCharacters(in: .whitespacesAndNewlines)
        let actionText = (cleanAction?.isEmpty == false) ? cleanAction : nil

        let previousPhase = lastTransitionPhase
        if previousPhase != phase {
            lastTransitionPhase = phase
            if let previousPhase {
                postTransitionBanner(
                    from: previousPhase,
                    to: phase,
                    actionLabel: actionText,
                    disconnectReason: state.disconnectReason,
                    macName: macLabel,
                    isBroadcastStreaming: state.streaming
                )
            }
        }

        syncLiveActivity(
            phase: phase,
            macName: macLabel,
            actionLabel: actionText,
            disconnectReason: state.disconnectReason,
            streaming: state.streaming,
            hasEverPaired: effectivePaired
        )
    }

    public static func resolvePhase(
        state: ConsumerBridgeState,
        isReachable: Bool,
        hasEverPaired: Bool
    ) -> String {
        if isReachable && state.controlOwner == "agent" {
            return "agent"
        }
        if isReachable && state.macControlActive {
            return "mac_human"
        }
        if isReachable && state.btState == "standby" {
            return "standby"
        }
        if isReachable && state.btConnected {
            return "mac_human"
        }
        if isReachable && state.btState == "suspended" {
            return "suspended"
        }
        if hasEverPaired && (!isReachable || state.btState == "out_of_range" || state.btState == "reconnecting") {
            return "out_of_range"
        }
        return "idle"
    }

    // MARK: - Layer 2: Dynamic Island & Lock Screen Live Activity

    private func syncLiveActivity(
        phase: String,
        macName: String,
        actionLabel: String?,
        disconnectReason: String?,
        streaming: Bool,
        hasEverPaired: Bool
    ) {
        guard #available(iOS 17.0, *) else { return }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }

        if phase == "idle" && !streaming {
            endAllLiveActivities()
            return
        }

        let (title, subtitle) = Self.copyForLiveActivity(
            phase: phase,
            actionLabel: actionLabel,
            disconnectReason: disconnectReason,
            streaming: streaming
        )

        let nextState = DisbotControlAttributes.ContentState(
            phase: phase,
            title: title,
            subtitle: subtitle,
            actionLabel: actionLabel,
            streaming: streaming,
            updatedAt: Date().timeIntervalSince1970
        )

        let isMeaningfulChange =
            lastActivityState?.phase != nextState.phase ||
            lastActivityState?.title != nextState.title ||
            lastActivityState?.subtitle != nextState.subtitle ||
            lastActivityState?.actionLabel != nextState.actionLabel ||
            lastActivityState?.streaming != nextState.streaming

        let existing = Activity<DisbotControlAttributes>.activities
        if let active = existing.first {
            // Keep at most 1 Live Activity active
            if existing.count > 1 {
                for extra in existing.dropFirst() {
                    Task {
                        await extra.end(nil, dismissalPolicy: .immediate)
                    }
                }
            }
            guard isMeaningfulChange else { return }
            lastActivityState = nextState
            lastActivityMacName = macName

            let bgTaskId = UIApplication.shared.beginBackgroundTask(withName: "DisbotLiveActivityUpdate") {}
            Task {
                await active.update(ActivityContent(state: nextState, staleDate: nil))
                if bgTaskId != .invalid {
                    UIApplication.shared.endBackgroundTask(bgTaskId)
                }
            }
            return
        }

        // Only request a brand-new Live Activity while app is in foreground (iOS requires foreground to start)
        guard UIApplication.shared.applicationState == .active else { return }
        guard hasEverPaired || streaming || phase == "agent" || phase == "mac_human" else { return }

        lastActivityState = nextState
        lastActivityMacName = macName
        let attributes = DisbotControlAttributes(macName: macName)
        do {
            _ = try Activity.request(
                attributes: attributes,
                content: ActivityContent(state: nextState, staleDate: nil),
                pushType: nil
            )
        } catch {
            // Ignore Live Activity request errors cleanly (e.g. disabled in Settings or simulator limit)
        }
    }

    public func endAllLiveActivities() {
        guard #available(iOS 17.0, *) else { return }
        lastActivityState = nil
        for activity in Activity<DisbotControlAttributes>.activities {
            Task {
                await activity.end(nil, dismissalPolicy: .immediate)
            }
        }
    }

    public static func copyForLiveActivity(
        phase: String,
        actionLabel: String?,
        disconnectReason: String?,
        streaming: Bool
    ) -> (title: String, subtitle: String) {
        switch phase {
        case "agent":
            let step = actionLabel ?? "正在操作手机"
            return ("Agent 占用中", "\(step) · 软键盘暂隐藏")
        case "mac_human":
            let step = actionLabel ?? "电脑键鼠接管中"
            return ("电脑键鼠接管中", "\(step) · 软键盘暂隐藏")
        case "standby":
            return (
                "手机自由使用中",
                streaming ? "软键盘与触控已恢复 · 画面共享中" : "蓝牙已释放 · 软键盘可用 · AI 按需秒连"
            )
        case "suspended":
            return ("手机休眠待机", disconnectReason ?? "解锁屏幕后自动恢复连接")
        case "out_of_range":
            return ("已超出电脑范围", disconnectReason ?? "走近电脑后将自动恢复")
        default:
            return ("Disbot 跨屏", "等待连接电脑")
        }
    }

    // MARK: - Layer 3: Deduplicated System Heads-Up Transition Banners

    private func postTransitionBanner(
        from oldPhase: String,
        to newPhase: String,
        actionLabel: String?,
        disconnectReason: String?,
        macName: String,
        isBroadcastStreaming: Bool
    ) {
        // When ReplayKit broadcast is actively streaming AND app is backgrounded, SampleHandler
        // owns transition banners so it stays 100% reliable while WeChat/Bilibili is foreground.
        // Still post if app is active or broadcast is not streaming (fixed ID deduplicates cleanly).
        if isBroadcastStreaming && UIApplication.shared.applicationState != .active {
            return
        }

        let content = UNMutableNotificationContent()
        content.sound = .default

        switch newPhase {
        case "agent":
            content.title = "✦ Agent 占用中"
            let step = actionLabel ?? "正在操作手机"
            content.body = "\(step) · 软键盘暂隐藏，长按横幅点「停止 / 接管」或任务结束即自动恢复"
            content.categoryIdentifier = Self.notificationCategoryId
        case "mac_human":
            content.title = "⌨️ 电脑键鼠接管中"
            content.body = "「\(macName)」正在控制手机（软键盘暂隐藏），长按横幅可随时归还手机键盘"
            content.categoryIdentifier = Self.notificationCategoryId
        case "standby":
            // Only notify "已归还手机控制权" when actually transitioning out of an active takeover!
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

        let request = UNNotificationRequest(
            identifier: Self.fixedNotificationId,
            content: content,
            trigger: nil
        )
        UNUserNotificationCenter.current().add(request, withCompletionHandler: nil)
    }

    // MARK: - UNUserNotificationCenterDelegate

    nonisolated public func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .list, .sound])
    }

    nonisolated public func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let actionId = response.actionIdentifier
        Task { @MainActor in
            if actionId == Self.releaseActionId {
                let bgTaskId = UIApplication.shared.beginBackgroundTask(withName: "DisbotReleaseFromNotification") {}
                let target = AWDLConsumerClient.shared.savedDirectHost.isEmpty
                    ? DisbotStore.shared.savedHost
                    : AWDLConsumerClient.shared.savedDirectHost
                _ = await AWDLConsumerClient.shared.releaseControlToPhone(
                    daemonHostPort: target,
                    abortAgent: true
                )
                if bgTaskId != .invalid {
                    UIApplication.shared.endBackgroundTask(bgTaskId)
                }
            }
            completionHandler()
        }
    }
}
