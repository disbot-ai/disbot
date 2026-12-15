import SwiftUI

struct ThreadsTabView: View {
    @EnvironmentObject var store: DisbotStore

    @State private var searchText: String = ""
    @State private var showNewTaskSheet: Bool = false
    @State private var navigationPath = NavigationPath()

    private struct ProjectGroup: Identifiable {
        let id: String
        let projectName: String
        let cwd: String
        let threads: [ThreadSummary]
        let latestUpdatedAt: Double
    }

    private var groupedThreads: [ProjectGroup] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let filtered = store.threads.filter { t in
            guard !q.isEmpty else { return true }
            let hay = "\(t.title) \(t.provider) \(t.model ?? "") \(t.cwd)".lowercased()
            return hay.contains(q)
        }

        let byCwd = Dictionary(grouping: filtered, by: { $0.cwd })
        return byCwd.map { cwd, items in
            let sorted = items.sorted { $0.updatedAt > $1.updatedAt }
            return ProjectGroup(
                id: cwd.isEmpty ? "default" : cwd,
                projectName: DisbotFormat.projectName(from: cwd),
                cwd: cwd,
                threads: sorted,
                latestUpdatedAt: sorted.first?.updatedAt ?? 0
            )
        }
        .sorted { $0.latestUpdatedAt > $1.latestUpdatedAt }
    }

    private var recentProjectPaths: [String] {
        var seen = Set<String>()
        var result: [String] = []
        for t in store.threads.sorted(by: { $0.updatedAt > $1.updatedAt }) {
            let trimmed = t.cwd.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty, seen.insert(trimmed).inserted {
                result.append(trimmed)
            }
        }
        return Array(result.prefix(6))
    }

    var body: some View {
        NavigationStack(path: $navigationPath) {
            VStack(spacing: 0) {
                topActionStrip

                if groupedThreads.isEmpty {
                    emptyStateView
                } else {
                    ScrollView {
                        LazyVStack(spacing: 18) {
                            ForEach(groupedThreads) { group in
                                projectSection(group)
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.top, 12)
                        .padding(.bottom, 24)
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .refreshable {
                        await store.refreshAll()
                    }
                }
            }
            .background(DisbotTheme.bg.ignoresSafeArea())
            .navigationDestination(for: String.self) { threadId in
                ChatDetailView(threadId: threadId)
                    .environmentObject(store)
            }
            .toolbar(.hidden, for: .navigationBar)
            .sheet(isPresented: $showNewTaskSheet) {
                NewTaskSheet(recentPaths: recentProjectPaths) { newId in
                    store.selectThread(newId)
                    navigationPath.append(newId)
                }
                .environmentObject(store)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
            }
        }
    }

    // MARK: - Search & New Task Bar

    private var topActionStrip: some View {
        HStack(spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(DisbotTheme.textTertiary)

                TextField("搜索项目、会话或模型…", text: $searchText)
                    .font(.system(size: 14))
                    .foregroundStyle(DisbotTheme.textPrimary)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()

                if !searchText.isEmpty {
                    Button {
                        searchText = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: 13))
                            .foregroundStyle(DisbotTheme.textTertiary)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 11)
            .frame(height: 36)
            .background(DisbotTheme.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(DisbotTheme.hairline, lineWidth: 0.5)
            )

            Button {
                DisbotHaptics.light()
                showNewTaskSheet = true
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "plus")
                        .font(.system(size: 12, weight: .bold))
                    Text("新建任务")
                        .font(.system(size: 13, weight: .semibold))
                        .tracking(-0.1)
                }
                .foregroundStyle(DisbotTheme.primaryFillText)
                .padding(.horizontal, 12)
                .frame(height: 36)
                .background(DisbotTheme.primaryFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(DisbotTheme.bg)
    }

    // MARK: - Project Section

    private func projectSection(_ group: ProjectGroup) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: "folder")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(DisbotTheme.textTertiary)

                Text(group.projectName)
                    .font(.system(size: 12, weight: .semibold))
                    .tracking(-0.1)
                    .foregroundStyle(DisbotTheme.textSecondary)
                    .lineLimit(1)

                Text("\(group.threads.count)")
                    .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                    .foregroundStyle(DisbotTheme.textTertiary)
                    .padding(.horizontal, 5.5)
                    .padding(.vertical, 1.5)
                    .background(DisbotTheme.surfaceElevated, in: Capsule())

                Spacer()
            }
            .padding(.horizontal, 4)

            VStack(spacing: 0) {
                ForEach(Array(group.threads.enumerated()), id: \.element.id) { idx, thread in
                    threadRow(thread)

                    if idx < group.threads.count - 1 {
                        Rectangle()
                            .fill(DisbotTheme.hairline)
                            .frame(height: 0.5)
                            .padding(.leading, 34)
                    }
                }
            }
            .matteCard(cornerRadius: 14)
        }
    }

    private func threadRow(_ thread: ThreadSummary) -> some View {
        Button {
            DisbotHaptics.light()
            store.selectThread(thread.id)
            navigationPath.append(thread.id)
        } label: {
            HStack(spacing: 10) {
                ThreadStatusDot(status: thread.status)

                VStack(alignment: .leading, spacing: 5) {
                    Text(thread.title.isEmpty ? "未命名任务" : thread.title)
                        .font(.system(size: 14.5, weight: .medium))
                        .tracking(-0.2)
                        .foregroundStyle(DisbotTheme.textPrimary)
                        .lineLimit(1)

                    HStack(spacing: 6) {
                        ProviderBadge(provider: thread.provider, compact: true)

                        if let model = thread.model, !model.isEmpty {
                            Text(model)
                                .font(.system(size: 11, design: .monospaced))
                                .foregroundStyle(DisbotTheme.textTertiary)
                                .lineLimit(1)
                        }

                        Spacer(minLength: 4)

                        Text(DisbotFormat.relativeTime(thread.updatedAt))
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundStyle(DisbotTheme.textTertiary)
                    }
                }

                if thread.unreadApprovals > 0 {
                    Text("\(thread.unreadApprovals)")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(DisbotTheme.warning)
                        .padding(.horizontal, 6.5)
                        .padding(.vertical, 2.5)
                        .background(DisbotTheme.warningSoft, in: Capsule())
                        .overlay(Capsule().strokeBorder(DisbotTheme.warning.opacity(0.32), lineWidth: 0.5))
                }

                Image(systemName: "chevron.right")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(DisbotTheme.textTertiary)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 11)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    // MARK: - Empty State

    private var emptyStateView: some View {
        VStack(spacing: 12) {
            Spacer()
            Image(systemName: searchText.isEmpty ? "bubble.left.and.text.bubble.right" : "magnifyingglass")
                .font(.system(size: 26, weight: .light))
                .foregroundStyle(DisbotTheme.textTertiary)
                .frame(width: 52, height: 52)
                .matteCard(cornerRadius: 14)

            Text(searchText.isEmpty ? "还没有正在运行的会话" : "没有找到匹配的会话")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(DisbotTheme.textPrimary)

            Text(searchText.isEmpty ? "点击右上角「新建任务」直接向 Mac 上的 Claude / Codex / AGY 派活" : "试试更换关键词，或清空筛选条件")
                .font(.system(size: 13))
                .foregroundStyle(DisbotTheme.textSecondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 36)

            if searchText.isEmpty {
                Button {
                    DisbotHaptics.light()
                    showNewTaskSheet = true
                } label: {
                    Text("新建任务")
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(DisbotTheme.primaryFillText)
                        .padding(.horizontal, 18)
                        .frame(height: 38)
                        .background(DisbotTheme.primaryFill, in: Capsule())
                }
                .buttonStyle(.plain)
                .padding(.top, 4)
            }
            Spacer()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

// MARK: - New Task Sheet

private struct NewTaskSheet: View {
    @EnvironmentObject var store: DisbotStore
    @Environment(\.dismiss) private var dismiss

    let recentPaths: [String]
    let onCreated: (String) -> Void

    @State private var selectedProvider: String = "claude"
    @State private var cwdInput: String = ""
    @State private var promptInput: String = ""
    @State private var creating: Bool = false
    @State private var errorMsg: String?

    private let providers: [(id: String, label: String)] = [
        ("claude", "Claude"),
        ("codex", "Codex"),
        ("antigravity", "AGY"),
    ]

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("选择 Agent")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(DisbotTheme.textSecondary)

                        HStack(spacing: 8) {
                            ForEach(providers, id: \.id) { item in
                                let active = selectedProvider == item.id
                                Button {
                                    DisbotHaptics.light()
                                    selectedProvider = item.id
                                } label: {
                                    Text(item.label)
                                        .font(.system(size: 13.5, weight: active ? .semibold : .medium))
                                        .foregroundStyle(active ? DisbotTheme.primaryFillText : DisbotTheme.textSecondary)
                                        .frame(maxWidth: .infinity)
                                        .frame(height: 38)
                                        .background(
                                            active ? DisbotTheme.primaryFill : DisbotTheme.surface,
                                            in: RoundedRectangle(cornerRadius: 10, style: .continuous)
                                        )
                                        .overlay(
                                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                                .strokeBorder(active ? Color.clear : DisbotTheme.hairline, lineWidth: 0.5)
                                        )
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }

                    VStack(alignment: .leading, spacing: 8) {
                        Text("Mac 项目路径")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(DisbotTheme.textSecondary)

                        TextField("/Users/you/workspace", text: $cwdInput)
                            .font(.system(size: 13.5, design: .monospaced))
                            .foregroundStyle(DisbotTheme.textPrimary)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .padding(.horizontal, 12)
                            .frame(height: 40)
                            .background(DisbotTheme.surfaceWell, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .strokeBorder(DisbotTheme.hairlineStrong, lineWidth: 0.5)
                            )

                        if !recentPaths.isEmpty {
                            ScrollView(.horizontal, showsIndicators: false) {
                                HStack(spacing: 6) {
                                    ForEach(recentPaths, id: \.self) { path in
                                        let picked = cwdInput == path
                                        Button {
                                            DisbotHaptics.light()
                                            cwdInput = path
                                        } label: {
                                            Text(DisbotFormat.projectName(from: path))
                                                .font(.system(size: 11.5, weight: .medium))
                                                .foregroundStyle(picked ? DisbotTheme.signal : DisbotTheme.textSecondary)
                                                .padding(.horizontal, 10)
                                                .padding(.vertical, 5)
                                                .background(
                                                    picked ? DisbotTheme.signalSoft : DisbotTheme.surface,
                                                    in: Capsule()
                                                )
                                                .overlay(
                                                    Capsule().strokeBorder(
                                                        picked ? DisbotTheme.signalRing : DisbotTheme.hairline,
                                                        lineWidth: 0.5
                                                    )
                                                )
                                        }
                                        .buttonStyle(.plain)
                                    }
                                }
                            }
                        }
                    }

                    VStack(alignment: .leading, spacing: 8) {
                        Text("任务指令")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(DisbotTheme.textSecondary)

                        TextField("告诉 Agent 需要完成什么任务…", text: $promptInput, axis: .vertical)
                            .font(.system(size: 14.5))
                            .foregroundStyle(DisbotTheme.textPrimary)
                            .lineLimit(4...8)
                            .padding(12)
                            .background(DisbotTheme.surfaceWell, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    .strokeBorder(DisbotTheme.hairlineStrong, lineWidth: 0.5)
                            )
                    }

                    if let errorMsg {
                        Text(errorMsg)
                            .font(.system(size: 12.5))
                            .foregroundStyle(DisbotTheme.danger)
                    }

                    Button {
                        submit()
                    } label: {
                        HStack(spacing: 8) {
                            if creating {
                                ProgressView()
                                    .tint(DisbotTheme.primaryFillText)
                                    .scaleEffect(0.85)
                            }
                            Text(creating ? "正在创建…" : "创建并派发")
                                .font(.system(size: 15, weight: .semibold))
                        }
                        .foregroundStyle(DisbotTheme.primaryFillText)
                        .frame(maxWidth: .infinity)
                        .frame(height: 46)
                        .background(
                            DisbotTheme.primaryFill.opacity(canSubmit ? 1 : 0.4),
                            in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(!canSubmit || creating)
                }
                .padding(16)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(DisbotTheme.bg.ignoresSafeArea())
            .navigationTitle("新建 Agent 任务")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("取消") { dismiss() }
                        .foregroundStyle(DisbotTheme.textSecondary)
                }
            }
            .onAppear {
                if cwdInput.isEmpty, let first = recentPaths.first {
                    cwdInput = first
                }
            }
        }
    }

    private var canSubmit: Bool {
        !promptInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func submit() {
        let prompt = promptInput.trimmingCharacters(in: .whitespacesAndNewlines)
        let cwd = cwdInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !prompt.isEmpty, !creating else { return }
        DisbotHaptics.medium()
        creating = true
        errorMsg = nil
        Task {
            do {
                let newId = try await store.createThread(
                    provider: selectedProvider,
                    cwd: cwd,
                    prompt: prompt
                )
                DisbotHaptics.success()
                dismiss()
                onCreated(newId)
            } catch {
                errorMsg = error.localizedDescription
                DisbotHaptics.error()
            }
            creating = false
        }
    }
}
