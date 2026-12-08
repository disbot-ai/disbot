import { useRef, useState } from "react";
import type {
  ApprovalDecision,
  ApprovalRequest,
  EffortLevel,
  InlineReviewComment,
  ProviderId,
  ProviderStatus,
  StoredEvent,
  SurfaceBinding,
  SurfaceDeviceAction,
  SurfaceFrame,
  SurfaceKeyEvent,
  SurfacePointerEvent,
  Thread,
  WorkspaceDiff,
} from "@pilot/contracts";
import type { DropZone, LayoutNode, LeafPane, TabItem } from "../layoutTree.js";
import { AgentAvatar, SurfaceAvatar, threadAvatarTone } from "./AgentAvatar.js";
import { AgentChatPane } from "./AgentChatPane.js";
import { DiffReviewPane } from "./DiffReviewPane.js";
import {
  CloseIcon,
  ExternalLinkIcon,
  GitDiffIcon,
  GlobeIcon,
  MaximizeIcon,
  MinusIcon,
  MonitorIcon,
  PipFloatIcon,
  PlusIcon,
  SidebarLeftIcon,
  SidebarRightIcon,
  SplitHorizontalIcon,
  SplitVerticalIcon,
} from "./Icons.js";
import { SurfaceLiveBody, type SurfaceViewState } from "./SurfaceViewport.js";

function renderTabIcon(tab: TabItem, threadsById: Map<string, Thread>) {
  const thread = threadsById.get(tab.threadId);
  if (tab.kind === "chat") {
    return (
      <AgentAvatar
        provider={thread?.provider ?? "claude"}
        modelId={thread?.model}
        isPersonal={thread?.kind === "personal"}
        tone={threadAvatarTone(thread)}
        size="sm"
      />
    );
  }
  if (tab.kind === "diff") {
    return (
      <span className="agent-avatar agent-avatar-sm tone-completed" aria-hidden="true">
        <GitDiffIcon size={13} />
      </span>
    );
  }
  const binding = thread?.surfaces.find((s) => s.bindingId === tab.bindingId);
  return (
    <SurfaceAvatar
      kind={binding?.kind ?? "browser"}
      tone={binding?.controlOwner === "human" ? "attention" : "active"}
      size="sm"
    />
  );
}

function getTabLabel(tab: TabItem, threadsById: Map<string, Thread>): string {
  const thread = threadsById.get(tab.threadId);
  if (tab.kind === "chat") return thread?.title ?? "会话";
  if (tab.kind === "diff") return `Diff · ${thread?.title ?? ""}`;
  const binding = thread?.surfaces.find((s) => s.bindingId === tab.bindingId);
  return binding ? (binding.kind === "browser" ? "Web 栏" : binding.title) : "Surface";
}

export interface SplitPaneWorkspaceProps {
  node: LayoutNode;
  focusedLeafId: string | null;
  topLeftLeafId: string | null;
  topRightLeafId: string | null;
  sidebarCollapsed: boolean;
  rightDrawerOpen: boolean;
  inboxCount: number;
  threadsById: Map<string, Thread>;
  eventsByThread: Record<string, StoredEvent[]>;
  approvals: ApprovalRequest[];
  diffByThread: Record<string, WorkspaceDiff>;
  providers: ProviderStatus[];
  framesByBinding: Record<string, SurfaceFrame>;
  terminalByBinding: Record<string, string>;
  surfaceStateByBinding: Record<string, SurfaceViewState>;
  webAttachingByThread: Record<string, boolean>;
  onFocusLeaf: (leafId: string) => void;
  onSelectTab: (leafId: string, tabId: string) => void;
  onCloseTab: (tab: TabItem) => void;
  onToggleLeafCollapse: (leafId: string) => void;
  onResizeSplit: (splitId: string, ratio: number) => void;
  onDropTab: (tabId: string, targetLeafId: string, zone: DropZone) => void;
  onOpenNewInLeaf: (leafId: string, splitDirection?: "horizontal" | "vertical") => void;
  onToggleSidebar: () => void;
  onToggleRightDrawer: () => void;
  onOpenDiffInDrawer: (threadId: string) => void;
  onClickWeb: (thread: Thread, leafId: string) => void;
  onClickSoftware: (thread: Thread, leafId: string) => void;
  onExpandSurface: (threadId: string, bindingId: string, leafId: string) => void;
  onFullscreenSurface: (threadId: string, bindingId: string) => void;
  onShrinkSurfaceToPopover: (bindingId: string) => void;
  onHideSurface: (bindingId: string) => void;
  onDetachSurface: (bindingId: string) => Promise<void>;
  onSendMessage: (
    threadId: string,
    prompt: string,
    opts?: { model?: string; effort?: EffortLevel },
  ) => Promise<void>;
  onInterrupt: (threadId: string) => Promise<void>;
  onResolveApproval: (id: string, decision: ApprovalDecision) => Promise<void>;
  onRefreshDiff: (threadId: string) => Promise<void>;
  onSendReview: (
    threadId: string,
    comments: InlineReviewComment[],
    generalNote?: string,
  ) => Promise<void>;
  onCommit: (threadId: string, message: string) => Promise<void>;
  onMergeWorktree: (threadId: string, commitMessage: string) => Promise<void>;
  onSubscribeSurface: (bindingId: string) => void;
  onUnsubscribeSurface: (bindingId: string) => void;
  onSurfacePointer: (bindingId: string, event: SurfacePointerEvent) => void;
  onSurfaceKey: (bindingId: string, event: SurfaceKeyEvent) => void;
  onSurfaceTerminalInput: (bindingId: string, data: string) => void;
  onSurfaceAction: (bindingId: string, action: SurfaceDeviceAction) => void;
  onManageProviderAuth?: (provider: ProviderId) => void;
}

export function SplitPaneWorkspace(props: SplitPaneWorkspaceProps) {
  const { node } = props;
  const splitRef = useRef<HTMLDivElement>(null);
  const [draggingSplit, setDraggingSplit] = useState(false);

  if (node.type === "leaf") {
    return <LeafPaneView {...props} leaf={node} />;
  }

  const isHorizontal = node.direction === "horizontal";
  const firstCollapsed = node.first.type === "leaf" && Boolean(node.first.collapsed);
  const secondCollapsed = node.second.type === "leaf" && Boolean(node.second.collapsed);

  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const container = splitRef.current;
    if (!container) return;
    setDraggingSplit(true);
    const rect = container.getBoundingClientRect();
    const prevCursor = document.body.style.cursor;
    document.body.style.cursor = isHorizontal ? "col-resize" : "row-resize";

    const onMove = (ev: MouseEvent) => {
      const ratio = isHorizontal
        ? (ev.clientX - rect.left) / rect.width
        : (ev.clientY - rect.top) / rect.height;
      props.onResizeSplit(node.id, ratio);
    };

    const onUp = () => {
      setDraggingSplit(false);
      document.body.style.cursor = prevCursor;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const firstStyle = firstCollapsed
    ? isHorizontal
      ? { flex: "0 0 52px" }
      : { flex: "0 0 52px" }
    : secondCollapsed
      ? { flex: "1 1 0%" }
      : { flex: `${node.ratio} 1 0%` };

  const secondStyle = secondCollapsed
    ? isHorizontal
      ? { flex: "0 0 52px" }
      : { flex: "0 0 52px" }
    : firstCollapsed
      ? { flex: "1 1 0%" }
      : { flex: `${1 - node.ratio} 1 0%` };

  return (
    <div ref={splitRef} className={`split-node ${node.direction}`}>
      <div className="split-child" style={firstStyle}>
        <SplitPaneWorkspace {...props} node={node.first} />
      </div>
      <div
        className={`split-resizer ${node.direction} ${draggingSplit ? "dragging" : ""}`}
        onMouseDown={startDrag}
      />
      <div className="split-child" style={secondStyle}>
        <SplitPaneWorkspace {...props} node={node.second} />
      </div>
    </div>
  );
}

function LeafPaneView(props: SplitPaneWorkspaceProps & { leaf: LeafPane }) {
  const {
    leaf,
    focusedLeafId,
    topLeftLeafId,
    topRightLeafId,
    sidebarCollapsed,
    rightDrawerOpen,
    inboxCount,
    threadsById,
    eventsByThread,
    approvals,
    diffByThread,
    providers,
    framesByBinding,
    terminalByBinding,
    surfaceStateByBinding,
    webAttachingByThread,
  } = props;

  const paneRef = useRef<HTMLElement>(null);
  const [dropZone, setDropZone] = useState<DropZone | null>(null);

  const activeTab = leaf.tabs.find((t) => t.id === leaf.activeTabId) ?? leaf.tabs[0] ?? null;
  const activeThread = activeTab ? threadsById.get(activeTab.threadId) : undefined;
  const activeDiff = activeThread ? diffByThread[activeThread.id] ?? null : null;
  const activeBinding: SurfaceBinding | undefined =
    activeTab?.kind === "surface"
      ? activeThread?.surfaces.find((s) => s.bindingId === activeTab.bindingId)
      : undefined;

  if (leaf.collapsed) {
    const label = activeTab ? getTabLabel(activeTab, threadsById) : "已折叠";
    const leafApprovalCount = activeThread
      ? approvals.filter((a) => a.threadId === activeThread.id && a.status === "pending").length
      : 0;
    return (
      <div
        className="chat-rail"
        style={{ width: "100%", minWidth: 52 }}
        onClick={() => props.onToggleLeafCollapse(leaf.id)}
        title={`点击展开：${label}`}
      >
        {activeTab && renderTabIcon(activeTab, threadsById)}
        <span className="chat-rail-title">{label}</span>
        {leafApprovalCount > 0 && <span className="count-pill">{leafApprovalCount}</span>}
      </div>
    );
  }

  const isFocused = focusedLeafId === leaf.id;
  const showSidebarExpand = sidebarCollapsed && topLeftLeafId === leaf.id;
  const showDrawerExpand = !rightDrawerOpen && topRightLeafId === leaf.id;

  const handleDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("application/x-disbot-tab")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const rect = paneRef.current?.getBoundingClientRect();
    if (!rect) return;
    const relX = (e.clientX - rect.left) / rect.width;
    const relY = (e.clientY - rect.top) / rect.height;
    if (relX > 0.72) setDropZone("right");
    else if (relX < 0.22) setDropZone("left");
    else if (relY > 0.72) setDropZone("bottom");
    else if (relY < 0.22 && e.clientY - rect.top > 46) setDropZone("top");
    else setDropZone("center");
  };

  const handleDrop = (e: React.DragEvent) => {
    const tabId = e.dataTransfer.getData("application/x-disbot-tab");
    if (tabId && dropZone) {
      e.preventDefault();
      props.onDropTab(tabId, leaf.id, dropZone);
    }
    setDropZone(null);
  };

  const browserSurfaces = activeThread?.surfaces.filter((s) => s.kind === "browser") ?? [];
  const appSurfaces = activeThread?.surfaces.filter((s) => s.kind !== "browser") ?? [];
  const webVisible = browserSurfaces.some(
    (s) => (surfaceStateByBinding[s.bindingId] ?? "popover") !== "hidden",
  );
  const appVisible = appSurfaces.some(
    (s) => (surfaceStateByBinding[s.bindingId] ?? "popover") !== "hidden",
  );
  const webAiLive = browserSurfaces.some((s) => s.controlOwner === "agent");
  const appAiLive = appSurfaces.some((s) => s.controlOwner === "agent");
  const hasDiff = Boolean(activeDiff && activeDiff.files.length > 0);

  return (
    <section
      ref={paneRef}
      className={`pane-leaf ${isFocused ? "focused" : ""}`}
      onMouseDown={() => props.onFocusLeaf(leaf.id)}
      onDragOver={handleDragOver}
      onDragLeave={(e) => {
        if (!paneRef.current?.contains(e.relatedTarget as Node | null)) {
          setDropZone(null);
        }
      }}
      onDrop={handleDrop}
    >
      {/* Flush 42px Orca × Intent Architectural Tab Bar */}
      <header className="pane-tabbar">
        {showSidebarExpand && (
          <button
            type="button"
            className="icon-btn"
            onClick={props.onToggleSidebar}
            title="展开左侧边栏"
          >
            <SidebarLeftIcon size={16} />
          </button>
        )}

        <div className="pane-tabs-scroll">
          {leaf.tabs.map((tab) => {
            const label = getTabLabel(tab, threadsById);
            const active = activeTab?.id === tab.id;
            const tabRunning =
              tab.kind === "chat" && threadsById.get(tab.threadId)?.status === "running";
            return (
              <div
                key={tab.id}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData("application/x-disbot-tab", tab.id);
                  e.dataTransfer.effectAllowed = "move";
                }}
                onDragEnd={() => setDropZone(null)}
                className={`pane-tab ${active ? "active" : ""} ${tabRunning ? "is-running" : ""}`}
                onClick={() => props.onSelectTab(leaf.id, tab.id)}
                title={`${label}（可拖拽到边缘分屏）`}
              >
                {renderTabIcon(tab, threadsById)}
                <span className="pane-tab-label">{label}</span>
                {tabRunning && (
                  <span
                    className="ai-wave-bars"
                    style={{ color: "var(--liquid-run-ink)" }}
                    aria-hidden="true"
                  >
                    <i />
                    <i />
                    <i />
                  </span>
                )}
                <button
                  type="button"
                  className="pane-tab-close"
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onCloseTab(tab);
                  }}
                  title="关闭标签"
                >
                  <CloseIcon size={12} />
                </button>
              </div>
            );
          })}

          <button
            type="button"
            className="icon-btn"
            style={{ width: 28, height: 28 }}
            onClick={() => props.onOpenNewInLeaf(leaf.id)}
            title="在此栏新建会话标签"
          >
            <PlusIcon size={14} />
          </button>
        </div>

        <div className="pane-tabbar-actions">
          {activeTab?.kind === "chat" && activeThread && (
            <>
              <button
                type="button"
                className={`surface-chip ${webVisible ? "active" : ""}`}
                onClick={() => props.onClickWeb(activeThread, leaf.id)}
                disabled={Boolean(webAttachingByThread[activeThread.id])}
                title="Web 栏（浮窗 ↔ 分屏展开 ↔ 全屏 ↔ 隐藏）"
              >
                <GlobeIcon size={14} />
                <span>{webAttachingByThread[activeThread.id] ? "连接中..." : "Web"}</span>
                {webAiLive && <span className="surface-chip-live-dot" aria-hidden="true" />}
              </button>

              <button
                type="button"
                className={`surface-chip ${appVisible ? "active" : ""}`}
                onClick={() => props.onClickSoftware(activeThread, leaf.id)}
                title="CUA 桌面软件 / 终端 SSH / 远程桌面 / 手机（浮窗 ↔ 分屏展开 ↔ 全屏 ↔ 隐藏）"
              >
                <MonitorIcon size={14} />
                <span>CUA{appSurfaces.length > 1 ? ` · ${appSurfaces.length}` : ""}</span>
                {appAiLive && <span className="surface-chip-live-dot" aria-hidden="true" />}
              </button>

              {hasDiff && (
                <button
                  type="button"
                  className="surface-chip"
                  onClick={() => props.onOpenDiffInDrawer(activeThread.id)}
                  title="查看当前代码改动"
                >
                  <GitDiffIcon size={13} />
                  <span className="diff-stat-add tabular">+{activeDiff!.totalAdditions}</span>
                  <span className="diff-stat-del tabular">-{activeDiff!.totalDeletions}</span>
                </button>
              )}

              <button
                type="button"
                className="icon-btn"
                onClick={() => props.onOpenNewInLeaf(leaf.id, "horizontal")}
                title="向右分屏（新建会话）"
              >
                <SplitHorizontalIcon size={15} />
              </button>

              <button
                type="button"
                className="icon-btn"
                onClick={() => props.onOpenNewInLeaf(leaf.id, "vertical")}
                title="向下分屏（新建会话）"
              >
                <SplitVerticalIcon size={15} />
              </button>

              <button
                type="button"
                className="icon-btn"
                onClick={() => props.onToggleLeafCollapse(leaf.id)}
                title="缩起成 52px 竖轨"
              >
                <MinusIcon size={15} />
              </button>
            </>
          )}

          {activeTab?.kind === "surface" && activeBinding && activeThread && (
            <>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => props.onFullscreenSurface(activeThread.id, activeBinding.bindingId)}
                title="全屏展开为独立应用，直接在里面工作"
              >
                <MaximizeIcon size={13} />
                <span>全屏展开</span>
              </button>

              {(activeBinding.kind === "browser" || activeBinding.kind === "desktop") && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() =>
                    props.onSurfaceAction(activeBinding.bindingId, { type: "focus_native" })
                  }
                  title="切到本机原生窗口"
                >
                  <ExternalLinkIcon size={13} />
                  <span>原生</span>
                </button>
              )}

              <button
                type="button"
                className="btn btn-sm"
                onClick={() => props.onShrinkSurfaceToPopover(activeBinding.bindingId)}
                title="缩回所属 AI 聊天框内的可拖拽浮窗"
              >
                <PipFloatIcon size={13} />
                <span>缩成浮窗</span>
              </button>

              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ color: "var(--text-3)" }}
                onClick={() => props.onDetachSurface(activeBinding.bindingId)}
                title="彻底断开连接"
              >
                断开
              </button>
            </>
          )}

          {showDrawerExpand && (
            <button
              type="button"
              className="icon-btn"
              style={{ position: "relative" }}
              onClick={props.onToggleRightDrawer}
              title="展开右侧 Inbox / Diff 面板"
            >
              <SidebarRightIcon size={16} />
              {inboxCount > 0 && (
                <span
                  style={{
                    position: "absolute",
                    top: 3,
                    right: 3,
                    width: 6,
                    height: 6,
                    borderRadius: 2,
                    background: "var(--attention)",
                  }}
                />
              )}
            </button>
          )}
        </div>
      </header>

      <div className="pane-body">
        {activeTab?.kind === "chat" && activeThread && (
          <AgentChatPane
            thread={activeThread}
            events={eventsByThread[activeThread.id] ?? []}
            approvals={approvals.filter(
              (a) => a.threadId === activeThread.id && a.status === "pending",
            )}
            providers={providers}
            framesByBinding={framesByBinding}
            terminalByBinding={terminalByBinding}
            surfaceStateByBinding={surfaceStateByBinding}
            onSendMessage={(p, opts) => props.onSendMessage(activeThread.id, p, opts)}
            onInterrupt={() => props.onInterrupt(activeThread.id)}
            onResolveApproval={props.onResolveApproval}
            onExpandSurface={(bindingId) =>
              props.onExpandSurface(activeThread.id, bindingId, leaf.id)
            }
            onFullscreenSurface={(bindingId) =>
              props.onFullscreenSurface(activeThread.id, bindingId)
            }
            onHideSurface={props.onHideSurface}
            onSubscribeSurface={props.onSubscribeSurface}
            onUnsubscribeSurface={props.onUnsubscribeSurface}
            onSurfacePointer={props.onSurfacePointer}
            onSurfaceKey={props.onSurfaceKey}
            onSurfaceTerminalInput={props.onSurfaceTerminalInput}
            onSurfaceAction={props.onSurfaceAction}
            onManageProviderAuth={props.onManageProviderAuth}
          />
        )}

        {activeTab?.kind === "surface" && activeBinding && (
          <SurfaceLiveBody
            binding={activeBinding}
            frame={framesByBinding[activeBinding.bindingId] ?? null}
            terminalText={terminalByBinding[activeBinding.bindingId] ?? ""}
            isAgentRunning={activeThread?.status === "running"}
            onStopAgent={() => activeThread && void props.onInterrupt(activeThread.id)}
            onSubscribe={props.onSubscribeSurface}
            onUnsubscribe={props.onUnsubscribeSurface}
            onPointer={props.onSurfacePointer}
            onKey={props.onSurfaceKey}
            onTerminalInput={props.onSurfaceTerminalInput}
            onAction={props.onSurfaceAction}
          />
        )}

        {activeTab?.kind === "diff" && activeThread && (
          <DiffReviewPane
            thread={activeThread}
            diff={activeDiff}
            onRefresh={() => props.onRefreshDiff(activeThread.id)}
            onSendReview={(comments, note) => props.onSendReview(activeThread.id, comments, note)}
            onCommit={(msg) => props.onCommit(activeThread.id, msg)}
            onMergeWorktree={(msg) => props.onMergeWorktree(activeThread.id, msg)}
          />
        )}
      </div>

      {dropZone && <div className={`pane-drop-overlay ${dropZone}`} />}
    </section>
  );
}
