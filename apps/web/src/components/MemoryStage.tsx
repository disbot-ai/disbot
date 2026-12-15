import { useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  type ExtensionHarness,
  type MemorySnapshot,
} from "../api.js";
import type { ActiveExtensionSelection } from "./ExtensionsStage.js";
import {
  CloseIcon,
  HarnessBrandIcon,
  MemoryIcon,
  PlusIcon,
  RefreshIcon,
  SidebarLeftIcon,
} from "./Icons.js";
import {
  applyCaretAnchorToTextarea,
  autoSizeTextarea,
  locateMarkdownClick,
  type PreviewClickAnchor,
} from "../utils/markdownCaret.js";
import { MarkdownContent } from "./MarkdownContent.js";

type MemorySelection = Extract<
  ActiveExtensionSelection,
  { kind: "memory-shared" | "memory-item" | "memory-create" }
>;

interface MemoryStageProps {
  selection: MemorySelection;
  snapshot: MemorySnapshot | null;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onSnapshotUpdated: (snapshot: MemorySnapshot) => void;
  onSelectExtension: (sel: ActiveExtensionSelection) => void;
  onClose: () => void;
}

const MEMORY_HARNESS_META: Array<{
  id: ExtensionHarness;
  name: string;
  targetFile: string;
}> = [
  { id: "claude", name: "Claude Code", targetFile: "~/.claude/CLAUDE.md" },
  { id: "codex", name: "Codex", targetFile: "~/.codex/AGENTS.md" },
  { id: "antigravity", name: "Antigravity", targetFile: "~/.gemini/config/GEMINI.md" },
];

function shortenHome(p: string): string {
  return p.replace(/^\/Users\/[^/]+/, "~");
}

function stripFrontmatter(md: string): string {
  const m = /^---\s*\r?\n[\s\S]*?\r?\n---\s*\r?\n?/.exec(md);
  return m ? md.slice(m[0].length) : md;
}

function formatDate(ts: number): string {
  if (!ts) return "";
  try {
    return new Date(ts).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function MemoryStage({
  selection,
  snapshot,
  sidebarCollapsed,
  onToggleSidebar,
  onSnapshotUpdated,
  onSelectExtension,
  onClose,
}: MemoryStageProps) {
  const [rawMd, setRawMd] = useState("");
  const [savedMd, setSavedMd] = useState("");
  const [loading, setLoading] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingCaretRef = useRef<PreviewClickAnchor | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  useEffect(() => {
    if (!editMode) return;
    window.requestAnimationFrame(() => {
      const ta = editorRef.current;
      if (!ta) return;
      const anchor = pendingCaretRef.current;
      pendingCaretRef.current = null;
      if (anchor) {
        applyCaretAnchorToTextarea(ta, anchor);
      } else {
        autoSizeTextarea(ta);
        ta.focus();
      }
    });
  }, [editMode]);

  useEffect(() => {
    if (editMode) autoSizeTextarea(editorRef.current);
  }, [editMode, rawMd]);

  const handlePreviewClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest("a, button")) return;
    if (window.getSelection()?.toString().trim()) return;
    pendingCaretRef.current = locateMarkdownClick(rawMd, e.clientX, e.clientY, target);
    setEditMode(true);
  };
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Create form state
  const [createTarget, setCreateTarget] = useState<"shared" | "antigravity-rule">("shared");
  const [createTitle, setCreateTitle] = useState("");
  const [createBody, setCreateBody] = useState("");
  const [createHarnesses, setCreateHarnesses] = useState<ExtensionHarness[]>([
    "claude",
    "codex",
    "antigravity",
  ]);

  const activeItem = useMemo(() => {
    if (selection.kind !== "memory-item" || !snapshot) return null;
    return snapshot.items.find((i) => i.filePath === selection.filePath) ?? null;
  }, [selection, snapshot]);

  const targetFilePath =
    selection.kind === "memory-shared"
      ? snapshot?.shared.canonicalPath ?? null
      : selection.kind === "memory-item"
        ? selection.filePath
        : null;

  useEffect(() => {
    setErrorMsg(null);
    setNoticeMsg(null);
    setConfirmDelete(false);
    setEditMode(false);
  }, [selection.kind, selection.kind === "memory-item" ? selection.filePath : ""]);

  useEffect(() => {
    if (selection.kind !== "memory-create") return;
    setCreateTitle("");
    setCreateBody("");
    if (selection.presetHarness === "antigravity") {
      setCreateTarget("shared");
      setCreateHarnesses(["antigravity"]);
    } else if (selection.presetHarness) {
      setCreateTarget("shared");
      setCreateHarnesses([selection.presetHarness]);
    } else {
      setCreateTarget("shared");
      setCreateHarnesses(["claude", "codex", "antigravity"]);
    }
  }, [selection.kind, selection.kind === "memory-create" ? selection.presetHarness : ""]);

  useEffect(() => {
    if (!targetFilePath) {
      setRawMd("");
      setSavedMd("");
      return;
    }
    let cancelled = false;
    setLoading(true);
    setErrorMsg(null);
    api
      .readMemoryContent(targetFilePath)
      .then((res) => {
        if (cancelled) return;
        setRawMd(res.content);
        setSavedMd(res.content);
        if (selection.kind === "memory-shared" && !snapshot?.shared.exists) {
          setEditMode(true);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setErrorMsg(err instanceof Error ? err.message : "读取记忆文件失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [targetFilePath, selection.kind]);

  const flashNotice = (msg: string) => {
    setNoticeMsg(msg);
    window.setTimeout(() => {
      setNoticeMsg((cur) => (cur === msg ? null : cur));
    }, 2600);
  };

  const handleToggleSharedHarness = async (harness: ExtensionHarness, currentlyLinked: boolean) => {
    setBusyKey(`shared:${harness}`);
    setErrorMsg(null);
    try {
      const next = await api.syncSharedMemory({
        targetHarness: harness,
        enabled: !currentlyLinked,
      });
      onSnapshotUpdated(next);
      const label = MEMORY_HARNESS_META.find((h) => h.id === harness)?.name ?? harness;
      flashNotice(!currentlyLinked ? `已同步给 ${label}` : `已解除 ${label} 软链接`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "同步全局共享记忆失败");
    } finally {
      setBusyKey(null);
    }
  };

  const handleSave = async () => {
    if (!targetFilePath) return;
    setBusyKey("save");
    setErrorMsg(null);
    try {
      const res = await api.saveMemoryContent(targetFilePath, rawMd);
      setSavedMd(rawMd);
      onSnapshotUpdated({ shared: res.shared, items: res.items });
      flashNotice("已保存到本机文件");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "保存失败");
    } finally {
      setBusyKey(null);
    }
  };

  const handlePromoteToShared = async () => {
    if (!activeItem) return;
    setBusyKey("promote");
    setErrorMsg(null);
    try {
      const res = await api.promoteMemoryToShared({
        filePath: activeItem.filePath,
        title: activeItem.projectLabel
          ? `${activeItem.projectLabel} · ${activeItem.name}`
          : activeItem.name,
      });
      onSnapshotUpdated(res.snapshot);
      flashNotice("已同步到全局共享记忆（~/.agents/MEMORY.md）");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "同步到全局共享失败");
    } finally {
      setBusyKey(null);
    }
  };

  const handleSyncToProjectAgents = async () => {
    if (!activeItem?.projectRoot) return;
    setBusyKey("sync-project");
    setErrorMsg(null);
    try {
      const res = await api.syncMemoryToProject({
        filePath: activeItem.filePath,
        projectRoot: activeItem.projectRoot,
        title: activeItem.name,
      });
      onSnapshotUpdated(res.snapshot);
      flashNotice(`已写入 ${shortenHome(res.targetFile)}（Codex / AGY 均可读取）`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "同步到项目 AGENTS.md 失败");
    } finally {
      setBusyKey(null);
    }
  };

  const handleDelete = async () => {
    if (!activeItem) return;
    setBusyKey("delete");
    setErrorMsg(null);
    try {
      const res = await api.deleteMemoryFile(activeItem.filePath);
      const nextSnap: MemorySnapshot = { shared: res.shared, items: res.items };
      onSnapshotUpdated(nextSnap);
      setConfirmDelete(false);
      onSelectExtension({ kind: "memory-shared" });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "删除失败");
    } finally {
      setBusyKey(null);
    }
  };

  const handleSubmitCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createTitle.trim() || !createBody.trim()) {
      setErrorMsg("请填写记忆标题与内容");
      return;
    }
    setBusyKey("create");
    setErrorMsg(null);
    try {
      const res = await api.createMemory({
        target: createTarget,
        title: createTitle.trim(),
        body: createBody.trim(),
        harnesses: createTarget === "shared" ? createHarnesses : undefined,
      });
      onSnapshotUpdated(res.snapshot);
      if (createTarget === "shared") {
        onSelectExtension({ kind: "memory-shared" });
      } else {
        onSelectExtension({ kind: "memory-item", filePath: res.filePath });
      }
      flashNotice("已写入本机记忆");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "新建记忆失败");
    } finally {
      setBusyKey(null);
    }
  };

  const isDirty = rawMd !== savedMd;

  const headerTitle =
    selection.kind === "memory-shared"
      ? "全局共享记忆"
      : selection.kind === "memory-create"
        ? "新增记忆"
        : activeItem?.name ?? "Memory";

  const headerTag =
    selection.kind === "memory-shared"
      ? "~/.agents/MEMORY.md"
      : selection.kind === "memory-create"
        ? "原厂写入"
        : activeItem?.projectLabel
          ? activeItem.projectLabel
          : activeItem?.category?.toUpperCase() ?? "MEMORY";

  return (
    <div className="ext-stage">
      <header className="ext-stage-bar">
        <div className="ext-stage-bar-left">
          {sidebarCollapsed && (
            <button
              type="button"
              className="icon-btn"
              onClick={onToggleSidebar}
              title="展开左侧边栏"
            >
              <SidebarLeftIcon size={16} />
            </button>
          )}
          <span className="ext-stage-kind-icon" aria-hidden="true">
            {selection.kind === "memory-item" && activeItem && activeItem.harness !== "shared" ? (
              <HarnessBrandIcon provider={activeItem.harness} size={15} />
            ) : (
              <MemoryIcon size={15} />
            )}
          </span>
          <span className="ext-stage-title">{headerTitle}</span>
          <span className="ext-mono-tag">{headerTag}</span>
          {noticeMsg && <span className="ext-notice-pill">{noticeMsg}</span>}
        </div>

        <div className="ext-stage-bar-actions">
          {selection.kind !== "memory-create" && (
            <>
              <div className="ext-seg" role="tablist" aria-label="记忆视图模式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={!editMode}
                  className={`ext-seg-btn ${!editMode ? "active" : ""}`}
                  onClick={() => setEditMode(false)}
                >
                  预览
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={editMode}
                  className={`ext-seg-btn ${editMode ? "active" : ""}`}
                  onClick={() => setEditMode(true)}
                >
                  编辑{isDirty ? " *" : ""}
                </button>
              </div>
              {editMode && (
                <button
                  type="button"
                  className="btn btn-sm ext-btn-signal"
                  disabled={!isDirty || busyKey === "save"}
                  onClick={() => void handleSave()}
                >
                  {busyKey === "save" ? "保存中…" : "保存"}
                </button>
              )}
              {selection.kind === "memory-item" &&
                activeItem &&
                !["global:claude", "global:codex", "global:antigravity"].includes(activeItem.id) &&
                (confirmDelete ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm ext-btn-danger"
                      disabled={busyKey === "delete"}
                      onClick={() => void handleDelete()}
                    >
                      {busyKey === "delete" ? "删除中…" : "确认删除"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setConfirmDelete(false)}
                    >
                      取消
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setConfirmDelete(true)}
                    title="从本机删除该记忆文件"
                  >
                    删除
                  </button>
                ))}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onSelectExtension({ kind: "memory-create" })}
              >
                <PlusIcon size={13} />
                <span>新增记忆</span>
              </button>
            </>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            title="返回工作区"
            aria-label="关闭记忆视图"
          >
            <CloseIcon size={14} />
          </button>
        </div>
      </header>

      <div className="ext-stage-body">
        {errorMsg && (
          <div className="ext-error-banner" role="alert">
            <span>{errorMsg}</span>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 22, height: 22 }}
              onClick={() => setErrorMsg(null)}
            >
              <CloseIcon size={11} />
            </button>
          </div>
        )}

        {selection.kind === "memory-create" ? (
          <form className="ext-form" onSubmit={(e) => void handleSubmitCreate(e)}>
            <div className="ext-section-head">
              <div>
                <div className="ext-section-title">新增长期记忆 / 全局规则</div>
                <div className="ext-section-sub">
                  写入共享记忆后，已开启软链接的所有 Harness 都会在新会话自动读取，不再重复交代。
                </div>
              </div>
            </div>

            <div className="ext-field">
              <span className="ext-field-label">写入位置</span>
              <div className="ext-seg" style={{ alignSelf: "flex-start" }}>
                <button
                  type="button"
                  className={`ext-seg-btn ${createTarget === "shared" ? "active" : ""}`}
                  onClick={() => setCreateTarget("shared")}
                >
                  全局共享记忆（~/.agents/MEMORY.md）
                </button>
                <button
                  type="button"
                  className={`ext-seg-btn ${createTarget === "antigravity-rule" ? "active" : ""}`}
                  onClick={() => setCreateTarget("antigravity-rule")}
                >
                  Antigravity 独立规则（~/.gemini/config/rules）
                </button>
              </div>
            </div>

            <label className="ext-field">
              <span className="ext-field-label">记忆主题 / 标题</span>
              <input
                className="ext-input"
                value={createTitle}
                onChange={(e) => setCreateTitle(e.target.value)}
                placeholder="例如：代码风格与发版规范 / 我的开发环境说明"
                required
              />
            </label>

            {createTarget === "shared" && (
              <div className="ext-field">
                <span className="ext-field-label">同时软链接同步给哪些 Harness</span>
                <div className="ext-harness-row">
                  {MEMORY_HARNESS_META.map((h) => {
                    const checked = createHarnesses.includes(h.id);
                    return (
                      <button
                        key={h.id}
                        type="button"
                        className={`ext-harness-chip ${checked ? "active" : ""}`}
                        onClick={() =>
                          setCreateHarnesses((prev) =>
                            prev.includes(h.id) ? prev.filter((x) => x !== h.id) : [...prev, h.id],
                          )
                        }
                      >
                        <HarnessBrandIcon provider={h.id} size={15} />
                        <span className="ext-harness-chip-text">
                          <span className="ext-harness-chip-name">{h.name}</span>
                          <span className="ext-harness-chip-sub">{h.targetFile}</span>
                        </span>
                        <span className={`ext-switch ${checked ? "on" : ""}`} aria-hidden="true" />
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <label className="ext-field">
              <span className="ext-field-label">记忆内容（Markdown）</span>
              <textarea
                className="ext-textarea ext-mono"
                rows={10}
                value={createBody}
                onChange={(e) => setCreateBody(e.target.value)}
                placeholder={"- 默认用中文简洁回复\n- 修改前先跑类型检查与单测\n- 严禁未经确认强制 push"}
                required
              />
            </label>

            <div className="ext-form-actions">
              <button
                type="button"
                className="btn"
                onClick={() => onSelectExtension({ kind: "memory-shared" })}
              >
                取消
              </button>
              <button
                type="submit"
                className="btn ext-btn-signal"
                disabled={busyKey === "create"}
              >
                {busyKey === "create" ? "写入中…" : "保存记忆"}
              </button>
            </div>
          </form>
        ) : selection.kind === "memory-shared" && snapshot ? (
          <div className="ext-detail">
            <section className="ext-block">
              <div className="ext-block-label">
                一份全局记忆，三家原厂共用（软链接到各引擎全局指令文件）
              </div>
              <div className="ext-harness-row">
                {MEMORY_HARNESS_META.map((h) => {
                  const st = snapshot.shared.harnesses[h.id];
                  const isBusy = busyKey === `shared:${h.id}`;
                  return (
                    <button
                      key={h.id}
                      type="button"
                      disabled={isBusy}
                      className={`ext-harness-chip ${st.linked ? "active" : st.hasOwnFile ? "partial" : ""}`}
                      onClick={() => void handleToggleSharedHarness(h.id, st.linked)}
                      title={
                        st.linked
                          ? `已软链接到 ${h.targetFile}（点击解除）`
                          : st.hasOwnFile
                            ? `检测到已有独立内容，点击将备份合并并开启共享同步`
                            : `点击将全局共享记忆软链接给 ${h.name}`
                      }
                    >
                      <HarnessBrandIcon provider={h.id} size={16} />
                      <span className="ext-harness-chip-text">
                        <span className="ext-harness-chip-name">{h.name}</span>
                        <span className="ext-harness-chip-sub">
                          {st.linked
                            ? `${h.targetFile} · 已同步`
                            : st.hasOwnFile
                              ? "已有独立文件 · 点击合并同步"
                              : `${h.targetFile} · 点击开启`}
                        </span>
                      </span>
                      <span className={`ext-switch ${st.linked ? "on" : ""}`} aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
              <div className="ext-skill-meta-bar">
                <span className="ext-skill-path">{shortenHome(snapshot.shared.canonicalPath)}</span>
                <span className="ext-skill-time">
                  {snapshot.shared.exists
                    ? `${formatBytes(snapshot.shared.sizeBytes)} · 更新于 ${formatDate(snapshot.shared.updatedAt)}`
                    : "尚未落盘 · 保存或开启任一 Harness 开关即自动创建"}
                </span>
              </div>
            </section>

            <section className="ext-block ext-skill-doc-block">
              {loading ? (
                <div className="ext-empty-inline">
                  <RefreshIcon size={14} className="spin" />
                  <span>正在读取全局共享记忆…</span>
                </div>
              ) : editMode ? (
                <textarea
                  ref={editorRef}
                  className="ext-skill-editor"
                  value={rawMd}
                  onChange={(e) => setRawMd(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                      e.preventDefault();
                      if (isDirty) void handleSave();
                    }
                  }}
                  spellCheck={false}
                />
              ) : (
                <div
                  className="ext-skill-prose is-clickable"
                  title="点击正文直接编辑"
                  onClick={handlePreviewClick}
                >
                  <MarkdownContent text={stripFrontmatter(rawMd)} />
                </div>
              )}
            </section>
          </div>
        ) : selection.kind === "memory-item" && activeItem ? (
          <div className="ext-detail">
            <section className="ext-block">
              <div className="ext-memory-action-bar">
                <div className="ext-memory-action-left">
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busyKey === "promote"}
                    onClick={() => void handlePromoteToShared()}
                    title="把这条原厂记忆追加进 ~/.agents/MEMORY.md，让全部已开启共享的引擎都能读到"
                  >
                    {busyKey === "promote" ? "同步中…" : "同步到全局共享"}
                  </button>
                  {activeItem.projectRoot && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busyKey === "sync-project"}
                      onClick={() => void handleSyncToProjectAgents()}
                      title={`把这条项目记忆写入 ${shortenHome(activeItem.projectRoot)}/AGENTS.md，供 Codex 和 Antigravity 原生读取`}
                    >
                      {busyKey === "sync-project" ? "写入中…" : "同步到项目 AGENTS.md"}
                    </button>
                  )}
                </div>
              </div>

              <div className="ext-skill-meta-bar">
                <span className="ext-skill-path" title={activeItem.filePath}>
                  {shortenHome(activeItem.filePath)}
                </span>
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
                  {activeItem.category && (
                    <span className="ext-scope-tag">{activeItem.category}</span>
                  )}
                  <span className="ext-skill-time">
                    {formatBytes(activeItem.sizeBytes)} · {formatDate(activeItem.updatedAt)}
                  </span>
                </div>
              </div>
            </section>

            {activeItem.description && !editMode && (
              <div className="ext-skill-desc-card">{activeItem.description}</div>
            )}

            <section className="ext-block ext-skill-doc-block">
              {loading ? (
                <div className="ext-empty-inline">
                  <RefreshIcon size={14} className="spin" />
                  <span>正在读取记忆内容…</span>
                </div>
              ) : editMode ? (
                <textarea
                  ref={editorRef}
                  className="ext-skill-editor"
                  value={rawMd}
                  onChange={(e) => setRawMd(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                      e.preventDefault();
                      if (isDirty) void handleSave();
                    }
                  }}
                  spellCheck={false}
                />
              ) : (
                <div
                  className="ext-skill-prose is-clickable"
                  title="点击正文直接编辑"
                  onClick={handlePreviewClick}
                >
                  <MarkdownContent text={stripFrontmatter(rawMd)} />
                </div>
              )}
            </section>
          </div>
        ) : (
          <div className="ext-empty-stage">
            <div>在左侧选择全局共享记忆或任意原厂记忆查看与同步</div>
          </div>
        )}
      </div>
    </div>
  );
}
