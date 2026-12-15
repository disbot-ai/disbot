import SwiftUI
import UIKit

struct ChatDetailView: View {
    @EnvironmentObject var store: DisbotStore
    @Environment(\.dismiss) private var dismiss

    let threadId: String

    @State private var draftText: String = ""
    @State private var sending: Bool = false
    @State private var resolvingApprovalId: String?
    @FocusState private var composerFocused: Bool

    private var thread: ThreadSummary? {
        store.threads.first(where: { $0.id == threadId })
    }

    private var messages: [ChatMessageItem] {
        store.messagesByThread[threadId] ?? []
    }

    private var threadApprovals: [ApprovalItem] {
        store.approvals.filter { $0.threadId == threadId }
    }

    private var isRunning: Bool {
        if let t = thread, ["running", "streaming", "busy"].contains(t.status.lowercased()) {
            return true
        }
        return messages.last?.isStreaming == true
    }

    var body: some View {
        VStack(spacing: 0) {
            chatHeader

            if let pending = threadApprovals.first {
                inlineApprovalBanner(pending)
            }

            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 14) {
                        if messages.isEmpty {
                            emptyChatHint
                        } else {
                            ForEach(messages) { msg in
                                ChatMessageRow(message: msg)
                                    .id(msg.id)
                            }
                        }

                        Color.clear
                            .frame(height: 6)
                            .id("chat-bottom-anchor")
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 14)
                    .padding(.bottom, 12)
                }
                .scrollDismissesKeyboard(.interactively)
                .onChange(of: messages.count) { _, _ in
                    withAnimation(.easeOut(duration: 0.2)) {
                        proxy.scrollTo("chat-bottom-anchor", anchor: .bottom)
                    }
                }
                .onChange(of: messages.last?.text.count ?? 0) { _, _ in
                    proxy.scrollTo("chat-bottom-anchor", anchor: .bottom)
                }
                .onAppear {
                    proxy.scrollTo("chat-bottom-anchor", anchor: .bottom)
                }
            }

            composerBar
        }
        .background(DisbotTheme.bg.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .onAppear {
            store.selectThread(threadId)
        }
    }

    // MARK: - Header

    private var chatHeader: some View {
        HStack(spacing: 10) {
            Button {
                DisbotHaptics.light()
                dismiss()
            } label: {
                Image(systemName: "chevron.left")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(DisbotTheme.textPrimary)
                    .frame(width: 32, height: 32)
                    .background(DisbotTheme.surface, in: Circle())
                    .overlay(Circle().strokeBorder(DisbotTheme.hairline, lineWidth: 0.5))
            }
            .buttonStyle(.plain)

            VStack(alignment: .leading, spacing: 2) {
                Text(thread?.title.isEmpty == false ? thread!.title : "会话详情")
                    .font(.system(size: 14.5, weight: .semibold))
                    .tracking(-0.2)
                    .foregroundStyle(DisbotTheme.textPrimary)
                    .lineLimit(1)

                HStack(spacing: 6) {
                    if let t = thread {
                        ProviderBadge(provider: t.provider, compact: true)
                        Text(DisbotFormat.projectName(from: t.cwd))
                            .font(.system(size: 11.5))
                            .foregroundStyle(DisbotTheme.textTertiary)
                            .lineLimit(1)
                    }
                }
            }

            Spacer(minLength: 6)

            if isRunning {
                Button {
                    DisbotHaptics.warning()
                    Task { await store.stopThread(threadId: threadId) }
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "stop.fill")
                            .font(.system(size: 9))
                        Text("停止")
                            .font(.system(size: 12, weight: .semibold))
                    }
                    .foregroundStyle(DisbotTheme.danger)
                    .padding(.horizontal, 10)
                    .frame(height: 28)
                    .background(DisbotTheme.dangerSoft, in: Capsule())
                    .overlay(Capsule().strokeBorder(DisbotTheme.danger.opacity(0.3), lineWidth: 0.5))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .background(DisbotTheme.bg)
        .overlay(alignment: .bottom) {
            Rectangle()
                .fill(DisbotTheme.hairline)
                .frame(height: 0.5)
        }
    }

    // MARK: - Inline Pending Approval Banner

    private func inlineApprovalBanner(_ approval: ApprovalItem) -> some View {
        let busy = resolvingApprovalId == approval.id
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: "hand.raised.fill")
                    .font(.system(size: 11.5))
                    .foregroundStyle(DisbotTheme.warning)
                Text("需要审批：\(approval.title)")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(DisbotTheme.textPrimary)
                    .lineLimit(1)
                Spacer()
                if threadApprovals.count > 1 {
                    Text("共 \(threadApprovals.count) 项")
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(DisbotTheme.warning)
                }
            }

            if !approval.commandOrPath.isEmpty {
                Text(approval.commandOrPath)
                    .font(.system(size: 11.5, design: .monospaced))
                    .foregroundStyle(DisbotTheme.textSecondary)
                    .lineLimit(2)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 5)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(DisbotTheme.surfaceWell, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            }

            HStack(spacing: 8) {
                Button {
                    resolveInline(approval.id, approved: false)
                } label: {
                    Text("拒绝")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(DisbotTheme.danger)
                        .frame(maxWidth: .infinity)
                        .frame(height: 32)
                        .background(DisbotTheme.dangerSoft, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(busy)

                Button {
                    resolveInline(approval.id, approved: true)
                } label: {
                    Text(busy ? "处理中…" : "批准执行")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(DisbotTheme.primaryFillText)
                        .frame(maxWidth: .infinity)
                        .frame(height: 32)
                        .background(DisbotTheme.primaryFill, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(busy)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(DisbotTheme.surface)
        .overlay(alignment: .bottom) {
            Rectangle()
                .fill(DisbotTheme.warning.opacity(0.32))
                .frame(height: 0.75)
        }
    }

    // MARK: - Composer Bar (supports multi-line text & native iOS voice dictation)

    private var composerBar: some View {
        HStack(alignment: .bottom, spacing: 8) {
            TextField("发送指令给 Agent（支持语音听写）…", text: $draftText, axis: .vertical)
                .font(.system(size: 14.5))
                .foregroundStyle(DisbotTheme.textPrimary)
                .lineLimit(1...5)
                .focused($composerFocused)
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .background(DisbotTheme.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 18, style: .continuous)
                        .strokeBorder(
                            composerFocused ? DisbotTheme.signalRing : DisbotTheme.hairlineStrong,
                            lineWidth: 0.5
                        )
                )

            if isRunning && draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Button {
                    DisbotHaptics.warning()
                    Task { await store.stopThread(threadId: threadId) }
                } label: {
                    Image(systemName: "stop.fill")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(Color.white)
                        .frame(width: 36, height: 36)
                        .background(DisbotTheme.danger, in: Circle())
                }
                .buttonStyle(.plain)
            } else {
                let canSend = !draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !sending
                Button {
                    sendDraft()
                } label: {
                    Image(systemName: "arrow.up")
                        .font(.system(size: 15, weight: .bold))
                        .foregroundStyle(canSend ? DisbotTheme.primaryFillText : DisbotTheme.textTertiary)
                        .frame(width: 36, height: 36)
                        .background(
                            canSend ? DisbotTheme.primaryFill : DisbotTheme.surfaceElevated,
                            in: Circle()
                        )
                }
                .buttonStyle(.plain)
                .disabled(!canSend)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(DisbotTheme.bg)
        .overlay(alignment: .top) {
            Rectangle()
                .fill(DisbotTheme.hairline)
                .frame(height: 0.5)
        }
    }

    private var emptyChatHint: some View {
        VStack(spacing: 8) {
            Text("会话已就绪")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(DisbotTheme.textSecondary)
            Text("在下方输入任务指令，或点击键盘麦克风直接语音下达")
                .font(.system(size: 12.5))
                .foregroundStyle(DisbotTheme.textTertiary)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 48)
    }

    private func sendDraft() {
        let text = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !sending else { return }
        DisbotHaptics.light()
        draftText = ""
        sending = true
        Task {
            await store.sendMessage(threadId: threadId, text: text)
            sending = false
        }
    }

    private func resolveInline(_ id: String, approved: Bool) {
        resolvingApprovalId = id
        if approved {
            DisbotHaptics.success()
        } else {
            DisbotHaptics.warning()
        }
        Task {
            await store.resolveApproval(id: id, approved: approved)
            resolvingApprovalId = nil
        }
    }
}

// MARK: - Individual Chat Message / Tool Pill Row

private struct ChatMessageRow: View {
    let message: ChatMessageItem
    @State private var toolExpanded: Bool = false

    private var isUser: Bool {
        message.role.lowercased() == "user"
    }

    var body: some View {
        if let toolName = message.toolName, !toolName.isEmpty {
            toolPillView(toolName: toolName)
        } else if isUser {
            HStack {
                Spacer(minLength: 48)
                Text(message.text)
                    .font(.system(size: 14.5))
                    .foregroundStyle(DisbotTheme.textPrimary)
                    .textSelection(.enabled)
                    .padding(.horizontal, 13)
                    .padding(.vertical, 9)
                    .matteCard(cornerRadius: 16, background: DisbotTheme.surfaceElevated, borderColor: DisbotTheme.hairlineStrong)
            }
        } else {
            VStack(alignment: .leading, spacing: 6) {
                MarkdownMessageBody(text: message.text)

                if message.isStreaming {
                    HStack(spacing: 6) {
                        ProgressView()
                            .scaleEffect(0.65)
                            .tint(DisbotTheme.signal)
                        Text("正在生成…")
                            .font(.system(size: 11.5))
                            .foregroundStyle(DisbotTheme.textTertiary)
                    }
                    .padding(.top, 2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func toolPillView(toolName: String) -> some View {
        let status = (message.toolStatus ?? "").lowercased()
        let statusColor: Color = {
            switch status {
            case "running", "pending": return DisbotTheme.signal
            case "error", "failed": return DisbotTheme.danger
            default: return DisbotTheme.success
            }
        }()
        let hasDetail = !message.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty

        return VStack(alignment: .leading, spacing: 6) {
            Button {
                if hasDetail {
                    DisbotHaptics.light()
                    withAnimation(.easeOut(duration: 0.18)) {
                        toolExpanded.toggle()
                    }
                }
            } label: {
                HStack(spacing: 7) {
                    Image(systemName: "wrench.and.screwdriver")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(DisbotTheme.textSecondary)

                    Text(toolName)
                        .font(.system(size: 12, weight: .medium, design: .monospaced))
                        .foregroundStyle(DisbotTheme.textPrimary)
                        .lineLimit(1)

                    if let st = message.toolStatus, !st.isEmpty {
                        HStack(spacing: 4) {
                            Circle()
                                .fill(statusColor)
                                .frame(width: 5.5, height: 5.5)
                            Text(st)
                                .font(.system(size: 10.5, weight: .medium))
                                .foregroundStyle(DisbotTheme.textSecondary)
                        }
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(DisbotTheme.surfaceWell, in: Capsule())
                    }

                    Spacer(minLength: 4)

                    if hasDetail {
                        Image(systemName: toolExpanded ? "chevron.up" : "chevron.down")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(DisbotTheme.textTertiary)
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if toolExpanded && hasDetail {
                Text(message.text)
                    .font(.system(size: 11.5, design: .monospaced))
                    .foregroundStyle(DisbotTheme.textSecondary)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
                    .background(DisbotTheme.surfaceWell, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .padding([.horizontal, .bottom], 8)
            }
        }
        .matteCard(cornerRadius: 11, background: DisbotTheme.surface)
    }
}

// MARK: - Lightweight Markdown + Fenced Code Block Renderer

private struct MarkdownMessageBody: View {
    let text: String

    private enum Block: Identifiable {
        case prose(id: Int, text: String)
        case code(id: Int, language: String, content: String)

        var id: Int {
            switch self {
            case .prose(let id, _), .code(let id, _, _): return id
            }
        }
    }

    private var blocks: [Block] {
        var out: [Block] = []
        let lines = text.components(separatedBy: "\n")
        var inCode = false
        var codeLang = ""
        var buffer: [String] = []
        var nextId = 0

        for line in lines {
            if line.trimmingCharacters(in: .whitespaces).hasPrefix("```") {
                if inCode {
                    out.append(.code(id: nextId, language: codeLang, content: buffer.joined(separator: "\n")))
                    nextId += 1
                    buffer = []
                    codeLang = ""
                    inCode = false
                } else {
                    let proseText = buffer.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
                    if !proseText.isEmpty {
                        out.append(.prose(id: nextId, text: proseText))
                        nextId += 1
                    }
                    buffer = []
                    codeLang = String(line.trimmingCharacters(in: .whitespaces).dropFirst(3)).trimmingCharacters(in: .whitespaces)
                    inCode = true
                }
            } else {
                buffer.append(line)
            }
        }

        if !buffer.isEmpty {
            if inCode {
                out.append(.code(id: nextId, language: codeLang, content: buffer.joined(separator: "\n")))
            } else {
                let proseText = buffer.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
                if !proseText.isEmpty {
                    out.append(.prose(id: nextId, text: proseText))
                }
            }
        }
        return out
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(blocks) { block in
                switch block {
                case .prose(_, let prose):
                    if let attributed = try? AttributedString(
                        markdown: prose,
                        options: AttributedString.MarkdownParsingOptions(
                            interpretedSyntax: .inlineOnlyPreservingWhitespace
                        )
                    ) {
                        Text(attributed)
                            .font(.system(size: 14.5))
                            .foregroundStyle(DisbotTheme.textPrimary)
                            .lineSpacing(3.5)
                            .textSelection(.enabled)
                    } else {
                        Text(prose)
                            .font(.system(size: 14.5))
                            .foregroundStyle(DisbotTheme.textPrimary)
                            .lineSpacing(3.5)
                            .textSelection(.enabled)
                    }

                case .code(_, let lang, let content):
                    CodeBlockCard(language: lang, content: content)
                }
            }
        }
    }
}

private struct CodeBlockCard: View {
    let language: String
    let content: String
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(language.isEmpty ? "code" : language)
                    .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                    .foregroundStyle(DisbotTheme.textTertiary)
                Spacer()
                Button {
                    UIPasteboard.general.string = content
                    DisbotHaptics.light()
                    copied = true
                    Task {
                        try? await Task.sleep(nanoseconds: 1_500_000_000)
                        copied = false
                    }
                } label: {
                    Text(copied ? "已复制" : "复制")
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(copied ? DisbotTheme.success : DisbotTheme.textSecondary)
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(DisbotTheme.surfaceElevated)
            .overlay(alignment: .bottom) {
                Rectangle().fill(DisbotTheme.hairline).frame(height: 0.5)
            }

            ScrollView(.horizontal, showsIndicators: false) {
                Text(content)
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(DisbotTheme.textPrimary)
                    .textSelection(.enabled)
                    .padding(10)
            }
            .background(DisbotTheme.surfaceWell)
        }
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(DisbotTheme.hairline, lineWidth: 0.5)
        )
    }
}
