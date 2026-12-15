import ActivityKit
import SwiftUI
import WidgetKit

@main
struct DisbotLiveActivityBundle: WidgetBundle {
    var body: some Widget {
        if #available(iOS 17.0, *) {
            DisbotControlLiveActivity()
        }
    }
}

@available(iOS 17.0, *)
struct DisbotControlLiveActivity: Widget {
    private static let releaseURL = URL(string: "disbot://release-control")!
    private static let openConsumerURL = URL(string: "disbot://open-consumer")!

    var body: some WidgetConfiguration {
        ActivityConfiguration(for: DisbotControlAttributes.self) { context in
            lockScreenView(context: context)
                .activityBackgroundTint(Color(red: 0.08, green: 0.09, blue: 0.11))
                .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    HStack(spacing: 6) {
                        Image(systemName: phaseSymbol(context.state.phase))
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(phaseColor(context.state.phase))
                        Text(expandedHeadline(context.state.phase))
                            .font(.system(size: 14, weight: .bold))
                            .foregroundStyle(.white)
                            .lineLimit(1)
                    }
                }

                DynamicIslandExpandedRegion(.trailing) {
                    Text(keyboardBadgeText(context.state.phase))
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(phaseColor(context.state.phase))
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(phaseColor(context.state.phase).opacity(0.18), in: Capsule())
                        .lineLimit(1)
                }

                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(expandedSubtitle(context.state))
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(Color.white.opacity(0.82))
                            .lineLimit(2)

                        if isOccupied(context.state.phase) {
                            Link(destination: Self.releaseURL) {
                                HStack(spacing: 6) {
                                    Image(systemName: "stop.fill")
                                        .font(.system(size: 11, weight: .bold))
                                    Text("停止 / 接管（恢复手机键盘）")
                                        .font(.system(size: 12.5, weight: .bold))
                                }
                                .foregroundStyle(.white)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 8)
                                .background(
                                    context.state.phase == "agent"
                                        ? Color(red: 0.88, green: 0.31, blue: 0.24)
                                        : Color(red: 0.16, green: 0.56, blue: 0.94),
                                    in: RoundedRectangle(cornerRadius: 10, style: .continuous)
                                )
                            }
                        } else {
                            Link(destination: Self.openConsumerURL) {
                                HStack(spacing: 6) {
                                    Image(systemName: "iphone.radiowaves.left.and.right")
                                        .font(.system(size: 11, weight: .semibold))
                                    Text(context.state.phase == "out_of_range" ? "查看重连状态" : "打开 Disbot 跨屏面板")
                                        .font(.system(size: 12, weight: .semibold))
                                }
                                .foregroundStyle(Color.white.opacity(0.9))
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 7)
                                .background(Color.white.opacity(0.12), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                            }
                        }
                    }
                    .padding(.top, 2)
                }
            } compactLeading: {
                HStack(spacing: 4) {
                    Image(systemName: phaseSymbol(context.state.phase))
                        .font(.system(size: 11, weight: .semibold))
                    Text(compactLeadingText(context.state.phase))
                        .font(.system(size: 12, weight: .bold))
                        .lineLimit(1)
                }
                .foregroundStyle(phaseColor(context.state.phase))
            } compactTrailing: {
                Text(compactTrailingText(context.state))
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(isOccupied(context.state.phase) ? phaseColor(context.state.phase) : .white)
                    .lineLimit(1)
            } minimal: {
                Image(systemName: phaseSymbol(context.state.phase))
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(phaseColor(context.state.phase))
            }
            .widgetURL(isOccupied(context.state.phase) ? Self.releaseURL : Self.openConsumerURL)
            .keylineTint(phaseColor(context.state.phase))
        }
    }

    @ViewBuilder
    private func lockScreenView(context: ActivityViewContext<DisbotControlAttributes>) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                ZStack {
                    Circle()
                        .fill(phaseColor(context.state.phase).opacity(0.2))
                        .frame(width: 34, height: 34)
                    Image(systemName: phaseSymbol(context.state.phase))
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(phaseColor(context.state.phase))
                }

                VStack(alignment: .leading, spacing: 2) {
                    Text(expandedHeadline(context.state.phase))
                        .font(.system(size: 15, weight: .bold))
                        .foregroundStyle(.white)
                    Text(expandedSubtitle(context.state))
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Color.white.opacity(0.78))
                        .lineLimit(2)
                }

                Spacer(minLength: 4)

                Text(keyboardBadgeText(context.state.phase))
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundStyle(phaseColor(context.state.phase))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(phaseColor(context.state.phase).opacity(0.18), in: Capsule())
            }

            if isOccupied(context.state.phase) {
                Link(destination: Self.releaseURL) {
                    HStack(spacing: 6) {
                        Image(systemName: "stop.fill")
                            .font(.system(size: 11, weight: .bold))
                        Text("停止 / 接管（立即恢复手机键盘）")
                            .font(.system(size: 13, weight: .bold))
                    }
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 9)
                    .background(
                        context.state.phase == "agent"
                            ? Color(red: 0.88, green: 0.31, blue: 0.24)
                            : Color(red: 0.16, green: 0.56, blue: 0.94),
                        in: RoundedRectangle(cornerRadius: 11, style: .continuous)
                    )
                }
            }
        }
        .padding(14)
    }

    private func isOccupied(_ phase: String) -> Bool {
        phase == "agent" || phase == "mac_human"
    }

    private func phaseSymbol(_ phase: String) -> String {
        switch phase {
        case "agent": return "sparkles"
        case "mac_human": return "keyboard"
        case "standby": return "checkmark.circle.fill"
        case "out_of_range", "suspended": return "exclamationmark.triangle.fill"
        default: return "iphone.radiowaves.left.and.right"
        }
    }

    private func phaseColor(_ phase: String) -> Color {
        switch phase {
        case "agent": return Color(red: 1.0, green: 0.56, blue: 0.28)
        case "mac_human": return Color(red: 0.35, green: 0.74, blue: 1.0)
        case "standby": return Color(red: 0.26, green: 0.84, blue: 0.52)
        case "out_of_range", "suspended": return Color(red: 1.0, green: 0.74, blue: 0.24)
        default: return Color.white
        }
    }

    private func compactLeadingText(_ phase: String) -> String {
        switch phase {
        case "agent": return "Agent"
        case "mac_human": return "电脑"
        case "standby": return "自由"
        case "out_of_range", "suspended": return "断开"
        default: return "Disbot"
        }
    }

    private func compactTrailingText(_ state: DisbotControlAttributes.ContentState) -> String {
        switch state.phase {
        case "agent": return "占用中"
        case "mac_human": return "接管中"
        case "standby": return "软键盘可用"
        case "out_of_range": return "超范围"
        case "suspended": return "已休眠"
        default: return "待命"
        }
    }

    private func expandedHeadline(_ phase: String) -> String {
        switch phase {
        case "agent": return "✦ Agent 占用中"
        case "mac_human": return "⌨️ 电脑键鼠接管中"
        case "standby": return "📱 手机自由使用中"
        case "out_of_range": return "⚠ 已超出电脑范围"
        case "suspended": return "手机休眠待机"
        default: return "Disbot 跨屏"
        }
    }

    private func expandedSubtitle(_ state: DisbotControlAttributes.ContentState) -> String {
        if let step = state.actionLabel, !step.isEmpty, isOccupied(state.phase) {
            return "\(step) · 软键盘暂隐藏，点击下方按钮可立即接管"
        }
        return state.subtitle
    }

    private func keyboardBadgeText(_ phase: String) -> String {
        switch phase {
        case "agent", "mac_human": return "软键盘暂隐藏"
        case "standby": return "软键盘可用"
        case "out_of_range", "suspended": return "已断开"
        default: return "就绪"
        }
    }
}
