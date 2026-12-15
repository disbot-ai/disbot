import SwiftUI
import UIKit

public struct RootView: View {
    @EnvironmentObject var store: DisbotStore
    @ObservedObject private var consumerClient = AWDLConsumerClient.shared
    @State private var showConnectionSheet = false
    @State private var didAutoOpenConsumerSheet = false
    @State private var releasingControl = false

    public init() {}

    private var effectiveConsumerHostPort: String {
        consumerClient.effectiveDaemonHostPort(fallbackStoreHost: store.savedHost)
    }

    private var isConsumerReachable: Bool {
        consumerClient.isConnected || consumerClient.lastHttpReachable
    }

    private var shouldShowGlobalBoundaryBanner: Bool {
        let s = consumerClient.bridgeState
        return consumerClient.hasEverPairedBluetooth
            || s.hasPairedDevice
            || s.btConnected
            || s.streaming
            || s.controlOwner == "agent"
            || s.macControlActive
            || s.btState == "standby"
    }

    public var body: some View {
        Group {
            if !store.isPaired {
                VStack(spacing: 0) {
                    if shouldShowGlobalBoundaryBanner {
                        globalBoundaryStatusStrip
                            .padding(.horizontal, 14)
                            .padding(.top, 8)
                            .padding(.bottom, 6)
                    }
                    PairingView()
                }
                .transition(.opacity)
            } else {
                mainWorkspace
                    .transition(.opacity)
            }
        }
        .background(DisbotTheme.bg.ignoresSafeArea())
        .background(
            AssistiveTouchHoverProofView {
                consumerClient.markAssistiveTouchVerified()
                let target = effectiveConsumerHostPort
                Task {
                    await consumerClient.reportIOSTelemetry(daemonHostPort: target, assistiveTouchRunning: true)
                }
            }
            .frame(width: 0, height: 0)
            .allowsHitTesting(false)
        )
        .animation(.easeOut(duration: 0.22), value: store.isPaired)
        .onAppear {
            DisbotLiveStatusCoordinator.shared.configureNotificationCenter()
            consumerClient.startBrowsing()
        }
        .task {
            while !Task.isCancelled {
                let target = effectiveConsumerHostPort
                if !target.isEmpty {
                    await consumerClient.refreshStatusViaHTTP(hostPort: target)
                }
                try? await Task.sleep(nanoseconds: 3_000_000_000)
            }
        }
        .onChange(of: consumerClient.isConnected) { _, connected in
            if connected && !store.isPaired && !didAutoOpenConsumerSheet {
                didAutoOpenConsumerSheet = true
                store.presentConsumerSetupSheet = true
            }
        }
        .sheet(isPresented: $showConnectionSheet) {
            ConnectionSettingsSheet()
                .environmentObject(store)
                .presentationDetents([.medium])
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $store.presentConsumerSetupSheet) {
            NavigationStack {
                ConsumerControlTabView()
                    .environmentObject(store)
                    .navigationTitle("手机跨屏共享")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("完成") { store.presentConsumerSetupSheet = false }
                                .font(.system(size: 14, weight: .semibold))
                        }
                    }
            }
        }
    }

    private var mainWorkspace: some View {
        VStack(spacing: 0) {
            topStatusHeader

            if shouldShowGlobalBoundaryBanner {
                globalBoundaryStatusStrip
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(DisbotTheme.bg)
                    .overlay(alignment: .bottom) {
                        Rectangle()
                            .fill(DisbotTheme.hairline)
                            .frame(height: 0.5)
                    }
            }

            if let err = store.lastErrorBanner, !err.isEmpty {
                errorBanner(err)
            }

            ZStack {
                switch store.selectedTab {
                case .chats:
                    ThreadsTabView()
                case .inbox:
                    InboxTabView()
                case .remote:
                    MacRemoteTabView()
                case .consumer:
                    ConsumerControlTabView()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            bottomTabBar
        }
        .background(DisbotTheme.bg.ignoresSafeArea())
        .task {
            await store.refreshAll()
        }
    }

    // MARK: - Layer 1: Global Persistent Human vs Agent / Mac Status Capsule Across All Tabs

    @ViewBuilder
    private var globalBoundaryStatusStrip: some View {
        let state = consumerClient.bridgeState
        let phase = DisbotLiveStatusCoordinator.resolvePhase(
            state: state,
            isReachable: isConsumerReachable,
            hasEverPaired: consumerClient.hasEverPairedBluetooth
        )

        if phase == "agent" {
            // Classic prominent "✦ Agent 占用中" takeover banner across every tab
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 10) {
                    ZStack {
                        Circle()
                            .fill(DisbotTheme.signal.opacity(0.18))
                            .frame(width: 28, height: 28)
                        Image(systemName: "sparkles")
                            .font(.system(size: 13, weight: .bold))
                            .foregroundStyle(DisbotTheme.signal)
                    }

                    VStack(alignment: .leading, spacing: 2) {
                        Text("✦ Agent 占用中")
                            .font(.system(size: 13.5, weight: .bold))
                            .foregroundStyle(DisbotTheme.textPrimary)
                        Text(agentBannerSubtitle(state))
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(DisbotTheme.textSecondary)
                            .lineLimit(2)
                    }

                    Spacer(minLength: 6)

                    Button {
                        DisbotHaptics.medium()
                        triggerGlobalRelease(abortAgent: true)
                    } label: {
                        HStack(spacing: 5) {
                            if releasingControl {
                                ProgressView()
                                    .tint(.white)
                                    .scaleEffect(0.7)
                            } else {
                                Image(systemName: "stop.fill")
                                    .font(.system(size: 10, weight: .bold))
                            }
                            Text(releasingControl ? "收回中…" : "停止 / 接管")
                                .font(.system(size: 12, weight: .bold))
                        }
                        .foregroundStyle(.white)
                        .padding(.horizontal, 11)
                        .padding(.vertical, 7)
                        .background(DisbotTheme.danger, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(releasingControl)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(DisbotTheme.signalSoft, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(DisbotTheme.signal.opacity(0.45), lineWidth: 1)
            )
        } else if phase == "mac_human" {
            HStack(spacing: 8) {
                Image(systemName: "keyboard.fill")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(DisbotTheme.signal)
                VStack(alignment: .leading, spacing: 1) {
                    Text("⌨️ 电脑键鼠接管中")
                        .font(.system(size: 12.5, weight: .bold))
                        .foregroundStyle(DisbotTheme.textPrimary)
                    Text("软键盘暂隐藏 · 闲置 90 秒自动归还")
                        .font(.system(size: 11))
                        .foregroundStyle(DisbotTheme.textSecondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 6)
                Button {
                    DisbotHaptics.medium()
                    triggerGlobalRelease(abortAgent: false)
                } label: {
                    Text(releasingControl ? "归还中…" : "归还键盘")
                        .font(.system(size: 12, weight: .bold))
                        .foregroundStyle(DisbotTheme.primaryFillText)
                        .padding(.horizontal, 11)
                        .padding(.vertical, 6)
                        .background(DisbotTheme.primaryFill, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(releasingControl)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(DisbotTheme.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(DisbotTheme.signal.opacity(0.35), lineWidth: 0.75)
            )
        } else if phase == "standby" {
            Button {
                DisbotHaptics.light()
                if store.isPaired {
                    store.selectedTab = .consumer
                } else {
                    store.presentConsumerSetupSheet = true
                }
            } label: {
                HStack(spacing: 8) {
                    Circle()
                        .fill(DisbotTheme.success)
                        .frame(width: 7, height: 7)
                    Text("📱 手机自由使用 · 软键盘可用")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(DisbotTheme.textPrimary)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Text(state.streaming ? "画面共享中" : "AI 按需秒连")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(DisbotTheme.success)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(DisbotTheme.textTertiary)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(DisbotTheme.surface, in: Capsule())
                .overlay(
                    Capsule()
                        .strokeBorder(DisbotTheme.success.opacity(0.32), lineWidth: 0.75)
                )
            }
            .buttonStyle(.plain)
        } else if phase == "out_of_range" || phase == "suspended" {
            Button {
                DisbotHaptics.light()
                if store.isPaired {
                    store.selectedTab = .consumer
                } else {
                    store.presentConsumerSetupSheet = true
                }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(DisbotTheme.warning)
                    Text(phase == "suspended" ? "⚠ 手机已休眠 · 解锁自动恢复" : "⚠ 已超出电脑范围 · 靠近自动重连")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(DisbotTheme.textPrimary)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(DisbotTheme.warning)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(DisbotTheme.warningSoft, in: Capsule())
                .overlay(
                    Capsule()
                        .strokeBorder(DisbotTheme.warning.opacity(0.38), lineWidth: 0.75)
                )
            }
            .buttonStyle(.plain)
        }
    }

    private func agentBannerSubtitle(_ state: ConsumerBridgeState) -> String {
        if let step = state.activeActionLabel?.trimmingCharacters(in: .whitespacesAndNewlines), !step.isEmpty {
            return "\(step) · 点击「停止 / 接管」可立即恢复手机键盘与触控"
        }
        return "正在操作手机，点击「接管」或「停止」可立即恢复手机键盘与触控"
    }

    private func triggerGlobalRelease(abortAgent: Bool) {
        releasingControl = true
        let target = effectiveConsumerHostPort
        Task {
            _ = await consumerClient.releaseControlToPhone(
                daemonHostPort: target,
                abortAgent: abortAgent
            )
            releasingControl = false
        }
    }

    // MARK: - Top Compact Status Header Pill

    private var topStatusHeader: some View {
        HStack(spacing: 10) {
            DisbotLogoMark(size: 26)

            Button {
                DisbotHaptics.light()
                showConnectionSheet = true
            } label: {
                HStack(spacing: 7) {
                    Circle()
                        .fill(connectionStatusColor)
                        .frame(width: 7, height: 7)

                    Text(connectionHostLabel)
                        .font(.system(size: 13.5, weight: .semibold))
                        .tracking(-0.2)
                        .foregroundStyle(DisbotTheme.textPrimary)
                        .lineLimit(1)

                    if let latencyText = connectionLatencyLabel {
                        Text(latencyText)
                            .font(.system(size: 11, weight: .medium, design: .monospaced))
                            .foregroundStyle(DisbotTheme.textTertiary)
                    }

                    Image(systemName: "chevron.down")
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundStyle(DisbotTheme.textTertiary)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(DisbotTheme.surface, in: Capsule())
                .overlay(Capsule().strokeBorder(DisbotTheme.hairline, lineWidth: 0.5))
            }
            .buttonStyle(.plain)

            Spacer(minLength: 8)

            if store.isPiPActive && store.selectedTab != .remote {
                Button {
                    DisbotHaptics.light()
                    store.selectedTab = .remote
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "pip.fill")
                            .font(.system(size: 10.5))
                        Text("PiP")
                            .font(.system(size: 11, weight: .semibold))
                    }
                    .foregroundStyle(DisbotTheme.signal)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 5)
                    .background(DisbotTheme.signalSoft, in: Capsule())
                    .overlay(Capsule().strokeBorder(DisbotTheme.signalRing, lineWidth: 0.5))
                }
                .buttonStyle(.plain)
            }

            Button {
                DisbotHaptics.light()
                Task { await store.refreshAll() }
            } label: {
                Image(systemName: "arrow.clockwise")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(DisbotTheme.textSecondary)
                    .frame(width: 32, height: 32)
                    .background(DisbotTheme.surface, in: Circle())
                    .overlay(Circle().strokeBorder(DisbotTheme.hairline, lineWidth: 0.5))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("刷新状态")
        }
        .padding(.horizontal, 16)
        .padding(.top, 6)
        .padding(.bottom, 10)
        .background(DisbotTheme.bg)
        .overlay(alignment: .bottom) {
            Rectangle()
                .fill(DisbotTheme.hairline)
                .frame(height: 0.5)
        }
    }

    private func errorBanner(_ message: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 12))
                .foregroundStyle(DisbotTheme.warning)
            Text(message)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(DisbotTheme.textPrimary)
                .lineLimit(2)
            Spacer(minLength: 4)
            Button {
                store.lastErrorBanner = nil
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(DisbotTheme.textSecondary)
                    .padding(4)
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(DisbotTheme.warningSoft)
        .overlay(alignment: .bottom) {
            Rectangle()
                .fill(DisbotTheme.warning.opacity(0.28))
                .frame(height: 0.5)
        }
    }

    // MARK: - Matte 3-Tab Shell Bar

    private var bottomTabBar: some View {
        HStack(spacing: 0) {
            tabItem(
                tab: .chats,
                title: "对话",
                icon: "bubble.left.and.bubble.right",
                activeIcon: "bubble.left.and.bubble.right.fill",
                badgeCount: 0,
                showLiveDot: store.threads.contains(where: { $0.status.lowercased() == "running" })
            )
            tabItem(
                tab: .inbox,
                title: "审批",
                icon: "tray",
                activeIcon: "tray.fill",
                badgeCount: store.approvals.count,
                showLiveDot: false
            )
            tabItem(
                tab: .remote,
                title: "看电脑",
                icon: "display",
                activeIcon: "display",
                badgeCount: 0,
                showLiveDot: store.macStreamFps > 0 || store.isPiPActive
            )
            tabItem(
                tab: .consumer,
                title: "跨屏被控",
                icon: "iphone.radiowaves.left.and.right",
                activeIcon: "iphone.radiowaves.left.and.right",
                badgeCount: 0,
                showLiveDot: consumerClient.bridgeState.streaming || consumerClient.isConnected
            )
        }
        .padding(.horizontal, 10)
        .padding(.top, 8)
        .padding(.bottom, 4)
        .background(DisbotTheme.bg)
        .overlay(alignment: .top) {
            Rectangle()
                .fill(DisbotTheme.hairline)
                .frame(height: 0.5)
        }
    }

    private func tabItem(
        tab: DisbotTab,
        title: String,
        icon: String,
        activeIcon: String,
        badgeCount: Int,
        showLiveDot: Bool
    ) -> some View {
        let selected = store.selectedTab == tab
        return Button {
            if store.selectedTab != tab {
                DisbotHaptics.light()
                store.selectedTab = tab
            }
        } label: {
            VStack(spacing: 4) {
                ZStack(alignment: .topTrailing) {
                    Image(systemName: selected ? activeIcon : icon)
                        .font(.system(size: 18, weight: selected ? .semibold : .regular))
                        .foregroundStyle(selected ? DisbotTheme.textPrimary : DisbotTheme.textTertiary)
                        .frame(width: 28, height: 22)

                    if badgeCount > 0 {
                        Text(badgeCount > 99 ? "99+" : "\(badgeCount)")
                            .font(.system(size: 10, weight: .bold))
                            .foregroundStyle(Color.white)
                            .padding(.horizontal, 5)
                            .frame(minWidth: 16, minHeight: 16)
                            .background(DisbotTheme.danger, in: Capsule())
                            .offset(x: 9, y: -5)
                    } else if showLiveDot {
                        Circle()
                            .fill(DisbotTheme.signal)
                            .frame(width: 6, height: 6)
                            .offset(x: 4, y: -1)
                    }
                }

                Text(title)
                    .font(.system(size: 10.5, weight: selected ? .semibold : .medium))
                    .foregroundStyle(selected ? DisbotTheme.textPrimary : DisbotTheme.textTertiary)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private var connectionHostLabel: String {
        switch store.connectionState {
        case .connected(let hostName, _):
            return hostName.isEmpty ? store.savedHost : hostName
        case .connecting:
            return "正在连接 Mac…"
        case .error:
            return "连接异常"
        case .unpaired:
            return "未配对"
        }
    }

    private var connectionLatencyLabel: String? {
        switch store.connectionState {
        case .connected(_, let latencyMs) where latencyMs > 0:
            return "\(latencyMs)ms"
        default:
            return nil
        }
    }

    private var connectionStatusColor: Color {
        switch store.connectionState {
        case .connected:
            return DisbotTheme.success
        case .connecting:
            return DisbotTheme.warning
        case .error:
            return DisbotTheme.danger
        case .unpaired:
            return DisbotTheme.textTertiary
        }
    }
}

// MARK: - Connection Settings Sheet

private struct ConnectionSettingsSheet: View {
    @EnvironmentObject var store: DisbotStore
    @Environment(\.dismiss) private var dismiss
    @State private var reconnecting = false

    var body: some View {
        NavigationStack {
            VStack(spacing: 16) {
                VStack(alignment: .leading, spacing: 12) {
                    HStack(spacing: 12) {
                        DisbotLogoMark(size: 40)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(hostTitle)
                                .font(.system(size: 16, weight: .semibold))
                                .tracking(-0.2)
                                .foregroundStyle(DisbotTheme.textPrimary)
                            Text(store.savedHost)
                                .font(.system(size: 12.5, design: .monospaced))
                                .foregroundStyle(DisbotTheme.textSecondary)
                        }
                        Spacer()
                        statusBadge
                    }

                    Rectangle()
                        .fill(DisbotTheme.hairline)
                        .frame(height: 0.5)

                    infoRow(label: "会话数量", value: "\(store.threads.count)")
                    infoRow(label: "待审批操作", value: "\(store.approvals.count)")
                    infoRow(
                        label: "远程桌面流",
                        value: store.macStreamFps > 0
                            ? String(format: "%.1f FPS", store.macStreamFps)
                            : (store.isPiPActive ? "画中画运行中" : "待命")
                    )
                }
                .padding(16)
                .matteCard(cornerRadius: 14)

                VStack(spacing: 10) {
                    Button {
                        DisbotHaptics.light()
                        reconnecting = true
                        Task {
                            await store.connectDirectLocalhostOrSaved()
                            await store.refreshAll()
                            reconnecting = false
                        }
                    } label: {
                        HStack(spacing: 8) {
                            if reconnecting {
                                ProgressView()
                                    .tint(DisbotTheme.primaryFillText)
                                    .scaleEffect(0.8)
                            } else {
                                Image(systemName: "arrow.triangle.2.circlepath")
                                    .font(.system(size: 13.5, weight: .semibold))
                            }
                            Text(reconnecting ? "正在重连…" : "重新连接并同步")
                                .font(.system(size: 14.5, weight: .semibold))
                        }
                        .foregroundStyle(DisbotTheme.primaryFillText)
                        .frame(maxWidth: .infinity)
                        .frame(height: 44)
                        .background(DisbotTheme.primaryFill, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .disabled(reconnecting)

                    Button(role: .destructive) {
                        DisbotHaptics.warning()
                        store.disconnectAndUnpair()
                        dismiss()
                    } label: {
                        Text("断开并取消配对")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(DisbotTheme.danger)
                            .frame(maxWidth: .infinity)
                            .frame(height: 42)
                            .background(DisbotTheme.dangerSoft, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 11, style: .continuous)
                                    .strokeBorder(DisbotTheme.danger.opacity(0.28), lineWidth: 0.5)
                            )
                    }
                    .buttonStyle(.plain)
                }

                Spacer()
            }
            .padding(16)
            .background(DisbotTheme.bg.ignoresSafeArea())
            .navigationTitle("Mac 连接状态")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("完成") { dismiss() }
                        .font(.system(size: 14, weight: .semibold))
                }
            }
        }
    }

    private var hostTitle: String {
        switch store.connectionState {
        case .connected(let hostName, _):
            return hostName.isEmpty ? "Mac 工作台" : hostName
        default:
            return "Mac 工作台"
        }
    }

    private var statusBadge: some View {
        let spec: (String, Color) = {
            switch store.connectionState {
            case .connected(_, let ms):
                return (ms > 0 ? "已连接 · \(ms)ms" : "已连接", DisbotTheme.success)
            case .connecting:
                return ("连接中", DisbotTheme.warning)
            case .error:
                return ("离线", DisbotTheme.danger)
            case .unpaired:
                return ("未配对", DisbotTheme.textTertiary)
            }
        }()

        return HStack(spacing: 5) {
            Circle().fill(spec.1).frame(width: 6, height: 6)
            Text(spec.0)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(DisbotTheme.textPrimary)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(DisbotTheme.surfaceElevated, in: Capsule())
    }

    private func infoRow(label: String, value: String) -> some View {
        HStack {
            Text(label)
                .font(.system(size: 13))
                .foregroundStyle(DisbotTheme.textSecondary)
            Spacer()
            Text(value)
                .font(.system(size: 13, weight: .medium, design: .monospaced))
                .foregroundStyle(DisbotTheme.textPrimary)
        }
    }
}

// MARK: - Window-Level UIHoverGestureRecognizer (100% Ground-Truth AssistiveTouch Proof on iOS 26/27)

private struct AssistiveTouchHoverProofView: UIViewRepresentable {
    let onPointerHovered: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onPointerHovered: onPointerHovered)
    }

    func makeUIView(context: Context) -> HoverAnchorView {
        let view = HoverAnchorView()
        view.isHidden = true
        view.isUserInteractionEnabled = false
        view.onAttachToWindow = { [weak coordinator = context.coordinator] window in
            coordinator?.attach(to: window)
        }
        return view
    }

    func updateUIView(_ uiView: HoverAnchorView, context: Context) {
        context.coordinator.onPointerHovered = onPointerHovered
        if let window = uiView.window {
            context.coordinator.attach(to: window)
        }
    }

    final class HoverAnchorView: UIView {
        var onAttachToWindow: ((UIWindow) -> Void)?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if let window {
                onAttachToWindow?(window)
            }
        }
    }

    final class Coordinator: NSObject {
        var onPointerHovered: () -> Void
        private weak var attachedWindow: UIWindow?
        private var hoverRecognizer: UIHoverGestureRecognizer?
        private var lastFireTime: TimeInterval = 0

        init(onPointerHovered: @escaping () -> Void) {
            self.onPointerHovered = onPointerHovered
        }

        func attach(to window: UIWindow) {
            guard attachedWindow !== window else { return }
            if let old = hoverRecognizer, let oldWin = attachedWindow {
                oldWin.removeGestureRecognizer(old)
            }
            let recognizer = UIHoverGestureRecognizer(target: self, action: #selector(handleHover(_:)))
            recognizer.cancelsTouchesInView = false
            recognizer.delaysTouchesBegan = false
            recognizer.delaysTouchesEnded = false
            window.addGestureRecognizer(recognizer)
            attachedWindow = window
            hoverRecognizer = recognizer
        }

        @objc private func handleHover(_ recognizer: UIHoverGestureRecognizer) {
            guard recognizer.state == .began || recognizer.state == .changed else { return }
            let now = Date().timeIntervalSinceReferenceDate
            guard now - lastFireTime >= 1.5 else { return }
            lastFireTime = now
            onPointerHovered()
        }
    }
}
