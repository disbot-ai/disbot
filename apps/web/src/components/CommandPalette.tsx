import { useEffect, useMemo, useRef, useState } from "react";
import type { Thread } from "@pilot/contracts";

interface CommandPaletteProps {
  threads: Thread[];
  onSelectThread: (id: string, addColumn?: boolean) => void;
  onToggleSidebarMode: () => void;
  onToggleTheme: () => void;
  onClose: () => void;
}

export function CommandPalette({
  threads,
  onSelectThread,
  onToggleSidebarMode,
  onToggleTheme,
  onClose,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return threads;
    return threads.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.provider.toLowerCase().includes(q) ||
        (t.taskGroup ?? "").toLowerCase().includes(q) ||
        t.repoRoot.toLowerCase().includes(q) ||
        (t.branch ?? "").toLowerCase().includes(q),
    );
  }, [threads, query]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="palette-card" onClick={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="palette-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索会话、目录、任务组或命令... (Esc 关闭)"
        />
        <div className="palette-list">
          {filtered.map((t) => (
            <button
              key={t.id}
              className="palette-item"
              onClick={() => {
                onSelectThread(t.id);
                onClose();
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                <span
                  className={`dot ${
                    t.attentionBucket === "needs_attention"
                      ? "dot-amber"
                      : t.attentionBucket === "running"
                        ? "dot-indigo"
                        : "dot-green"
                  }`}
                />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {t.title}
                </span>
                <span className="tag">{t.provider}</span>
                {t.taskGroup && <span className="tag tag-indigo">{t.taskGroup}</span>}
              </div>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--ink-3)" }}>
                打开
              </span>
            </button>
          ))}

          <div
            style={{
              borderTop: "1px solid var(--hairline)",
              margin: "6px 0",
              paddingTop: 6,
            }}
          >
            <button
              className="palette-item"
              onClick={() => {
                onToggleSidebarMode();
                onClose();
              }}
            >
              <span>切换侧边栏视图（按目录 ↔ 按任务）</span>
              <span className="tag">View</span>
            </button>
            <button
              className="palette-item"
              onClick={() => {
                onToggleTheme();
                onClose();
              }}
            >
              <span>切换明暗主题（曜石暗黑 ↔ 纸感亮色）</span>
              <span className="tag">Theme</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
