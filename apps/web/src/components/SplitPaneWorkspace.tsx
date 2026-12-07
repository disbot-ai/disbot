import { useRef, useState } from "react";
import type {
  ApprovalDecision,
  ApprovalRequest,
  EffortLevel,
  InlineReviewComment,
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
import { AgentChatPane } from "./AgentChatPane.js";
import { DiffReviewPane } from "./DiffReviewPane.js";
import { SurfaceLiveBody, type SurfaceViewState } from "./SurfaceViewport.js";

function threadDotClass(t: Thread | undefined): string {
  if (!t) return "dot-idle";
  if (t.attentionBucket === "needs_attention") return "dot-heat";
  if (t.attentionBucket === "running") return "dot-live";
  if (t.attentionBucket === "ready_for_review") return "dot-accent";
  return "dot-idle";
}

function getTabLabel(
  tab: TabItem,
  threadsById: Map<string, Thread>,
): { label: string; dot: string } {
  const thread = threadsById.get(tab.threadId);
  if (tab.kind === "chat") {
    return { label: thread?.title ?? "会话", dot: threadDotClass(thread) };
  }
  if (tab.kind === "diff") {
    return { label: `Diff · ${thread?.title ?? ""}`, dot: "dot-accent" };
  }
  const binding = thread?.surfaces.find((s) => s.bindingId === tab.bindingId);
  const label = binding ? (binding.kind === "browser" ? "Web 栏" : binding.title) : "Surface";
  const dot = binding?.controlOwner === "human" ? "dot-heat" : "dot-live";
  return { label, dot };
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
}

/**
 * Recursive Orca Split-Pane & Tab-Group Renderer:
 * - Horizontal & vertical nested splits with draggable resize dividers
 * - Drag any tab onto another pane's center (move) or edge (split left/right/top/bottom!)
 * - Unified 46px Apple Liquid Glass tab bar with Web, 软件, conditional Diff, Split, & Collapse
 */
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
      : { flex: "0 0 46px" }
    : secondCollapsed
      ? { flex: "1 1 0%" }
      : { flex: `${node.ratio} 1 0%` };

  const secondStyle = secondCollapsed
    ? isHorizontal
      ? { flex: "0 0 52px" }
      : { flex: "0 0 46px" }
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

  // Collapsed 52px vertical rail
  if (leaf.collapsed) {
    const info = activeTab
      ? getTabLabel(activeTab, threadsById)
      : { label: "已折叠", dot: "dot-idle" };
    const leafApprovalCount = activeThread
      ? approvals.filter((a) => a.threadId === activeThread.id && a.status === "pending").length
      : 0;
    return (
      <div
        className="chat-rail"
        style={{ width: "100%", minWidth: 52 }}
        onClick={() => props.onToggleLeafCollapse(leaf.id)}
        title={`点击展开：${info.label}`}
      >
        <span className={`status-dot ${info.dot}`} />
        <span className="chat-rail-title">{info.label}</span>
        {leafApprovalCount > 0 && <span className="count-badge">{leafApprovalCount}</span>}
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

  // Surface indicator state for active chat tab
  const browserSurfaces = activeThread?.surfaces.filter((s) => s.kind === "browser") ?? [];
  const appSurfaces = activeThread?.surfaces.filter((s) => s.kind !== "browser") ?? [];
  const webVisible = browserSurfaces.some(
    (s) => (surfaceStateByBinding[s.bindingId] ?? "popover") !== "hidden",
  );
  const appVisible = appSurfaces.some(
    (s) => (surfaceStateByBinding[s.bindingId] ?? "popover") !== "hidden",
  );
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
      {/* Unified 46px Orca Apple Liquid Glass Tab Bar */}
      <header className="pane-tabbar">
        {showSidebarExpand && (
          <button
            type="button"
            className="icon-toggle"
            onClick={props.onToggleSidebar}
            title="展开左侧边栏"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="1.75" y="2.5" width="12.5" height="11" rx="2.5" stroke="currentColor" strokeWidth="1.35" />
              <path d="M5.75 2.75V13.25" stroke="currentColor" strokeWidth="1.35" />
            </svg>
          </button>
        )}

        <div className="pane-tabs-scroll">
          {leaf.tabs.map((tab) => {
            const info = getTabLabel(tab, threadsById);
            const active = activeTab?.id === tab.id;
            return (
              <div
                key={tab.id}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData("application/x-disbot-tab", tab.id);
                  e.dataTransfer.effectAllowed = "move";
                }}
                onDragEnd={() => setDropZone(null)}
                className={`pane-tab ${active ? "active" : ""}`}
                onClick={() => props.onSelectTab(leaf.id, tab.id)}
                title={`${info.label}（可拖拽到边缘分屏）`}
              >
                <span className={`status-dot ${info.dot}`} />
                <span className="pane-tab-label">{info.label}</span>
                <button
                  type="button"
                  className="pane-tab-close"
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onCloseTab(tab);
                  }}
                  title="关闭标签"
                >
                  ×
                </button>
              </div>
            );
          })}

          <button
            type="button"
            className="icon-toggle"
            style={{ width: 28, height: 28, fontSize: 16 }}
            onClick={() => props.onOpenNewInLeaf(leaf.id)}
            title="在此栏新建会话标签"
          >
            +
          </button>
        </div>

        <div className="pane-tabbar-actions">
          {activeTab?.kind === "chat" && activeThread && (
            <>
              <button
                type="button"
                className={`surface-trigger ${webVisible ? "active" : ""}`}
                style={{ minHeight: 30, padding: "0 11px", fontSize: 12.5 }}
                onClick={() => props.onClickWeb(activeThread, leaf.id)}
                disabled={Boolean(webAttachingByThread[activeThread.id])}
                title="Web 栏（弹窗 ↔ 分屏展开 ↔ 隐藏）"
              >
                {browserSurfaces.length > 0 && <span className="status-dot dot-live" />}
                {webAttachingByThread[activeThread.id] ? "连接中..." : "Web"}
              </button>

              <button
                type="button"
                className={`surface-trigger ${appVisible ? "active" : ""}`}
                style={{ minHeight: 30, padding: "0 11px", fontSize: 12.5 }}
                onClick={() => props.onClickSoftware(activeThread, leaf.id)}
                title="软件栏（桌面 App / 终端 SSH / 远程桌面 / 手机）"
              >
                {appSurfaces.length > 0 && <span className="status-dot dot-live" />}
                软件{appSurfaces.length > 1 ? ` · ${appSurfaces.length}` : ""}
              </button>

              {hasDiff && (
                <button
                  type="button"
                  className="surface-trigger"
                  style={{ minHeight: 30, padding: "0 11px", fontSize: 12.5 }}
                  onClick={() => props.onOpenDiffInDrawer(activeThread.id)}
                  title="查看当前代码改动"
                >
                  Diff · {activeDiff!.files.length}
                </button>
              )}

              <button
                type="button"
                className="icon-toggle"
                onClick={() => props.onOpenNewInLeaf(leaf.id, "horizontal")}
                title="向右分屏（新建会话）"
              >
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <rect x="1.75" y="2.5" width="12.5" height="11" rx="2.2" stroke="currentColor" strokeWidth="1.3" />
                  <path d="M8 2.75V13.25" stroke="currentColor" strokeWidth="1.3" />
                </svg>
              </button>

              <button
                type="button"
                className="icon-toggle"
                onClick={() => props.onOpenNewInLeaf(leaf.id, "vertical")}
                title="向下分屏（新建会话）"
              >
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <rect x="1.75" y="2.5" width="12.5" height="11" rx="2.2" stroke="currentColor" strokeWidth="1.3" />
                  <path d="M2 8H14" stroke="currentColor" strokeWidth="1.3" />
                </svg>
              </button>

              <button
                type="button"
                className="icon-toggle"
                style={{ fontSize: 16 }}
                onClick={() => props.onToggleLeafCollapse(leaf.id)}
                title="缩起成 52px 竖轨"
              >
                −
              </button>
            </>
          )}

          {activeTab?.kind === "surface" && activeBinding && (
            <>
              {activeBinding.controlOwner === "human" ? (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ minHeight: 28, padding: "0 10px", fontSize: 12 }}
                  onClick={() =>
                    props.onSurfaceAction(activeBinding.bindingId, { type: "resume_agent" })
                  }
                >
                  交还 Agent
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ minHeight: 28, padding: "0 10px", fontSize: 12 }}
                  onClick={() =>
                    props.onSurfaceAction(activeBinding.bindingId, {
                      type: "handoff_to_human",
                      reason: "用户在展开分屏内接管操作",
                    })
                  }
                >
                  接管
                </button>
              )}

              {(activeBinding.kind === "browser" || activeBinding.kind === "desktop") && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ minHeight: 28, padding: "0 8px", fontSize: 12 }}
                  onClick={() =>
                    props.onSurfaceAction(activeBinding.bindingId, { type: "focus_native" })
                  }
                  title="切到本机原生窗口"
                >
                  ↗原生
                </button>
              )}

              <button
                type="button"
                className="btn btn-sm"
                style={{ minHeight: 28, padding: "0 10px", fontSize: 12 }}
                onClick={() => props.onShrinkSurfaceToPopover(activeBinding.bindingId)}
                title="缩回所属 AI 聊天框内的液态玻璃弹窗"
              >
                缩成弹窗
              </button>

              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ minHeight: 28, padding: "0 8px", fontSize: 12, color: "var(--text-3)" }}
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
              className="icon-toggle"
              style={{ position: "relative" }}
              onClick={props.onToggleRightDrawer}
              title="展开右侧 Inbox / Diff 面板"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <rect x="1.75" y="2.5" width="12.5" height="11" rx="2.5" stroke="currentColor" strokeWidth="1.35" />
                <path d="M10.25 2.75V13.25" stroke="currentColor" strokeWidth="1.35" />
              </svg>
              {inboxCount > 0 && (
                <span
                  style={{
                    position: "absolute",
                    top: 4,
                    right: 4,
                    width: 7,
                    height: 7,
                    borderRadius: "50%",
                    background: "var(--heat)",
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
            onHideSurface={props.onHideSurface}
            onSubscribeSurface={props.onSubscribeSurface}
            onUnsubscribeSurface={props.onUnsubscribeSurface}
            onSurfacePointer={props.onSurfacePointer}
            onSurfaceKey={props.onSurfaceKey}
            onSurfaceTerminalInput={props.onSurfaceTerminalInput}
            onSurfaceAction={props.onSurfaceAction}
          />
        )}

        {activeTab?.kind === "surface" && activeBinding && (
          <SurfaceLiveBody
            binding={activeBinding}
            frame={framesByBinding[activeBinding.bindingId] ?? null}
            terminalText={terminalByBinding[activeBinding.bindingId] ?? ""}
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
