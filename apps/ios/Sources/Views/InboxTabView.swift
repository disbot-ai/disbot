import SwiftUI

struct InboxTabView: View {
    @EnvironmentObject var store: DisbotStore
    @State private var busyIds: Set<String> = []

    var body: some View {
        Group {
            if store.approvals.isEmpty {
                emptyState
            } else {
                ScrollView {
                    LazyVStack(spacing: 12) {
                        HStack {
                            Text("待处理权限")
                                .font(.system(size: 12.5, weight: .semibold))
                                .foregroundStyle(DisbotTheme.textSecondary)
                            Spacer()
                            Text("\(store.approvals.count) 项待审批")
                                .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                                .foregroundStyle(DisbotTheme.warning)
                        }
                        .padding(.horizontal, 4)

                        ForEach(store.approvals) { item in
                            approvalCard(item)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 14)
                }
                .refreshable {
                    await store.refreshAll()
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(DisbotTheme.bg.ignoresSafeArea())
    }

    // MARK: - Empty State

    private var emptyState: some View {
        ScrollView {
            VStack(spacing: 14) {
                Image(systemName: "checkmark.shield")
                    .font(.system(size: 28, weight: .light))
                    .foregroundStyle(DisbotTheme.textTertiary)
                    .frame(width: 56, height: 56)
                    .matteCard(cornerRadius: 16)

                VStack(spacing: 5) {
                    Text("当前没有待审批操作")
                        .font(.system(size: 16, weight: .semibold))
                        .tracking(-0.2)
                        .foregroundStyle(DisbotTheme.textPrimary)

                    Text("当 Mac 上的 Agent 请求执行终端命令、修改敏感文件或发起外部操作时，会第一时间推送到这里")
                        .font(.system(size: 13))
                        .foregroundStyle(DisbotTheme.textSecondary)
                        .multilineTextAlignment(.center)
                        .lineSpacing(2)
                        .padding(.horizontal, 32)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.top, 110)
        }
        .refreshable {
            await store.refreshAll()
        }
    }

    // MARK: - Approval Card

    private func approvalCard(_ item: ApprovalItem) -> some View {
        let isBusy = busyIds.contains(item.id)

        return VStack(alignment: .leading, spacing: 11) {
            HStack(spacing: 8) {
                ProviderBadge(provider: item.provider, compact: true)

                Text(item.threadTitle.isEmpty ? "项目会话" : item.threadTitle)
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(DisbotTheme.textSecondary)
                    .lineLimit(1)

                Spacer()

                Text(DisbotFormat.relativeTime(item.createdAt))
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(DisbotTheme.textTertiary)
            }

            Text(item.title)
                .font(.system(size: 15, weight: .semibold))
                .tracking(-0.2)
                .foregroundStyle(DisbotTheme.textPrimary)

            if !item.commandOrPath.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    Text(item.commandOrPath)
                        .font(.system(size: 12.5, design: .monospaced))
                        .foregroundStyle(DisbotTheme.textPrimary)
                        .textSelection(.enabled)
                        .padding(.horizontal, 11)
                        .padding(.vertical, 9)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(DisbotTheme.surfaceWell, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                        .strokeBorder(DisbotTheme.hairline, lineWidth: 0.5)
                )
            }

            if !item.detail.isEmpty {
                Text(item.detail)
                    .font(.system(size: 12.5))
                    .foregroundStyle(DisbotTheme.textSecondary)
                    .lineSpacing(2.5)
            }

            HStack(spacing: 10) {
                Button {
                    handleDecision(item.id, approved: false)
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "xmark")
                            .font(.system(size: 11.5, weight: .bold))
                        Text("拒绝")
                            .font(.system(size: 13.5, weight: .semibold))
                    }
                    .foregroundStyle(DisbotTheme.danger)
                    .frame(maxWidth: .infinity)
                    .frame(height: 40)
                    .background(DisbotTheme.dangerSoft, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(DisbotTheme.danger.opacity(0.28), lineWidth: 0.5)
                    )
                }
                .buttonStyle(.plain)
                .disabled(isBusy)

                Button {
                    handleDecision(item.id, approved: true)
                } label: {
                    HStack(spacing: 6) {
                        if isBusy {
                            ProgressView()
                                .tint(DisbotTheme.primaryFillText)
                                .scaleEffect(0.75)
                        } else {
                            Image(systemName: "checkmark")
                                .font(.system(size: 11.5, weight: .bold))
                        }
                        Text(isBusy ? "执行中…" : "批准执行")
                            .font(.system(size: 13.5, weight: .semibold))
                    }
                    .foregroundStyle(DisbotTheme.primaryFillText)
                    .frame(maxWidth: .infinity)
                    .frame(height: 40)
                    .background(DisbotTheme.primaryFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(isBusy)
            }
            .padding(.top, 2)
        }
        .padding(14)
        .matteCard(cornerRadius: 15, borderColor: DisbotTheme.warning.opacity(0.26))
    }

    private func handleDecision(_ id: String, approved: Bool) {
        guard !busyIds.contains(id) else { return }
        busyIds.insert(id)
        if approved {
            DisbotHaptics.success()
        } else {
            DisbotHaptics.warning()
        }
        Task {
            await store.resolveApproval(id: id, approved: approved)
            busyIds.remove(id)
        }
    }
}
