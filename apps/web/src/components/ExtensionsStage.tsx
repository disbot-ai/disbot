import { useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  type ExtensionHarness,
  type UnifiedMcpServer,
  type UnifiedSkill,
} from "../api.js";
import { DisbotLogoMark } from "./AgentAvatar.js";
import {
  BookOpenIcon,
  CheckIcon,
  CloseIcon,
  HarnessBrandIcon,
  PlugIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SidebarLeftIcon,
} from "./Icons.js";
import {
  applyCaretAnchorToTextarea,
  autoSizeTextarea,
  locateMarkdownClick,
  type PreviewClickAnchor,
} from "../utils/markdownCaret.js";
import { MarkdownContent } from "./MarkdownContent.js";

export type ActiveExtensionSelection =
  | { kind: "mcp"; name: string }
  | { kind: "mcp-create"; presetHarness?: ExtensionHarness }
  | { kind: "mcp-harness"; harness: ExtensionHarness }
  | { kind: "skill"; canonicalPath: string }
  | { kind: "skill-create"; presetHarness?: ExtensionHarness }
  | { kind: "skill-harness"; harness: ExtensionHarness }
  | { kind: "memory-shared" }
  | { kind: "memory-item"; filePath: string }
  | { kind: "memory-create"; presetHarness?: ExtensionHarness };

interface ExtensionsStageProps {
  selection: Exclude<
    ActiveExtensionSelection,
    { kind: "memory-shared" | "memory-item" | "memory-create" }
  >;
  mcpServers: UnifiedMcpServer[];
  skills: UnifiedSkill[];
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onMcpServersUpdated: (servers: UnifiedMcpServer[]) => void;
  onSkillsUpdated: (skills: UnifiedSkill[]) => void;
  onSelectExtension: (sel: ActiveExtensionSelection) => void;
  onClose: () => void;
}

const HARNESS_META: Array<{
  id: ExtensionHarness;
  name: string;
  mcpFile: string;
  skillDir: string;
}> = [
  { id: "claude", name: "Claude Code", mcpFile: "~/.claude.json", skillDir: "~/.claude/skills" },
  { id: "codex", name: "Codex", mcpFile: "~/.codex/config.toml", skillDir: "~/.codex/skills" },
  {
    id: "antigravity",
    name: "Antigravity",
    mcpFile: "~/.gemini/config/mcp_config.json",
    skillDir: "~/.gemini/config/skills",
  },
];

const HARNESS_ORDER: ExtensionHarness[] = ["claude", "codex", "antigravity"];

function shortenHome(p: string): string {
  return p.replace(/^\/Users\/[^/]+/, "~");
}

function splitCommandArgs(raw: string): string[] {
  const out: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    out.push(m[1] ?? m[2] ?? m[3] ?? "");
  }
  return out;
}

function parseEnvLines(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim();
    if (k) out[k] = v;
  }
  return out;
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

export function ExtensionsStage({
  selection,
  mcpServers,
  skills,
  sidebarCollapsed,
  onToggleSidebar,
  onMcpServersUpdated,
  onSkillsUpdated,
  onSelectExtension,
  onClose,
}: ExtensionsStageProps) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Per-Harness batch manager filter state
  const [harnessQuery, setHarnessQuery] = useState("");
  const [harnessViewTab, setHarnessViewTab] = useState<"all" | "missing" | "enabled">("all");

  // Skill markdown preview/edit state
  const [skillRawMd, setSkillRawMd] = useState("");
  const [skillSavedMd, setSkillSavedMd] = useState("");
  const [skillLoading, setSkillLoading] = useState(false);
  const [skillEditMode, setSkillEditMode] = useState(false);
  const skillEditorRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingSkillCaretRef = useRef<PreviewClickAnchor | null>(null);

  useEffect(() => {
    if (!skillEditMode) return;
    window.requestAnimationFrame(() => {
      const ta = skillEditorRef.current;
      if (!ta) return;
      const anchor = pendingSkillCaretRef.current;
      pendingSkillCaretRef.current = null;
      if (anchor) {
        applyCaretAnchorToTextarea(ta, anchor);
      } else {
        autoSizeTextarea(ta);
        ta.focus();
      }
    });
  }, [skillEditMode]);

  useEffect(() => {
    if (skillEditMode) autoSizeTextarea(skillEditorRef.current);
  }, [skillEditMode, skillRawMd]);

  // MCP create / edit form state
  const [mcpEditTarget, setMcpEditTarget] = useState<string | null>(null);
  const [mcpName, setMcpName] = useState("");
  const [mcpTransport, setMcpTransport] = useState<"stdio" | "http">("stdio");
  const [mcpCommand, setMcpCommand] = useState("npx");
  const [mcpArgsText, setMcpArgsText] = useState("");
  const [mcpUrl, setMcpUrl] = useState("");
  const [mcpEnvText, setMcpEnvText] = useState("");
  const [mcpHarnesses, setMcpHarnesses] = useState<ExtensionHarness[]>([
    "claude",
    "codex",
    "antigravity",
  ]);

  // Skill create form state
  const [newSkillSlug, setNewSkillSlug] = useState("");
  const [newSkillDesc, setNewSkillDesc] = useState("");
  const [newSkillBody, setNewSkillBody] = useState(
    "## 使用时机\n\n描述什么场景下 Agent 应该自动遵循这份 Skill。\n\n## 执行步骤\n\n1. 先检查上下文与目标文件\n2. 按规范执行并验证结果\n",
  );
  const [newSkillHarnesses, setNewSkillHarnesses] = useState<ExtensionHarness[]>([
    "claude",
    "codex",
    "antigravity",
  ]);

  const activeMcp = useMemo(() => {
    if (selection.kind !== "mcp") return null;
    return mcpServers.find((s) => s.name === selection.name) ?? null;
  }, [selection, mcpServers]);

  const activeSkill = useMemo(() => {
    if (selection.kind !== "skill") return null;
    return skills.find((s) => s.canonicalPath === selection.canonicalPath) ?? null;
  }, [selection, skills]);

  const targetHarness =
    selection.kind === "mcp-harness" || selection.kind === "skill-harness"
      ? selection.harness
      : null;

  const targetHarnessMeta = targetHarness
    ? HARNESS_META.find((h) => h.id === targetHarness) ?? HARNESS_META[0]!
    : null;

  const selectionKey =
    selection.kind === "mcp"
      ? `mcp:${selection.name}`
      : selection.kind === "skill"
        ? `skill:${selection.canonicalPath}`
        : selection.kind === "mcp-harness" || selection.kind === "skill-harness"
          ? `${selection.kind}:${selection.harness}`
          : `${selection.kind}:${selection.presetHarness ?? "all"}`;

  useEffect(() => {
    setErrorMsg(null);
    setNoticeMsg(null);
    setMcpEditTarget(null);
    setSkillEditMode(false);
    setConfirmDelete(false);
    setHarnessQuery("");
    setHarnessViewTab("all");
  }, [selectionKey]);

  useEffect(() => {
    if (selection.kind !== "mcp-create") return;
    setMcpName("");
    setMcpTransport("stdio");
    setMcpCommand("npx");
    setMcpArgsText("");
    setMcpUrl("");
    setMcpEnvText("");
    setMcpHarnesses(
      selection.presetHarness ? [selection.presetHarness] : ["claude", "codex", "antigravity"],
    );
  }, [selection.kind, selection.kind === "mcp-create" ? selection.presetHarness : ""]);

  useEffect(() => {
    if (selection.kind !== "skill-create") return;
    setNewSkillHarnesses(
      selection.presetHarness ? [selection.presetHarness] : ["claude", "codex", "antigravity"],
    );
  }, [selection.kind, selection.kind === "skill-create" ? selection.presetHarness : ""]);

  useEffect(() => {
    if (selection.kind !== "skill" || !activeSkill) {
      setSkillRawMd("");
      setSkillSavedMd("");
      return;
    }
    let cancelled = false;
    setSkillLoading(true);
    setErrorMsg(null);
    api
      .readSkillContent(activeSkill.skillMdPath)
      .then((res) => {
        if (cancelled) return;
        setSkillRawMd(res.content);
        setSkillSavedMd(res.content);
      })
      .catch((err) => {
        if (cancelled) return;
        setErrorMsg(err instanceof Error ? err.message : "读取 SKILL.md 失败");
      })
      .finally(() => {
        if (!cancelled) setSkillLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selection.kind, activeSkill?.skillMdPath]);

  const flashNotice = (msg: string) => {
    setNoticeMsg(msg);
    window.setTimeout(() => {
      setNoticeMsg((cur) => (cur === msg ? null : cur));
    }, 2400);
  };

  const handleCopy = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1500);
    });
  };

  const handleToggleMcpHarness = async (
    server: UnifiedMcpServer,
    harness: ExtensionHarness,
    currentlyEnabled: boolean,
  ) => {
    if (server.builtin) return;
    setBusyKey(`mcp:${server.name}:${harness}`);
    setErrorMsg(null);
    try {
      const res = await api.syncMcpServer({
        name: server.name,
        targetHarness: harness,
        enabled: !currentlyEnabled,
      });
      onMcpServersUpdated(res.servers);
      if (selection.kind === "mcp") {
        const stillExists = res.servers.some((s) => s.name === server.name);
        if (!stillExists && res.servers[0]) {
          onSelectExtension({ kind: "mcp", name: res.servers[0].name });
          return;
        }
      }
      const label = HARNESS_META.find((h) => h.id === harness)?.name ?? harness;
      flashNotice(!currentlyEnabled ? `已给 ${label} 添加 ${server.name}` : `已从 ${label} 移除 ${server.name}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "同步 MCP 配置失败");
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteMcp = async (server: UnifiedMcpServer) => {
    if (server.builtin) return;
    setBusyKey(`mcp-delete:${server.name}`);
    setErrorMsg(null);
    try {
      const res = await api.deleteMcpServer(server.name);
      onMcpServersUpdated(res.servers);
      setConfirmDelete(false);
      if (res.servers[0]) {
        onSelectExtension({ kind: "mcp", name: res.servers[0].name });
      } else {
        onClose();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "删除 MCP 失败");
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteSkill = async (skill: UnifiedSkill) => {
    setBusyKey(`skill-delete:${skill.canonicalPath}`);
    setErrorMsg(null);
    try {
      const res = await api.deleteSkill(skill.canonicalPath);
      onSkillsUpdated(res.skills);
      setConfirmDelete(false);
      if (res.skills[0]) {
        onSelectExtension({ kind: "skill", canonicalPath: res.skills[0].canonicalPath });
      } else {
        onClose();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "删除 Skill 失败");
    } finally {
      setBusyKey(null);
    }
  };

  const handleBatchSyncMcp = async (harness: ExtensionHarness, missingNames: string[]) => {
    if (missingNames.length === 0) return;
    setBusyKey(`mcp-batch:${harness}`);
    setErrorMsg(null);
    try {
      const res = await api.syncMcpServersBatch({
        names: missingNames,
        targetHarness: harness,
        enabled: true,
      });
      onMcpServersUpdated(res.servers);
      const label = HARNESS_META.find((h) => h.id === harness)?.name ?? harness;
      if (res.errors.length > 0) setErrorMsg(res.errors.join("；"));
      flashNotice(`已批量为 ${label} 添加 ${res.syncedCount} 个 MCP`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "批量同步 MCP 失败");
    } finally {
      setBusyKey(null);
    }
  };

  const startEditMcp = (server: UnifiedMcpServer) => {
    const primary =
      server.bindings.find((b) => b.scope === "global") ?? server.bindings[0];
    setMcpEditTarget(server.name);
    setMcpName(server.name);
    setMcpTransport(primary?.transport ?? "stdio");
    setMcpCommand(primary?.command ?? "npx");
    setMcpArgsText((primary?.args ?? []).join(" "));
    setMcpUrl(primary?.url ?? "");
    setMcpEnvText("");
    const active = HARNESS_META.map((h) => h.id).filter((id) =>
      server.bindings.some((b) => b.harness === id && b.scope === "global"),
    );
    setMcpHarnesses(active.length > 0 ? active : ["claude"]);
    setErrorMsg(null);
  };

  const handleSubmitMcpForm = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = mcpName.trim();
    if (!cleanName) {
      setErrorMsg("请填写 MCP Server 名称");
      return;
    }
    if (mcpHarnesses.length === 0) {
      setErrorMsg("请至少选择一个目标引擎");
      return;
    }
    if (mcpTransport === "http" && !mcpUrl.trim()) {
      setErrorMsg("请填写 HTTP 服务 URL");
      return;
    }
    if (mcpTransport === "stdio" && !mcpCommand.trim()) {
      setErrorMsg("请填写启动命令（如 npx / uvx / node）");
      return;
    }

    setBusyKey("mcp-save");
    setErrorMsg(null);
    try {
      const env = parseEnvLines(mcpEnvText);
      const res = await api.upsertMcpServer({
        name: cleanName,
        transport: mcpTransport,
        command: mcpTransport === "stdio" ? mcpCommand.trim() : undefined,
        args: mcpTransport === "stdio" ? splitCommandArgs(mcpArgsText) : undefined,
        url: mcpTransport === "http" ? mcpUrl.trim() : undefined,
        env: Object.keys(env).length > 0 ? env : undefined,
        preserveExistingEnv: mcpEditTarget !== null,
        harnesses: mcpHarnesses,
      });
      onMcpServersUpdated(res.servers);
      setMcpEditTarget(null);
      onSelectExtension({ kind: "mcp", name: cleanName });
      flashNotice(`已写入 ${mcpHarnesses.length} 个引擎的原厂配置`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "保存 MCP 失败");
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleSkillHarness = async (
    skill: UnifiedSkill,
    harness: ExtensionHarness,
    currentlyEnabled: boolean,
  ) => {
    setBusyKey(`skill:${skill.canonicalPath}:${harness}`);
    setErrorMsg(null);
    try {
      const res = await api.syncSkillToHarness({
        skillName: skill.name,
        canonicalPath: skill.canonicalPath,
        targetHarness: harness,
        enabled: !currentlyEnabled,
      });
      onSkillsUpdated(res.skills);
      const label = HARNESS_META.find((h) => h.id === harness)?.name ?? harness;
      flashNotice(
        !currentlyEnabled
          ? `已给 ${label} 链接 ${skill.name}`
          : `已从 ${label} 解除 ${skill.name}`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "同步 Skill 软链接失败");
    } finally {
      setBusyKey(null);
    }
  };

  const handleBatchSyncSkills = async (harness: ExtensionHarness, missingSkills: UnifiedSkill[]) => {
    if (missingSkills.length === 0) return;
    setBusyKey(`skill-batch:${harness}`);
    setErrorMsg(null);
    try {
      const res = await api.syncSkillsBatch({
        items: missingSkills.map((s) => ({
          skillName: s.name,
          canonicalPath: s.canonicalPath,
        })),
        targetHarness: harness,
        enabled: true,
      });
      onSkillsUpdated(res.skills);
      const label = HARNESS_META.find((h) => h.id === harness)?.name ?? harness;
      if (res.errors.length > 0) setErrorMsg(res.errors.slice(0, 3).join("；"));
      flashNotice(`已批量为 ${label} 软链接 ${res.syncedCount} 个 Skill`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "批量同步 Skills 失败");
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveSkillMd = async () => {
    if (!activeSkill) return;
    setBusyKey("skill-save");
    setErrorMsg(null);
    try {
      const res = await api.saveSkillContent(activeSkill.skillMdPath, skillRawMd);
      setSkillSavedMd(skillRawMd);
      onSkillsUpdated(res.skills);
      flashNotice("已保存到本机 SKILL.md");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "保存 SKILL.md 失败");
    } finally {
      setBusyKey(null);
    }
  };

  const handleSubmitCreateSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSkillSlug.trim()) {
      setErrorMsg("请填写 Skill 标识名称（英文/短横线）");
      return;
    }
    setBusyKey("skill-create");
    setErrorMsg(null);
    try {
      const res = await api.createSkill({
        slug: newSkillSlug.trim(),
        description: newSkillDesc.trim(),
        body: newSkillBody,
        harnesses: newSkillHarnesses,
      });
      onSkillsUpdated(res.skills);
      setNewSkillSlug("");
      setNewSkillDesc("");
      onSelectExtension({ kind: "skill", canonicalPath: res.skill.canonicalPath });
      flashNotice(`已创建 ${res.skill.name} 并软链接同步`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "创建 Skill 失败");
    } finally {
      setBusyKey(null);
    }
  };

  const toggleHarnessSelection = (
    list: ExtensionHarness[],
    setList: (next: ExtensionHarness[]) => void,
    id: ExtensionHarness,
  ) => {
    setList(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  };

  // Per-Harness Manager computed lists
  const harnessMcpData = useMemo(() => {
    if (selection.kind !== "mcp-harness") return null;
    const h = selection.harness;
    const q = harnessQuery.trim().toLowerCase();
    const isEnabled = (s: UnifiedMcpServer) =>
      Boolean(s.builtin || s.bindings.some((b) => b.harness === h && b.scope === "global"));
    const enabledCount = mcpServers.filter(isEnabled).length;
    const missing = mcpServers.filter((s) => !isEnabled(s));
    const rows = mcpServers
      .filter((s) => {
        const on = isEnabled(s);
        if (harnessViewTab === "enabled" && !on) return false;
        if (harnessViewTab === "missing" && on) return false;
        if (!q) return true;
        return `${s.name} ${s.summary} ${s.transport}`.toLowerCase().includes(q);
      })
      .sort((a, b) => {
        const aOn = isEnabled(a) ? 0 : 1;
        const bOn = isEnabled(b) ? 0 : 1;
        if (aOn !== bOn) return aOn - bOn;
        return a.name.localeCompare(b.name);
      });
    return { enabledCount, missing, rows, isEnabled };
  }, [selection, mcpServers, harnessQuery, harnessViewTab]);

  const harnessSkillData = useMemo(() => {
    if (selection.kind !== "skill-harness") return null;
    const h = selection.harness;
    const q = harnessQuery.trim().toLowerCase();
    const isEnabled = (s: UnifiedSkill) => s.harnesses.includes(h);
    const enabledCount = skills.filter(isEnabled).length;
    const missing = skills.filter((s) => !isEnabled(s));
    const rows = skills
      .filter((s) => {
        const on = isEnabled(s);
        if (harnessViewTab === "enabled" && !on) return false;
        if (harnessViewTab === "missing" && on) return false;
        if (!q) return true;
        return `${s.name} ${s.description} ${s.canonicalPath}`.toLowerCase().includes(q);
      })
      .sort((a, b) => {
        const aOn = isEnabled(a) ? 0 : 1;
        const bOn = isEnabled(b) ? 0 : 1;
        if (aOn !== bOn) return aOn - bOn;
        return a.name.localeCompare(b.name);
      });
    return { enabledCount, missing, rows, isEnabled };
  }, [selection, skills, harnessQuery, harnessViewTab]);

  const isSkillDirty = skillRawMd !== skillSavedMd;

  const headerTitle =
    selection.kind === "mcp-create"
      ? selection.presetHarness
        ? `给 ${HARNESS_META.find((h) => h.id === selection.presetHarness)?.name} 新增 MCP`
        : "新增 MCP Server"
      : selection.kind === "skill-create"
        ? selection.presetHarness
          ? `给 ${HARNESS_META.find((h) => h.id === selection.presetHarness)?.name} 新建 Skill`
          : "新建 Skill"
        : selection.kind === "mcp-harness" && targetHarnessMeta
          ? `${targetHarnessMeta.name} · MCP 配置`
          : selection.kind === "skill-harness" && targetHarnessMeta
            ? `${targetHarnessMeta.name} · Skills 配置`
            : selection.kind === "mcp"
              ? activeMcp?.name ?? "MCP"
              : activeSkill?.name ?? "Skill";

  const headerTag =
    selection.kind === "mcp-harness" && targetHarnessMeta
      ? targetHarnessMeta.mcpFile
      : selection.kind === "skill-harness" && targetHarnessMeta
        ? targetHarnessMeta.skillDir
        : selection.kind === "mcp" && activeMcp
          ? activeMcp.builtin
            ? "BUILT-IN"
            : activeMcp.transport.toUpperCase()
          : selection.kind === "skill"
            ? "SKILL.MD"
            : selection.kind === "mcp-create"
              ? "原厂写入"
              : "~/.agents/skills";

  const isMcpFormVisible = selection.kind === "mcp-create" || mcpEditTarget !== null;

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
            {targetHarness ? (
              <HarnessBrandIcon provider={targetHarness} size={16} />
            ) : selection.kind === "mcp" || selection.kind === "mcp-create" ? (
              <PlugIcon size={15} />
            ) : (
              <BookOpenIcon size={15} />
            )}
          </span>
          <span className="ext-stage-title">{headerTitle}</span>
          <span className="ext-mono-tag">{headerTag}</span>
          {noticeMsg && <span className="ext-notice-pill">{noticeMsg}</span>}
        </div>

        <div className="ext-stage-bar-actions">
          {selection.kind === "mcp-harness" && harnessMcpData && targetHarnessMeta && (
            <>
              {harnessMcpData.missing.length > 0 && (
                <button
                  type="button"
                  className="btn btn-sm ext-btn-signal"
                  disabled={busyKey === `mcp-batch:${selection.harness}`}
                  onClick={() =>
                    void handleBatchSyncMcp(
                      selection.harness,
                      harnessMcpData.missing.map((m) => m.name),
                    )
                  }
                >
                  {busyKey === `mcp-batch:${selection.harness}`
                    ? "同步中…"
                    : `一键同步其余 ${harnessMcpData.missing.length} 个`}
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  onSelectExtension({ kind: "mcp-create", presetHarness: selection.harness })
                }
              >
                <PlusIcon size={13} />
                <span>新增 MCP</span>
              </button>
            </>
          )}

          {selection.kind === "skill-harness" && harnessSkillData && targetHarnessMeta && (
            <>
              {harnessSkillData.missing.length > 0 && (
                <button
                  type="button"
                  className="btn btn-sm ext-btn-signal"
                  disabled={busyKey === `skill-batch:${selection.harness}`}
                  onClick={() =>
                    void handleBatchSyncSkills(selection.harness, harnessSkillData.missing)
                  }
                >
                  {busyKey === `skill-batch:${selection.harness}`
                    ? "链接中…"
                    : `一键同步其余 ${harnessSkillData.missing.length} 个`}
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  onSelectExtension({ kind: "skill-create", presetHarness: selection.harness })
                }
              >
                <PlusIcon size={13} />
                <span>新建 Skill</span>
              </button>
            </>
          )}

          {selection.kind === "mcp" && activeMcp && !activeMcp.builtin && !mcpEditTarget && (
            <>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => startEditMcp(activeMcp)}
              >
                编辑配置
              </button>
              {confirmDelete ? (
                <>
                  <button
                    type="button"
                    className="btn btn-sm ext-btn-danger"
                    disabled={busyKey === `mcp-delete:${activeMcp.name}`}
                    onClick={() => void handleDeleteMcp(activeMcp)}
                    title="将从所有引擎的原厂配置文件中彻底移除该 MCP"
                  >
                    {busyKey === `mcp-delete:${activeMcp.name}` ? "删除中…" : "确认删除"}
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
                  title="从全部引擎配置中删除该 MCP"
                >
                  删除
                </button>
              )}
            </>
          )}
          {selection.kind === "mcp" && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onSelectExtension({ kind: "mcp-create" })}
            >
              <PlusIcon size={13} />
              <span>新增 MCP</span>
            </button>
          )}
          {selection.kind === "skill" && activeSkill && (
            <>
              <div className="ext-seg" role="tablist" aria-label="Skill 视图模式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={!skillEditMode}
                  className={`ext-seg-btn ${!skillEditMode ? "active" : ""}`}
                  onClick={() => setSkillEditMode(false)}
                >
                  预览
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={skillEditMode}
                  className={`ext-seg-btn ${skillEditMode ? "active" : ""}`}
                  onClick={() => setSkillEditMode(true)}
                >
                  编辑{isSkillDirty ? " *" : ""}
                </button>
              </div>
              {skillEditMode && (
                <button
                  type="button"
                  className="btn btn-sm ext-btn-signal"
                  disabled={!isSkillDirty || busyKey === "skill-save"}
                  onClick={() => void handleSaveSkillMd()}
                >
                  {busyKey === "skill-save" ? "保存中…" : "保存"}
                </button>
              )}
              {confirmDelete ? (
                <>
                  <button
                    type="button"
                    className="btn btn-sm ext-btn-danger"
                    disabled={busyKey === `skill-delete:${activeSkill.canonicalPath}`}
                    onClick={() => void handleDeleteSkill(activeSkill)}
                    title="将删除该 Skill 目录及关联的跨引擎软链接"
                  >
                    {busyKey === `skill-delete:${activeSkill.canonicalPath}` ? "删除中…" : "确认删除"}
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
                  title="删除该 Skill 及所有软链接"
                >
                  删除
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onSelectExtension({ kind: "skill-create" })}
              >
                <PlusIcon size={13} />
                <span>新建 Skill</span>
              </button>
            </>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            title="返回工作区"
            aria-label="关闭扩展视图"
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

        {/* ── Per-Harness MCP Quick-Assign Manager ── */}
        {selection.kind === "mcp-harness" && harnessMcpData && targetHarnessMeta ? (
          <div className="ext-detail">
            <div className="ext-mgr-toolbar">
              <div className="ext-mgr-search">
                <SearchIcon size={14} />
                <input
                  className="ext-mgr-search-input"
                  value={harnessQuery}
                  onChange={(e) => setHarnessQuery(e.target.value)}
                  placeholder={`筛选要给 ${targetHarnessMeta.name} 启用或添加的 MCP Server...`}
                />
              </div>
              <div className="ext-seg" role="tablist">
                <button
                  type="button"
                  className={`ext-seg-btn ${harnessViewTab === "all" ? "active" : ""}`}
                  onClick={() => setHarnessViewTab("all")}
                >
                  全部 ({mcpServers.length})
                </button>
                <button
                  type="button"
                  className={`ext-seg-btn ${harnessViewTab === "missing" ? "active" : ""}`}
                  onClick={() => setHarnessViewTab("missing")}
                >
                  可添加 ({harnessMcpData.missing.length})
                </button>
                <button
                  type="button"
                  className={`ext-seg-btn ${harnessViewTab === "enabled" ? "active" : ""}`}
                  onClick={() => setHarnessViewTab("enabled")}
                >
                  已启用 ({harnessMcpData.enabledCount})
                </button>
              </div>
            </div>

            <div className="ext-mgr-list">
              {harnessMcpData.rows.length === 0 ? (
                <div className="ext-empty-stage">没有符合条件的 MCP Server</div>
              ) : (
                harnessMcpData.rows.map((srv) => {
                  const enabled = harnessMcpData.isEnabled(srv);
                  const isBusy = busyKey === `mcp:${srv.name}:${selection.harness}`;
                  const others = HARNESS_ORDER.filter(
                    (h) => h !== selection.harness && srv.harnesses.includes(h),
                  );
                  return (
                    <div
                      key={srv.name}
                      className={`ext-mgr-row ${enabled ? "enabled" : ""}`}
                    >
                      <button
                        type="button"
                        className="ext-mgr-row-info"
                        onClick={() => onSelectExtension({ kind: "mcp", name: srv.name })}
                      >
                        <span className="ext-mgr-row-head">
                          <span className="ext-mgr-row-name">{srv.name}</span>
                          <span className="ext-mono-tag">
                            {srv.builtin ? "BUILT-IN" : srv.transport.toUpperCase()}
                          </span>
                          {others.length > 0 && (
                            <span className="ext-mgr-sources" title="其他已配置的引擎">
                              {others.map((oh) => (
                                <HarnessBrandIcon key={oh} provider={oh} size={12} />
                              ))}
                            </span>
                          )}
                        </span>
                        <span className="ext-mgr-row-sub ext-mono">{srv.summary}</span>
                      </button>

                      {srv.builtin ? (
                        <span className="ext-scope-tag">内置自动注入</span>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy}
                          className={`ext-assign-toggle ${enabled ? "on" : ""}`}
                          onClick={() =>
                            void handleToggleMcpHarness(srv, selection.harness, enabled)
                          }
                        >
                          <span className={`ext-switch ${enabled ? "on" : ""}`} aria-hidden="true" />
                          <span>{isBusy ? "…" : enabled ? "已启用" : "添加"}</span>
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        ) : selection.kind === "skill-harness" && harnessSkillData && targetHarnessMeta ? (
          /* ── Per-Harness Skills Quick-Assign Manager ── */
          <div className="ext-detail">
            <div className="ext-mgr-toolbar">
              <div className="ext-mgr-search">
                <SearchIcon size={14} />
                <input
                  className="ext-mgr-search-input"
                  value={harnessQuery}
                  onChange={(e) => setHarnessQuery(e.target.value)}
                  placeholder={`筛选要给 ${targetHarnessMeta.name} 软链接添加或移除的 Skill...`}
                />
              </div>
              <div className="ext-seg" role="tablist">
                <button
                  type="button"
                  className={`ext-seg-btn ${harnessViewTab === "all" ? "active" : ""}`}
                  onClick={() => setHarnessViewTab("all")}
                >
                  全部 ({skills.length})
                </button>
                <button
                  type="button"
                  className={`ext-seg-btn ${harnessViewTab === "missing" ? "active" : ""}`}
                  onClick={() => setHarnessViewTab("missing")}
                >
                  可添加 ({harnessSkillData.missing.length})
                </button>
                <button
                  type="button"
                  className={`ext-seg-btn ${harnessViewTab === "enabled" ? "active" : ""}`}
                  onClick={() => setHarnessViewTab("enabled")}
                >
                  已启用 ({harnessSkillData.enabledCount})
                </button>
              </div>
            </div>

            <div className="ext-mgr-list">
              {harnessSkillData.rows.length === 0 ? (
                <div className="ext-empty-stage">没有符合条件的 Skill</div>
              ) : (
                harnessSkillData.rows.map((sk) => {
                  const enabled = harnessSkillData.isEnabled(sk);
                  const isBusy = busyKey === `skill:${sk.canonicalPath}:${selection.harness}`;
                  const others = HARNESS_ORDER.filter(
                    (h) => h !== selection.harness && sk.harnesses.includes(h),
                  );
                  return (
                    <div
                      key={sk.canonicalPath}
                      className={`ext-mgr-row ${enabled ? "enabled" : ""}`}
                    >
                      <button
                        type="button"
                        className="ext-mgr-row-info"
                        onClick={() =>
                          onSelectExtension({ kind: "skill", canonicalPath: sk.canonicalPath })
                        }
                      >
                        <span className="ext-mgr-row-head">
                          <span className="ext-mgr-row-name">{sk.name}</span>
                          {others.length > 0 && (
                            <span className="ext-mgr-sources" title="其他已启用的引擎">
                              {others.map((oh) => (
                                <HarnessBrandIcon key={oh} provider={oh} size={12} />
                              ))}
                            </span>
                          )}
                        </span>
                        {sk.description && (
                          <span className="ext-mgr-row-sub">{sk.description}</span>
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        className={`ext-assign-toggle ${enabled ? "on" : ""}`}
                        onClick={() =>
                          void handleToggleSkillHarness(sk, selection.harness, enabled)
                        }
                      >
                        <span className={`ext-switch ${enabled ? "on" : ""}`} aria-hidden="true" />
                        <span>{isBusy ? "…" : enabled ? "已启用" : "添加"}</span>
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        ) : isMcpFormVisible ? (
          /* ── MCP Create / Edit Form ── */
          <form className="ext-form" onSubmit={(e) => void handleSubmitMcpForm(e)}>
            <div className="ext-section-head">
              <div>
                <div className="ext-section-title">
                  {mcpEditTarget ? `编辑 MCP · ${mcpEditTarget}` : "接入本地或远程 MCP Server"}
                </div>
                <div className="ext-section-sub">
                  直接写入所选引擎的原厂配置文件（~/.claude.json、~/.codex/config.toml、~/.gemini/config/mcp_config.json），所有会话立即可用。
                </div>
              </div>
            </div>

            <div className="ext-field-grid">
              <label className="ext-field">
                <span className="ext-field-label">Server 名称</span>
                <input
                  className="ext-input"
                  value={mcpName}
                  disabled={mcpEditTarget !== null}
                  onChange={(e) => setMcpName(e.target.value)}
                  placeholder="例如：github / linear / postgres"
                  required
                />
              </label>

              <div className="ext-field">
                <span className="ext-field-label">传输协议</span>
                <div className="ext-seg" style={{ alignSelf: "flex-start" }}>
                  <button
                    type="button"
                    className={`ext-seg-btn ${mcpTransport === "stdio" ? "active" : ""}`}
                    onClick={() => setMcpTransport("stdio")}
                  >
                    stdio（本地命令）
                  </button>
                  <button
                    type="button"
                    className={`ext-seg-btn ${mcpTransport === "http" ? "active" : ""}`}
                    onClick={() => setMcpTransport("http")}
                  >
                    http（远程 URL）
                  </button>
                </div>
              </div>
            </div>

            {mcpTransport === "stdio" ? (
              <div className="ext-field-grid">
                <label className="ext-field">
                  <span className="ext-field-label">启动命令（Command）</span>
                  <input
                    className="ext-input ext-mono"
                    value={mcpCommand}
                    onChange={(e) => setMcpCommand(e.target.value)}
                    placeholder="npx / uvx / node / python3"
                    required
                  />
                </label>
                <label className="ext-field">
                  <span className="ext-field-label">参数（Args，空格分隔，含空格可用引号）</span>
                  <input
                    className="ext-input ext-mono"
                    value={mcpArgsText}
                    onChange={(e) => setMcpArgsText(e.target.value)}
                    placeholder="-y @modelcontextprotocol/server-github"
                  />
                </label>
              </div>
            ) : (
              <label className="ext-field">
                <span className="ext-field-label">服务端点（URL）</span>
                <input
                  className="ext-input ext-mono"
                  value={mcpUrl}
                  onChange={(e) => setMcpUrl(e.target.value)}
                  placeholder="https://mcp.example.com/mcp"
                  required
                />
              </label>
            )}

            <label className="ext-field">
              <span className="ext-field-label">
                环境变量（可选，每行一条 KEY=VALUE{mcpEditTarget ? "；留空则保留原值，填写则覆盖对应键" : ""}）
              </span>
              <textarea
                className="ext-textarea ext-mono"
                rows={4}
                value={mcpEnvText}
                onChange={(e) => setMcpEnvText(e.target.value)}
                placeholder={"GITHUB_PERSONAL_ACCESS_TOKEN=ghp_...\nNODE_ENV=production"}
              />
            </label>

            <div className="ext-field">
              <span className="ext-field-label">添加到哪些 Harness</span>
              <div className="ext-harness-row">
                {HARNESS_META.map((h) => {
                  const checked = mcpHarnesses.includes(h.id);
                  return (
                    <button
                      key={h.id}
                      type="button"
                      className={`ext-harness-chip ${checked ? "active" : ""}`}
                      onClick={() => toggleHarnessSelection(mcpHarnesses, setMcpHarnesses, h.id)}
                    >
                      <HarnessBrandIcon provider={h.id} size={15} />
                      <span className="ext-harness-chip-text">
                        <span className="ext-harness-chip-name">{h.name}</span>
                        <span className="ext-harness-chip-sub">{h.mcpFile}</span>
                      </span>
                      <span className={`ext-switch ${checked ? "on" : ""}`} aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="ext-form-actions">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  if (mcpEditTarget) {
                    setMcpEditTarget(null);
                  } else if (selection.kind === "mcp-create" && selection.presetHarness) {
                    onSelectExtension({ kind: "mcp-harness", harness: selection.presetHarness });
                  } else if (mcpServers[0]) {
                    onSelectExtension({ kind: "mcp", name: mcpServers[0].name });
                  } else {
                    onClose();
                  }
                }}
              >
                取消
              </button>
              <button
                type="submit"
                className="btn ext-btn-signal"
                disabled={busyKey === "mcp-save"}
              >
                {busyKey === "mcp-save" ? "写入中…" : mcpEditTarget ? "保存配置" : "创建并同步"}
              </button>
            </div>
          </form>
        ) : selection.kind === "skill-create" ? (
          /* ── Skill Create Form ── */
          <form className="ext-form" onSubmit={(e) => void handleSubmitCreateSkill(e)}>
            <div className="ext-section-head">
              <div>
                <div className="ext-section-title">新建可复用 Skill</div>
                <div className="ext-section-sub">
                  实体文件统一存放在 ~/.agents/skills/&lt;name&gt;/SKILL.md，并通过相对软链接同步到所选 Harness，改一处全部生效。
                </div>
              </div>
            </div>

            <div className="ext-field-grid">
              <label className="ext-field">
                <span className="ext-field-label">Skill 名称（slug）</span>
                <input
                  className="ext-input ext-mono"
                  value={newSkillSlug}
                  onChange={(e) => setNewSkillSlug(e.target.value)}
                  placeholder="例如：release-checklist"
                  required
                />
              </label>
              <label className="ext-field">
                <span className="ext-field-label">用途与触发说明（description）</span>
                <input
                  className="ext-input"
                  value={newSkillDesc}
                  onChange={(e) => setNewSkillDesc(e.target.value)}
                  placeholder="描述何时触发此 Skill，供 Agent 自动发现"
                />
              </label>
            </div>

            <div className="ext-field">
              <span className="ext-field-label">添加到哪些 Harness</span>
              <div className="ext-harness-row">
                {HARNESS_META.map((h) => {
                  const checked = newSkillHarnesses.includes(h.id);
                  return (
                    <button
                      key={h.id}
                      type="button"
                      className={`ext-harness-chip ${checked ? "active" : ""}`}
                      onClick={() =>
                        toggleHarnessSelection(newSkillHarnesses, setNewSkillHarnesses, h.id)
                      }
                    >
                      <HarnessBrandIcon provider={h.id} size={15} />
                      <span className="ext-harness-chip-text">
                        <span className="ext-harness-chip-name">{h.name}</span>
                        <span className="ext-harness-chip-sub">{h.skillDir}</span>
                      </span>
                      <span className={`ext-switch ${checked ? "on" : ""}`} aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
            </div>

            <label className="ext-field">
              <span className="ext-field-label">SKILL.md 正文（Markdown）</span>
              <textarea
                className="ext-textarea ext-mono"
                rows={12}
                value={newSkillBody}
                onChange={(e) => setNewSkillBody(e.target.value)}
              />
            </label>

            <div className="ext-form-actions">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  if (selection.presetHarness) {
                    onSelectExtension({ kind: "skill-harness", harness: selection.presetHarness });
                  } else if (skills[0]) {
                    onSelectExtension({ kind: "skill", canonicalPath: skills[0].canonicalPath });
                  } else {
                    onClose();
                  }
                }}
              >
                取消
              </button>
              <button
                type="submit"
                className="btn ext-btn-signal"
                disabled={busyKey === "skill-create"}
              >
                {busyKey === "skill-create" ? "创建中…" : "创建并同步"}
              </button>
            </div>
          </form>
        ) : selection.kind === "mcp" && activeMcp ? (
          /* ── MCP Detail Inspector ── */
          <div className="ext-detail">
            <section className="ext-block">
              <div className="ext-block-label">给指定 Harness 启用 / 复用</div>
              {activeMcp.builtin ? (
                <div className="ext-builtin-banner">
                  <DisbotLogoMark size={20} />
                  <div>
                    <div className="ext-builtin-title">Disbot 内置 Surface MCP 桥接</div>
                    <div className="ext-builtin-sub">
                      运行新会话时自动注入到 Claude Code、Codex 与 Antigravity，让所有引擎共享内置持久化浏览器与桌面 CUA 能力。
                    </div>
                  </div>
                </div>
              ) : (
                <div className="ext-harness-row">
                  {HARNESS_META.map((h) => {
                    const globalBinding = activeMcp.bindings.find(
                      (b) => b.harness === h.id && b.scope === "global",
                    );
                    const projectBindings = activeMcp.bindings.filter(
                      (b) => b.harness === h.id && b.scope === "project",
                    );
                    const isGlobal = Boolean(globalBinding);
                    const isBusy = busyKey === `mcp:${activeMcp.name}:${h.id}`;
                    return (
                      <button
                        key={h.id}
                        type="button"
                        disabled={isBusy}
                        className={`ext-harness-chip ${isGlobal ? "active" : projectBindings.length > 0 ? "partial" : ""}`}
                        onClick={() => void handleToggleMcpHarness(activeMcp, h.id, isGlobal)}
                        title={
                          isGlobal
                            ? `点击从 ${h.name} 全局配置移除`
                            : `点击一键加给 ${h.name}（${h.mcpFile}）`
                        }
                      >
                        <HarnessBrandIcon provider={h.id} size={16} />
                        <span className="ext-harness-chip-text">
                          <span className="ext-harness-chip-name">{h.name}</span>
                          <span className="ext-harness-chip-sub">
                            {isGlobal
                              ? h.mcpFile
                              : projectBindings.length > 0
                                ? `仅 ${projectBindings.length} 个项目级 · 点此升全局`
                                : "未启用 · 点击添加"}
                          </span>
                        </span>
                        <span
                          className={`ext-switch ${isGlobal ? "on" : ""}`}
                          aria-hidden="true"
                        />
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="ext-block">
              <div className="ext-block-label">
                本地配置明细（{activeMcp.bindings.length}）
              </div>
              <div className="ext-binding-list">
                {activeMcp.bindings.map((b, idx) => {
                  const cmdLine =
                    b.transport === "http"
                      ? b.url ?? ""
                      : [b.command ?? "", ...(b.args ?? [])].filter(Boolean).join(" ");
                  const copyKey = `bind-${idx}`;
                  const harnessTitle =
                    b.harness === "disbot"
                      ? "Disbot Built-in"
                      : HARNESS_META.find((h) => h.id === b.harness)?.name ?? b.harness;
                  return (
                    <div
                      key={`${b.harness}-${b.scope}-${b.projectPath ?? idx}`}
                      className="ext-binding-card"
                    >
                      <div className="ext-binding-head">
                        <span className="ext-binding-ident">
                          {b.harness === "disbot" ? (
                            <DisbotLogoMark size={15} />
                          ) : (
                            <HarnessBrandIcon provider={b.harness} size={15} />
                          )}
                          <span className="ext-binding-name">{harnessTitle}</span>
                          <span className="ext-scope-tag">
                            {b.scope === "global"
                              ? "全局"
                              : b.scope === "builtin"
                                ? "内置"
                                : `项目 · ${shortenHome(b.projectPath ?? "")}`}
                          </span>
                        </span>
                        <span className="ext-binding-path" title={b.configPath}>
                          {shortenHome(b.configPath)}
                        </span>
                      </div>

                      {cmdLine && (
                        <div className="ext-cmd-strip">
                          <code className="ext-cmd-code">{cmdLine}</code>
                          <button
                            type="button"
                            className="ext-copy-btn"
                            onClick={() => handleCopy(copyKey, cmdLine)}
                            title="复制命令或地址"
                          >
                            {copiedId === copyKey ? <CheckIcon size={12} /> : "复制"}
                          </button>
                        </div>
                      )}

                      {b.envKeys.length > 0 && (
                        <div className="ext-env-table">
                          {b.envKeys.map((k) => (
                            <div key={k} className="ext-env-row">
                              <span className="ext-env-key">{k}</span>
                              <span className="ext-env-val">{b.envMasked[k] ?? ""}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        ) : selection.kind === "skill" && activeSkill ? (
          /* ── Skill Detail Inspector & Markdown Editor ── */
          <div className="ext-detail">
            <section className="ext-block">
              <div className="ext-block-label">给指定 Harness 软链接启用</div>
              <div className="ext-harness-row">
                {HARNESS_META.map((h) => {
                  const binding = activeSkill.bindings.find((b) => b.harness === h.id);
                  const active = Boolean(binding);
                  const isBusy = busyKey === `skill:${activeSkill.canonicalPath}:${h.id}`;
                  return (
                    <button
                      key={h.id}
                      type="button"
                      disabled={isBusy}
                      className={`ext-harness-chip ${active ? "active" : ""}`}
                      onClick={() => void handleToggleSkillHarness(activeSkill, h.id, active)}
                      title={
                        active
                          ? binding?.isSymlink
                            ? `软链接已同步至 ${h.skillDir}（点击解除）`
                            : `实体目录位于 ${h.skillDir}`
                          : `点击通过软链接加给 ${h.name}`
                      }
                    >
                      <HarnessBrandIcon provider={h.id} size={16} />
                      <span className="ext-harness-chip-text">
                        <span className="ext-harness-chip-name">{h.name}</span>
                        <span className="ext-harness-chip-sub">
                          {active
                            ? binding?.isSymlink
                              ? "软链接已同步"
                              : "实体目录"
                            : "未链接 · 点击添加"}
                        </span>
                      </span>
                      <span className={`ext-switch ${active ? "on" : ""}`} aria-hidden="true" />
                    </button>
                  );
                })}
              </div>

              <div className="ext-skill-meta-bar">
                <span className="ext-skill-path" title={activeSkill.skillMdPath}>
                  {shortenHome(activeSkill.skillMdPath)}
                </span>
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
                  {activeSkill.harnesses.includes("agents") && (
                    <span className="ext-scope-tag">~/.agents 共享源</span>
                  )}
                  {activeSkill.updatedAt > 0 && (
                    <span className="ext-skill-time">更新于 {formatDate(activeSkill.updatedAt)}</span>
                  )}
                </div>
              </div>
            </section>

            {activeSkill.description && !skillEditMode && (
              <div className="ext-skill-desc-card">{activeSkill.description}</div>
            )}

            <section className="ext-block ext-skill-doc-block">
              {skillLoading ? (
                <div className="ext-empty-inline">
                  <RefreshIcon size={14} className="spin" />
                  <span>正在读取 SKILL.md…</span>
                </div>
              ) : skillEditMode ? (
                <textarea
                  ref={skillEditorRef}
                  className="ext-skill-editor"
                  value={skillRawMd}
                  onChange={(e) => setSkillRawMd(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                      e.preventDefault();
                      if (isSkillDirty) void handleSaveSkillMd();
                    }
                  }}
                  spellCheck={false}
                />
              ) : (
                <div
                  className="ext-skill-prose is-clickable"
                  title="点击对应位置直接编辑"
                  onClick={(e) => {
                    const target = e.target as HTMLElement | null;
                    if (target?.closest("a, button")) return;
                    if (window.getSelection()?.toString().trim()) return;
                    pendingSkillCaretRef.current = locateMarkdownClick(
                      skillRawMd,
                      e.clientX,
                      e.clientY,
                      target,
                    );
                    setSkillEditMode(true);
                  }}
                >
                  <MarkdownContent text={stripFrontmatter(skillRawMd)} />
                </div>
              )}
            </section>
          </div>
        ) : (
          <div className="ext-empty-stage">
            <div>在左侧选择一个 Harness、MCP Server 或 Skill 进行配置</div>
          </div>
        )}
      </div>
    </div>
  );
}
