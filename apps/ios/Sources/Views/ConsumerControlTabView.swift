import ReplayKit
import SwiftUI
import UIKit

/// Zero-Settings-Menu, state-aware Consumer Mode view:
/// - Step 1 (`!btConnected`): In-app native BLE pairing popup (`一键弹窗配对蓝牙`) via `BLEInAppPairer` (no leaving to Settings!).
/// - Step 2 (`btConnected && !assistiveTouchReady`): Auto-skipped when `UIAccessibility.isAssistiveTouchRunning == true`;
///   otherwise pops iOS Spotlight's inline `辅助触控 [开关]` at top of screen via Mac BT keyboard (`自动在屏幕顶部弹出开关`).
/// - Step 3 (`!streaming`): Full-width 1-tap `一键开启屏幕共享` (`RPSystemBroadcastPickerView`, always enabled).
/// - All Ready (`btConnected && assistiveTouchReady && streaming`): Crisp green ready banner + takeover/stop.
/// Strictly uses public iOS APIs (zero private `App-Prefs` URLs, zero Developer Mode).
struct ConsumerControlTabView: View {
    @EnvironmentObject private var store: DisbotStore
    @ObservedObject private var client = AWDLConsumerClient.shared
    @ObservedObject private var blePairer = BLEInAppPairer.shared

    @State private var assistiveTouchRunning = UIAccessibility.isAssistiveTouchRunning
    @State private var userSkippedAssistiveTouch = false
    @State private var poppingAssistiveTouch = false
    @State private var popFeedbackText: String? = nil
    @State private var showManualBtFallback = false
    @State private var showDiagnostics = false
    @State private var directHostInput = ""
    @State private var directConnecting = false
    @State private var releasingControl = false

    private var broadcastExtensionBundleId: String {
        "\(Bundle.main.bundleIdentifier ?? "com.disbot.ios").broadcast"
    }

    /// On iOS 26/27 `UIAccessibility.isAssistiveTouchRunning` returns false negatives even when AssistiveTouch is ON.
    /// Treat AssistiveTouch as ready by default unless Mac's live screen-diff verification empirically confirmed `false`!
    private var assistiveTouchReady: Bool {
        if assistiveTouchRunning || client.hasVerifiedAssistiveTouch || userSkippedAssistiveTouch {
            return true
        }
        return client.bridgeState.assistiveTouchVerified != false
    }

    private var activeMacName: String {
        if !client.bridgeState.macName.isEmpty { return client.bridgeState.macName }
        if let peer = client.discoveredPeers.first(where: { $0.id == client.connectedPeerId }) {
            return peer.macName
        }
        return client.importedCard?.macName ?? "附近的 Mac"
    }

    private var activeBtName: String {
        if !client.bridgeState.btName.isEmpty { return client.bridgeState.btName }
        if let peer = client.discoveredPeers.first(where: { $0.id == client.connectedPeerId }) {
            return peer.btName
        }
        return client.importedCard?.btName ?? activeMacName
    }

    private var effectiveDaemonHostPort: String {
        client.effectiveDaemonHostPort(fallbackStoreHost: store.savedHost)
    }

    private var isReachableOnLan: Bool {
        client.isConnected || client.lastHttpReachable
    }

    private var isAgentControlling: Bool {
        client.bridgeState.controlOwner == "agent" && isReachableOnLan
    }

    private var isMacDirectControlling: Bool {
        client.bridgeState.macControlActive && isReachableOnLan
    }

    private var isStandbyFreePhone: Bool {
        client.bridgeState.btState == "standby" && isReachableOnLan
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                if isAgentControlling {
                    agentControllingCard
                } else if isMacDirectControlling {
                    macControlActiveCard
                } else if isStandbyFreePhone {
                    standbyFreePhoneCard
                } else if client.bridgeState.btConnected && client.bridgeState.streaming && assistiveTouchReady {
                    allReadyCard
                } else if client.bridgeState.btConnected && assistiveTouchReady {
                    returningUserBroadcastCard
                } else if client.bridgeState.btConnected {
                    assistiveTouchAndBroadcastFlow
                } else if client.hasEverPairedBluetooth {
                    returningDisconnectedFlow
                } else {
                    firstTimeBluetoothAndBroadcastFlow
                }

                if let err = client.lastError, !err.isEmpty {
                    HStack(spacing: 8) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .font(.system(size: 12))
                            .foregroundStyle(DisbotTheme.warning)
                        Text(err)
                            .font(.system(size: 12))
                            .foregroundStyle(DisbotTheme.textPrimary)
                        Spacer(minLength: 4)
                    }
                    .padding(12)
                    .matteCard(cornerRadius: 12, background: DisbotTheme.warningSoft, borderColor: DisbotTheme.warning.opacity(0.3))
                }

                diagnosticsDisclosure
            }
            .padding(.horizontal, 16)
            .padding(.top, 16)
            .padding(.bottom, 32)
        }
        .background(DisbotTheme.bg.ignoresSafeArea())
        .onAppear {
            if directHostInput.isEmpty {
                directHostInput = effectiveDaemonHostPort
            }
            refreshAssistiveTouchState(syncToMac: true)
            client.startBrowsing()
        }
        .onReceive(NotificationCenter.default.publisher(for: UIAccessibility.assistiveTouchStatusDidChangeNotification)) { _ in
            refreshAssistiveTouchState(syncToMac: true)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            refreshAssistiveTouchState(syncToMac: true)
        }
        .task {
            while !Task.isCancelled {
                let target = effectiveDaemonHostPort
                if !target.isEmpty {
                    await client.refreshStatusViaHTTP(hostPort: target)
                    await client.reportIOSTelemetry(
                        daemonHostPort: target,
                        assistiveTouchRunning: assistiveTouchRunning ? true : nil
                    )
                }
                try? await Task.sleep(nanoseconds: 2_500_000_000)
            }
        }
    }

    private func refreshAssistiveTouchState(syncToMac: Bool) {
        let live = UIAccessibility.isAssistiveTouchRunning
        if assistiveTouchRunning != live {
            assistiveTouchRunning = live
            if live {
                client.markAssistiveTouchVerified()
                DisbotHaptics.success()
                popFeedbackText = nil
            }
        }
        if syncToMac {
            let target = effectiveDaemonHostPort
            Task {
                await client.reportIOSTelemetry(
                    daemonHostPort: target,
                    assistiveTouchRunning: live ? true : nil
                )
            }
        }
    }

    // MARK: - Session Boundary State A: AI Agent Controlling (`controlOwner == "agent"`)

    private var agentControllingCard: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 12) {
                ZStack {
                    Circle()
                        .fill(DisbotTheme.signal.opacity(0.16))
                        .frame(width: 44, height: 44)
                    Image(systemName: "sparkles")
                        .font(.system(size: 21, weight: .semibold))
                        .foregroundStyle(DisbotTheme.signal)
                }

                VStack(alignment: .leading, spacing: 3) {
                    Text("✦ Agent 占用中")
                        .font(.system(size: 17.5, weight: .bold))
                        .tracking(-0.3)
                        .foregroundStyle(DisbotTheme.textPrimary)
                    Text("正在操作手机，点击「停止 / 接管」可立即恢复手机键盘与触控")
                        .font(.system(size: 12.5))
                        .foregroundStyle(DisbotTheme.textSecondary)
                        .lineSpacing(2)
                }
            }

            HStack(spacing: 8) {
                statusPill(
                    label: (client.bridgeState.activeActionLabel?.isEmpty == false)
                        ? "✦ \(client.bridgeState.activeActionLabel!)"
                        : "✦ Agent 占用中",
                    color: DisbotTheme.signal
                )
                if client.bridgeState.streaming {
                    statusPill(label: "画面实时共享中", color: DisbotTheme.success)
                }
            }

            Button {
                DisbotHaptics.medium()
                releasingControl = true
                let target = effectiveDaemonHostPort
                Task {
                    _ = await client.releaseControlToPhone(daemonHostPort: target, abortAgent: true)
                    releasingControl = false
                }
            } label: {
                HStack(spacing: 8) {
                    if releasingControl {
                        ProgressView()
                            .tint(.white)
                            .scaleEffect(0.85)
                    } else {
                        Image(systemName: "stop.fill")
                            .font(.system(size: 14, weight: .bold))
                    }
                    Text(releasingControl ? "正在停止并收回控制权…" : "停止 / 接管（恢复手机键盘）")
                        .font(.system(size: 15, weight: .bold))
                }
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity)
                .frame(height: 48)
                .background(DisbotTheme.danger, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(releasingControl)

            broadcastCtaButton(
                title: client.bridgeState.streaming ? "管理或停止屏幕共享" : "一键开启屏幕共享",
                subtitle: client.bridgeState.streaming ? nil : "开启画面后 AI 可实时看清屏幕内容",
                prominent: false
            )
        }
        .padding(18)
        .matteCard(cornerRadius: 18, borderColor: DisbotTheme.signal.opacity(0.45))
    }

    // MARK: - Session Boundary State B: Mac Desk Direct Control (`macControlActive == true`)

    private var macControlActiveCard: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 12) {
                ZStack {
                    Circle()
                        .fill(DisbotTheme.signal.opacity(0.16))
                        .frame(width: 44, height: 44)
                    Image(systemName: "keyboard.fill")
                        .font(.system(size: 20, weight: .semibold))
                        .foregroundStyle(DisbotTheme.signal)
                }

                VStack(alignment: .leading, spacing: 3) {
                    Text("⌨️ 电脑正在键鼠直控")
                        .font(.system(size: 17, weight: .bold))
                        .tracking(-0.3)
                        .foregroundStyle(DisbotTheme.textPrimary)
                    Text("「\(activeMacName)」正在接管键鼠（手机软键盘暂隐藏 · 闲置 90 秒自动归还）")
                        .font(.system(size: 12.5))
                        .foregroundStyle(DisbotTheme.textSecondary)
                        .lineSpacing(2)
                }
            }

            HStack(spacing: 8) {
                statusPill(label: "蓝牙键鼠接管中", color: DisbotTheme.signal)
                if client.bridgeState.streaming {
                    statusPill(label: "画面实时共享中", color: DisbotTheme.success)
                }
            }

            Button {
                DisbotHaptics.medium()
                releasingControl = true
                let target = effectiveDaemonHostPort
                Task {
                    _ = await client.releaseControlToPhone(daemonHostPort: target)
                    releasingControl = false
                }
            } label: {
                HStack(spacing: 8) {
                    if releasingControl {
                        ProgressView()
                            .tint(DisbotTheme.primaryFillText)
                            .scaleEffect(0.85)
                    } else {
                        Image(systemName: "iphone.gen3")
                            .font(.system(size: 15, weight: .semibold))
                    }
                    Text(releasingControl ? "正在归还手机…" : "归还手机（恢复手机软键盘）")
                        .font(.system(size: 15, weight: .bold))
                }
                .foregroundStyle(DisbotTheme.primaryFillText)
                .frame(maxWidth: .infinity)
                .frame(height: 48)
                .background(DisbotTheme.primaryFill, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(releasingControl)

            broadcastCtaButton(
                title: client.bridgeState.streaming ? "管理或停止屏幕共享" : "一键开启屏幕共享",
                subtitle: client.bridgeState.streaming ? nil : "开启画面后可在电脑端实时看到手机屏幕",
                prominent: false
            )
        }
        .padding(18)
        .matteCard(cornerRadius: 18, borderColor: DisbotTheme.signal.opacity(0.35))
    }

    // MARK: - Session Boundary State C: Standby Free Phone (`btState == "standby"`)

    private var standbyFreePhoneCard: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 12) {
                ZStack {
                    Circle()
                        .fill(DisbotTheme.success.opacity(0.16))
                        .frame(width: 44, height: 44)
                    Image(systemName: "checkmark.seal.fill")
                        .font(.system(size: 22, weight: .semibold))
                        .foregroundStyle(DisbotTheme.success)
                }

                VStack(alignment: .leading, spacing: 3) {
                    Text("📱 手机自由使用中")
                        .font(.system(size: 17, weight: .bold))
                        .tracking(-0.3)
                        .foregroundStyle(DisbotTheme.textPrimary)
                    Text("蓝牙键鼠已自动释放，不挡手机软键盘与滑动 · AI 任务时 1 秒自动接管")
                        .font(.system(size: 12.5))
                        .foregroundStyle(DisbotTheme.textSecondary)
                        .lineSpacing(2.5)
                }
            }

            HStack(spacing: 8) {
                statusPill(label: "✓ 已配对「\(activeMacName)」", color: DisbotTheme.success)
                statusPill(
                    label: client.bridgeState.streaming ? "画面实时共享中" : "AI 按需秒连",
                    color: DisbotTheme.signal
                )
            }

            if !client.bridgeState.streaming {
                broadcastCtaButton(
                    title: "一键开启屏幕共享",
                    subtitle: "开启画面后可让 AI 看见屏幕并按需 1 秒接管",
                    prominent: true
                )
            } else {
                broadcastCtaButton(
                    title: "管理或停止屏幕共享",
                    subtitle: nil,
                    prominent: false
                )
            }

            Button {
                DisbotHaptics.medium()
                blePairer.startInAppPairing(
                    preferredMacName: activeBtName,
                    daemonHostPort: effectiveDaemonHostPort
                )
            } label: {
                HStack(spacing: 8) {
                    if blePairer.isBusy {
                        ProgressView()
                            .tint(DisbotTheme.textPrimary)
                            .scaleEffect(0.8)
                    } else {
                        Image(systemName: "dot.radiowaves.left.and.right")
                            .font(.system(size: 13.5, weight: .semibold))
                    }
                    Text(blePairer.isBusy ? "正在连接 / 配对蓝牙「\(activeBtName)」…" : "测试 / 重新配对蓝牙")
                        .font(.system(size: 13.5, weight: .semibold))
                }
                .foregroundStyle(DisbotTheme.textPrimary)
                .frame(maxWidth: .infinity)
                .frame(height: 42)
                .background(DisbotTheme.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .strokeBorder(DisbotTheme.hairlineStrong, lineWidth: 0.75)
                )
            }
            .buttonStyle(.plain)
            .disabled(blePairer.isBusy)

            if let status = blePairer.statusText, !status.isEmpty {
                Text(status)
                    .font(.system(size: 12))
                    .foregroundStyle(bleStatusColor)
                    .lineSpacing(2)
            }
        }
        .padding(18)
        .matteCard(cornerRadius: 18, borderColor: DisbotTheme.success.opacity(0.35))
    }

    // MARK: - State 1: All Ready (`btConnected && assistiveTouchReady && streaming`)

    private var allReadyCard: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 12) {
                ZStack {
                    Circle()
                        .fill(DisbotTheme.success.opacity(0.16))
                        .frame(width: 44, height: 44)
                    Image(systemName: "checkmark.circle.fill")
                        .font(.system(size: 24, weight: .semibold))
                        .foregroundStyle(DisbotTheme.success)
                }

                VStack(alignment: .leading, spacing: 3) {
                    Text("手机画面与键鼠控制已全部就绪")
                        .font(.system(size: 16, weight: .bold))
                        .tracking(-0.3)
                        .foregroundStyle(DisbotTheme.textPrimary)
                    Text("电脑「\(activeMacName)」正在实时查看画面并可自动操作")
                        .font(.system(size: 12.5))
                        .foregroundStyle(DisbotTheme.textSecondary)
                }
            }

            HStack(spacing: 8) {
                statusPill(label: "蓝牙键鼠已连接", color: DisbotTheme.success)
                statusPill(label: "画面实时共享中", color: DisbotTheme.signal)
            }

            if isReachableOnLan {
                Button {
                    DisbotHaptics.medium()
                    releasingControl = true
                    let target = effectiveDaemonHostPort
                    Task {
                        _ = await client.releaseControlToPhone(daemonHostPort: target)
                        releasingControl = false
                    }
                } label: {
                    HStack(spacing: 8) {
                        if releasingControl {
                            ProgressView()
                                .tint(DisbotTheme.textPrimary)
                                .scaleEffect(0.8)
                        } else {
                            Image(systemName: "iphone.gen3")
                                .font(.system(size: 14, weight: .semibold))
                        }
                        Text(releasingControl ? "正在归还手机…" : "归还手机（恢复手机软键盘）")
                            .font(.system(size: 14.5, weight: .semibold))
                    }
                    .foregroundStyle(DisbotTheme.textPrimary)
                    .frame(maxWidth: .infinity)
                    .frame(height: 46)
                    .background(
                        DisbotTheme.surfaceElevated,
                        in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .strokeBorder(DisbotTheme.hairline, lineWidth: 0.75)
                    )
                }
                .buttonStyle(.plain)
                .disabled(releasingControl)
            }

            broadcastCtaButton(
                title: "管理或停止屏幕共享",
                subtitle: nil,
                prominent: false
            )
        }
        .padding(18)
        .matteCard(cornerRadius: 18, borderColor: DisbotTheme.success.opacity(0.35))
    }

    // MARK: - State 2: Returning User (`btConnected && assistiveTouchReady && !streaming`)

    private var returningUserBroadcastCard: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 8) {
                statusPill(label: "✓ 蓝牙键鼠已自动连接（\(activeBtName)）", color: DisbotTheme.success)
                Spacer(minLength: 4)
                if client.isConnected {
                    statusPill(label: "局域网已就绪", color: DisbotTheme.signal)
                }
            }

            VStack(alignment: .leading, spacing: 5) {
                Text("就差一步，开启手机画面")
                    .font(.system(size: 19, weight: .bold))
                    .tracking(-0.4)
                    .foregroundStyle(DisbotTheme.textPrimary)
                Text("蓝牙操控与辅助触控已就绪，无需任何配置。点击下方按钮并在系统面板点一下「开始直播」即可。")
                    .font(.system(size: 13))
                    .foregroundStyle(DisbotTheme.textSecondary)
                    .lineSpacing(2)
            }

            broadcastCtaButton(
                title: "一键开启屏幕共享",
                subtitle: "在弹出的系统面板点一下「开始直播」即可",
                prominent: true
            )
        }
        .padding(18)
        .matteCard(cornerRadius: 18, borderColor: DisbotTheme.signalRing)
    }

    // MARK: - State 3: BT Connected, AssistiveTouch OFF (`btConnected && !assistiveTouchReady`)

    private var assistiveTouchAndBroadcastFlow: some View {
        VStack(spacing: 14) {
            // Step 2: 1-tap Spotlight AssistiveTouch Switch Popper
            VStack(alignment: .leading, spacing: 14) {
                HStack(spacing: 8) {
                    statusPill(label: "✓ 蓝牙已连上（\(activeBtName)）", color: DisbotTheme.success)
                    Spacer(minLength: 4)
                    statusPill(label: "仅首次需点 1 下", color: DisbotTheme.warning)
                }

                VStack(alignment: .leading, spacing: 4) {
                    Text("开启辅助触控（仅首次需点 1 下）")
                        .font(.system(size: 17, weight: .bold))
                        .tracking(-0.3)
                        .foregroundStyle(DisbotTheme.textPrimary)
                    Text("无需翻 4 层系统设置：点下方按钮后，电脑会自动在手机顶部弹出「辅助触控」开关，点一下打开即可自动完成。")
                        .font(.system(size: 12.5))
                        .foregroundStyle(DisbotTheme.textSecondary)
                        .lineSpacing(2.5)
                }

                Button {
                    DisbotHaptics.medium()
                    poppingAssistiveTouch = true
                    popFeedbackText = nil
                    let hostPort = effectiveDaemonHostPort
                    Task {
                        let ok = await client.sendPopAssistiveTouch(daemonHostPort: hostPort)
                        poppingAssistiveTouch = false
                        popFeedbackText = ok
                            ? "已在手机顶部弹出「辅助触控」开关，请点一下开关打开"
                            : "未能触发顶部搜索，也可直接对 Siri 说「打开辅助触控」"
                    }
                } label: {
                    HStack(spacing: 8) {
                        if poppingAssistiveTouch {
                            ProgressView()
                                .tint(DisbotTheme.primaryFillText)
                                .scaleEffect(0.85)
                        } else {
                            Image(systemName: "hand.tap.fill")
                                .font(.system(size: 15, weight: .semibold))
                        }
                        Text(poppingAssistiveTouch ? "正在弹出开关…" : "自动在屏幕顶部弹出开关")
                            .font(.system(size: 15, weight: .bold))
                    }
                    .foregroundStyle(DisbotTheme.primaryFillText)
                    .frame(maxWidth: .infinity)
                    .frame(height: 48)
                    .background(DisbotTheme.primaryFill, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(poppingAssistiveTouch)

                if let popFeedbackText {
                    Text(popFeedbackText)
                        .font(.system(size: 12))
                        .foregroundStyle(DisbotTheme.signal)
                }

                HStack {
                    Spacer()
                    Button {
                        DisbotHaptics.light()
                        userSkippedAssistiveTouch = true
                    } label: {
                        Text("我已开启，跳过")
                            .font(.system(size: 12.5, weight: .medium))
                            .foregroundStyle(DisbotTheme.textSecondary)
                            .padding(.vertical, 4)
                            .padding(.horizontal, 8)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(16)
            .matteCard(cornerRadius: 18, borderColor: DisbotTheme.warning.opacity(0.35))

            // Step 3: 1-tap Broadcast CTA (always enabled, decoupled!)
            if !client.bridgeState.streaming {
                VStack(alignment: .leading, spacing: 10) {
                    Text("开启手机画面共享")
                        .font(.system(size: 14.5, weight: .semibold))
                        .foregroundStyle(DisbotTheme.textPrimary)

                    broadcastCtaButton(
                        title: "一键开启屏幕共享",
                        subtitle: "在弹出的系统面板点一下「开始直播」即可",
                        prominent: false
                    )
                }
                .padding(16)
                .matteCard(cornerRadius: 16)
            } else {
                HStack(spacing: 8) {
                    statusPill(label: "✓ 画面实时共享中", color: DisbotTheme.signal)
                    Spacer()
                }
                .padding(.horizontal, 4)
            }
        }
    }

    // MARK: - State 3.5: Returning User Disconnected / Out of Range (`!btConnected && hasEverPairedBluetooth`)

    private var returningDisconnectCopy: String {
        if let reason = client.bridgeState.disconnectReason, !reason.isEmpty, isReachableOnLan {
            return reason
        }
        return client.isConnected
            ? "已连上电脑 Wi‑Fi，蓝牙键鼠暂未连接（可能刚回到范围或蓝牙已关闭）· 靠近电脑稍候即自动重连"
            : "当前未搜到电脑局域网信号 · 请确认与电脑在同一 Wi‑Fi 并走近电脑，将自动重连"
    }

    private var returningDisconnectedFlow: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 10) {
                ZStack {
                    Circle()
                        .fill(DisbotTheme.warning.opacity(0.16))
                        .frame(width: 40, height: 40)
                    Image(systemName: client.isConnected ? "antenna.radiowaves.left.and.right.slash" : "wifi.slash")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(DisbotTheme.warning)
                }

                VStack(alignment: .leading, spacing: 3) {
                    Text("连接已断开（可能超出电脑范围）")
                        .font(.system(size: 16.5, weight: .bold))
                        .tracking(-0.3)
                        .foregroundStyle(DisbotTheme.textPrimary)
                    Text(client.isConnected
                         ? "已连上电脑 Wi‑Fi，蓝牙键鼠暂未连接"
                         : "当前未搜到电脑局域网信号")
                        .font(.system(size: 12.5))
                        .foregroundStyle(DisbotTheme.textSecondary)
                }
            }

            HStack(spacing: 8) {
                statusPill(
                    label: client.isConnected ? "✓ 已连上「\(activeMacName)」Wi‑Fi" : "未连接电脑 Wi‑Fi",
                    color: client.isConnected ? DisbotTheme.success : DisbotTheme.warning
                )
                statusPill(label: "蓝牙键鼠已断开", color: DisbotTheme.warning)
            }

            Text(returningDisconnectCopy)
                .font(.system(size: 13))
                .foregroundStyle(DisbotTheme.textSecondary)
                .lineSpacing(2.5)

            Button {
                DisbotHaptics.medium()
                blePairer.startInAppPairing(
                    preferredMacName: activeBtName,
                    daemonHostPort: effectiveDaemonHostPort
                )
            } label: {
                HStack(spacing: 8) {
                    if blePairer.isBusy {
                        ProgressView()
                            .tint(DisbotTheme.primaryFillText)
                            .scaleEffect(0.85)
                    } else {
                        Image(systemName: "dot.radiowaves.left.and.right")
                            .font(.system(size: 15, weight: .semibold))
                    }
                    Text(blePairer.isBusy ? "正在连接 / 配对蓝牙「\(activeBtName)」…" : "一键配对 / 重连蓝牙「\(activeBtName)」")
                        .font(.system(size: 15, weight: .bold))
                }
                .foregroundStyle(DisbotTheme.primaryFillText)
                .frame(maxWidth: .infinity)
                .frame(height: 48)
                .background(DisbotTheme.primaryFill, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(blePairer.isBusy)

            if let status = blePairer.statusText, !status.isEmpty {
                Text(status)
                    .font(.system(size: 12))
                    .foregroundStyle(bleStatusColor)
                    .lineSpacing(2)
            } else if client.bridgeState.blePairingAdvertising {
                Text("✓ 电脑正在广播「\(activeBtName)」，点上方按钮或在系统蓝牙中点选「\(activeBtName)」即可连上")
                    .font(.system(size: 12))
                    .foregroundStyle(DisbotTheme.success)
                    .lineSpacing(2)
            }

            if !client.isConnected {
                Button {
                    DisbotHaptics.light()
                    client.restartBrowsing()
                } label: {
                    HStack(spacing: 7) {
                        Image(systemName: "arrow.clockwise")
                            .font(.system(size: 13.5, weight: .semibold))
                        Text("重新搜索局域网电脑")
                            .font(.system(size: 13.5, weight: .semibold))
                    }
                    .foregroundStyle(DisbotTheme.textPrimary)
                    .frame(maxWidth: .infinity)
                    .frame(height: 42)
                    .background(DisbotTheme.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .strokeBorder(DisbotTheme.hairlineStrong, lineWidth: 0.75)
                    )
                }
                .buttonStyle(.plain)
            }

            // Keep Wi-Fi ReplayKit broadcast CTA decoupled and usable even while BT is reconnecting
            if !client.bridgeState.streaming {
                broadcastCtaButton(
                    title: "一键开启屏幕共享",
                    subtitle: "画面走 Wi‑Fi 独立传输，蓝牙靠近后自动恢复控制",
                    prominent: false
                )
            } else {
                broadcastCtaButton(
                    title: "管理或停止屏幕共享",
                    subtitle: nil,
                    prominent: false
                )
            }
        }
        .padding(18)
        .matteCard(cornerRadius: 18, borderColor: DisbotTheme.warning.opacity(0.35))
    }

    // MARK: - State 4: First-Time Brand-New Phone (`!btConnected && !hasEverPairedBluetooth`)

    private var firstTimeBluetoothAndBroadcastFlow: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 8) {
                    Text("首次跨屏连接")
                        .font(.system(size: 18, weight: .bold))
                        .tracking(-0.3)
                        .foregroundStyle(DisbotTheme.textPrimary)
                    Spacer()
                    statusPill(
                        label: client.isConnected ? "已连上「\(activeMacName)」" : "正在连接局域网…",
                        color: client.isConnected ? DisbotTheme.success : DisbotTheme.warning
                    )
                }
                Text("无需翻系统设置：弹窗点一下「配对」，再点「开始直播」即可完成。")
                    .font(.system(size: 12.5))
                    .foregroundStyle(DisbotTheme.textSecondary)
            }

            // Step 1: In-App BLE Native Pairing Popup (`BLEInAppPairer`)
            VStack(alignment: .leading, spacing: 11) {
                HStack(spacing: 8) {
                    stepIndexBadge("1", done: client.bridgeState.btConnected)
                    Text("在 App 内一键配对蓝牙")
                        .font(.system(size: 14.5, weight: .semibold))
                        .foregroundStyle(DisbotTheme.textPrimary)
                    Spacer()
                    if blePairer.isBusy {
                        ProgressView()
                            .scaleEffect(0.75)
                    }
                }

                Button {
                    DisbotHaptics.medium()
                    blePairer.startInAppPairing(
                        preferredMacName: activeBtName,
                        daemonHostPort: effectiveDaemonHostPort
                    )
                } label: {
                    HStack(spacing: 8) {
                        if blePairer.isBusy {
                            ProgressView()
                                .tint(DisbotTheme.primaryFillText)
                                .scaleEffect(0.85)
                        } else {
                            Image(systemName: "dot.radiowaves.left.and.right")
                                .font(.system(size: 15, weight: .semibold))
                        }
                        Text(blePairer.isBusy ? "正在弹出蓝牙配对…" : "一键配对 / 重连蓝牙「\(activeBtName)」")
                            .font(.system(size: 15, weight: .bold))
                    }
                    .foregroundStyle(DisbotTheme.primaryFillText)
                    .frame(maxWidth: .infinity)
                    .frame(height: 48)
                    .background(DisbotTheme.primaryFill, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(blePairer.isBusy)

                if let status = blePairer.statusText, !status.isEmpty {
                    Text(status)
                        .font(.system(size: 12))
                        .foregroundStyle(bleStatusColor)
                        .lineSpacing(2)
                }

                // Quiet collapsible manual fallback (auto-expanded only if BLE needs 1-tap Classic activation or fallback)
                DisclosureGroup(
                    isExpanded: Binding(
                        get: {
                            switch blePairer.phase {
                            case .fallbackNeeded, .bleAuthenticated:
                                return true
                            default:
                                return showManualBtFallback
                            }
                        },
                        set: { showManualBtFallback = $0 }
                    )
                ) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("若弹窗未自动激活鼠标，打开 iPhone「设置 → 蓝牙」点一下「\(activeBtName)」即可。")
                            .font(.system(size: 12))
                            .foregroundStyle(DisbotTheme.textSecondary)
                            .lineSpacing(2)
                        Button {
                            DisbotHaptics.light()
                            client.prepareMacBluetooth(cleanStale: false)
                        } label: {
                            Text(client.bridgeState.discoverable ? "电脑蓝牙已开启可发现" : "让电脑开启蓝牙可发现")
                                .font(.system(size: 12.5, weight: .semibold))
                                .foregroundStyle(DisbotTheme.textPrimary)
                                .frame(maxWidth: .infinity)
                                .frame(height: 36)
                                .background(DisbotTheme.surfaceElevated, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                                        .strokeBorder(DisbotTheme.hairlineStrong, lineWidth: 0.5)
                                )
                        }
                        .buttonStyle(.plain)
                        .disabled(!client.isConnected)
                        .opacity(client.isConnected ? 1 : 0.55)
                    }
                    .padding(.top, 6)
                } label: {
                    Text("备用方式：在系统蓝牙中手动点选")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(DisbotTheme.textTertiary)
                }
                .tint(DisbotTheme.textTertiary)
            }
            .padding(14)
            .background(DisbotTheme.surfaceWell, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(DisbotTheme.hairline, lineWidth: 0.5)
            )

            // Step 2: 1-tap ReplayKit broadcast (always enabled, completely decoupled from BT)
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) {
                    stepIndexBadge("2", done: client.bridgeState.streaming)
                    Text("开启手机画面共享")
                        .font(.system(size: 14.5, weight: .semibold))
                        .foregroundStyle(DisbotTheme.textPrimary)
                    Spacer()
                    if client.bridgeState.streaming {
                        statusPill(label: "画面共享中", color: DisbotTheme.signal)
                    }
                }

                broadcastCtaButton(
                    title: client.bridgeState.streaming ? "管理或停止屏幕共享" : "一键开启屏幕共享",
                    subtitle: client.bridgeState.streaming ? nil : "在弹出的系统面板点一下「开始直播」即可",
                    prominent: false
                )
            }
            .padding(14)
            .background(DisbotTheme.surfaceWell, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(DisbotTheme.hairline, lineWidth: 0.5)
            )
        }
        .padding(16)
        .matteCard(cornerRadius: 18)
    }

    private var bleStatusColor: Color {
        switch blePairer.phase {
        case .paired, .bleAuthenticated:
            return DisbotTheme.success
        case .failed:
            return DisbotTheme.danger
        case .fallbackNeeded:
            return DisbotTheme.warning
        default:
            return DisbotTheme.signal
        }
    }

    // MARK: - Full-Width ReplayKit Broadcast CTA Button

    private func broadcastCtaButton(title: String, subtitle: String?, prominent: Bool) -> some View {
        let buttonHeight: CGFloat = (subtitle == nil) ? 46 : 64
        return ZStack {
            VStack(spacing: 3) {
                HStack(spacing: 8) {
                    Image(systemName: client.bridgeState.streaming ? "record.circle.fill" : "record.circle")
                        .font(.system(size: prominent ? 17 : 15, weight: .semibold))
                    Text(title)
                        .font(.system(size: prominent ? 16 : 14.5, weight: .bold))
                }
                if let subtitle {
                    Text(subtitle)
                        .font(.system(size: 11.5, weight: .medium))
                        .opacity(0.82)
                }
            }
            .foregroundStyle(prominent ? DisbotTheme.primaryFillText : DisbotTheme.textPrimary)
            .frame(maxWidth: .infinity)
            .frame(height: buttonHeight)
            .background(
                prominent ? DisbotTheme.primaryFill : DisbotTheme.surfaceElevated,
                in: RoundedRectangle(cornerRadius: 14, style: .continuous)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(prominent ? Color.clear : DisbotTheme.hairlineStrong, lineWidth: 0.75)
            )

            BroadcastPickerOverlay(preferredExtension: broadcastExtensionBundleId)
                .frame(maxWidth: .infinity)
                .frame(height: buttonHeight)
        }
    }

    // MARK: - Quiet Collapsible Diagnostics / Manual IP Fallback

    private var diagnosticsDisclosure: some View {
        DisclosureGroup(isExpanded: $showDiagnostics) {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text(client.isConnected ? "已连上：\(activeMacName)" : "局域网自动发现（_disbot._tcp）")
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(DisbotTheme.textSecondary)
                    Spacer()
                    Button {
                        DisbotHaptics.light()
                        client.restartBrowsing()
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "arrow.clockwise")
                                .font(.system(size: 10.5, weight: .semibold))
                            Text("重新扫描")
                                .font(.system(size: 11.5, weight: .semibold))
                        }
                        .foregroundStyle(DisbotTheme.textSecondary)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 5)
                        .background(DisbotTheme.surfaceElevated, in: Capsule())
                        .overlay(Capsule().strokeBorder(DisbotTheme.hairline, lineWidth: 0.5))
                    }
                    .buttonStyle(.plain)
                }

                if !client.discoveredPeers.isEmpty {
                    VStack(spacing: 7) {
                        ForEach(client.discoveredPeers) { peer in
                            let isSelected = client.connectedPeerId == peer.id && client.isConnected
                            Button {
                                DisbotHaptics.light()
                                if isSelected {
                                    client.disconnect()
                                } else {
                                    client.connect(to: peer)
                                }
                            } label: {
                                HStack(spacing: 10) {
                                    Image(systemName: "laptopcomputer")
                                        .font(.system(size: 14))
                                        .foregroundStyle(isSelected ? DisbotTheme.signal : DisbotTheme.textSecondary)
                                    Text(peer.macName)
                                        .font(.system(size: 13.5, weight: .semibold))
                                        .foregroundStyle(DisbotTheme.textPrimary)
                                    Spacer()
                                    Text(isSelected ? "已连接" : "连接")
                                        .font(.system(size: 11.5, weight: .semibold))
                                        .foregroundStyle(isSelected ? DisbotTheme.success : DisbotTheme.signal)
                                }
                                .padding(10)
                                .background(DisbotTheme.surfaceWell, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                                        .strokeBorder(DisbotTheme.hairline, lineWidth: 0.5)
                                )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }

                VStack(alignment: .leading, spacing: 6) {
                    Text("手动指定电脑地址（通常无需填写）")
                        .font(.system(size: 11.5))
                        .foregroundStyle(DisbotTheme.textTertiary)
                    HStack(spacing: 8) {
                        TextField("192.168.x.x:4315", text: $directHostInput)
                            .font(.system(size: 13, design: .monospaced))
                            .foregroundStyle(DisbotTheme.textPrimary)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                            .padding(.horizontal, 10)
                            .frame(height: 36)
                            .background(DisbotTheme.surfaceWell, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 9, style: .continuous)
                                    .strokeBorder(DisbotTheme.hairlineStrong, lineWidth: 0.5)
                            )

                        Button {
                            DisbotHaptics.light()
                            directConnecting = true
                            let target = directHostInput
                            Task {
                                await client.connectViaDaemonHTTP(hostPort: target)
                                directConnecting = false
                            }
                        } label: {
                            Group {
                                if directConnecting {
                                    ProgressView()
                                        .tint(DisbotTheme.primaryFillText)
                                        .scaleEffect(0.75)
                                } else {
                                    Text("直连")
                                        .font(.system(size: 12.5, weight: .semibold))
                                }
                            }
                            .foregroundStyle(DisbotTheme.primaryFillText)
                            .frame(width: 56, height: 36)
                            .background(DisbotTheme.primaryFill, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                        }
                        .buttonStyle(.plain)
                        .disabled(directConnecting || directHostInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }

                Divider()
                    .overlay(DisbotTheme.hairline)

                Button {
                    DisbotHaptics.light()
                    poppingAssistiveTouch = true
                    popFeedbackText = nil
                    let hostPort = effectiveDaemonHostPort
                    Task {
                        let ok = await client.sendPopAssistiveTouch(daemonHostPort: hostPort)
                        poppingAssistiveTouch = false
                        popFeedbackText = ok
                            ? "已在手机顶部弹出「辅助触控」开关，点一下打开即可"
                            : "未能触发顶部搜索，也可直接对 Siri 说「打开辅助触控」"
                    }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "hand.tap")
                            .font(.system(size: 11.5, weight: .semibold))
                        Text(poppingAssistiveTouch ? "正在弹出辅助触控开关…" : "首次未见光标圆点？点此在顶部弹出辅助触控开关")
                            .font(.system(size: 12, weight: .medium))
                    }
                    .foregroundStyle(DisbotTheme.textSecondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.vertical, 4)
                }
                .buttonStyle(.plain)
                .disabled(poppingAssistiveTouch)

                if let popFeedbackText, !popFeedbackText.isEmpty {
                    Text(popFeedbackText)
                        .font(.system(size: 11.5))
                        .foregroundStyle(DisbotTheme.signal)
                }

                if client.hasEverPairedBluetooth {
                    Divider()
                        .overlay(DisbotTheme.hairline)

                    Button {
                        DisbotHaptics.light()
                        blePairer.cancel()
                        client.resetBluetoothPairingHistory()
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "arrow.counterclockwise")
                                .font(.system(size: 11.5, weight: .semibold))
                            Text("重新配对蓝牙（切回首次配对引导）")
                                .font(.system(size: 12, weight: .medium))
                        }
                        .foregroundStyle(DisbotTheme.textSecondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 4)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.top, 10)
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "slider.horizontal.3")
                    .font(.system(size: 12))
                Text("连接设置与诊断")
                    .font(.system(size: 13, weight: .medium))
            }
            .foregroundStyle(DisbotTheme.textSecondary)
        }
        .tint(DisbotTheme.textTertiary)
        .padding(14)
        .matteCard(cornerRadius: 14)
    }

    // MARK: - Helper Subviews

    private func stepIndexBadge(_ number: String, done: Bool) -> some View {
        ZStack {
            Circle()
                .fill(done ? DisbotTheme.success : DisbotTheme.surfaceElevated)
                .frame(width: 22, height: 22)
                .overlay(
                    Circle().strokeBorder(done ? Color.clear : DisbotTheme.hairlineStrong, lineWidth: 0.5)
                )
            if done {
                Image(systemName: "checkmark")
                    .font(.system(size: 10.5, weight: .bold))
                    .foregroundStyle(Color.black)
            } else {
                Text(number)
                    .font(.system(size: 11.5, weight: .bold, design: .monospaced))
                    .foregroundStyle(DisbotTheme.textPrimary)
            }
        }
    }

    private func statusPill(label: String, color: Color) -> some View {
        HStack(spacing: 5) {
            Circle().fill(color).frame(width: 6, height: 6)
            Text(label)
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(DisbotTheme.textPrimary)
                .lineLimit(1)
        }
        .padding(.horizontal, 9)
        .padding(.vertical, 5)
        .background(DisbotTheme.surfaceElevated, in: Capsule())
        .overlay(Capsule().strokeBorder(DisbotTheme.hairline, lineWidth: 0.5))
    }
}

// MARK: - App-Store-Approved Native ReplayKit Broadcast Picker Wrapper

private struct BroadcastPickerOverlay: UIViewRepresentable {
    let preferredExtension: String

    func makeUIView(context: Context) -> BroadcastPickerContainerView {
        BroadcastPickerContainerView(preferredExtension: preferredExtension)
    }

    func updateUIView(_ uiView: BroadcastPickerContainerView, context: Context) {
        uiView.updatePreferredExtension(preferredExtension)
    }
}

private final class BroadcastPickerContainerView: UIView {
    private let picker: RPSystemBroadcastPickerView
    private let tapCatcher = UIButton(type: .custom)

    init(preferredExtension: String) {
        self.picker = RPSystemBroadcastPickerView(frame: .zero)
        super.init(frame: .zero)
        backgroundColor = .clear
        picker.preferredExtension = preferredExtension
        picker.showsMicrophoneButton = false
        picker.alpha = 0.02
        addSubview(picker)

        tapCatcher.backgroundColor = .clear
        tapCatcher.addTarget(self, action: #selector(handleTap), for: .touchUpInside)
        addSubview(tapCatcher)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func updatePreferredExtension(_ ext: String) {
        if picker.preferredExtension != ext {
            picker.preferredExtension = ext
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        picker.frame = bounds
        resizeButtons(in: picker, to: picker.bounds)
        tapCatcher.frame = bounds
    }

    private func resizeButtons(in root: UIView, to rect: CGRect) {
        for subview in root.subviews {
            subview.frame = rect
            resizeButtons(in: subview, to: subview.bounds)
        }
    }

    private func findPickerButton(in root: UIView) -> UIButton? {
        for subview in root.subviews {
            if let btn = subview as? UIButton {
                return btn
            }
            if let nested = findPickerButton(in: subview) {
                return nested
            }
        }
        return nil
    }

    @objc private func handleTap() {
        if let btn = findPickerButton(in: picker) {
            btn.sendActions(for: .touchUpInside)
        } else {
            tapCatcher.isHidden = true
        }
    }
}
