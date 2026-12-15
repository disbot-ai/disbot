import { useMemo, useState } from "react";
import type { ApprovalDecision, ApprovalRequest, Thread } from "@pilot/contracts";
import { AlertIcon, ChevronRightIcon } from "./Icons.js";

const KIND_LABEL: Record<ApprovalRequest["kind"], string> = {
  permission: "权限请求",
  command: "命令执行",
  file_change: "文件变更",
  surface_handoff: "需要人工接管",
};

interface ParsedApprovalDetail {
  summaryRows: Array<{ label: string; value: string }>;
  plainText: string | null;
  rawText: string;
}

function stringifyCompact(value: unknown, maxLen = 140): string {
  if (typeof value === "string") {
    const clean = value.replace(/\s+/g, " ").trim();
    return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    const joined = value
      .slice(0, 4)
      .map((item) => stringifyCompact(item, 48))
      .join(" ");
    return value.length > 4 ? `${joined} …` : joined;
  }
  try {
    const str = JSON.stringify(value);
    return str.length > maxLen ? `${str.slice(0, maxLen - 1)}…` : str;
  } catch {
    return String(value);
  }
}

function parseApprovalDetail(detail: string): ParsedApprovalDetail {
  const trimmed = detail.trim();
  if (!trimmed) {
    return { summaryRows: [], plainText: null, rawText: "" };
  }

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>;
        const rows: Array<{ label: string; value: string }> = [];
        const seenKeys = new Set<string>();

        const pushRow = (label: string, val: unknown) => {
          if (val === undefined || val === null || val === "") return;
          const text = stringifyCompact(val);
          if (!text || text === "{}" || text === "[]") return;
          if (seenKeys.has(label)) return;
          seenKeys.add(label);
          rows.push({ label, value: text });
        };

        // Unwrap nested MCP / tool arguments if present (Antigravity ACP, Codex, Claude)
        const rawNested =
          (obj.rawInput && typeof obj.rawInput === "object"
            ? (obj.rawInput as Record<string, unknown>)
            : null) ??
          (obj.args && typeof obj.args === "object"
            ? (obj.args as Record<string, unknown>)
            : null) ??
          (obj.arguments && typeof obj.arguments === "object"
            ? (obj.arguments as Record<string, unknown>)
            : null) ??
          (obj.input && typeof obj.input === "object"
            ? (obj.input as Record<string, unknown>)
            : null);

        // Antigravity ACP wraps MCP tool args one level deeper under `Arguments`
        const innerArgs =
          (rawNested?.Arguments && typeof rawNested.Arguments === "object"
            ? (rawNested.Arguments as Record<string, unknown>)
            : null) ??
          (rawNested?.arguments && typeof rawNested.arguments === "object"
            ? (rawNested.arguments as Record<string, unknown>)
            : null);

        const nested = innerArgs ?? rawNested;

        const toolName =
          rawNested?.ToolName ??
          rawNested?.toolName ??
          rawNested?.tool ??
          innerArgs?.name ??
          obj.toolName ??
          obj.name ??
          obj.title;
        const serverName =
          rawNested?.ServerName ??
          rawNested?.serverName ??
          rawNested?.server ??
          obj.server;
        if (serverName && toolName) {
          pushRow("工具", `${stringifyCompact(serverName, 40)} / ${stringifyCompact(toolName, 60)}`);
        } else if (toolName) {
          pushRow("工具", toolName);
        }

        const priorityFields: Array<[string, string]> = [
          ["command", "命令"],
          ["cmd", "命令"],
          ["url", "网址"],
          ["query", "查询"],
          ["file_path", "文件"],
          ["path", "路径"],
          ["cwd", "目录"],
          ["description", "说明"],
          ["reason", "原因"],
          ["selector", "元素"],
          ["text", "内容"],
        ];

        for (const [key, label] of priorityFields) {
          if (nested && key in nested) pushRow(label, nested[key]);
          else if (key in obj) pushRow(label, obj[key]);
          if (rows.length >= 3) break;
        }

        // Fill remaining visible args if we still have room
        const sourceForExtras = nested ?? obj;
        const skipMeta = new Set([
          "sessionUpdate",
          "toolCallId",
          "callId",
          "kind",
          "status",
          "title",
          "name",
          "rawInput",
          "rawOutput",
          "args",
          "arguments",
          "Arguments",
          "input",
          "locations",
          "content",
          "server",
          "serverName",
          "ServerName",
          "tool",
          "toolName",
          "ToolName",
        ]);
        for (const [k, v] of Object.entries(sourceForExtras)) {
          if (rows.length >= 3) break;
          if (skipMeta.has(k)) continue;
          pushRow(k, v);
        }

        return {
          summaryRows: rows,
          plainText: null,
          rawText: JSON.stringify(parsed, null, 2),
        };
      }
    } catch {
      // Truncated or non-JSON text; fall back cleanly below
    }
  }

  return {
    summaryRows: [],
    plainText: trimmed,
    rawText: trimmed,
  };
}

interface ApprovalCardProps {
  approval: ApprovalRequest;
  variant: "chat" | "inbox";
  thread?: Thread;
  isHighlighted?: boolean;
  showShortcutHints?: boolean;
  onResolve: (id: string, decision: ApprovalDecision) => Promise<void>;
  onOpenThread?: (threadId: string) => void;
}

export function ApprovalCard({
  approval,
  variant,
  thread,
  isHighlighted = false,
  showShortcutHints = false,
  onResolve,
  onOpenThread,
}: ApprovalCardProps) {
  const [pendingDecision, setPendingDecision] = useState<ApprovalDecision | null>(null);
  const parsed = useMemo(() => parseApprovalDetail(approval.detail), [approval.detail]);

  const handleDecision = async (decision: ApprovalDecision) => {
    if (pendingDecision) return;
    setPendingDecision(decision);
    try {
      await onResolve(approval.id, decision);
    } finally {
      setPendingDecision(null);
    }
  };

  const isCompactPlain =
    parsed.plainText !== null &&
    parsed.plainText.length <= 200 &&
    parsed.plainText.split("\n").length <= 3;

  return (
    <div
      className={`approval-card approval-card-${variant} ${isHighlighted ? "is-fresh" : ""}`}
      role="region"
      aria-label={approval.title}
    >
      <div className="approval-card-head">
        <div className="approval-card-title-group">
          <span className="approval-live-badge" aria-hidden="true">
            <span className="approval-dot-pulse" />
            <AlertIcon size={13} />
          </span>
          <div className="approval-card-heading">
            <div className="approval-card-kicker-row">
              <span className="approval-kind-tag">{KIND_LABEL[approval.kind]}</span>
              {variant === "inbox" && thread && (
                <span className="approval-thread-meta" title={thread.title}>
                  {thread.title}
                </span>
              )}
            </div>
            <strong className="approval-card-title">{approval.title}</strong>
          </div>
        </div>

        {variant === "inbox" && onOpenThread && (
          <button
            type="button"
            className="btn btn-ghost btn-sm approval-jump-btn"
            onClick={() => onOpenThread(approval.threadId)}
          >
            查看
          </button>
        )}
      </div>

      {parsed.summaryRows.length > 0 && (
        <div className="approval-summary-list">
          {parsed.summaryRows.map((row) => (
            <div key={row.label} className="approval-summary-row">
              <span className="approval-summary-key">{row.label}</span>
              <code className="approval-summary-val">{row.value}</code>
            </div>
          ))}
        </div>
      )}

      {parsed.plainText && isCompactPlain && (
        <pre className="approval-detail-pre">{parsed.plainText}</pre>
      )}

      {parsed.rawText && (!parsed.plainText || !isCompactPlain) && (
        <details className="approval-raw-details">
          <summary className="approval-raw-summary">
            <ChevronRightIcon size={12} />
            <span>查看原始参数</span>
          </summary>
          <pre className="approval-detail-pre">{parsed.rawText}</pre>
        </details>
      )}

      <div className="approval-card-actions">
        {approval.kind === "surface_handoff" ? (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={pendingDecision !== null}
            onClick={() => void handleDecision("approve")}
          >
            <span>{pendingDecision === "approve" ? "交还中…" : "操作完成 — 交还 Agent"}</span>
            {showShortcutHints && <kbd className="approval-btn-kbd">⌘↵</kbd>}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={pendingDecision !== null}
              onClick={() => void handleDecision("approve")}
            >
              <span>{pendingDecision === "approve" ? "处理中…" : "允许"}</span>
              {showShortcutHints && <kbd className="approval-btn-kbd">⌘↵</kbd>}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={pendingDecision !== null}
              onClick={() => void handleDecision("approve_session")}
            >
              <span>{pendingDecision === "approve_session" ? "处理中…" : "本会话允许"}</span>
              {showShortcutHints && <kbd className="approval-btn-kbd">⌘⇧↵</kbd>}
            </button>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={pendingDecision !== null}
              onClick={() => void handleDecision("deny")}
            >
              <span>{pendingDecision === "deny" ? "处理中…" : "拒绝"}</span>
              {showShortcutHints && <kbd className="approval-btn-kbd">⌘⌫</kbd>}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
