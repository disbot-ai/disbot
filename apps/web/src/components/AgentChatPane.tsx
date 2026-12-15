import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type {
  ApprovalDecision,
  ApprovalRequest,
  EffortLevel,
  PermissionMode,
  PromptAttachment,
  ProviderId,
  ProviderStatus,
  QueuedMessage,
  StoredEvent,
  SurfaceDeviceAction,
  SurfaceFrame,
  SurfaceKeyEvent,
  SurfacePointerEvent,
  Thread,
  TurnCheckpoint,
} from "@pilot/contracts";
import { api } from "../api.js";
import { AgentAvatar, threadAvatarTone } from "./AgentAvatar.js";
import { ApprovalCard } from "./ApprovalCard.js";
import {
  ArrowUpIcon,
  CameraIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  EffortSelect,
  HarnessBrandIcon,
  ModelSelect,
  PERMISSION_MODE_META,
  PERMISSION_MODE_ORDER,
  PermissionModeSelect,
  PhoneIcon,
  SparkleThinIcon,
  StopSquareIcon,
  TerminalIcon,
  WrenchIcon,
} from "./Icons.js";
import {
  MarkdownContent,
  MediaLightboxModal,
  resolveMediaUrl,
  type LightboxImageItem,
} from "./MarkdownContent.js";
import {
  CuaWorkbenchPopover,
  IntentSurfacePopover,
  type SurfaceViewState,
} from "./SurfaceViewport.js";
import { ThreadTerminalDrawer } from "./ThreadTerminalDrawer.js";

function ImagePaperclipIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="2.5" width="12" height="11" rx="2" />
      <circle cx="5.7" cy="6.1" r="1.1" />
      <path d="M2.6 11.6l3.1-3.1 2.4 2.2 2.1-2.1 3.2 3" />
    </svg>
  );
}

function RewindArrowIcon({ size = 12 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4.2 5.4H1.8V3" />
      <path d="M2.2 5.4A5.8 5.8 0 1 1 3.1 11.4" />
    </svg>
  );
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
}

const HARNESS_LABEL: Record<ProviderId, string> = {
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
};

const HARNESS_REUSE_FALLBACK: Record<ProviderId, string> = {
  claude: "~/.claude",
  codex: "~/.codex",
  antigravity: "macOS Keychain",
};

interface ToolMediaItem {
  kind: "image";
  url: string;
  mimeType?: string;
  alt?: string;
}

type CuaActionOverlay =
  | { kind: "tap"; xPct: number; yPct: number; label: string }
  | {
      kind: "swipe";
      x1Pct: number;
      y1Pct: number;
      x2Pct: number;
      y2Pct: number;
      label: string;
    };

type TaskChecklistStatus = "pending" | "in_progress" | "done" | "skipped" | "failed";

interface TaskChecklistItem {
  title: string;
  activeForm?: string;
  status: TaskChecklistStatus;
}

interface ParsedToolMeta {
  displayName: string;
  preview?: string;
  badge?: string;
  isCua: boolean;
  isPhone: boolean;
  isScreenshot: boolean;
  isImageRead: boolean;
  isMetaTool?: boolean;
  checklistSteps?: TaskChecklistItem[];
  focusText?: string;
  overlay?: CuaActionOverlay;
}

function normalizeTaskStatus(raw: unknown): TaskChecklistStatus {
  const st = String(raw ?? "pending").trim().toLowerCase();
  if (st === "done" || st === "completed" || st === "complete" || st === "ok") return "done";
  if (st === "in_progress" || st === "in-progress" || st === "running" || st === "active") {
    return "in_progress";
  }
  if (st === "skipped" || st === "cancelled" || st === "canceled") return "skipped";
  if (st === "failed" || st === "error") return "failed";
  return "pending";
}

function extractChecklistItemsFromRaw(
  rawList: unknown,
  fallbackRawText?: string,
): TaskChecklistItem[] {
  if (Array.isArray(rawList)) {
    const out: TaskChecklistItem[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const title = String(rec.title ?? rec.content ?? rec.step ?? "").trim();
      if (!title) continue;
      const activeForm =
        typeof rec.activeForm === "string" && rec.activeForm.trim()
          ? rec.activeForm.trim()
          : undefined;
      out.push({
        title,
        activeForm,
        status: normalizeTaskStatus(rec.status),
      });
    }
    if (out.length > 0) return out;
  }

  // Fallback regex recovery if a long inputSummary/outputSummary JSON was truncated mid-stream
  if (fallbackRawText && fallbackRawText.includes("{")) {
    const out: TaskChecklistItem[] = [];
    const pairRe =
      /\{[^{}]*?"(?:title|content|step)"\s*:\s*"((?:\\.|[^"\\])+)"[^{}]*?"status"\s*:\s*"([^"]+)"[^{}]*\}|\{[^{}]*?"status"\s*:\s*"([^"]+)"[^{}]*?"(?:title|content|step)"\s*:\s*"((?:\\.|[^"\\])+)"[^{}]*\}/g;
    for (const m of fallbackRawText.matchAll(pairRe)) {
      const rawTitle = m[1] ?? m[4] ?? "";
      const rawStatus = m[2] ?? m[3] ?? "pending";
      const title = rawTitle.replace(/\\"/g, '"').replace(/\\n/g, " ").trim();
      if (!title) continue;
      out.push({ title, status: normalizeTaskStatus(rawStatus) });
    }
    if (out.length > 0) return out;
  }

  return [];
}

function extractTaskMetaFromStep(step: {
  name: string;
  inputSummary: string;
  outputSummary?: string;
}): {
  isTaskMeta: boolean;
  checklistSteps?: TaskChecklistItem[];
  focusText?: string;
} {
  const parsed = tryParseJsonRecord(step.inputSummary);
  let innerName = step.name;
  let innerArgs: Record<string, unknown> | null = parsed;
  if (parsed && typeof parsed.ToolName === "string") {
    innerName = parsed.ToolName;
    innerArgs =
      parsed.Arguments && typeof parsed.Arguments === "object"
        ? (parsed.Arguments as Record<string, unknown>)
        : parsed;
  }

  const normalized = innerName
    .trim()
    .replace(/^(?:Run|MCP\s+Tool)\s+/i, "")
    .replace(/^mcp__.+?__/, "")
    .toLowerCase();

  if (
    normalized === "update_steps" ||
    normalized === "todowrite" ||
    normalized === "todo_write" ||
    normalized === "update_plan"
  ) {
    const parsedOut = tryParseJsonRecord(step.outputSummary);
    const rawList =
      (Array.isArray(innerArgs?.steps) && innerArgs.steps) ||
      (Array.isArray(innerArgs?.todos) && innerArgs.todos) ||
      (Array.isArray(innerArgs?.plan) && innerArgs.plan) ||
      (Array.isArray(parsedOut?.steps) && parsedOut.steps) ||
      (Array.isArray(parsedOut?.todos) && parsedOut.todos) ||
      (Array.isArray(parsedOut?.plan) && parsedOut.plan) ||
      null;
    const checklistSteps = extractChecklistItemsFromRaw(
      rawList,
      step.outputSummary || step.inputSummary,
    );
    const explanation =
      typeof innerArgs?.explanation === "string" && innerArgs.explanation.trim()
        ? innerArgs.explanation.trim()
        : undefined;
    return { isTaskMeta: true, checklistSteps, focusText: explanation };
  }

  if (normalized === "update_focus") {
    const focusRaw =
      typeof innerArgs?.focus === "string"
        ? innerArgs.focus.trim()
        : /"focus"\s*:\s*"((?:\\.|[^"\\])+)"/.exec(step.inputSummary)?.[1]?.trim() || "";
    return { isTaskMeta: true, focusText: focusRaw || undefined };
  }

  return { isTaskMeta: false };
}

function tryParseJsonRecord(raw?: string): Record<string, unknown> | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function toNormalizedAxis(val: unknown, fallbackExtent: number): number | null {
  if (typeof val !== "number" || !Number.isFinite(val)) return null;
  if (val >= 0 && val <= 1) return val;
  if (val > 1 && fallbackExtent > 0) {
    return Math.max(0, Math.min(1, val / fallbackExtent));
  }
  return null;
}

function extractToolMedia(
  name: string,
  inputSummary?: string,
  outputSummary?: string,
  explicitMedia?: unknown,
): ToolMediaItem[] {
  const found: ToolMediaItem[] = [];
  const seen = new Set<string>();
  const pushUrl = (raw: string, alt?: string, mimeType?: string) => {
    const url = resolveMediaUrl(raw);
    if (!url || seen.has(url)) return;
    seen.add(url);
    found.push({ kind: "image", url, alt, mimeType });
  };

  if (Array.isArray(explicitMedia)) {
    for (const item of explicitMedia) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      if (rec.kind === "image" && typeof rec.url === "string") {
        pushUrl(
          rec.url,
          typeof rec.alt === "string" ? rec.alt : undefined,
          typeof rec.mimeType === "string" ? rec.mimeType : undefined,
        );
      }
    }
  }

  const out = outputSummary ?? "";
  if (out) {
    for (const m of out.matchAll(/\[screenshot_media:\s*([^\]]+)\]/gi)) {
      if (m[1]) pushUrl(m[1], "画面截屏");
    }
    for (const m of out.matchAll(/file:\/\/\/[^\s\]"'<>\\]+?\.(?:jpe?g|png|webp|gif)/gi)) {
      pushUrl(m[0], "画面截屏");
    }
    for (const m of out.matchAll(/\/api\/media\?path=[^\s\]"'<>\\]+/gi)) {
      pushUrl(m[0], "画面截屏");
    }
    for (const m of out.matchAll(/data:image\/(?:jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=]+/gi)) {
      pushUrl(m[0], "画面截屏");
    }
  }

  // Handle read_file on local offloaded image files (e.g. "Showing binary file of type image/jpeg")
  if (
    /Showing binary file of type image\//i.test(out) ||
    /\.(?:jpe?g|png|webp|gif)\b/i.test(name)
  ) {
    const parsedIn = tryParseJsonRecord(inputSummary);
    const candidatePath =
      (typeof parsedIn?.Path === "string" && parsedIn.Path) ||
      (typeof parsedIn?.path === "string" && parsedIn.path) ||
      null;
    if (candidatePath) {
      pushUrl(candidatePath, "截屏图像");
    }
  }

  return found;
}

function parseCuaToolMeta(step: {
  name: string;
  inputSummary: string;
  outputSummary?: string;
}): ParsedToolMeta {
  const parsed = tryParseJsonRecord(step.inputSummary);
  let innerName = step.name;
  let innerArgs: Record<string, unknown> | null = parsed;

  // Unwrap Antigravity/MCP `MCP Tool <name>` (both `browser_tool_call` and direct eager `phone_*` MCP tools)
  if (parsed && typeof parsed.ToolName === "string") {
    const toolName = parsed.ToolName;
    const outerArgs =
      parsed.Arguments && typeof parsed.Arguments === "object"
        ? (parsed.Arguments as Record<string, unknown>)
        : parsed;
    if (toolName === "browser_tool_call" && typeof outerArgs.name === "string") {
      innerName = outerArgs.name;
      innerArgs =
        outerArgs.arguments && typeof outerArgs.arguments === "object"
          ? (outerArgs.arguments as Record<string, unknown>)
          : outerArgs;
    } else {
      innerName = toolName;
      innerArgs = outerArgs;
    }
  } else if (
    parsed &&
    (step.name.includes("browser_tool_call") || typeof parsed.name === "string")
  ) {
    const outerArgs =
      parsed.Arguments && typeof parsed.Arguments === "object"
        ? (parsed.Arguments as Record<string, unknown>)
        : parsed;
    if (typeof outerArgs.name === "string") {
      innerName = outerArgs.name;
      innerArgs =
        outerArgs.arguments && typeof outerArgs.arguments === "object"
          ? (outerArgs.arguments as Record<string, unknown>)
          : outerArgs;
    }
  } else if (parsed && step.name.includes("browser_tool_search")) {
    innerName = "browser_tool_search";
    innerArgs =
      parsed.Arguments && typeof parsed.Arguments === "object"
        ? (parsed.Arguments as Record<string, unknown>)
        : parsed;
  }

  // Strip `Run `, `MCP Tool `, and `mcp__<server>__` prefixes (handles both hyphen & underscore server names)
  const normalized = innerName
    .trim()
    .replace(/^(?:Run|MCP\s+Tool)\s+/i, "")
    .replace(/^mcp__.+?__/, "");

  const taskMeta = extractTaskMetaFromStep(step);
  if (taskMeta.isTaskMeta) {
    const steps = taskMeta.checklistSteps ?? [];
    const doneCount = steps.filter((s) => s.status === "done").length;
    return {
      displayName:
        steps.length > 0
          ? `任务步骤 (${doneCount}/${steps.length})`
          : taskMeta.focusText || "更新当前进展",
      isCua: false,
      isPhone: false,
      isScreenshot: false,
      isImageRead: false,
      isMetaTool: true,
      checklistSteps: steps.length > 0 ? steps : undefined,
      focusText: taskMeta.focusText,
    };
  }

  if (normalized === "phone_screenshot") {
    return {
      displayName: "手机画面截屏",
      badge: "截屏",
      isCua: true,
      isPhone: true,
      isScreenshot: true,
      isImageRead: false,
    };
  }

  if (normalized === "phone_status") {
    return {
      displayName: "检查手机连接状态",
      badge: "状态",
      isCua: true,
      isPhone: true,
      isScreenshot: false,
      isImageRead: false,
    };
  }

  if (normalized === "phone_elements") {
    return {
      displayName: "提取手机界面按钮列表",
      badge: "元素",
      isCua: true,
      isPhone: true,
      isScreenshot: Boolean(innerArgs?.annotate),
      isImageRead: false,
    };
  }

  if (normalized === "phone_tree") {
    return {
      displayName: "读取手机界面结构",
      badge: "结构",
      isCua: true,
      isPhone: true,
      isScreenshot: false,
      isImageRead: false,
    };
  }

  if (normalized === "phone_launch_app") {
    const app = String(innerArgs?.app ?? innerArgs?.name ?? innerArgs?.bundle ?? "").trim();
    return {
      displayName: app ? `打开手机应用：${app}` : "打开手机应用",
      badge: "启动",
      isCua: true,
      isPhone: true,
      isScreenshot: false,
      isImageRead: false,
    };
  }

  if (normalized === "phone_act") {
    const action = String(innerArgs?.action ?? "").toLowerCase();
    if (
      action === "tap" ||
      action === "click" ||
      action === "double_tap" ||
      action === "long_press"
    ) {
      // Parse `[resolved_element: #7 "百亿补贴" @ (0.22, 0.31)]` from outputSummary (handles JSON-escaped quotes too)
      const outStr = step.outputSummary ?? "";
      const resolvedMatch =
        /\[resolved_element:\s*#?(\d+)\s+\\?"([^"\\]*)\\?"\s*@\s*\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*\)\s*\]/i.exec(
          outStr,
        );
      const rawEl = innerArgs?.element ?? innerArgs?.elementId;
      const elNum =
        resolvedMatch?.[1] ??
        (typeof rawEl === "number" && Number.isFinite(rawEl)
          ? String(rawEl)
          : typeof rawEl === "string" && rawEl.trim()
            ? rawEl.trim().replace(/^#/, "")
            : null);
      const rawTargetText =
        (resolvedMatch?.[2] && resolvedMatch[2].trim()) ||
        (typeof innerArgs?.targetText === "string" && innerArgs.targetText.trim()) ||
        null;
      const shortTargetText =
        rawTargetText && rawTargetText.length > 18
          ? `${rawTargetText.slice(0, 18)}…`
          : rawTargetText;

      const resolvedX = resolvedMatch?.[3] ? Number(resolvedMatch[3]) : null;
      const resolvedY = resolvedMatch?.[4] ? Number(resolvedMatch[4]) : null;
      const nx = toNormalizedAxis(innerArgs?.x ?? resolvedX, 402);
      const ny = toNormalizedAxis(innerArgs?.y ?? resolvedY, 874);
      const coordLabel =
        nx !== null && ny !== null ? `(${nx.toFixed(2)}, ${ny.toFixed(2)})` : "";

      const targetLabel =
        elNum && shortTargetText
          ? `#${elNum}「${shortTargetText}」`
          : elNum
            ? `#${elNum}`
            : shortTargetText
              ? `「${shortTargetText}」`
              : coordLabel;

      const actionTitle =
        action === "double_tap" ? "手机双击" : action === "long_press" ? "手机长按" : "手机点击";
      const actionBadge =
        action === "double_tap" ? "双击" : action === "long_press" ? "长按" : "点击";

      return {
        displayName: targetLabel ? `${actionTitle} ${targetLabel}` : actionTitle,
        badge: actionBadge,
        isCua: true,
        isPhone: true,
        isScreenshot: false,
        isImageRead: false,
        overlay:
          nx !== null && ny !== null
            ? {
                kind: "tap",
                xPct: nx * 100,
                yPct: ny * 100,
                label: targetLabel ? `${actionBadge} ${targetLabel}` : `${actionBadge} ${coordLabel}`,
              }
            : undefined,
      };
    }
    if (action === "swipe") {
      const x1 = toNormalizedAxis(innerArgs?.x1 ?? innerArgs?.x, 402);
      const y1 = toNormalizedAxis(innerArgs?.y1 ?? innerArgs?.y, 874);
      const x2 = toNormalizedAxis(innerArgs?.x2, 402);
      const y2 = toNormalizedAxis(innerArgs?.y2, 874);
      const hasVec = x1 !== null && y1 !== null && x2 !== null && y2 !== null;
      const vecLabel = hasVec
        ? `(${x1.toFixed(2)}, ${y1.toFixed(2)} → ${x2.toFixed(2)}, ${y2.toFixed(2)})`
        : "";
      return {
        displayName: vecLabel ? `手机滑动 ${vecLabel}` : "手机滑动",
        badge: "滑动",
        isCua: true,
        isPhone: true,
        isScreenshot: false,
        isImageRead: false,
        overlay: hasVec
          ? {
              kind: "swipe",
              x1Pct: x1 * 100,
              y1Pct: y1 * 100,
              x2Pct: x2 * 100,
              y2Pct: y2 * 100,
              label: `滑动 ${vecLabel}`,
            }
          : undefined,
      };
    }
    if (action === "scroll") {
      const dir = String(innerArgs?.direction ?? "").trim();
      return {
        displayName: dir ? `手机滚动 (${dir})` : "手机滚动",
        badge: "滚动",
        isCua: true,
        isPhone: true,
        isScreenshot: false,
        isImageRead: false,
      };
    }
    if (action === "text" || action === "type" || action === "paste") {
      const txt = String(innerArgs?.text ?? "");
      const preview = txt.length > 24 ? `${txt.slice(0, 24)}…` : txt;
      return {
        displayName: preview ? `手机输入：${preview}` : "手机输入文字",
        badge: "输入",
        isCua: true,
        isPhone: true,
        isScreenshot: false,
        isImageRead: false,
      };
    }
    if (action === "shortcut") {
      const sc = String(innerArgs?.name ?? "").toLowerCase();
      const cnMap: Record<string, string> = {
        home: "主屏",
        spotlight: "聚焦搜索",
        back: "返回",
      };
      return {
        displayName: `手机快捷键：${cnMap[sc] || sc || "shortcut"}`,
        badge: "快捷键",
        isCua: true,
        isPhone: true,
        isScreenshot: false,
        isImageRead: false,
      };
    }
    if (action === "key") {
      const k = String(innerArgs?.name ?? innerArgs?.key ?? "");
      return {
        displayName: k ? `手机按键：${k}` : "手机按键",
        badge: "按键",
        isCua: true,
        isPhone: true,
        isScreenshot: false,
        isImageRead: false,
      };
    }
    if (action === "back") {
      return {
        displayName: "手机返回上一页",
        badge: "返回",
        isCua: true,
        isPhone: true,
        isScreenshot: false,
        isImageRead: false,
      };
    }
    return {
      displayName: action ? `手机操作：${action}` : "手机操作",
      badge: "操作",
      isCua: true,
      isPhone: true,
      isScreenshot: false,
      isImageRead: false,
    };
  }

  if (normalized === "browser_screenshot") {
    return {
      displayName: "网页截屏",
      badge: "截屏",
      isCua: true,
      isPhone: false,
      isScreenshot: true,
      isImageRead: false,
    };
  }

  if (normalized === "cua_screenshot") {
    return {
      displayName: "桌面截屏",
      badge: "截屏",
      isCua: true,
      isPhone: false,
      isScreenshot: true,
      isImageRead: false,
    };
  }

  if (normalized === "browser_tool_search") {
    const q = String(innerArgs?.query ?? "").trim();
    return {
      displayName: q ? `搜索内置工具：${q}` : "搜索内置工具",
      badge: "工具",
      isCua: true,
      isPhone: false,
      isScreenshot: false,
      isImageRead: false,
    };
  }

  if (
    /Showing binary file of type image\//i.test(step.outputSummary ?? "") ||
    (step.name.startsWith("File ") && /\.(?:jpe?g|png|webp|gif)\b/i.test(step.name))
  ) {
    return {
      displayName: "查看截屏图像",
      badge: "读图",
      isCua: true,
      isPhone: false,
      isScreenshot: false,
      isImageRead: true,
    };
  }

  return {
    displayName: step.name,
    preview: step.inputSummary ? firstLine(step.inputSummary) : undefined,
    isCua: false,
    isPhone: false,
    isScreenshot: false,
    isImageRead: false,
  };
}

type WorkLogStep =
  | { kind: "thinking"; key: string; text: string }
  | {
      kind: "tool";
      key: string;
      name: string;
      inputSummary: string;
      outputSummary?: string;
      media?: ToolMediaItem[];
      status: "running" | "ok" | "failed";
    };

type TimelineRenderItem =
  | {
      kind: "user";
      key: string;
      turnId?: string;
      text: string;
      attachments?: PromptAttachment[];
      checkpointRef?: string;
    }
  | {
      kind: "checklist";
      key: string;
      steps: TaskChecklistItem[];
      focus?: string;
      isLastTurn: boolean;
    }
  | { kind: "assistant"; key: string; text: string }
  | { kind: "worklog"; key: string; steps: WorkLogStep[] }
  | { kind: "system"; key: string; level: string; text: string };

function groupForIntentRender(blocks: TimelineBlock[]): TimelineRenderItem[] {
  // Split timeline into turns (delimited by user messages) so all update_steps / TodoWrite / update_plan
  // calls within a turn consolidate into ONE top-level Claude/Gemini-style TurnTaskChecklist widget.
  const turns: Array<{ user?: Extract<TimelineBlock, { kind: "user" }>; body: TimelineBlock[] }> =
    [];
  let current: { user?: Extract<TimelineBlock, { kind: "user" }>; body: TimelineBlock[] } | null =
    null;

  for (const b of blocks) {
    if (b.kind === "user") {
      if (current) turns.push(current);
      current = { user: b, body: [] };
    } else {
      if (!current) current = { body: [] };
      current.body.push(b);
    }
  }
  if (current) turns.push(current);

  const out: TimelineRenderItem[] = [];
  for (let tIdx = 0; tIdx < turns.length; tIdx += 1) {
    const turn = turns[tIdx]!;
    const isLastTurn = tIdx === turns.length - 1;
    if (turn.user) out.push(turn.user);

    let latestSteps: TaskChecklistItem[] = [];
    let latestFocus: string | undefined;
    let firstMetaKey: string | null = null;
    const filteredBody: TimelineBlock[] = [];

    for (const b of turn.body) {
      if (b.kind === "tool") {
        const meta = extractTaskMetaFromStep(b);
        if (meta.isTaskMeta) {
          if (!firstMetaKey) firstMetaKey = b.key;
          if (meta.checklistSteps && meta.checklistSteps.length > 0) {
            latestSteps = meta.checklistSteps;
          }
          if (meta.focusText) {
            latestFocus = meta.focusText;
          }
          // Absorb meta-tool into the unified turn checklist (never cluttering tool worklogs!)
          continue;
        }
      }
      filteredBody.push(b);
    }

    if (latestSteps.length > 0) {
      out.push({
        kind: "checklist",
        key: `cl-${turn.user?.key ?? firstMetaKey ?? tIdx}`,
        steps: latestSteps,
        focus: latestFocus,
        isLastTurn,
      });
    }

    for (const b of filteredBody) {
      if (b.kind === "thinking" || b.kind === "tool") {
        const prev = out[out.length - 1];
        if (prev && prev.kind === "worklog") {
          prev.steps.push(b);
        } else {
          out.push({ kind: "worklog", key: `wl-${b.key}`, steps: [b] });
        }
      } else {
        out.push(b);
      }
    }
  }

  return out;
}

const TurnTaskChecklist = memo(function TurnTaskChecklist({
  steps,
  focus,
  isLive,
}: {
  steps: TaskChecklistItem[];
  focus?: string;
  isLive: boolean;
}) {
  const totalCount = steps.length;
  const doneCount = steps.filter((s) => s.status === "done").length;
  const allDone = totalCount > 0 && doneCount === totalCount;
  const activeStep = steps.find((s) => s.status === "in_progress") ?? null;

  const [expanded, setExpanded] = useState<boolean>(true);
  const userToggledRef = useRef(false);

  useEffect(() => {
    if (isLive && !userToggledRef.current) {
      setExpanded(true);
    }
  }, [isLive]);

  const radius = 5.5;
  const circumference = 2 * Math.PI * radius;
  const progressRatio = totalCount > 0 ? doneCount / totalCount : 0;
  const dashOffset = circumference * (1 - progressRatio);

  const headerTitle =
    !expanded && isLive && activeStep
      ? `正在执行：${activeStep.activeForm || activeStep.title}`
      : isLive && activeStep
        ? "步骤进度"
        : allDone
          ? "已完成全部步骤"
          : "任务步骤";

  return (
    <div
      className={`turn-checklist ${expanded ? "expanded" : "collapsed"} ${isLive ? "live" : ""} ${allDone ? "all-done" : ""}`}
      role="region"
      aria-label="任务步骤清单"
    >
      <button
        type="button"
        className="turn-checklist-head"
        onClick={() => {
          userToggledRef.current = true;
          setExpanded((v) => !v);
        }}
        aria-expanded={expanded}
      >
        <span className="turn-checklist-head-left">
          <span className="turn-checklist-ring" aria-hidden="true">
            {allDone ? (
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
                <circle
                  cx="8"
                  cy="8"
                  r="6.5"
                  className="turn-checklist-check-bg"
                  strokeWidth="1.25"
                />
                <path
                  d="M5.1 8.2L7.1 10.2L11 6.1"
                  className="turn-checklist-check-stroke"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
                <circle
                  cx="8"
                  cy="8"
                  r={radius}
                  className="turn-checklist-ring-track"
                  strokeWidth="1.6"
                />
                <circle
                  cx="8"
                  cy="8"
                  r={radius}
                  className="turn-checklist-ring-fill"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={dashOffset}
                  transform="rotate(-90 8 8)"
                />
              </svg>
            )}
          </span>
          <span className="turn-checklist-title">{headerTitle}</span>
        </span>
        <span className="turn-checklist-head-right">
          <span className="turn-checklist-count tabular">
            {doneCount} / {totalCount}
          </span>
          <span className={`turn-checklist-chevron ${expanded ? "open" : ""}`} aria-hidden="true">
            <ChevronDownIcon size={12} />
          </span>
        </span>
      </button>

      {expanded && (
        <div className="turn-checklist-list" role="list">
          {steps.map((step, sIdx) => {
            const isRowActive = step.status === "in_progress";
            const showLiveSpinner = isRowActive && isLive;
            const liveSubCaption =
              showLiveSpinner
                ? focus ||
                  (step.activeForm && step.activeForm !== step.title ? step.activeForm : undefined)
                : undefined;

            return (
              <div
                key={`${sIdx}-${step.title}`}
                role="listitem"
                className={`turn-checklist-row ${step.status}${showLiveSpinner ? " spinning" : ""}`}
              >
                <span className={`turn-checklist-icon ${step.status}`} aria-hidden="true">
                  {step.status === "done" ? (
                    <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
                      <circle
                        cx="8"
                        cy="8"
                        r="6.25"
                        className="turn-checklist-check-bg"
                        strokeWidth="1.2"
                      />
                      <path
                        d="M5.2 8.2L7.1 10.1L10.9 6.2"
                        className="turn-checklist-check-stroke"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  ) : showLiveSpinner ? (
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 16 16"
                      fill="none"
                      className="turn-checklist-spinner"
                    >
                      <circle
                        cx="8"
                        cy="8"
                        r="5.75"
                        className="turn-checklist-spinner-track"
                        strokeWidth="1.5"
                      />
                      <path
                        d="M8 2.25A5.75 5.75 0 0 1 13.75 8"
                        className="turn-checklist-spinner-arc"
                        strokeWidth="1.65"
                        strokeLinecap="round"
                      />
                    </svg>
                  ) : step.status === "in_progress" ? (
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                      <circle
                        cx="8"
                        cy="8"
                        r="5.75"
                        className="turn-checklist-active-ring"
                        strokeWidth="1.4"
                      />
                      <circle cx="8" cy="8" r="2.3" className="turn-checklist-active-dot" />
                    </svg>
                  ) : step.status === "failed" ? (
                    <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
                      <circle
                        cx="8"
                        cy="8"
                        r="6.25"
                        className="turn-checklist-fail-bg"
                        strokeWidth="1.2"
                      />
                      <path
                        d="M5.8 5.8L10.2 10.2M10.2 5.8L5.8 10.2"
                        className="turn-checklist-fail-stroke"
                        strokeWidth="1.45"
                        strokeLinecap="round"
                      />
                    </svg>
                  ) : step.status === "skipped" ? (
                    <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
                      <circle
                        cx="8"
                        cy="8"
                        r="6.25"
                        className="turn-checklist-skip-ring"
                        strokeWidth="1.2"
                      />
                      <path
                        d="M5.5 8H10.5"
                        className="turn-checklist-skip-stroke"
                        strokeWidth="1.4"
                        strokeLinecap="round"
                      />
                    </svg>
                  ) : (
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                      <circle
                        cx="8"
                        cy="8"
                        r="5.75"
                        className="turn-checklist-pending-ring"
                        strokeWidth="1.25"
                      />
                    </svg>
                  )}
                </span>
                <span className="turn-checklist-body">
                  <span className="turn-checklist-label">{step.title}</span>
                  {liveSubCaption && (
                    <span className="turn-checklist-sub">{liveSubCaption}</span>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});

function CuaMediaThumbnailCard({
  media,
  caption,
  isPhone,
  overlay,
  compact = false,
  onOpenImage,
}: {
  media: ToolMediaItem;
  caption: string;
  isPhone: boolean;
  overlay?: CuaActionOverlay;
  compact?: boolean;
  onOpenImage?: (img: LightboxImageItem) => void;
}) {
  return (
    <button
      type="button"
      className={`intent-cua-media-card ${isPhone ? "phone" : "wide"} ${compact ? "compact" : ""}`}
      onClick={() =>
        onOpenImage?.({
          url: media.url,
          alt: caption,
          subtitle: overlay?.label,
        })
      }
      title="点击放大查看高清原图"
    >
      <div className="intent-cua-media-frame">
        <img
          className="intent-cua-media-img"
          src={media.url}
          alt={media.alt || caption}
          loading="lazy"
          draggable={false}
        />
        {overlay?.kind === "tap" && (
          <span
            className="intent-cua-tap-dot"
            style={{ left: `${overlay.xPct}%`, top: `${overlay.yPct}%` }}
            aria-hidden="true"
          />
        )}
        {overlay?.kind === "swipe" && (
          <svg
            className="intent-cua-swipe-svg"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <line
              x1={overlay.x1Pct}
              y1={overlay.y1Pct}
              x2={overlay.x2Pct}
              y2={overlay.y2Pct}
              stroke="#34d399"
              strokeWidth="2.4"
              strokeLinecap="round"
            />
            <circle cx={overlay.x1Pct} cy={overlay.y1Pct} r="3" fill="#ffffff" stroke="#34d399" strokeWidth="1.4" />
            <circle cx={overlay.x2Pct} cy={overlay.y2Pct} r="3.4" fill="#34d399" />
          </svg>
        )}
      </div>
      {!compact && overlay && (
        <span className="intent-cua-overlay-chip">{overlay.label}</span>
      )}
    </button>
  );
}

const IntentWorkLogGroup = memo(function IntentWorkLogGroup({
  steps,
  isLive,
  onTick,
  onOpenImage,
  onStopAgent,
  stopBusy = false,
}: {
  steps: WorkLogStep[];
  isLive: boolean;
  onTick?: () => void;
  onOpenImage?: (img: LightboxImageItem) => void;
  onStopAgent?: () => void;
  stopBusy?: boolean;
}) {
  const stepEntries = useMemo(() => {
    const raw = steps.map((step) => ({
      step,
      meta: step.kind === "tool" ? parseCuaToolMeta(step) : null,
    }));

    // Link each screenshot to its immediately following tap/swipe overlay and suppress duplicate thumbnails
    const seenRecentMediaUrl = new Set<string>();
    let prevToolWasScreenshotWithMedia = false;
    return raw.map((entry, idx) => {
      if (entry.step.kind !== "tool" || !entry.meta) {
        return {
          ...entry,
          displayMedia: [] as ToolMediaItem[],
          pairedOverlay: undefined as CuaActionOverlay | undefined,
          duplicateImageRead: false,
        };
      }

      const rawMedia = entry.step.media ?? [];
      // Single-frame screenshot & post-action phone tools render 1 crisp card (zero duplicates)
      const displayMedia =
        entry.meta.isScreenshot || entry.meta.isPhone ? rawMedia.slice(0, 1) : rawMedia;
      const urls = rawMedia.map((m) => m.url);
      const duplicateImageRead = Boolean(
        entry.meta.isImageRead &&
          ((urls.length > 0 && urls.every((u) => seenRecentMediaUrl.has(u))) ||
            prevToolWasScreenshotWithMedia),
      );
      for (const u of urls) seenRecentMediaUrl.add(u);
      prevToolWasScreenshotWithMedia = Boolean(
        (entry.meta.isScreenshot || entry.meta.isPhone) && displayMedia.length > 0,
      );

      let pairedOverlay: CuaActionOverlay | undefined;
      if (entry.meta.overlay && displayMedia.length > 0) {
        // Direct action step (e.g. phone_act tap/swipe) carrying its own post-action screenshot
        pairedOverlay = entry.meta.overlay;
      } else if (entry.meta.isScreenshot || (!duplicateImageRead && displayMedia.length > 0)) {
        for (let j = idx + 1; j < raw.length; j += 1) {
          const next = raw[j]!;
          if (next.step.kind !== "tool" || !next.meta) continue;
          if (next.meta.isImageRead || next.meta.isMetaTool) continue;
          if (next.meta.isScreenshot) break;
          if (next.meta.overlay) {
            pairedOverlay = next.meta.overlay;
            break;
          }
          if ((next.step.media?.length ?? 0) > 0) break;
        }
      }

      return { ...entry, displayMedia, pairedOverlay, duplicateImageRead };
    });
  }, [steps]);

  const galleryItems = useMemo(() => {
    const items: Array<{
      key: string;
      media: ToolMediaItem;
      caption: string;
      isPhone: boolean;
      overlay?: CuaActionOverlay;
    }> = [];
    for (const entry of stepEntries) {
      if (entry.step.kind !== "tool" || !entry.meta || entry.duplicateImageRead) continue;
      if (entry.displayMedia.length === 0) continue;
      for (let mIdx = 0; mIdx < entry.displayMedia.length; mIdx += 1) {
        items.push({
          key: `${entry.step.key}-m${mIdx}`,
          media: entry.displayMedia[mIdx]!,
          caption: entry.meta.displayName,
          isPhone: entry.meta.isPhone || entry.meta.isImageRead,
          overlay: entry.pairedOverlay,
        });
      }
    }
    return items;
  }, [stepEntries]);

  const runningEntry = [...stepEntries]
    .reverse()
    .find((e) => e.step.kind === "tool" && e.step.status === "running");
  const hasFailed = steps.some((s) => s.kind === "tool" && s.status === "failed");
  const [expanded, setExpanded] = useState(isLive || hasFailed);

  useEffect(() => {
    if (isLive || hasFailed) setExpanded(true);
  }, [isLive, hasFailed]);

  const rawToolCount = steps.filter((s) => s.kind === "tool").length;
  const actionToolCount = stepEntries.filter(
    (e) => e.step.kind === "tool" && !e.meta?.isMetaTool,
  ).length;
  const toolCount = actionToolCount > 0 ? actionToolCount : rawToolCount;
  const thinkCount = steps.filter((s) => s.kind === "thinking").length;

  const summaryLabel = isLive
    ? runningEntry?.meta
      ? `正在执行 · ${runningEntry.meta.displayName}`
      : "正在思考与推理…"
    : galleryItems.length > 0
      ? `已完成 ${toolCount} 项操作 · ${galleryItems.length} 张画面截屏`
      : toolCount > 0 && thinkCount > 0
        ? `已完成 ${toolCount} 项工具调用 · 含思考过程`
        : toolCount > 0
          ? `已完成 ${toolCount} 项工具调用`
          : "思考过程";

  return (
    <div className="intent-worklog">
      <div className="intent-worklog-head-row">
        <button
          type="button"
          className="intent-worklog-toggle"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
        >
          {isLive ? (
            <span className="native-reuse-dot ready" aria-hidden="true" />
          ) : (
            <SparkleThinIcon size={12} />
          )}
          <span>{summaryLabel}</span>
          {expanded ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
        </button>
        {isLive && onStopAgent && (
          <button
            type="button"
            className="intent-inline-stop-btn"
            disabled={stopBusy}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onStopAgent();
            }}
            title="立即中止正在运行的 Agent (Esc 或 ⌘.)"
          >
            <StopSquareIcon size={10} />
            <span>{stopBusy ? "中止中…" : "中止"}</span>
          </button>
        )}
      </div>

      {!expanded && galleryItems.length > 0 && (
        <div className="intent-media-strip" aria-label="本次执行截屏预览">
          {galleryItems.slice(-4).map((g) => (
            <CuaMediaThumbnailCard
              key={g.key}
              media={g.media}
              caption={g.caption}
              isPhone={g.isPhone}
              overlay={g.overlay}
              compact
              onOpenImage={onOpenImage}
            />
          ))}
          {galleryItems.length > 4 && (
            <button
              type="button"
              className="intent-media-more-btn"
              onClick={() => setExpanded(true)}
              title="展开查看全部执行步骤与截屏"
            >
              +{galleryItems.length - 4}
            </button>
          )}
        </div>
      )}

      {expanded && (
        <div className="intent-worklog-rail">
          {stepEntries.map(({ step, meta, displayMedia, pairedOverlay, duplicateImageRead }, sIdx) => {
            const isStepStreaming = isLive && sIdx === steps.length - 1;
            if (step.kind === "thinking") {
              return (
                <div
                  key={step.key}
                  className="intent-worklog-step"
                  data-status={isStepStreaming ? "running" : "ok"}
                >
                  <details className="intent-step-details" open={isStepStreaming}>
                    <summary>
                      <span className="tool-line-left" style={{ fontFamily: "var(--font)" }}>
                        <SparkleThinIcon size={12} />
                        <span style={{ fontWeight: 500 }}>
                          {isStepStreaming ? "思考中" : "思考过程"}
                        </span>
                        {step.text && (
                          <span className="thinking-preview">{firstLine(step.text)}</span>
                        )}
                      </span>
                    </summary>
                    <div className="thinking-body" style={{ marginLeft: 8, marginTop: 4 }}>
                      <SmoothStreamText
                        text={step.text}
                        isStreaming={isStepStreaming}
                        markdown
                        showCaret={false}
                        onTick={onTick}
                        onOpenImage={onOpenImage}
                      />
                    </div>
                  </details>
                </div>
              );
            }

            if (meta?.isMetaTool) {
              return null;
            }

            const hasMedia = Boolean(displayMedia.length > 0 && !duplicateImageRead);
            const showCuaView = Boolean(meta && (meta.isCua || hasMedia));
            const label = duplicateImageRead
              ? "已读取截屏画面"
              : meta?.displayName || step.name;

            return (
              <div key={step.key} className="intent-worklog-step" data-status={step.status}>
                {showCuaView ? (
                  <div className="intent-cua-step-card">
                    <div className="intent-cua-step-head">
                      <span className="tool-line-left" style={{ fontFamily: "var(--font)" }}>
                        {meta?.isScreenshot || hasMedia ? (
                          <CameraIcon size={12} />
                        ) : meta?.isPhone ? (
                          <PhoneIcon size={12} />
                        ) : (
                          <WrenchIcon size={12} />
                        )}
                        <strong className="intent-cua-step-title">{label}</strong>
                        {meta?.badge && !duplicateImageRead && (
                          <span className="intent-cua-badge">{meta.badge}</span>
                        )}
                      </span>
                      <span
                        className="tabular"
                        style={{
                          fontFamily: "var(--mono)",
                          fontSize: 11,
                          flexShrink: 0,
                          color:
                            step.status === "ok"
                              ? "var(--text-3)"
                              : step.status === "failed"
                                ? "var(--danger)"
                                : "#10b981",
                        }}
                      >
                        {step.status === "running"
                          ? "running"
                          : step.status === "ok"
                            ? "done"
                            : "error"}
                      </span>
                    </div>

                    {hasMedia && (
                      <div className="intent-cua-media-row">
                        {displayMedia.map((m, mIdx) => (
                          <CuaMediaThumbnailCard
                            key={`${step.key}-img-${mIdx}`}
                            media={m}
                            caption={label}
                            isPhone={Boolean(meta?.isPhone || meta?.isImageRead)}
                            overlay={pairedOverlay}
                            onOpenImage={onOpenImage}
                          />
                        ))}
                      </div>
                    )}

                    {(step.inputSummary || step.outputSummary) && (
                      <details
                        className="intent-raw-details"
                        open={step.status === "failed"}
                      >
                        <summary className="intent-raw-summary">
                          {step.status === "failed" ? "查看错误与原始参数" : "查看原始参数"}
                        </summary>
                        {step.inputSummary && (
                          <pre className="intent-step-detail-card">{step.inputSummary}</pre>
                        )}
                        {step.outputSummary && (
                          <pre className="intent-step-detail-card">{step.outputSummary}</pre>
                        )}
                      </details>
                    )}
                  </div>
                ) : (
                  <details className="intent-step-details" open={step.status === "failed"}>
                    <summary>
                      <span className="tool-line-left">
                        <WrenchIcon size={12} />
                        <strong style={{ fontWeight: 600 }}>{label}</strong>
                        {meta?.preview && (
                          <span className="tool-line-preview">{meta.preview}</span>
                        )}
                      </span>
                      <span
                        className="tabular"
                        style={{
                          fontFamily: "var(--mono)",
                          fontSize: 11.5,
                          flexShrink: 0,
                          color:
                            step.status === "ok"
                              ? "var(--text-3)"
                              : step.status === "failed"
                                ? "var(--danger)"
                                : "#10b981",
                        }}
                      >
                        {step.status === "running"
                          ? "running"
                          : step.status === "ok"
                            ? "done"
                            : "error"}
                      </span>
                    </summary>
                    {step.inputSummary && (
                      <pre className="intent-step-detail-card">{step.inputSummary}</pre>
                    )}
                    {step.outputSummary && (
                      <pre className="intent-step-detail-card">{step.outputSummary}</pre>
                    )}
                  </details>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});

type TimelineBlock =
  | {
      kind: "user";
      key: string;
      turnId?: string;
      text: string;
      attachments?: PromptAttachment[];
      checkpointRef?: string;
    }
  | { kind: "assistant"; key: string; text: string }
  | { kind: "thinking"; key: string; text: string }
  | {
      kind: "tool";
      key: string;
      name: string;
      inputSummary: string;
      outputSummary?: string;
      media?: ToolMediaItem[];
      status: "running" | "ok" | "failed";
    }
  | { kind: "system"; key: string; level: string; text: string };

function foldEvents(events: StoredEvent[]): TimelineBlock[] {
  const blocks: TimelineBlock[] = [];
  const assistantByKey = new Map<string, Extract<TimelineBlock, { kind: "assistant" }>>();
  const thinkingByKey = new Map<string, Extract<TimelineBlock, { kind: "thinking" }>>();
  const toolByKey = new Map<string, Extract<TimelineBlock, { kind: "tool" }>>();

  for (const item of events) {
    const ev = item.event;
    if (ev.type === "turn.started") {
      blocks.push({
        kind: "user",
        key: `u-${item.seq}`,
        turnId: ev.turnId,
        text: ev.prompt,
        attachments: ev.attachments,
        checkpointRef: ev.checkpointRef,
      });
    } else if (ev.type === "message.delta") {
      const k = `${ev.turnId}:${ev.itemId}`;
      let b = assistantByKey.get(k);
      if (!b) {
        b = { kind: "assistant", key: `a-${item.seq}`, text: "" };
        assistantByKey.set(k, b);
        blocks.push(b);
      }
      b.text += ev.text;
    } else if (ev.type === "thinking.delta") {
      const k = `${ev.turnId}:${ev.itemId}`;
      let b = thinkingByKey.get(k);
      if (!b) {
        b = { kind: "thinking", key: `th-${item.seq}`, text: "" };
        thinkingByKey.set(k, b);
        blocks.push(b);
      }
      b.text += ev.text;
    } else if (ev.type === "tool.started") {
      const k = `${ev.turnId}:${ev.toolId}`;
      const b: Extract<TimelineBlock, { kind: "tool" }> = {
        kind: "tool",
        key: `tool-${item.seq}`,
        name: ev.name,
        inputSummary: ev.inputSummary,
        status: "running",
      };
      toolByKey.set(k, b);
      blocks.push(b);
    } else if (ev.type === "tool.updated") {
      const b = toolByKey.get(`${ev.turnId}:${ev.toolId}`);
      if (b) {
        b.outputSummary = ((b.outputSummary ?? "") + ev.outputDelta).slice(-1600);
        const extracted = extractToolMedia(b.name, b.inputSummary, b.outputSummary, b.media);
        if (extracted.length > 0) b.media = extracted;
      }
    } else if (ev.type === "tool.completed") {
      const b = toolByKey.get(`${ev.turnId}:${ev.toolId}`);
      if (b) {
        b.status = ev.ok ? "ok" : "failed";
        if (ev.outputSummary) b.outputSummary = ev.outputSummary;
        const rawMedia = (ev as { media?: unknown }).media;
        const extracted = extractToolMedia(
          b.name,
          b.inputSummary,
          b.outputSummary,
          rawMedia ?? b.media,
        );
        if (extracted.length > 0) b.media = extracted;
      }
    } else if (ev.type === "turn.failed") {
      blocks.push({ kind: "system", key: `err-${item.seq}`, level: "error", text: ev.error });
    } else if (ev.type === "system.log") {
      blocks.push({ kind: "system", key: `log-${item.seq}`, level: ev.level, text: ev.message });
    }
  }
  return blocks;
}

function safeSliceEnd(text: string, idx: number): number {
  if (idx <= 0) return 0;
  if (idx >= text.length) return text.length;
  let end = idx;
  const code = text.charCodeAt(end - 1);
  // Avoid splitting a UTF-16 surrogate pair (emoji / CJK ext)
  if (code >= 0xd800 && code <= 0xdbff && end < text.length) {
    end += 1;
  }
  // Avoid landing between paired Markdown delimiters (** or ~~ or ```) for 1 frame
  if (
    end < text.length &&
    ((text[end - 1] === "*" && text[end] === "*") ||
      (text[end - 1] === "~" && text[end] === "~") ||
      (text[end - 1] === "`" && text[end] === "`"))
  ) {
    end += 1;
  }
  return end;
}

/**
 * 60Hz / 120Hz ProMotion adaptive fluid text streamer.
 * Smooths bursty upstream chunks (e.g. 20–50 chars every ~110ms from ACP/LLM APIs)
 * into continuous frame-paced Markdown rendering without ever replaying settled history.
 */
const SmoothStreamText = memo(function SmoothStreamText({
  text,
  isStreaming,
  markdown = true,
  showCaret = true,
  onTick,
  onOpenImage,
}: {
  text: string;
  isStreaming: boolean;
  markdown?: boolean;
  showCaret?: boolean;
  onTick?: () => void;
  onOpenImage?: (img: LightboxImageItem) => void;
}) {
  const reducedMotion =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  // Never replay long historical messages on thread switch; smoothly glide new streaming messages
  const initialLen =
    reducedMotion || !isStreaming || text.length > 96 ? text.length : 0;

  const [shownLen, setShownLen] = useState(initialLen);
  const shownFloatRef = useRef(initialLen);
  const targetRef = useRef(text);
  const streamingRef = useRef(isStreaming);
  const onTickRef = useRef(onTick);
  const rafRef = useRef<number | null>(null);

  targetRef.current = text;
  streamingRef.current = isStreaming;
  onTickRef.current = onTick;

  useEffect(() => {
    if (reducedMotion) {
      shownFloatRef.current = text.length;
      setShownLen(text.length);
      return;
    }

    if (text.length < shownFloatRef.current) {
      shownFloatRef.current = text.length;
      setShownLen(text.length);
      return;
    }

    if (shownFloatRef.current >= text.length) {
      return;
    }

    if (rafRef.current !== null) return;

    let lastTime = performance.now();

    const step = (now: number) => {
      const dt = Math.min(40, Math.max(4, now - lastTime));
      lastTime = now;

      const target = targetRef.current;
      const remaining = target.length - shownFloatRef.current;

      if (remaining <= 0.05) {
        shownFloatRef.current = target.length;
        setShownLen(target.length);
        onTickRef.current?.();
        rafRef.current = null;
        return;
      }

      const active = streamingRef.current;
      // Adaptive velocity: glides smoothly across ~110ms chunk gaps without stalling or lagging
      const charsPerSec = active
        ? Math.max(52, Math.min(960, 36 + remaining * 7.6))
        : Math.max(220, Math.min(1800, remaining * 16));

      const advance = Math.max(1, (charsPerSec * dt) / 1000);
      const nextFloat = Math.min(target.length, shownFloatRef.current + advance);
      const nextInt = safeSliceEnd(target, Math.floor(nextFloat));
      shownFloatRef.current = Math.max(nextFloat, nextInt);

      setShownLen((prev) => (prev === nextInt ? prev : nextInt));
      onTickRef.current?.();

      if (nextInt < target.length) {
        rafRef.current = window.requestAnimationFrame(step);
      } else {
        rafRef.current = null;
      }
    };

    rafRef.current = window.requestAnimationFrame(step);
  }, [text, isStreaming, reducedMotion]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  const visible = shownLen >= text.length ? text : text.slice(0, shownLen);
  const activelyFlowing = isStreaming || shownLen < text.length;

  if (markdown) {
    return (
      <MarkdownContent
        text={visible}
        isStreaming={activelyFlowing}
        showCaret={showCaret && isStreaming}
        onOpenImage={onOpenImage}
      />
    );
  }

  if (!activelyFlowing || visible.length === 0) {
    return (
      <>
        {visible}
        {isStreaming && showCaret && <span className="stream-caret" aria-hidden="true" />}
      </>
    );
  }

  const tipChars = Math.min(6, visible.length);
  const splitIdx = safeSliceEnd(visible, Math.max(0, visible.length - tipChars));
  const settled = visible.slice(0, splitIdx);
  const tip = visible.slice(splitIdx);

  return (
    <>
      {settled}
      <span className="stream-tip-ink">{tip}</span>
      {isStreaming && showCaret && <span className="stream-caret" aria-hidden="true" />}
    </>
  );
});

function firstLine(text?: string): string {
  if (!text) return "";
  const line = text.trim().split("\n")[0] ?? "";
  return line.length > 72 ? `${line.slice(0, 72)}…` : line;
}

interface SlashCommandItem {
  cmd: string;
  label: string;
  hint?: string;
  run: () => void;
}

const EFFORT_DISPLAY: Record<EffortLevel, string> = {
  none: "Off",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
};

const COMPOSER_SHORTCUT_GROUPS: Array<{ keys: string[]; label: string }> = [
  { keys: ["Enter"], label: "发送消息" },
  { keys: ["Shift", "Enter"], label: "换行（也支持 ⌥Enter）" },
  { keys: ["↑", "↓"], label: "翻阅本会话历史输入" },
  { keys: ["/"], label: "打开斜杠命令面板" },
  { keys: ["Shift", "Tab"], label: "切换权限模式（审批 / 自动改写 / 规划 / 全自动）" },
  { keys: ["⌘", "⇧", "E"], label: "切换推理强度" },
  { keys: ["⌘", "⇧", "M"], label: "轮换当前引擎模型" },
  { keys: ["⌘", "K"], label: "清空输入框草稿（⌘Z 可撤销）" },
  { keys: ["⌘", "J"], label: "展开 / 收起交互式工作区终端" },
  { keys: ["⌘", "V"], label: "粘贴剪贴板图片附件（或拖拽图片到输入框）" },
  { keys: ["⌘", "L"], label: "聚焦聊天输入框" },
  { keys: ["Esc"], label: "停止运行 / 关闭浮层（也支持 ⌘.）" },
  { keys: ["⌘", "↵"], label: "输入为空时一键允许权限（⌘⇧↵ 本会话 / ⌘⌫ 拒绝）" },
];

function readSavedPermissionMode(threadId: string): PermissionMode {
  try {
    const perThread = window.localStorage.getItem(`disbot:perm:${threadId}`);
    if (
      perThread === "default" ||
      perThread === "acceptEdits" ||
      perThread === "plan" ||
      perThread === "bypass"
    ) {
      return perThread;
    }
    const fallback = window.localStorage.getItem("disbot:perm:default");
    if (
      fallback === "default" ||
      fallback === "acceptEdits" ||
      fallback === "plan" ||
      fallback === "bypass"
    ) {
      return fallback;
    }
  } catch {
    // ignore storage errors
  }
  return "default";
}

interface AgentChatPaneProps {
  thread: Thread;
  events: StoredEvent[];
  approvals: ApprovalRequest[];
  latestApprovalId?: string | null;
  isFocused?: boolean;
  providers: ProviderStatus[];
  framesByBinding: Record<string, SurfaceFrame>;
  terminalByBinding: Record<string, string>;
  ptyState?: { output: string; running: boolean; exitCode: number | null };
  surfaceStateByBinding: Record<string, SurfaceViewState>;
  cuaWorkbenchOpen?: boolean;
  cuaWorkbenchTargetId?: string | null;
  onCloseCuaWorkbench?: () => void;
  onExpandCuaTarget?: (targetId: string) => Promise<void>;
  onFullscreenCuaTarget?: (targetId: string) => Promise<void>;
  onOpenCuaTerminal?: () => Promise<void>;
  onSendMessage: (
    prompt: string,
    opts?: {
      model?: string;
      effort?: EffortLevel;
      permissionMode?: PermissionMode;
      attachments?: PromptAttachment[];
    },
  ) => Promise<void>;
  onSteerQueuedMessage?: (msgId: string) => Promise<void>;
  onDeleteQueuedMessage?: (msgId: string) => Promise<QueuedMessage | undefined>;
  onRefreshDiff?: () => Promise<void>;
  onPtyOpen?: (cols: number, rows: number) => void;
  onPtyInput?: (data: string) => void;
  onPtyResize?: (cols: number, rows: number) => void;
  onPtyKill?: () => void;
  onPtyClearOutput?: () => void;
  onInterrupt: () => Promise<void>;
  onResolveApproval: (id: string, decision: ApprovalDecision) => Promise<void>;
  onToggleWeb?: () => void;
  onOpenDiff?: () => void;
  onOpenNew?: () => void;
  onExpandSurface: (bindingId: string) => void;
  onFullscreenSurface: (bindingId: string) => void;
  onHideSurface: (bindingId: string) => void;
  onSubscribeSurface: (bindingId: string) => void;
  onUnsubscribeSurface: (bindingId: string) => void;
  onSurfacePointer: (bindingId: string, event: SurfacePointerEvent) => void;
  onSurfaceKey: (bindingId: string, event: SurfaceKeyEvent) => void;
  onSurfaceTerminalInput: (bindingId: string, data: string) => void;
  onSurfaceAction: (bindingId: string, action: SurfaceDeviceAction) => void;
  onManageProviderAuth?: (provider: ProviderId) => void;
}

export function AgentChatPane({
  thread,
  events,
  approvals,
  latestApprovalId,
  isFocused = true,
  providers,
  framesByBinding,
  terminalByBinding,
  ptyState = { output: "", running: false, exitCode: null },
  surfaceStateByBinding,
  cuaWorkbenchOpen = false,
  cuaWorkbenchTargetId = null,
  onCloseCuaWorkbench,
  onExpandCuaTarget,
  onFullscreenCuaTarget,
  onOpenCuaTerminal,
  onSendMessage,
  onSteerQueuedMessage,
  onDeleteQueuedMessage,
  onRefreshDiff,
  onPtyOpen,
  onPtyInput,
  onPtyResize,
  onPtyKill,
  onPtyClearOutput,
  onInterrupt,
  onResolveApproval,
  onToggleWeb,
  onOpenDiff,
  onOpenNew,
  onExpandSurface,
  onFullscreenSurface,
  onHideSurface,
  onSubscribeSurface,
  onUnsubscribeSurface,
  onSurfacePointer,
  onSurfaceKey,
  onSurfaceTerminalInput,
  onSurfaceAction,
  onManageProviderAuth,
}: AgentChatPaneProps) {
  const [prompt, setPrompt] = useState("");
  const [sending, setSending] = useState(false);
  const [pendingAttachments, setPendingAttachments] = useState<PromptAttachment[]>([]);
  const [uploadingImageCount, setUploadingImageCount] = useState(0);
  const [dragOverImage, setDragOverImage] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [checkpointsByTurn, setCheckpointsByTurn] = useState<Record<string, TurnCheckpoint>>({});
  const [confirmRestoreTurnId, setConfirmRestoreTurnId] = useState<string | null>(null);
  const [restoringTurnId, setRestoringTurnId] = useState<string | null>(null);
  const [queueBusyId, setQueueBusyId] = useState<string | null>(null);
  const [optimisticUsers, setOptimisticUsers] = useState<
    Array<{ key: string; text: string; attachments?: PromptAttachment[]; expectedUserIndex: number }>
  >([]);
  const [turnModel, setTurnModel] = useState<string>("default");
  const [customModel, setCustomModel] = useState("");
  const [turnEffort, setTurnEffort] = useState<EffortLevel>("high");
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(() =>
    readSavedPermissionMode(thread.id),
  );
  const [zOrder, setZOrder] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [composerHint, setComposerHint] = useState<string | null>(null);
  const [stopBusy, setStopBusy] = useState(false);
  const [optimisticStoppedSeq, setOptimisticStoppedSeq] = useState<number | null>(null);
  const [lightboxImage, setLightboxImage] = useState<LightboxImageItem | null>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const draftBeforeHistoryRef = useRef("");
  const hintTimerRef = useRef<number | null>(null);
  const stickToBottomRef = useRef(true);

  const flashComposerHint = useCallback((text: string) => {
    setComposerHint(text);
    if (hintTimerRef.current !== null) window.clearTimeout(hintTimerRef.current);
    hintTimerRef.current = window.setTimeout(() => {
      setComposerHint(null);
      hintTimerRef.current = null;
    }, 1500);
  }, []);

  useEffect(() => {
    return () => {
      if (hintTimerRef.current !== null) window.clearTimeout(hintTimerRef.current);
    };
  }, []);

  const bringToFront = (bindingId: string) => {
    setZOrder((prev) => [...prev.filter((id) => id !== bindingId), bindingId]);
  };

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distFromBottom < 96;
  }, []);

  const scrollToBottomIfSticky = useCallback(() => {
    if (!stickToBottomRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, []);

  const providerInfo = providers.find((p) => p.id === thread.provider);
  const blocks = useMemo(() => foldEvents(events), [events]);
  const renderItems = useMemo(() => groupForIntentRender(blocks), [blocks]);
  const confirmedUserCount = useMemo(
    () => blocks.reduce((acc, b) => acc + (b.kind === "user" ? 1 : 0), 0),
    [blocks],
  );
  const latestTurnState = useMemo(() => {
    let lastStartedSeq = -1;
    let lastEndedSeq = -1;
    for (const item of events) {
      const t = item.event.type;
      if (t === "turn.started") lastStartedSeq = item.seq;
      else if (t === "turn.completed" || t === "turn.failed") lastEndedSeq = item.seq;
    }
    const hasRunningTool = blocks.some((b) => b.kind === "tool" && b.status === "running");
    const unfinished = lastStartedSeq > lastEndedSeq || hasRunningTool;
    return { lastStartedSeq, unfinished };
  }, [events, blocks]);

  useEffect(() => {
    setOptimisticStoppedSeq(null);
  }, [thread.id]);

  useEffect(() => {
    if (
      optimisticStoppedSeq !== null &&
      latestTurnState.lastStartedSeq > optimisticStoppedSeq
    ) {
      setOptimisticStoppedSeq(null);
    }
  }, [optimisticStoppedSeq, latestTurnState.lastStartedSeq]);

  const isOptimisticallyStopped =
    optimisticStoppedSeq !== null && latestTurnState.lastStartedSeq <= optimisticStoppedSeq;
  const hasActiveUnfinishedTurnInEvents =
    latestTurnState.unfinished && !isOptimisticallyStopped;
  const isAgentActive =
    !isOptimisticallyStopped &&
    (thread.status === "running" ||
      thread.status === "waiting_approval" ||
      hasActiveUnfinishedTurnInEvents);

  const handleStopAgent = useCallback(async () => {
    if (stopBusy) return;
    setStopBusy(true);
    setOptimisticStoppedSeq(latestTurnState.lastStartedSeq);
    flashComposerHint("正在中止…");
    try {
      await onInterrupt();
      flashComposerHint("已中止运行");
    } catch (err) {
      setOptimisticStoppedSeq(null);
      flashComposerHint(err instanceof Error ? err.message : "中止失败");
    } finally {
      setStopBusy(false);
    }
  }, [stopBusy, latestTurnState.lastStartedSeq, onInterrupt, flashComposerHint]);
  const visibleOptimistic = useMemo(
    () => optimisticUsers.filter((m) => m.expectedUserIndex >= confirmedUserCount),
    [optimisticUsers, confirmedUserCount],
  );

  useEffect(() => {
    setOptimisticUsers([]);
    setPendingAttachments([]);
    setConfirmRestoreTurnId(null);
    setHistoryIndex(-1);
    draftBeforeHistoryRef.current = "";
    setSlashDismissed(false);
    setShortcutsOpen(false);
    setPermissionMode(readSavedPermissionMode(thread.id));
    stickToBottomRef.current = true;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    if (isFocused) {
      window.requestAnimationFrame(() => {
        const ta = textareaRef.current;
        const active = document.activeElement as HTMLElement | null;
        if (ta && (!active || active === document.body || active.tagName === "DIV" || active.tagName === "BUTTON")) {
          ta.focus();
        }
      });
    }
  }, [thread.id, isFocused]);

  // Fetch per-turn Git checkpoints whenever thread loads or turns complete
  const completedTurnCount = useMemo(
    () =>
      events.reduce(
        (acc, item) =>
          acc + (item.event.type === "turn.completed" || item.event.type === "turn.started" ? 1 : 0),
        0,
      ),
    [events],
  );
  const refreshCheckpoints = useCallback(async () => {
    try {
      const res = await api.getThreadCheckpoints(thread.id);
      const map: Record<string, TurnCheckpoint> = {};
      for (const cp of res.checkpoints ?? []) {
        map[cp.turnId] = cp;
      }
      setCheckpointsByTurn(map);
    } catch {
      // ignore if non-git workspace or backend hasn't restarted yet
    }
  }, [thread.id]);

  useEffect(() => {
    void refreshCheckpoints();
  }, [refreshCheckpoints, completedTurnCount, thread.status]);

  const uploadImageFiles = useCallback(
    async (files: File[]) => {
      const images = files.filter((f) => f.type.startsWith("image/"));
      if (images.length === 0) return;
      setUploadingImageCount((n) => n + images.length);
      try {
        for (const file of images) {
          if (file.size > 15 * 1024 * 1024) {
            flashComposerHint(`图片 ${file.name} 超过 15MB 限制`);
            continue;
          }
          const dataBase64 = await readFileAsBase64(file);
          const res = await api.uploadAttachment({
            name: file.name || `image-${Date.now()}.png`,
            mimeType: file.type || "image/png",
            dataBase64,
          });
          if (res.ok && res.attachment) {
            setPendingAttachments((prev) => [...prev, res.attachment]);
          }
        }
      } catch (err) {
        flashComposerHint(err instanceof Error ? err.message : "上传图片失败");
      } finally {
        setUploadingImageCount((n) => Math.max(0, n - images.length));
      }
    },
    [flashComposerHint],
  );

  const handleRestoreCheckpoint = useCallback(
    async (turnId: string) => {
      if (restoringTurnId) return;
      setRestoringTurnId(turnId);
      try {
        await api.restoreThreadCheckpoint(thread.id, turnId, "before");
        setConfirmRestoreTurnId(null);
        await onRefreshDiff?.();
        void refreshCheckpoints();
        flashComposerHint("已回滚工作区代码（已自动创建恢复前备份快照）");
      } catch (err) {
        flashComposerHint(err instanceof Error ? err.message : "回滚失败");
      } finally {
        setRestoringTurnId(null);
      }
    },
    [restoringTurnId, thread.id, onRefreshDiff, refreshCheckpoints, flashComposerHint],
  );

  // Auto-grow composer textarea smoothly up to 220px
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    const nextH = Math.min(220, Math.max(60, ta.scrollHeight));
    ta.style.height = `${nextH}px`;
    ta.style.overflowY = ta.scrollHeight > 220 ? "auto" : "hidden";
  }, [prompt]);

  // Focus composer on Cmd+L (forwarded from Electron menu or web fallback) and global quick keys
  useEffect(() => {
    if (!isFocused) return;
    const focusComposer = () => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      const len = ta.value.length;
      ta.setSelectionRange(len, len);
    };
    const onFocusEvent = () => focusComposer();
    const onGlobalKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inEditable =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        setTerminalOpen((v) => !v);
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "l" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        focusComposer();
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key === "/" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key === "." && isAgentActive) {
        e.preventDefault();
        void handleStopAgent();
        return;
      }

      if (!inEditable && e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        focusComposer();
        setPrompt("/");
        setSlashDismissed(false);
        setSlashIndex(0);
        return;
      }

      if (!inEditable && e.key === "Escape") {
        if (shortcutsOpen) {
          setShortcutsOpen(false);
        } else if (isAgentActive) {
          e.preventDefault();
          void handleStopAgent();
        }
      }
    };
    window.addEventListener("disbot:focus-composer", onFocusEvent);
    window.addEventListener("keydown", onGlobalKey);
    return () => {
      window.removeEventListener("disbot:focus-composer", onFocusEvent);
      window.removeEventListener("keydown", onGlobalKey);
    };
  }, [isFocused, isAgentActive, handleStopAgent, shortcutsOpen]);

  useEffect(() => {
    if (optimisticUsers.length === 0) return;
    if (optimisticUsers.some((m) => m.expectedUserIndex < confirmedUserCount)) {
      setOptimisticUsers((prev) =>
        prev.filter((m) => m.expectedUserIndex >= confirmedUserCount),
      );
    }
  }, [confirmedUserCount, optimisticUsers]);

  useEffect(() => {
    const def = thread.model ?? providerInfo?.defaultModel ?? providerInfo?.models[0]?.id ?? "default";
    setTurnModel(def);
    const m = providerInfo?.models.find((x) => x.id === def);
    if (m?.defaultEffort) setTurnEffort(m.defaultEffort);
  }, [thread.id, thread.provider, thread.model, providerInfo]);

  useEffect(() => {
    scrollToBottomIfSticky();
  }, [blocks.length, visibleOptimistic.length, approvals.length, scrollToBottomIfSticky]);

  const threadModels = providerInfo?.models ?? [];
  const selectedModelObj = threadModels.find((m) => m.id === turnModel);
  const efforts = (selectedModelObj?.supportedEfforts ?? ["low", "medium", "high", "max"]).filter(
    (e) => e !== "none",
  );

  const sentHistory = useMemo(() => {
    const items: string[] = [];
    for (const b of blocks) {
      if (b.kind === "user" && b.text.trim()) items.push(b.text);
    }
    for (const o of visibleOptimistic) {
      if (o.text.trim()) items.push(o.text);
    }
    return items;
  }, [blocks, visibleOptimistic]);

  const popoverSurfaces = thread.surfaces.filter(
    (s) => (surfaceStateByBinding[s.bindingId] ?? "hidden") === "popover",
  );

  const submitPrompt = useCallback(
    async (overrideText?: string) => {
      const rawText = (overrideText ?? prompt).trim();
      const attachmentsToSend = overrideText ? [] : pendingAttachments;
      if ((!rawText && attachmentsToSend.length === 0) || sending || uploadingImageCount > 0) {
        return;
      }
      const text = rawText || "请查看图片附件";
      const queuing = isAgentActive;
      const optKey = `opt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const expectedUserIndex = confirmedUserCount + visibleOptimistic.length;

      // 0ms synchronous Optimistic UI paint: flush before daemon round-trip so Enter never stutters
      stickToBottomRef.current = true;
      draftBeforeHistoryRef.current = "";
      flushSync(() => {
        if (!overrideText) {
          setPrompt("");
          setPendingAttachments([]);
        }
        setHistoryIndex(-1);
        setSlashDismissed(false);
        setShortcutsOpen(false);
        if (!queuing) {
          setOptimisticUsers((prev) => [
            ...prev.filter((m) => m.expectedUserIndex >= confirmedUserCount),
            {
              key: optKey,
              text,
              attachments: attachmentsToSend.length > 0 ? attachmentsToSend : undefined,
              expectedUserIndex,
            },
          ]);
        }
        setSending(true);
      });
      scrollToBottomIfSticky();

      try {
        const m = turnModel === "__custom__" ? customModel.trim() || undefined : turnModel;
        await onSendMessage(text, {
          model: m,
          effort: turnEffort,
          permissionMode,
          attachments: attachmentsToSend.length > 0 ? attachmentsToSend : undefined,
        });
        if (queuing) {
          flashComposerHint("已加入待发送队列");
        }
      } catch (err) {
        if (!queuing) {
          setOptimisticUsers((prev) => prev.filter((m) => m.key !== optKey));
        }
        if (!overrideText && attachmentsToSend.length > 0) {
          setPendingAttachments(attachmentsToSend);
        }
        flashComposerHint(err instanceof Error ? err.message : "发送失败");
      } finally {
        setSending(false);
      }
    },
    [
      prompt,
      pendingAttachments,
      sending,
      uploadingImageCount,
      isAgentActive,
      confirmedUserCount,
      visibleOptimistic.length,
      scrollToBottomIfSticky,
      turnModel,
      customModel,
      onSendMessage,
      turnEffort,
      permissionMode,
      flashComposerHint,
    ],
  );

  const handlePermissionModeChange = useCallback(
    (next: PermissionMode) => {
      setPermissionMode(next);
      try {
        window.localStorage.setItem(`disbot:perm:${thread.id}`, next);
        window.localStorage.setItem("disbot:perm:default", next);
      } catch {
        // ignore storage errors
      }
    },
    [thread.id],
  );

  const cyclePermissionMode = useCallback(() => {
    const idx = PERMISSION_MODE_ORDER.indexOf(permissionMode);
    const next = PERMISSION_MODE_ORDER[(idx + 1) % PERMISSION_MODE_ORDER.length]!;
    handlePermissionModeChange(next);
    flashComposerHint(`权限模式：${PERMISSION_MODE_META[next].label}`);
  }, [permissionMode, handlePermissionModeChange, flashComposerHint]);

  const cycleEffort = useCallback(() => {
    if (efforts.length <= 1) return;
    const idx = efforts.findIndex((e) => e === turnEffort);
    const next = efforts[(idx + 1) % efforts.length]!;
    setTurnEffort(next);
    flashComposerHint(`思考强度：${EFFORT_DISPLAY[next]}`);
  }, [efforts, turnEffort, flashComposerHint]);

  const cycleModel = useCallback(() => {
    if (threadModels.length <= 1) return;
    const idx = threadModels.findIndex((m) => m.id === turnModel);
    const next = threadModels[(idx + 1) % threadModels.length]!;
    setTurnModel(next.id);
    if (next.defaultEffort && next.defaultEffort !== "none") {
      setTurnEffort(next.defaultEffort);
    }
    flashComposerHint(`模型：${next.label}`);
  }, [threadModels, turnModel, flashComposerHint]);

  const clearComposer = useCallback(() => {
    const ta = textareaRef.current;
    setHistoryIndex(-1);
    draftBeforeHistoryRef.current = "";
    setSlashDismissed(false);
    if (ta) {
      ta.focus();
      ta.select();
      // Preserve native Cmd+Z undo stack when clearing
      try {
        document.execCommand("insertText", false, "");
      } catch {
        // ignore fallback below
      }
    }
    setPrompt("");
  }, []);

  const slashCommands = useMemo<SlashCommandItem[]>(() => {
    const list: SlashCommandItem[] = [];
    if (onToggleWeb) {
      list.push({
        cmd: "/web",
        label: "打开 / 切换内置浏览器浮窗",
        run: () => {
          setPrompt("");
          onToggleWeb();
        },
      });
    }
    if (onOpenDiff) {
      list.push({
        cmd: "/diff",
        label: "打开代码变更 Diff 面板",
        run: () => {
          setPrompt("");
          onOpenDiff();
        },
      });
    }
    list.push(
      {
        cmd: "/terminal",
        label: "展开 / 收起交互式工作区终端",
        hint: "⌘J",
        run: () => {
          setPrompt("");
          setTerminalOpen((v) => !v);
        },
      },
      {
        cmd: "/mode",
        label: "切换下一档权限模式（审批 / 自动改写 / 规划 / 全自动）",
        hint: "Shift+Tab",
        run: () => {
          setPrompt("");
          cyclePermissionMode();
        },
      },
      {
        cmd: "/effort",
        label: "切换下一档思考强度",
        hint: "⌘⇧E",
        run: () => {
          setPrompt("");
          cycleEffort();
        },
      },
      {
        cmd: "/model",
        label: "切换当前引擎的下一个模型",
        hint: "⌘⇧M",
        run: () => {
          setPrompt("");
          cycleModel();
        },
      },
    );
    if (isAgentActive) {
      list.push({
        cmd: "/stop",
        label: "立即停止当前运行的 Agent",
        hint: "Esc",
        run: () => {
          setPrompt("");
          void handleStopAgent();
        },
      });
    }
    list.push({
      cmd: "/compact",
      label: "压缩当前会话上下文（发送给原厂 Agent）",
      run: () => {
        void submitPrompt("/compact");
      },
    });
    if (onOpenNew) {
      list.push({
        cmd: "/new",
        label: "新建会话",
        run: () => {
          setPrompt("");
          onOpenNew();
        },
      });
    }
    list.push({
      cmd: "/clear",
      label: "清空输入框草稿",
      hint: "⌘K",
      run: () => {
        clearComposer();
      },
    });
    return list;
  }, [
    onToggleWeb,
    onOpenDiff,
    onOpenNew,
    cyclePermissionMode,
    cycleEffort,
    cycleModel,
    isAgentActive,
    handleStopAgent,
    submitPrompt,
    clearComposer,
  ]);

  const slashQuery =
    !slashDismissed && prompt.startsWith("/") && !prompt.includes("\n") && !prompt.includes(" ")
      ? prompt.toLowerCase()
      : null;

  const filteredSlashCommands = useMemo(() => {
    if (slashQuery === null) return [];
    if (slashQuery === "/") return slashCommands;
    return slashCommands.filter(
      (item) => item.cmd.startsWith(slashQuery) || item.label.toLowerCase().includes(slashQuery.slice(1)),
    );
  }, [slashQuery, slashCommands]);

  const slashOpen = slashQuery !== null && filteredSlashCommands.length > 0;

  useEffect(() => {
    setSlashIndex(0);
  }, [slashQuery]);

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const ta = e.currentTarget;
    const mod = e.metaKey || e.ctrlKey;

    // 1. Slash command palette keyboard control
    if (slashOpen) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSlashIndex((i) => (i + 1) % filteredSlashCommands.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSlashIndex((i) => (i - 1 + filteredSlashCommands.length) % filteredSlashCommands.length);
        return;
      }
      if ((e.key === "Enter" && !e.shiftKey && !e.altKey) || e.key === "Tab") {
        e.preventDefault();
        const item = filteredSlashCommands[slashIndex] ?? filteredSlashCommands[0];
        item?.run();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setSlashDismissed(true);
        return;
      }
    }

    // 2. Escape: close cheatsheet popover, or interrupt active Agent
    if (e.key === "Escape") {
      if (shortcutsOpen) {
        e.preventDefault();
        setShortcutsOpen(false);
        return;
      }
      if (isAgentActive) {
        e.preventDefault();
        void handleStopAgent();
        return;
      }
    }

    // 3. Cmd+. or Ctrl+C (when input empty & no selection): stop running Agent
    if (
      isAgentActive &&
      ((mod && e.key === ".") ||
        (e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "c" && prompt === ""))
    ) {
      e.preventDefault();
      void handleStopAgent();
      return;
    }

    // 4. Quick approval shortcuts right from empty composer when permission card is docked above
    const firstApproval = approvals[0];
    if (firstApproval && prompt.trim() === "") {
      if (mod && e.shiftKey && e.key === "Enter" && firstApproval.kind !== "surface_handoff") {
        e.preventDefault();
        void onResolveApproval(firstApproval.id, "approve_session");
        return;
      }
      if (mod && !e.shiftKey && e.key === "Enter") {
        e.preventDefault();
        void onResolveApproval(firstApproval.id, "approve");
        return;
      }
      if (mod && !e.shiftKey && e.key === "Backspace" && firstApproval.kind !== "surface_handoff") {
        e.preventDefault();
        void onResolveApproval(firstApproval.id, "deny");
        return;
      }
    }

    // 5. Shift+Tab: cycle permission mode (matching Claude Code / T3 Code native shortcut)
    if (e.key === "Tab" && e.shiftKey && !mod && !e.altKey) {
      e.preventDefault();
      cyclePermissionMode();
      return;
    }

    // 5b. Cmd+Shift+E: cycle reasoning effort (low -> medium -> high -> max)
    if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === "e") {
      e.preventDefault();
      cycleEffort();
      return;
    }

    // 6. Cmd+Shift+M: cycle model
    if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === "m") {
      e.preventDefault();
      cycleModel();
      return;
    }

    // 7. Cmd+K: clear composer draft (keep Ctrl+K native macOS kill-to-end-of-line)
    if (e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (prompt) {
        clearComposer();
        flashComposerHint("已清空输入（⌘Z 可撤销）");
      }
      return;
    }

    // 8. Cmd+/: toggle keyboard shortcuts cheatsheet
    if (mod && !e.shiftKey && !e.altKey && e.key === "/") {
      e.preventDefault();
      setShortcutsOpen((v) => !v);
      return;
    }

    // 9. Terminal / Readline editing conveniences: Ctrl+U (kill to line start), Ctrl+W (kill prev word)
    if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      const k = e.key.toLowerCase();
      if (k === "u") {
        e.preventDefault();
        const start = ta.selectionStart;
        const end = ta.selectionEnd;
        const lineStart = prompt.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
        const next = prompt.slice(0, lineStart) + prompt.slice(end);
        setPrompt(next);
        setHistoryIndex(-1);
        window.requestAnimationFrame(() => ta.setSelectionRange(lineStart, lineStart));
        return;
      }
      if (k === "w") {
        e.preventDefault();
        const start = ta.selectionStart;
        const end = ta.selectionEnd;
        const before = prompt.slice(0, start);
        const trimmedBefore = before.replace(/[\t ]+$/, "");
        const cut = trimmedBefore.replace(/[^\s/]+$/, "").length;
        const next = prompt.slice(0, cut) + prompt.slice(end);
        setPrompt(next);
        setHistoryIndex(-1);
        window.requestAnimationFrame(() => ta.setSelectionRange(cut, cut));
        return;
      }
    }

    // 10. Option+Enter (Alt+Enter): explicit newline insertion (matching macOS chat apps)
    if (e.key === "Enter" && e.altKey && !mod) {
      e.preventDefault();
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const next = `${prompt.slice(0, start)}\n${prompt.slice(end)}`;
      setPrompt(next);
      setHistoryIndex(-1);
      window.requestAnimationFrame(() => ta.setSelectionRange(start + 1, start + 1));
      return;
    }

    // 11. Enter or Cmd/Ctrl+Enter: send prompt (Shift+Enter inserts newline natively)
    if (e.key === "Enter" && (!e.shiftKey || mod)) {
      e.preventDefault();
      void submitPrompt();
      return;
    }

    // 12. ArrowUp / ArrowDown: recall sent prompt history in this thread
    if (e.key === "ArrowUp" && !mod && !e.altKey && !e.shiftKey && sentHistory.length > 0) {
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const onFirstLine = !prompt.slice(0, start).includes("\n");
      const canEnterHistory =
        prompt === "" ||
        historyIndex >= 0 ||
        (start === 0 && end === 0 && onFirstLine);
      if (canEnterHistory && onFirstLine) {
        e.preventDefault();
        if (historyIndex === -1) {
          draftBeforeHistoryRef.current = prompt;
        }
        const nextIdx = Math.min(historyIndex + 1, sentHistory.length - 1);
        const recalled = sentHistory[sentHistory.length - 1 - nextIdx] ?? "";
        setHistoryIndex(nextIdx);
        setSlashDismissed(true);
        setPrompt(recalled);
        window.requestAnimationFrame(() => {
          const pos = recalled.includes("\n") ? 0 : recalled.length;
          ta.setSelectionRange(pos, pos);
        });
        return;
      }
    }

    if (e.key === "ArrowDown" && !mod && !e.altKey && !e.shiftKey && historyIndex >= 0) {
      const end = ta.selectionEnd;
      const onLastLine = !prompt.slice(end).includes("\n");
      if (onLastLine) {
        e.preventDefault();
        if (historyIndex === 0) {
          const draft = draftBeforeHistoryRef.current;
          setHistoryIndex(-1);
          setPrompt(draft);
          window.requestAnimationFrame(() => ta.setSelectionRange(draft.length, draft.length));
        } else {
          const nextIdx = historyIndex - 1;
          const recalled = sentHistory[sentHistory.length - 1 - nextIdx] ?? "";
          setHistoryIndex(nextIdx);
          setPrompt(recalled);
          window.requestAnimationFrame(() => ta.setSelectionRange(recalled.length, recalled.length));
        }
      }
    }
  };

  const hasOptimisticPending = visibleOptimistic.length > 0;
  const effectiveRunning = isAgentActive || hasOptimisticPending;
  const lastBlock = blocks[blocks.length - 1];
  const isActivelyStreamingAssistant =
    isAgentActive && !hasOptimisticPending && lastBlock?.kind === "assistant";
  const runningLabel = hasOptimisticPending
    ? "思考与连接中..."
    : thread.status === "waiting_approval"
      ? "等待权限审批..."
      : lastBlock?.kind === "thinking"
        ? "深度思考中..."
        : lastBlock?.kind === "tool" && lastBlock.status === "running"
          ? `执行 · ${parseCuaToolMeta(lastBlock).displayName}...`
          : "思考与连接中...";

  const queuedMessages = thread.queuedMessages ?? [];
  const hasComposerDraft = prompt.trim().length > 0 || pendingAttachments.length > 0;

  const handleComposerPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const imageFiles: File[] = [];
    for (const item of items) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const f = item.getAsFile();
        if (f) imageFiles.push(f);
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      void uploadImageFiles(imageFiles);
    }
  };

  const handlePaneDragOver = (e: React.DragEvent) => {
    const hasFile = Array.from(e.dataTransfer?.types ?? []).includes("Files");
    if (!hasFile) return;
    e.preventDefault();
    if (!dragOverImage) setDragOverImage(true);
  };

  const handlePaneDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragOverImage(false);
  };

  const handlePaneDrop = (e: React.DragEvent) => {
    setDragOverImage(false);
    const files = Array.from(e.dataTransfer?.files ?? []).filter((f) =>
      f.type.startsWith("image/"),
    );
    if (files.length === 0) return;
    e.preventDefault();
    void uploadImageFiles(files);
  };

  return (
    <div
      ref={paneRef}
      style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, position: "relative" }}
      onDragOver={handlePaneDragOver}
      onDragLeave={handlePaneDragLeave}
      onDrop={handlePaneDrop}
    >
      <div ref={scrollRef} className="chat-scroll" onScroll={handleScroll}>
        <div className="chat-stream">
          {blocks.length === 0 && visibleOptimistic.length === 0 && (
            <div className="chat-empty">
              <AgentAvatar
                provider={thread.provider}
                isPersonal={thread.kind === "personal"}
                tone={threadAvatarTone(thread)}
                size="lg"
              />
              <h2 className="chat-empty-title">{thread.title}</h2>
              <p className="chat-empty-sub">
                {thread.kind === "personal"
                  ? `${HARNESS_LABEL[thread.provider]} · 原厂复用 (${providerInfo?.reuseSource ?? HARNESS_REUSE_FALLBACK[thread.provider]})`
                  : `${HARNESS_LABEL[thread.provider]} · 复用 ${providerInfo?.reuseSource ?? HARNESS_REUSE_FALLBACK[thread.provider]}${thread.branch ? ` · ${thread.branch}` : ""}`}
              </p>
            </div>
          )}

          {renderItems.map((b, idx) => {
            const isTail = idx === renderItems.length - 1;
            const isBlockStreaming = isAgentActive && isTail;

            if (b.kind === "user") {
              const cp = b.turnId ? checkpointsByTurn[b.turnId] : undefined;
              const hasCheckpoint = Boolean(b.turnId && (cp || b.checkpointRef));
              const isConfirmingRestore = Boolean(b.turnId && confirmRestoreTurnId === b.turnId);
              return (
                <div key={b.key} className="msg-user-wrap">
                  <div className="msg-user">
                    {b.attachments && b.attachments.length > 0 && (
                      <div className="msg-user-attachments">
                        {b.attachments.map((att) => (
                          <button
                            key={att.id}
                            type="button"
                            className="msg-user-attach-btn"
                            onClick={() =>
                              setLightboxImage({
                                url: att.url,
                                alt: att.name || "用户图片附件",
                              })
                            }
                            title={`点击放大查看 ${att.name}`}
                          >
                            <img
                              className="msg-user-attach-img"
                              src={att.url}
                              alt={att.name || "附件图片"}
                              loading="lazy"
                            />
                          </button>
                        ))}
                      </div>
                    )}
                    {b.text && <div className="msg-user-text">{b.text}</div>}
                  </div>
                  {hasCheckpoint && b.turnId && (
                    <div className="msg-checkpoint-row">
                      {!isConfirmingRestore ? (
                        <button
                          type="button"
                          className="msg-checkpoint-btn"
                          disabled={restoringTurnId !== null}
                          onClick={() => setConfirmRestoreTurnId(b.turnId!)}
                          title="将工作区代码回滚到此轮对话开始前的快照"
                        >
                          <RewindArrowIcon size={11} />
                          <span>回滚到此步</span>
                          {cp && cp.filesChanged > 0 && (
                            <span className="msg-checkpoint-stats ext-mono">
                              <span className="add">+{cp.additions}</span>
                              <span className="del">-{cp.deletions}</span>
                            </span>
                          )}
                        </button>
                      ) : (
                        <div className="msg-checkpoint-confirm" role="alertdialog" aria-label="确认代码回滚">
                          <span className="msg-checkpoint-confirm-text">
                            将该工作区代码还原到此轮对话之前的状态？（会自动创建恢复前备份快照）
                          </span>
                          <span className="msg-checkpoint-confirm-actions">
                            <button
                              type="button"
                              className="msg-checkpoint-confirm-btn primary"
                              disabled={restoringTurnId === b.turnId}
                              onClick={() => void handleRestoreCheckpoint(b.turnId!)}
                            >
                              {restoringTurnId === b.turnId ? "回滚中…" : "确认回滚"}
                            </button>
                            <button
                              type="button"
                              className="msg-checkpoint-confirm-btn"
                              disabled={restoringTurnId === b.turnId}
                              onClick={() => setConfirmRestoreTurnId(null)}
                            >
                              取消
                            </button>
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            }
            if (b.kind === "checklist") {
              return (
                <TurnTaskChecklist
                  key={b.key}
                  steps={b.steps}
                  focus={b.focus}
                  isLive={Boolean(isAgentActive && b.isLastTurn)}
                />
              );
            }
            if (b.kind === "assistant") {
              return (
                <div key={b.key} className="msg-assistant">
                  <SmoothStreamText
                    text={b.text}
                    isStreaming={isBlockStreaming}
                    markdown
                    showCaret
                    onTick={scrollToBottomIfSticky}
                    onOpenImage={setLightboxImage}
                  />
                </div>
              );
            }
            if (b.kind === "worklog") {
              return (
                <IntentWorkLogGroup
                  key={b.key}
                  steps={b.steps}
                  isLive={isBlockStreaming}
                  onTick={scrollToBottomIfSticky}
                  onOpenImage={setLightboxImage}
                  onStopAgent={isBlockStreaming ? () => void handleStopAgent() : undefined}
                  stopBusy={stopBusy}
                />
              );
            }
            return (
              <div
                key={b.key}
                style={{
                  fontSize: 13,
                  color: b.level === "error" ? "var(--danger)" : "var(--text-3)",
                  padding: "6px 10px",
                  borderRadius: "var(--r-sm)",
                  background: b.level === "error" ? "var(--danger-bg)" : "transparent",
                  whiteSpace: "pre-wrap",
                }}
              >
                {b.text}
              </div>
            );
          })}

          {visibleOptimistic.map((m) => (
            <div key={m.key} className="msg-user-wrap">
              <div className="msg-user msg-enter">
                {m.attachments && m.attachments.length > 0 && (
                  <div className="msg-user-attachments">
                    {m.attachments.map((att) => (
                      <button
                        key={att.id}
                        type="button"
                        className="msg-user-attach-btn"
                        onClick={() =>
                          setLightboxImage({
                            url: att.url,
                            alt: att.name || "用户图片附件",
                          })
                        }
                      >
                        <img
                          className="msg-user-attach-img"
                          src={att.url}
                          alt={att.name || "附件图片"}
                          loading="lazy"
                        />
                      </button>
                    ))}
                  </div>
                )}
                {m.text && <div className="msg-user-text">{m.text}</div>}
              </div>
            </div>
          ))}

          {(blocks.length > 0 || visibleOptimistic.length > 0) &&
            effectiveRunning &&
            !isActivelyStreamingAssistant && (
              <div className="stream-status-row">
                <AgentAvatar
                  provider={thread.provider}
                  isPersonal={thread.kind === "personal"}
                  tone="active"
                  size="sm"
                />
                <span className="stream-status-text">{runningLabel}</span>
                {isAgentActive && (
                  <button
                    type="button"
                    className="intent-inline-stop-btn"
                    disabled={stopBusy}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleStopAgent();
                    }}
                    title="立即中止正在运行的 Agent (Esc 或 ⌘.)"
                  >
                    <StopSquareIcon size={10} />
                    <span>{stopBusy ? "中止中…" : "中止"}</span>
                  </button>
                )}
              </div>
            )}
        </div>
      </div>

      {/* State 2: Freely Draggable & Resizable Floating Web / CUA Windows */}
      {(popoverSurfaces.length > 0 || cuaWorkbenchOpen) && (
        <div className="float-layer">
          {popoverSurfaces.map((s, idx) => {
            const zIdx = zOrder.indexOf(s.bindingId);
            const zIndex = 20 + (zIdx === -1 ? idx : popoverSurfaces.length + zIdx + 1);
            return (
              <IntentSurfacePopover
                key={s.bindingId}
                binding={s}
                frame={framesByBinding[s.bindingId] ?? null}
                terminalText={terminalByBinding[s.bindingId] ?? ""}
                isAgentRunning={thread.status === "running"}
                onStopAgent={() => void onInterrupt()}
                containerRef={paneRef}
                stackIndex={idx}
                zIndex={zIndex}
                onBringToFront={() => bringToFront(s.bindingId)}
                onExpand={() => onExpandSurface(s.bindingId)}
                onFullscreen={() => onFullscreenSurface(s.bindingId)}
                onHide={() => onHideSurface(s.bindingId)}
                onSubscribe={onSubscribeSurface}
                onUnsubscribe={onUnsubscribeSurface}
                onPointer={onSurfacePointer}
                onKey={onSurfaceKey}
                onTerminalInput={onSurfaceTerminalInput}
                onAction={onSurfaceAction}
              />
            );
          })}

          {cuaWorkbenchOpen && onCloseCuaWorkbench && (
            <CuaWorkbenchPopover
              cwd={thread.cwd}
              existingBindings={thread.surfaces.filter((s) => s.kind !== "browser")}
              externalTargetId={cuaWorkbenchTargetId}
              containerRef={paneRef}
              zIndex={
                20 +
                (zOrder.indexOf("__cua_workbench__") === -1
                  ? popoverSurfaces.length + 1
                  : popoverSurfaces.length + zOrder.indexOf("__cua_workbench__") + 2)
              }
              onBringToFront={() => bringToFront("__cua_workbench__")}
              onExpandTarget={async (targetId) => {
                if (onExpandCuaTarget) await onExpandCuaTarget(targetId);
              }}
              onFullscreenTarget={async (targetId) => {
                if (onFullscreenCuaTarget) await onFullscreenCuaTarget(targetId);
              }}
              onOpenTerminal={async () => {
                if (onOpenCuaTerminal) await onOpenCuaTerminal();
              }}
              onClose={onCloseCuaWorkbench}
            />
          )}
        </div>
      )}

      {/* Inline Permission Popup Docked Right Above Chat Composer */}
      {approvals.length > 0 && (
        <div className="chat-approval-dock" aria-live="polite">
          <div className="chat-approval-stack">
            {approvals.length > 1 && (
              <div className="chat-approval-stack-meta">
                <span className="approval-dot-pulse" aria-hidden="true" />
                <span>当前会话有 {approvals.length} 项待审批权限</span>
              </div>
            )}
            {approvals.map((ap, idx) => (
              <ApprovalCard
                key={ap.id}
                approval={ap}
                variant="chat"
                isHighlighted={ap.id === latestApprovalId}
                showShortcutHints={idx === 0 && prompt.trim() === ""}
                onResolve={onResolveApproval}
              />
            ))}
          </div>
        </div>
      )}

      {/* Persistent Interactive Thread PTY Terminal Drawer (⌘J) */}
      <ThreadTerminalDrawer
        threadId={thread.id}
        cwd={thread.cwd}
        open={terminalOpen}
        output={ptyState.output}
        running={ptyState.running}
        exitCode={ptyState.exitCode}
        onOpenPty={(cols, rows) => onPtyOpen?.(cols, rows)}
        onSendInput={(data) => onPtyInput?.(data)}
        onResize={(cols, rows) => onPtyResize?.(cols, rows)}
        onKillPty={() => onPtyKill?.()}
        onClearOutput={() => onPtyClearOutput?.()}
        onClose={() => setTerminalOpen(false)}
      />

      {/* Architectural Intent Composer */}
      <div className="composer-wrap">
        {queuedMessages.length > 0 && (
          <div className="composer-queue-bar" aria-label="待发送消息队列">
            <div className="composer-queue-head">
              <span className="composer-queue-title">
                排队中 · {queuedMessages.length}
              </span>
              <span className="composer-queue-sub">
                当前轮次完成后自动按序发送，或点击「立即发送」插队执行
              </span>
            </div>
            <div className="composer-queue-list">
              {queuedMessages.map((q) => {
                const isBusy = queueBusyId === q.id;
                const attachCount = q.attachments?.length ?? 0;
                return (
                  <div key={q.id} className="composer-queue-item">
                    <div className="composer-queue-item-body">
                      <span className="composer-queue-item-text" title={q.prompt}>
                        {q.prompt}
                      </span>
                      {attachCount > 0 && (
                        <span className="composer-queue-img-badge">
                          <ImagePaperclipIcon size={11} />
                          <span>{attachCount}</span>
                        </span>
                      )}
                    </div>
                    <div className="composer-queue-item-actions">
                      <button
                        type="button"
                        className="composer-queue-btn primary"
                        disabled={isBusy}
                        onClick={async () => {
                          if (!onSteerQueuedMessage) return;
                          setQueueBusyId(q.id);
                          try {
                            await onSteerQueuedMessage(q.id);
                            flashComposerHint("已插队立即发送");
                          } catch (err) {
                            flashComposerHint(err instanceof Error ? err.message : "插队发送失败");
                          } finally {
                            setQueueBusyId(null);
                          }
                        }}
                        title="中止当前轮次并立即发送这条消息"
                      >
                        {isBusy ? "发送中…" : "立即发送"}
                      </button>
                      <button
                        type="button"
                        className="composer-queue-btn"
                        disabled={isBusy}
                        onClick={async () => {
                          if (!onDeleteQueuedMessage) return;
                          setQueueBusyId(q.id);
                          try {
                            const removed = await onDeleteQueuedMessage(q.id);
                            const restorePrompt = removed?.prompt ?? q.prompt;
                            if (!prompt.trim() && restorePrompt) {
                              setPrompt(restorePrompt);
                              window.requestAnimationFrame(() => textareaRef.current?.focus());
                            }
                            if (
                              pendingAttachments.length === 0 &&
                              (removed?.attachments?.length ?? q.attachments?.length ?? 0) > 0
                            ) {
                              setPendingAttachments(removed?.attachments ?? q.attachments ?? []);
                            }
                          } catch (err) {
                            flashComposerHint(err instanceof Error ? err.message : "移除排队消息失败");
                          } finally {
                            setQueueBusyId(null);
                          }
                        }}
                        title="取消排队（若输入框为空则恢复到输入框继续编辑）"
                        aria-label="编辑或取消排队消息"
                      >
                        <CloseIcon size={11} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className={`composer-panel ${dragOverImage ? "drag-over" : ""}`}>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              const files = Array.from(e.currentTarget.files ?? []);
              e.currentTarget.value = "";
              if (files.length > 0) void uploadImageFiles(files);
            }}
          />

          {(pendingAttachments.length > 0 || uploadingImageCount > 0) && (
            <div className="composer-attach-strip" aria-label="待发送图片附件">
              {pendingAttachments.map((att) => (
                <div key={att.id} className="composer-attach-thumb-wrap">
                  <button
                    type="button"
                    className="composer-attach-thumb-btn"
                    onClick={() =>
                      setLightboxImage({
                        url: att.url,
                        alt: att.name || "待发送图片",
                      })
                    }
                    title={`预览 ${att.name}`}
                  >
                    <img
                      className="composer-attach-thumb-img"
                      src={att.url}
                      alt={att.name || "附件"}
                    />
                  </button>
                  <button
                    type="button"
                    className="composer-attach-remove"
                    onClick={() =>
                      setPendingAttachments((prev) => prev.filter((item) => item.id !== att.id))
                    }
                    title="移除图片附件"
                    aria-label="移除图片附件"
                  >
                    <CloseIcon size={9} />
                  </button>
                </div>
              ))}
              {uploadingImageCount > 0 && (
                <div className="composer-attach-uploading">上传中 ({uploadingImageCount})…</div>
              )}
            </div>
          )}
          {slashOpen && (
            <div className="composer-slash-menu" role="listbox" aria-label="斜杠命令">
              <div className="composer-popover-head">
                <span>快捷命令</span>
                <span className="composer-popover-sub">↑↓ 选择 · Enter / Tab 执行 · Esc 关闭</span>
              </div>
              {filteredSlashCommands.map((item, idx) => (
                <button
                  key={item.cmd}
                  type="button"
                  role="option"
                  aria-selected={idx === slashIndex}
                  className={`composer-slash-item ${idx === slashIndex ? "active" : ""}`}
                  onMouseEnter={() => setSlashIndex(idx)}
                  onMouseDown={(ev) => {
                    ev.preventDefault();
                    item.run();
                  }}
                >
                  <span className="composer-slash-cmd">{item.cmd}</span>
                  <span className="composer-slash-label">{item.label}</span>
                  {item.hint && <kbd className="composer-kbd">{item.hint}</kbd>}
                </button>
              ))}
            </div>
          )}

          {shortcutsOpen && !slashOpen && (
            <div className="composer-shortcuts-popover" role="dialog" aria-label="输入框快捷键">
              <div className="composer-popover-head">
                <span>输入框快捷键</span>
                <span className="composer-popover-sub">⌘/ 或 Esc 关闭</span>
              </div>
              <div className="composer-shortcuts-grid">
                {COMPOSER_SHORTCUT_GROUPS.map((row) => (
                  <div key={row.label} className="composer-shortcut-row">
                    <span className="composer-shortcut-desc">{row.label}</span>
                    <span className="composer-kbd-group">
                      {row.keys.map((k) => (
                        <kbd key={k} className="composer-kbd">
                          {k}
                        </kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <textarea
            ref={textareaRef}
            className="composer-input"
            value={prompt}
            onChange={(e) => {
              setPrompt(e.target.value);
              setHistoryIndex(-1);
              setSlashDismissed(false);
            }}
            placeholder={
              isAgentActive
                ? "Agent 运行中… 可继续输入并按 Enter 加入待发送队列（支持 ⌘V 粘贴图片）"
                : "输入消息…（Enter 发送，Shift+Enter 换行，⌘V 贴图，⌘J 终端，/ 命令）"
            }
            onKeyDown={handleComposerKeyDown}
            onPaste={handleComposerPaste}
          />

          {turnModel === "__custom__" && (
            <div style={{ padding: "0 12px 8px" }}>
              <input
                className="intent-input"
                style={{ width: "100%" }}
                value={customModel}
                onChange={(e) => setCustomModel(e.target.value)}
                placeholder="输入自定义模型 ID..."
              />
            </div>
          )}

          <div className="composer-footer">
            <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap", minWidth: 0 }}>
              {providerInfo?.supportsBrowserLogin && onManageProviderAuth ? (
                <button
                  type="button"
                  className="composer-harness-badge"
                  style={{ cursor: "pointer" }}
                  onClick={() => onManageProviderAuth(thread.provider)}
                  title={
                    providerInfo.authStatus === "needs_login"
                      ? `点击登录 ${HARNESS_LABEL[thread.provider]}`
                      : `${HARNESS_LABEL[thread.provider]}${providerInfo.accountLabel ? ` · ${providerInfo.accountLabel}` : ""}（点击管理连接）`
                  }
                >
                  <HarnessBrandIcon provider={thread.provider} size={14} />
                  <span>{HARNESS_LABEL[thread.provider]}</span>
                  {providerInfo.authStatus === "needs_login" && (
                    <span className="select-uninstalled-tag">Login</span>
                  )}
                </button>
              ) : (
                <span className="composer-harness-badge" title={`当前执行引擎：${HARNESS_LABEL[thread.provider]}`}>
                  <HarnessBrandIcon provider={thread.provider} size={14} />
                  <span>{HARNESS_LABEL[thread.provider]}</span>
                </span>
              )}

              <span className="hub-vsep" aria-hidden="true" />

              <ModelSelect
                provider={thread.provider}
                models={threadModels}
                value={turnModel}
                onChange={setTurnModel}
                menuDirection="up"
              />

              <EffortSelect
                options={efforts}
                value={turnEffort}
                onChange={setTurnEffort}
                menuDirection="up"
              />

              <span className="hub-vsep" aria-hidden="true" />

              <PermissionModeSelect
                value={permissionMode}
                onChange={handlePermissionModeChange}
                menuDirection="up"
              />
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              {composerHint && (
                <span className="composer-hint-pill" aria-live="polite">
                  {composerHint}
                </span>
              )}
              <button
                type="button"
                className="composer-tool-btn"
                onClick={() => fileInputRef.current?.click()}
                title="添加图片附件（也支持 ⌘V 粘贴或直接拖拽图片到输入框）"
                aria-label="添加图片附件"
              >
                <ImagePaperclipIcon size={13} />
              </button>
              <button
                type="button"
                className={`composer-tool-btn ${terminalOpen ? "active" : ""}`}
                onClick={() => setTerminalOpen((v) => !v)}
                title="展开 / 收起交互式工作区终端 (⌘J)"
              >
                <TerminalIcon size={13} />
                <span>终端</span>
                {ptyState.running && <span className="composer-term-dot" aria-hidden="true" />}
              </button>
              <button
                type="button"
                className={`composer-shortcut-btn ${shortcutsOpen ? "active" : ""}`}
                onClick={() => setShortcutsOpen((v) => !v)}
                title="查看输入框快捷键 (⌘/)"
              >
                ⌘/
              </button>
              {isAgentActive && (
                <button
                  type="button"
                  className="composer-stop-btn labeled"
                  disabled={stopBusy}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleStopAgent();
                  }}
                  title="立即中止 Agent 运行 (Esc 或 ⌘.)"
                >
                  <StopSquareIcon size={11} />
                  <span>{stopBusy ? "中止中…" : "中止"}</span>
                </button>
              )}
              {(!isAgentActive || hasComposerDraft) && (
                <button
                  type="button"
                  className={`composer-send-btn ${isAgentActive && hasComposerDraft ? "queue-mode" : ""}`}
                  disabled={!hasComposerDraft || sending || uploadingImageCount > 0}
                  onClick={() => void submitPrompt()}
                  title={
                    isAgentActive
                      ? "加入待发送队列（当前轮次完成后自动执行）"
                      : "发送 (Enter 或 ⌘↵)"
                  }
                >
                  <ArrowUpIcon size={16} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      <MediaLightboxModal item={lightboxImage} onClose={() => setLightboxImage(null)} />
    </div>
  );
}
