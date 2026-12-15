import type { IncomingMessage, ServerResponse } from "node:http";
import type { SurfaceBinding } from "@pilot/contracts";
import type { DisbotDeviceRegistry } from "./devices.js";
import { saveBase64Media } from "./media.js";
import {
  callCuaTool,
  encodeCuaTargetId,
  listCuaWindows,
} from "./surfaces/desktop-cua.js";
import {
  AGENT_PAUSED_BY_HUMAN_TAKEOVER_MSG,
  capturePhoneScreenshotBase64,
  claimPhoneForAgent,
  getPhoneElements,
  getPhoneStatus,
  holdPhoneForHuman,
  isPhoneHumanTakeoverActive,
  listPhoneApps,
  resolvePhoneAppBundle,
  runPhoneBatchActions,
  sendPhoneInput,
  setPhoneMode,
  setPhoneTakeover,
} from "./surfaces/phone-iphone.js";
import {
  captureConsumerScreenshotBase64,
  extractConsumerScreenElements,
  formatConsumerBtDisconnectedMessage,
  formatConsumerElementsForPrompt,
  getConsumerAbortGeneration,
  getConsumerPhoneStatus,
  isConsumerPhoneStoppedByUser,
  openConsumerApp,
  resolveConsumerElementTarget,
  sendConsumerPhoneInput,
  setConsumerPhoneTakeover,
  type ConsumerInputPayload,
} from "./surfaces/phone-consumer.js";
import type { SurfaceRegistry } from "./surfaces/registry.js";

interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const DISBOT_BROWSER_TOOLS: McpToolDef[] = [
  {
    name: "browser_open",
    description:
      "Open Disbot's built-in logged-in Chromium browser window inside this thread and navigate to a URL. Use ONLY when the user's request requires browser interaction; never use external Chrome.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Target URL to open (e.g. https://example.com or http://localhost:3000)" },
      },
      required: ["url"],
    },
  },
  {
    name: "surface_list",
    description: "List logged-in surfaces (built-in browser, CLI, desktop) attached to this thread.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "surface_snapshot",
    description:
      "Read the semantic accessibility/DOM tree snapshot of Disbot's built-in browser (or attached surface). Call this before clicking or typing.",
    inputSchema: {
      type: "object",
      properties: {
        bindingId: { type: "string", description: "Optional bindingId; defaults to this thread's built-in browser." },
      },
    },
  },
  {
    name: "browser_screenshot",
    description:
      "Capture a visual screenshot image of Disbot's built-in browser viewport for visual verification.",
    inputSchema: {
      type: "object",
      properties: {
        bindingId: { type: "string", description: "Optional bindingId; defaults to this thread's built-in browser." },
      },
    },
  },
  {
    name: "surface_navigate",
    description: "Navigate Disbot's built-in browser to a URL.",
    inputSchema: {
      type: "object",
      properties: {
        bindingId: { type: "string" },
        url: { type: "string" },
      },
      required: ["url"],
    },
  },
  {
    name: "surface_click",
    description:
      "Click at normalized viewport coordinates (xNorm, yNorm in 0..1) reported by surface_snapshot on Disbot's built-in browser.",
    inputSchema: {
      type: "object",
      properties: {
        bindingId: { type: "string" },
        xNorm: { type: "number" },
        yNorm: { type: "number" },
      },
      required: ["xNorm", "yNorm"],
    },
  },
  {
    name: "surface_type",
    description:
      "Type text or press a key (Enter, Tab, Escape, Backspace, ArrowDown, etc.) into the focused element of Disbot's built-in browser.",
    inputSchema: {
      type: "object",
      properties: {
        bindingId: { type: "string" },
        text: { type: "string" },
        key: { type: "string" },
      },
    },
  },
  {
    name: "browser_scroll",
    description: "Scroll Disbot's built-in browser viewport by deltaX / deltaY pixels.",
    inputSchema: {
      type: "object",
      properties: {
        bindingId: { type: "string" },
        xNorm: { type: "number", description: "Optional horizontal pointer position (0..1), default 0.5" },
        yNorm: { type: "number", description: "Optional vertical pointer position (0..1), default 0.5" },
        deltaX: { type: "number", description: "Horizontal scroll delta in pixels, default 0" },
        deltaY: { type: "number", description: "Vertical scroll delta in pixels (positive scrolls down)" },
      },
      required: ["deltaY"],
    },
  },
  {
    name: "surface_handoff",
    description:
      "Pause and ask the user to take over Disbot's built-in browser or CUA desktop monitor (required for login, 2FA, CAPTCHA, or payment).",
    inputSchema: {
      type: "object",
      properties: {
        bindingId: { type: "string" },
        reason: { type: "string" },
      },
      required: ["reason"],
    },
  },
  // On-demand Background CUA (macOS native desktop apps via cua-driver)
  {
    name: "cua_list_windows",
    description:
      "List open native macOS desktop app windows (pid, window_id, app_name, title, bounds) via cua-driver on demand. Use ONLY when operating a native desktop app (Notes, Finder, WeChat, Settings, Xcode, etc.), never for websites.",
    inputSchema: {
      type: "object",
      properties: {
        app: {
          type: "string",
          description: "Optional case-insensitive app name filter (e.g. 'Notes', 'Finder', 'WeChat')",
        },
      },
    },
  },
  {
    name: "cua_launch_app",
    description:
      "Launch a native macOS desktop application in the background without stealing the user's foreground focus.",
    inputSchema: {
      type: "object",
      properties: {
        app: {
          type: "string",
          description: "App name or bundle ID (e.g. 'Notes', 'Calculator', 'com.apple.finder')",
        },
      },
      required: ["app"],
    },
  },
  {
    name: "cua_window_state",
    description:
      "Inspect a native macOS app window in the background via its accessibility tree (returns element_token handles like 's0000002a:11' without stealing mouse/focus). Pass query to narrow large trees, since:'latest' for diffs, or include_screenshot:true when visual verification is needed.",
    inputSchema: {
      type: "object",
      properties: {
        pid: { type: "number", description: "Process ID from cua_list_windows" },
        window_id: { type: "number", description: "Window ID from cua_list_windows" },
        query: { type: "string", description: "Optional substring filter (e.g. 'Save|Send')" },
        since: { type: "string", description: "Optional 'latest' or prior snapshot_id for compact diff reads" },
        include_screenshot: { type: "boolean", description: "Default false (fast AX tree only); set true to also return a single-window screenshot" },
      },
      required: ["pid", "window_id"],
    },
  },
  {
    name: "cua_act",
    description:
      "Operate a native macOS app window in the background via cua-driver (without stealing user focus when AX supports it). Prefer element_token from cua_window_state or run_steps to batch actions.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "click",
            "double_click",
            "right_click",
            "type_text",
            "set_value",
            "press_key",
            "hotkey",
            "scroll",
            "invoke_menu",
            "bring_to_front",
            "run_steps",
          ],
          description: "CUA action to perform",
        },
        pid: { type: "number", description: "Target process ID" },
        window_id: { type: "number", description: "Target window ID" },
        element_token: { type: "string", description: "Preferred AX element handle (<snapshot_id>:<row>)" },
        x: { type: "number", description: "Fallback window-local screenshot X pixel" },
        y: { type: "number", description: "Fallback window-local screenshot Y pixel" },
        text: { type: "string", description: "Text for type_text" },
        value: { type: "string", description: "Value for set_value" },
        key: { type: "string", description: "Key name for press_key (e.g. 'Return', 'Escape', 'Tab')" },
        keys: {
          type: "array",
          items: { type: "string" },
          description: "Key chord for hotkey (e.g. ['Command', 'n'])",
        },
        direction: { type: "string", enum: ["up", "down", "left", "right"], description: "Direction for scroll" },
        menu_path: {
          type: "array",
          items: { type: "string" },
          description: "Menu bar path for invoke_menu (e.g. ['File', 'New Note'])",
        },
        steps: {
          type: "array",
          description: "Batch steps array for run_steps: [{ tool, args }, ...]",
        },
      },
      required: ["action"],
    },
  },
  // Built-in Disbot Physical Phone Control (Scheme 1 Runner — zero external skill required)
  {
    name: "phone_status",
    description:
      "Read-only status check of the user's Disbot-bound physical iPhone (connected, drivable, locked, owner). NEVER wakes a parked phone; call this first before phone_connect.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "phone_connect",
    description:
      "Connect the user's Disbot-bound iPhone wirelessly ONLY when the user explicitly asked to operate the phone. Never call on health checks.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "phone_release",
    description:
      "Release agent ownership and hand the iPhone cleanly back to human mode when your phone task is complete.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "phone_apps",
    description:
      "List installed iOS apps (name and bundle ID) on the user's Disbot-bound iPhone. Pass optional query to filter.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional substring filter (e.g. '微信', 'Settings', 'rednote')" },
        refresh: { type: "boolean", description: "Set true to query live app list from connected phone" },
      },
    },
  },
  {
    name: "phone_launch_app",
    description:
      "Launch an iOS app on the user's bound iPhone by name (e.g. '微信', 'Settings', '小红书') or bundle ID (e.g. 'com.tencent.xin').",
    inputSchema: {
      type: "object",
      properties: {
        app: { type: "string", description: "App name or iOS bundle ID" },
      },
      required: ["app"],
    },
  },
  {
    name: "phone_elements",
    description:
      "Extract the live clickable UI element list (#1..#N text buttons & unlabeled icons with exact normalized coordinates) from the connected iPhone — uses native Vision OCR/contours in Consumer Mode or iOS AX tree in Pro Mode. Pass `element: <id>` to `phone_act` to tap accurately without guessing raw coordinates.",
    inputSchema: {
      type: "object",
      properties: {
        annotate: {
          type: "boolean",
          description: "Optional (Consumer Mode): set true to also return a Set-of-Marks numbered screenshot image",
        },
        scope: {
          type: "string",
          enum: ["app", "full"],
          description: "Optional (Pro Mode): 'app' for active app subtree + keyboard, or 'full' (default)",
        },
      },
    },
  },
  {
    name: "phone_screenshot",
    description:
      "Capture a live visual screenshot of the user's connected iPhone screen AND automatically extract the numbered clickable UI element table (#1..#N) in Consumer Mode so you can immediately call `phone_act(action='tap', element=<id>)`.",
    inputSchema: {
      type: "object",
      properties: {
        max_side: { type: "number", description: "Max image side in pixels (default 1080)" },
      },
    },
  },
  {
    name: "phone_act",
    description:
      "Operate the user's connected iPhone via Disbot's built-in phone engine. For taps, PREFER passing `element: <id>` (from `phone_screenshot` / `phone_elements`) or `targetText: '<button text>'` for exact closed-loop precision; fallback raw `x`/`y` are normalized [0, 1] (top-left origin). For typing (`action='text'`), you can pass `element`/`targetText` or `x`/`y` to focus the input field first, `clear: true` to select-all & delete existing text before typing, and `submit: true` to press Return/Send atomically after typing succeeds. Use `action='clear_field'` to clear a focused input box with Cmd+A + Delete instead of manual long-presses. Use action='hold_for_human' whenever login, password, 2FA, Face ID, or payment is required.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "tap",
            "double_tap",
            "long_press",
            "swipe",
            "scroll",
            "text",
            "clear_field",
            "paste",
            "key",
            "keys",
            "shortcut",
            "back",
            "keyboard",
            "hold_for_human",
            "batch",
          ],
          description: "Phone action to execute",
        },
        element: {
          type: "number",
          description: "Preferred for tap (or optional pre-focus target for text/clear_field): 1-based element #id from the latest phone_screenshot / phone_elements list",
        },
        targetText: {
          type: "string",
          description: "Preferred for tap (or optional pre-focus target for text/clear_field): exact or partial button label text (auto-resolved to exact coordinates)",
        },
        x: { type: "number", description: "Fallback normalized X [0..1] for tap/scroll (or optional pre-focus target for text/clear_field)" },
        y: { type: "number", description: "Fallback normalized Y [0..1] for tap/scroll (or optional pre-focus target for text/clear_field)" },
        x1: { type: "number", description: "Start normalized X [0..1] for swipe" },
        y1: { type: "number", description: "Start normalized Y [0..1] for swipe" },
        x2: { type: "number", description: "End normalized X [0..1] for swipe" },
        y2: { type: "number", description: "End normalized Y [0..1] for swipe" },
        duration: { type: "number", description: "Swipe/long_press duration in seconds (default 0.28 swipe / 0.65 long_press)" },
        durationMs: { type: "number", description: "Optional duration in milliseconds for long_press (default 650) or swipe" },
        direction: { type: "string", enum: ["up", "down", "left", "right"], description: "Direction for scroll" },
        distance: { type: "number", description: "Normalized scroll distance (default 0.28)" },
        text: { type: "string", description: "UTF-8 text to type (supports Chinese & English)" },
        clear: { type: "boolean", description: "For action='text': clear existing text in the focused field (Cmd+A + Delete) BEFORE typing" },
        submit: { type: "boolean", description: "For action='text': press Return/Send automatically after typing fully succeeds" },
        press_enter: { type: "boolean", description: "Alias for `submit` on action='text'" },
        commit_ime: { type: "boolean", description: "For action='text': press Space to commit pending IME composition after typing" },
        pick: { type: "number", description: "Optional candidate index (1..9) when typing Pinyin" },
        mode: { type: "string", enum: ["han", "clipboard"], description: "Optional typing mode override ('han' default via Bluetooth keyboard, 'clipboard' via Disbot iOS)" },
        name: { type: "string", description: "Key name for action='key' ('return', 'delete'/'backspace', 'escape', 'tab', 'space', 'cmd+a', 'ctrl+space') or shortcut name ('home' | 'spotlight' | 'back')" },
        key: { type: "string", description: "Alias for `name` when action='key'" },
        modifiers: { type: "array", items: { type: "string" }, description: "Optional modifier keys for action='key' (e.g. ['cmd'], ['ctrl'], ['shift'])" },
        keys: { type: "array", items: { type: "string" }, description: "Key sequence array for action='keys'" },
        secs: { type: "number", description: "Hold duration in seconds for hold_for_human (default 300; 0 clears hold)" },
        steps: { type: "array", description: "Batch steps array when action='batch'" },
      },
      required: ["action"],
    },
  },
];

/**
 * Core physical iPhone tools promoted to first-class eager MCP tools across ALL harnesses
 * (including Antigravity ACP deferred-proxy mode) so phone tasks need ZERO `browser_tool_search`
 * or `SKILL.md` lookup turns.
 */
const EAGER_PHONE_TOOL_NAMES = new Set([
  "phone_launch_app",
  "phone_act",
  "phone_screenshot",
  "phone_elements",
  "phone_status",
]);
const EAGER_PHONE_TOOLS: McpToolDef[] = DISBOT_BROWSER_TOOLS.filter((t) =>
  EAGER_PHONE_TOOL_NAMES.has(t.name),
);

/**
 * Minimal 2-tool deferred-proxy shell for non-phone tools (browser & macOS desktop CUA)
 * on MCP clients without native ToolSearch (e.g. ACP / Antigravity).
 */
const DEFERRED_PROXY_TOOLS: McpToolDef[] = [
  {
    name: "browser_tool_search",
    description:
      "Search Disbot's on-demand built-in tools: (1) built-in browser (query='browser open snapshot click'), (2) background macOS desktop CUA (query='cua desktop window click'), OR (3) built-in physical iPhone control (query='phone iphone app tap screenshot elements'). Call ONLY when GUI or phone interaction is needed.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords describing the needed browser, desktop CUA, or physical phone action" },
      },
      required: ["query"],
    },
  },
  {
    name: "browser_tool_call",
    description:
      "Invoke a Disbot built-in browser, CUA desktop, or physical phone tool discovered via browser_tool_search.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Exact tool name returned by browser_tool_search" },
        arguments: { type: "object", description: "Arguments object matching the tool schema" },
      },
      required: ["name"],
    },
  },
];

function scoreTool(tool: McpToolDef, terms: string[]): number {
  const n = tool.name.toLowerCase();
  const d = tool.description.toLowerCase();
  let total = 0;
  for (const term of terms) {
    if (term === n) total += 100;
    else if (n.includes(term)) total += 5;
    else if (d.includes(term)) total += 2;
  }
  return total;
}

function searchBrowserTools(query: string): McpToolDef[] {
  const terms = query
    .toLowerCase()
    .split(/[^a-z0-9_\u4e00-\u9fff]+/u)
    .filter(Boolean);
  if (terms.length === 0 || terms.includes("all")) {
    return DISBOT_BROWSER_TOOLS;
  }
  const wantsPhone = terms.some((t) =>
    ["phone", "iphone", "ios", "mobile", "手机", "真机", "tap", "swipe", "微信", "小红书"].includes(t),
  );
  const wantsCua = terms.some((t) =>
    ["cua", "desktop", "macos", "native", "window", "finder", "notes", "menu"].includes(t),
  );
  const wantsBrowser = terms.some((t) => ["browser", "web", "url", "tab", "navigate"].includes(t));
  if (wantsPhone && !wantsCua && !wantsBrowser) {
    return DISBOT_BROWSER_TOOLS.filter((t) => t.name.startsWith("phone_"));
  }
  if (wantsCua && !wantsBrowser && !wantsPhone) {
    return DISBOT_BROWSER_TOOLS.filter((t) => t.name.startsWith("cua_") || t.name === "surface_handoff");
  }
  if (wantsBrowser && !wantsCua && !wantsPhone) {
    return DISBOT_BROWSER_TOOLS.filter((t) => !t.name.startsWith("cua_") && !t.name.startsWith("phone_"));
  }
  const scored = DISBOT_BROWSER_TOOLS.map((tool) => ({ tool, score: scoreTool(tool, terms) }))
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((m) => m.tool);
  return scored.length > 0 ? scored : DISBOT_BROWSER_TOOLS;
}

/**
 * Quietly registers/updates a background CUA monitor binding on the thread (stays hidden unless user clicks CUA
 * or Agent calls surface_handoff), while enforcing explicit human Take Control locks.
 */
async function syncBackgroundCuaBinding(
  threadId: string,
  surfaces: SurfaceRegistry,
  pid?: number,
  windowId?: number,
): Promise<SurfaceBinding | null> {
  const desktopBindings = surfaces.listBindings(threadId).filter((b) => b.kind === "desktop");
  const locked = desktopBindings.find((b) => b.controlOwner === "human" && b.handoffReason);
  if (locked) {
    throw new Error(
      `User currently holds Take Control on CUA window "${locked.title}" (${locked.handoffReason}); wait until control is handed back.`,
    );
  }
  if (typeof pid !== "number" || typeof windowId !== "number") {
    return desktopBindings[0] ?? null;
  }
  const targetId = encodeCuaTargetId(pid, windowId);
  const existing = desktopBindings.find((b) => b.targetId === targetId);
  if (existing) {
    if (existing.controlOwner !== "agent") {
      await surfaces.performAction(existing.bindingId, { type: "resume_agent" }).catch(() => {});
    }
    return surfaces.getBinding(existing.bindingId) ?? existing;
  }
  try {
    return await surfaces.attachToThread({
      threadId,
      adapterId: "cua-desktop",
      targetId,
      policy: "approve_actions",
      controlOwner: "agent",
    });
  } catch {
    return null;
  }
}

async function ensureBrowserBinding(
  threadId: string,
  surfaces: SurfaceRegistry,
  initialUrl?: string,
): Promise<SurfaceBinding> {
  const existing = surfaces.listBindings(threadId).find((b) => b.kind === "browser");
  if (existing) {
    // Only block if the user explicitly holds an active Take Control / handoff lock
    if (existing.controlOwner === "human" && existing.handoffReason) {
      throw new Error(
        `User currently holds Take Control on Disbot's browser (${existing.handoffReason}); wait until control is handed back.`,
      );
    }
    if (existing.controlOwner !== "agent") {
      await surfaces.performAction(existing.bindingId, { type: "resume_agent" });
    }
    if (initialUrl) {
      await surfaces.performAction(existing.bindingId, { type: "navigate", url: initialUrl });
    }
    return surfaces.getBinding(existing.bindingId) ?? existing;
  }

  return surfaces.attachToThread({
    threadId,
    adapterId: "electron-webview",
    targetId: "disbot-chromium-profile",
    policy: "approve_actions",
    controlOwner: "agent",
    initialUrl: initialUrl || "https://www.google.com",
  });
}

async function executeBrowserTool(
  threadId: string,
  rawName: string,
  args: Record<string, unknown>,
  surfaces: SurfaceRegistry,
  deviceRegistry?: DisbotDeviceRegistry,
): Promise<{ content: Array<Record<string, unknown>> }> {
  // Support clean aliases (browser_* <-> surface_* and shorthand phone_* tool names) seamlessly
  const aliasMap: Record<string, string> = {
    browser_list: "surface_list",
    browser_snapshot: "surface_snapshot",
    browser_navigate: "surface_navigate",
    browser_click: "surface_click",
    browser_type: "surface_type",
    browser_handoff: "surface_handoff",
    phone_launch: "phone_launch_app",
  };
  const phoneActShorthands: Record<string, string> = {
    phone_tap: "tap",
    phone_double_tap: "double_tap",
    phone_long_press: "long_press",
    phone_swipe: "swipe",
    phone_scroll: "scroll",
    phone_type: "text",
    phone_text: "text",
    phone_paste: "paste",
    phone_key: "key",
    phone_keys: "keys",
    phone_back: "back",
    phone_shortcut: "shortcut",
    phone_keyboard: "keyboard",
    phone_batch: "batch",
    phone_hold_for_human: "hold_for_human",
  };
  let name = aliasMap[rawName] ?? rawName;
  if (phoneActShorthands[name]) {
    args = { ...args, action: phoneActShorthands[name] };
    name = "phone_act";
  }

  const bindings = surfaces.listBindings(threadId);
  const resolveBinding = (id?: string): SurfaceBinding => {
    const b = id
      ? bindings.find((x) => x.bindingId === id)
      : bindings.find((x) => x.kind === "browser") ?? bindings[0];
    if (!b) {
      throw new Error("No browser attached yet. Call browser_open(url) first.");
    }
    if (b.policy === "off") throw new Error(`Surface ${b.bindingId} is disabled by policy.`);
    return b;
  };

  if (name === "browser_open") {
    const url = typeof args.url === "string" && args.url.trim() ? args.url.trim() : "https://www.google.com";
    const binding = await ensureBrowserBinding(threadId, surfaces, url);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              ok: true,
              bindingId: binding.bindingId,
              url: binding.currentUrl ?? url,
              title: binding.title,
              controlOwner: binding.controlOwner,
              note: "Disbot built-in browser is now open in the user's thread with reused login cookies. Call surface_snapshot next.",
            },
            null,
            2,
          ),
        },
      ],
    };
  }

  if (name === "surface_list") {
    return {
      content: [{ type: "text", text: JSON.stringify(bindings, null, 2) }],
    };
  }

  if (name === "surface_snapshot") {
    const b = resolveBinding(typeof args.bindingId === "string" ? args.bindingId : undefined);
    const snap = await surfaces.snapshot(b.bindingId);
    return {
      content: [{ type: "text", text: snap.treeText }],
    };
  }

  if (name === "browser_screenshot") {
    const b = resolveBinding(typeof args.bindingId === "string" ? args.bindingId : undefined);
    const shot = await surfaces.screenshot(b.bindingId);
    const saved = saveBase64Media(shot.dataBase64, shot.mimeType, "browser");
    const content: Array<Record<string, unknown>> = [
      {
        type: "image",
        data: shot.dataBase64,
        mimeType: shot.mimeType,
      },
    ];
    if (saved) {
      content.push({ type: "text", text: `[screenshot_media: ${saved.url}]` });
    }
    return { content };
  }

  if (name === "surface_navigate") {
    const url = String(args.url ?? "").trim();
    if (!url) throw new Error("url is required");
    const existing = bindings.find((x) =>
      typeof args.bindingId === "string" ? x.bindingId === args.bindingId : x.kind === "browser",
    );
    const b = existing ?? (await ensureBrowserBinding(threadId, surfaces, url));
    if (b.policy === "read_only") throw new Error("Surface policy is read_only; navigation denied.");
    if (b.controlOwner === "human" && b.handoffReason) {
      throw new Error("User currently has Take Control on this surface; wait until control is handed back.");
    }
    if (existing) {
      if (b.controlOwner !== "agent") {
        await surfaces.performAction(b.bindingId, { type: "resume_agent" });
      }
      await surfaces.performAction(b.bindingId, { type: "navigate", url });
    }
    return {
      content: [{ type: "text", text: `Navigated ${b.bindingId} to ${url}` }],
    };
  }

  if (name === "surface_click") {
    const b = resolveBinding(typeof args.bindingId === "string" ? args.bindingId : undefined);
    if (b.policy === "read_only") throw new Error("Surface policy is read_only; click denied.");
    if (b.controlOwner === "human" && b.handoffReason) {
      throw new Error("User currently has Take Control on this surface; wait until control is handed back.");
    }
    if (b.controlOwner !== "agent") {
      await surfaces.performAction(b.bindingId, { type: "resume_agent" });
    }
    const xNorm = Number(args.xNorm ?? 0.5);
    const yNorm = Number(args.yNorm ?? 0.5);
    await surfaces.sendPointer(b.bindingId, { type: "click", xNorm, yNorm, button: "left" });
    return {
      content: [{ type: "text", text: `Clicked (${xNorm.toFixed(3)}, ${yNorm.toFixed(3)}) on ${b.bindingId}` }],
    };
  }

  if (name === "surface_type") {
    const b = resolveBinding(typeof args.bindingId === "string" ? args.bindingId : undefined);
    if (b.policy === "read_only") throw new Error("Surface policy is read_only; typing denied.");
    if (b.controlOwner === "human" && b.handoffReason) {
      throw new Error("User currently has Take Control on this surface; wait until control is handed back.");
    }
    if (b.controlOwner !== "agent") {
      await surfaces.performAction(b.bindingId, { type: "resume_agent" });
    }
    if (typeof args.text === "string" && args.text.length > 0) {
      await surfaces.sendKey(b.bindingId, { type: "text", text: args.text });
    }
    if (typeof args.key === "string" && args.key.length > 0) {
      await surfaces.sendKey(b.bindingId, { type: "press", key: args.key });
    }
    return {
      content: [{ type: "text", text: `Sent keyboard input to ${b.bindingId}` }],
    };
  }

  if (name === "browser_scroll") {
    const b = resolveBinding(typeof args.bindingId === "string" ? args.bindingId : undefined);
    if (b.policy === "read_only") throw new Error("Surface policy is read_only; scroll denied.");
    if (b.controlOwner === "human" && b.handoffReason) {
      throw new Error("User currently has Take Control on this surface; wait until control is handed back.");
    }
    if (b.controlOwner !== "agent") {
      await surfaces.performAction(b.bindingId, { type: "resume_agent" });
    }
    const xNorm = Number(args.xNorm ?? 0.5);
    const yNorm = Number(args.yNorm ?? 0.5);
    const deltaX = Number(args.deltaX ?? 0);
    const deltaY = Number(args.deltaY ?? 400);
    await surfaces.sendPointer(b.bindingId, { type: "scroll", xNorm, yNorm, deltaX, deltaY });
    return {
      content: [{ type: "text", text: `Scrolled (${deltaX}, ${deltaY}) on ${b.bindingId}` }],
    };
  }

  if (name === "surface_handoff") {
    const b = resolveBinding(typeof args.bindingId === "string" ? args.bindingId : undefined);
    const reason = String(args.reason ?? "User action required (login / 2FA / confirmation).");
    await surfaces.performAction(b.bindingId, { type: "handoff_to_human", reason });
    return {
      content: [
        {
          type: "text",
          text: `Requested human handoff on ${b.bindingId}: "${reason}". Stop acting on this surface until the user resumes agent control.`,
        },
      ],
    };
  }

  // ---- On-Demand Background CUA Tools (macOS native apps via cua-driver) ----

  if (name === "cua_list_windows") {
    const app = typeof args.app === "string" && args.app.trim() ? args.app.trim() : undefined;
    const windows = await listCuaWindows(app);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              count: windows.length,
              windows: windows.slice(0, 30).map((w) => ({
                pid: w.pid,
                window_id: w.window_id,
                app_name: w.app_name,
                title: w.title ?? "",
                bounds: w.bounds,
                on_current_space: Boolean(w.on_current_space),
                is_on_screen: Boolean(w.is_on_screen),
              })),
            },
            null,
            2,
          ),
        },
      ],
    };
  }

  if (name === "cua_launch_app") {
    const app = String(args.app ?? "").trim();
    if (!app) throw new Error("cua_launch_app requires `app` (e.g. 'Notes', 'Finder', 'Calculator').");
    const res = await callCuaTool("launch_app", { app });
    return {
      content: [{ type: "text", text: res.rawText || `Launched ${app} in background.` }],
    };
  }

  if (name === "cua_window_state") {
    const pid = Number(args.pid);
    const windowId = Number(args.window_id);
    if (!Number.isFinite(pid) || !Number.isFinite(windowId)) {
      throw new Error("cua_window_state requires numeric `pid` and `window_id` from cua_list_windows.");
    }
    await syncBackgroundCuaBinding(threadId, surfaces, pid, windowId);
    const includeScreenshot = Boolean(args.include_screenshot);
    const payload: Record<string, unknown> = {
      pid,
      window_id: windowId,
      include_screenshot: includeScreenshot,
    };
    if (typeof args.query === "string" && args.query.trim()) payload.query = args.query.trim();
    if (typeof args.since === "string" && args.since.trim()) payload.since = args.since.trim();

    const res = await callCuaTool("get_window_state", payload, {
      captureScreenshot: includeScreenshot,
      timeoutMs: 12_000,
    });
    const content: Array<Record<string, unknown>> = [
      { type: "text", text: res.rawText.slice(0, 24_000) },
    ];
    if (res.screenshotBase64) {
      const mimeType = res.screenshotMimeType ?? "image/png";
      const saved = saveBase64Media(res.screenshotBase64, mimeType, "cua");
      content.push({
        type: "image",
        data: res.screenshotBase64,
        mimeType,
      });
      if (saved) {
        content.push({ type: "text", text: `[screenshot_media: ${saved.url}]` });
      }
    }
    return { content };
  }

  if (name === "cua_act") {
    const action = String(args.action ?? "").trim();
    if (!action) throw new Error("cua_act requires `action`.");
    const pid = typeof args.pid === "number" ? args.pid : undefined;
    const windowId = typeof args.window_id === "number" ? args.window_id : undefined;
    const bound = await syncBackgroundCuaBinding(threadId, surfaces, pid, windowId);

    const payload: Record<string, unknown> = {
      session: `disbot-agent-${threadId}`,
    };
    if (pid !== undefined) payload.pid = pid;
    if (windowId !== undefined) payload.window_id = windowId;
    if (typeof args.element_token === "string" && args.element_token) {
      payload.element_token = args.element_token;
    }
    if (typeof args.x === "number") payload.x = args.x;
    if (typeof args.y === "number") payload.y = args.y;
    if (typeof args.text === "string") payload.text = args.text;
    if (typeof args.value === "string") payload.value = args.value;
    if (typeof args.key === "string") payload.key = args.key;
    if (Array.isArray(args.keys)) payload.keys = args.keys;
    if (typeof args.direction === "string") payload.direction = args.direction;
    if (Array.isArray(args.menu_path)) payload.path = args.menu_path;
    if (action === "run_steps" && Array.isArray(args.steps)) {
      payload.steps = args.steps;
      payload.observe = {};
    }

    const res = await callCuaTool(action, payload, { timeoutMs: 15_000 });
    // Event-driven refresh: update open monitor snapshot ONCE after Agent acts (zero polling)
    if (bound?.streaming) {
      void surfaces.performAction(bound.bindingId, { type: "reload" }).catch(() => {});
    }
    return {
      content: [{ type: "text", text: res.rawText.slice(0, 18_000) || `Completed CUA ${action}.` }],
    };
  }

  // Built-in Disbot Physical Phone Tools (zero external skill or external MCP required)
  const cleanThread = threadId.trim();
  const phoneOwnerTag =
    !cleanThread || cleanThread === "disbot" || cleanThread === "default" || cleanThread === "disbot-ui"
      ? "disbot-agent"
      : `disbot:${cleanThread.slice(0, 12)}`;
  const assertBoundPhone = () => {
    if (deviceRegistry && !deviceRegistry.hasBoundAgentExecutionDevice()) {
      throw new Error(
        "尚未在 Disbot「手机」面板中绑定真机操控通道。请先在左侧「手机 → + 添加手机 → 方案一 · 真机操控」里完成一次性绑定。",
      );
    }
  };
  const assertPhoneNotTakenOverByHuman = () => {
    if (isPhoneHumanTakeoverActive()) {
      throw new Error(AGENT_PAUSED_BY_HUMAN_TAKEOVER_MSG);
    }
  };
  const isConsumerModeActive = (
    consumer: Awaited<ReturnType<typeof getConsumerPhoneStatus>>,
    proStatus: Awaited<ReturnType<typeof getPhoneStatus>> | null,
  ): boolean => {
    if (proStatus?.status?.drivable) return false;
    return Boolean(
      consumer.controlChannel.connected ||
        consumer.screenChannel.streaming ||
        consumer.screenChannel.connected ||
        consumer.hasPairedDevice ||
        consumer.frameCount > 0,
    );
  };

  if (name === "phone_status") {
    const consumer = await getConsumerPhoneStatus(false);
    const bound = deviceRegistry ? deviceRegistry.hasBoundAgentExecutionDevice() : true;
    // Fast-path: when Consumer Mode is active, return immediately (<10ms) instead of blocking ~5.7s
    // probing an offline DeviceKit USB/Wi-Fi runner!
    if (isConsumerModeActive(consumer, null)) {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                bound,
                mode: "consumer",
                viewable: consumer.screenChannel.streaming,
                controllable: consumer.controlChannel.connected || (consumer.btState === "standby" && Boolean(consumer.hasPairedDevice)),
                drivable:
                  consumer.screenChannel.streaming &&
                  (consumer.controlChannel.connected || (consumer.btState === "standby" && Boolean(consumer.hasPairedDevice))),
                standbyOnDemand: consumer.btState === "standby" && Boolean(consumer.hasPairedDevice),
                screenChannel: consumer.screenChannel,
                controlChannel: consumer.controlChannel,
                consumer,
              },
              null,
              2,
            ),
          },
        ],
      };
    }
    if (!bound) {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                bound: false,
                viewable: false,
                controllable: false,
                drivable: false,
                screenChannel: consumer.screenChannel,
                controlChannel: consumer.controlChannel,
                consumer,
                hint: "用户尚未在 Disbot 中绑定真机操控通道，请引导用户前往左侧「手机」标签完成添加或开启 Wi-Fi + 蓝牙 HID 模式。",
              },
              null,
              2,
            ),
          },
        ],
      };
    }
    const status = await getPhoneStatus();
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({ bound: true, ...status, consumer }, null, 2),
        },
      ],
    };
  }

  if (name === "phone_connect") {
    const consumer = await getConsumerPhoneStatus(false);
    if (isConsumerModeActive(consumer, null)) {
      if (isConsumerPhoneStoppedByUser()) {
        throw new Error("用户已中止本次 Agent 手机任务；请等待用户发起新的对话或重新授权。");
      }
      if (consumer.agentPausedByHuman) {
        throw new Error(AGENT_PAUSED_BY_HUMAN_TAKEOVER_MSG);
      }
      const claimed = await setConsumerPhoneTakeover("claim", phoneOwnerTag);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                mode: "consumer",
                ok: true,
                connected: true,
                viewable: claimed.screenChannel.streaming,
                controllable: claimed.controlChannel.connected,
                consumer: claimed,
              },
              null,
              2,
            ),
          },
        ],
      };
    }
    assertBoundPhone();
    assertPhoneNotTakenOverByHuman();
    const res = await setPhoneMode("agent", phoneOwnerTag, true);
    const status = await getPhoneStatus();
    return {
      content: [{ type: "text", text: JSON.stringify({ ok: true, result: res, status }, null, 2) }],
    };
  }

  if (name === "phone_release" || name === "phone_disconnect") {
    const consumer = await getConsumerPhoneStatus(false);
    if (
      isConsumerModeActive(consumer, null) ||
      consumer.controlOwner === "agent" ||
      Boolean(consumer.agentOwner) ||
      consumer.agentPausedByHuman
    ) {
      const updated = await setConsumerPhoneTakeover("release", null);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ mode: "consumer", ok: true, released: true, consumer: updated }, null, 2),
          },
        ],
      };
    }
    assertBoundPhone();
    if (name === "phone_disconnect" || args.disconnect === true) {
      const res = await setPhoneMode("human", null);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ ok: true, released: true, disconnected: true, result: res }, null, 2),
          },
        ],
      };
    }
    const res = setPhoneTakeover("clear");
    const status = await getPhoneStatus();
    return {
      content: [{ type: "text", text: JSON.stringify({ ok: true, released: true, result: res, status }, null, 2) }],
    };
  }

  if (name === "phone_apps") {
    const consumer = await getConsumerPhoneStatus(false);
    if (isConsumerModeActive(consumer, null)) {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                mode: "consumer",
                source: "consumer-spotlight",
                total: 0,
                apps: [],
                note: "Consumer Mode（无线投屏 + 蓝牙控制）无需枚举已安装 App 列表；请直接调用 phone_launch_app(app='应用名称') 通过 Spotlight 打开任意 iPhone 应用。",
              },
              null,
              2,
            ),
          },
        ],
      };
    }
    assertBoundPhone();
    const refresh = Boolean(args.refresh);
    const q = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
    const { apps, source } = await listPhoneApps(refresh);
    const filtered = q
      ? apps.filter(
          (a) => a.name.toLowerCase().includes(q) || a.bundle.toLowerCase().includes(q),
        )
      : apps.slice(0, 80);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({ source, total: apps.length, apps: filtered }, null, 2),
        },
      ],
    };
  }

  if (name === "phone_launch_app") {
    const appArg = String(args.app ?? "").trim();
    if (!appArg) throw new Error("phone_launch_app requires `app` (name or bundle ID).");
    const consumer = await getConsumerPhoneStatus(false);
    if (isConsumerModeActive(consumer, null)) {
      if (!consumer.controlChannel.connected && !consumer.hasPairedDevice) {
        throw new Error(formatConsumerBtDisconnectedMessage(consumer));
      }
      if (isConsumerPhoneStoppedByUser()) {
        throw new Error("用户已中止本次 Agent 手机任务；请等待用户发起新的对话或重新授权。");
      }
      if (consumer.agentPausedByHuman) {
        throw new Error(AGENT_PAUSED_BY_HUMAN_TAKEOVER_MSG);
      }
      const abortGen = getConsumerAbortGeneration();
      const assertNotAborted = () => {
        if (isConsumerPhoneStoppedByUser() || getConsumerAbortGeneration() !== abortGen) {
          throw new Error("用户已中止本次 Agent 手机任务。");
        }
      };
      await setConsumerPhoneTakeover("claim", phoneOwnerTag);
      const sleepAbortable = async (ms: number) => {
        const end = Date.now() + ms;
        while (Date.now() < end) {
          assertNotAborted();
          await new Promise((r) => setTimeout(r, Math.min(40, end - Date.now())));
        }
        assertNotAborted();
      };
      assertNotAborted();
      // Delegate to vendored upstream `esp32-iphone-agent` AppOpener.swift (Spotlight + Home Screen
      // "搜索" pill OCR fallback + HanTyper/Pinyin queries + OCR result row tap + Vision.bigChange verify).
      const openRes = await openConsumerApp(appArg);
      assertNotAborted();
      await sleepAbortable(280);

      // Capture post-launch screenshot marker + fresh #1..#N vendored UITree elements in parallel
      const [postShot, postElements] =
        consumer.screenChannel.streaming || consumer.frameCount > 0
          ? await Promise.all([
              captureConsumerScreenshotBase64().catch(() => null),
              extractConsumerScreenElements({ annotate: false }).catch(() => null),
            ])
          : [null, null];
      const savedPostShot = postShot
        ? saveBase64Media(postShot.dataBase64, postShot.mimeType, "phone")
        : null;
      const elementsText = postElements?.ok ? formatConsumerElementsForPrompt(postElements) : "";
      const summaryJson = JSON.stringify(
        {
          mode: "consumer",
          ok: openRes.ok,
          launchedVia: "esp32-app-opener",
          result: openRes.result ?? (openRes.ok ? "opened" : "failed"),
          message: openRes.message,
          app: appArg,
          btHidSuspended: Boolean(consumer.btHidSuspended),
        },
        null,
        2,
      );
      const outParts = [
        savedPostShot ? `[screenshot_media: ${savedPostShot.url}]` : "",
        summaryJson,
        elementsText,
      ].filter(Boolean);
      return {
        content: [
          {
            type: "text",
            text: outParts.join("\n\n"),
          },
        ],
      };
    }
    assertBoundPhone();
    assertPhoneNotTakenOverByHuman();
    claimPhoneForAgent(phoneOwnerTag);
    const bundle = await resolvePhoneAppBundle(appArg);
    const res = await sendPhoneInput({ type: "launch_app", bundle }, "agent", true);
    return {
      content: [{ type: "text", text: JSON.stringify({ ok: true, bundle, result: res }, null, 2) }],
    };
  }

  if (name === "phone_elements") {
    const consumer = await getConsumerPhoneStatus(false);
    if (isConsumerModeActive(consumer, null)) {
      if (isConsumerPhoneStoppedByUser()) {
        throw new Error("用户已中止本次 Agent 手机任务；请等待用户发起新的对话或重新授权。");
      }
      if (!consumer.screenChannel.streaming && consumer.frameCount === 0) {
        throw new Error(
          consumer.disconnectReason ||
            (consumer.controlChannel.connected
              ? "iPhone 无线投屏（ReplayKit）暂未推流，请先在 iPhone 上点击「开始共享手机屏幕」（当前蓝牙控制已连接，仍可直接操作）。"
              : formatConsumerBtDisconnectedMessage(consumer)),
        );
      }
      if (!consumer.agentPausedByHuman) {
        await setConsumerPhoneTakeover("claim", phoneOwnerTag).catch(() => {});
      }
      const annotate = Boolean(args.annotate);
      const res = await extractConsumerScreenElements({ annotate });
      if (!res.ok) {
        throw new Error(
          res.error ||
            "iPhone 无线投屏暂无可用画面帧，请确认 iPhone 正在「共享手机屏幕」。",
        );
      }
      const formatted = formatConsumerElementsForPrompt(res);
      const content: Array<Record<string, unknown>> = [
        {
          type: "text",
          text:
            formatted ||
            JSON.stringify(
              { mode: "consumer", elapsedMs: res.elapsedMs, count: res.count, elements: res.elements },
              null,
              2,
            ),
        },
      ];
      if (annotate && res.annotatedJpegBase64) {
        const saved = saveBase64Media(res.annotatedJpegBase64, "image/jpeg", "phone-som");
        content.push({
          type: "image",
          data: res.annotatedJpegBase64,
          mimeType: "image/jpeg",
        });
        if (saved) {
          content.push({ type: "text", text: `[screenshot_media: ${saved.url}]` });
        }
      }
      return { content };
    }
    assertBoundPhone();
    const scope = args.scope === "app" ? "app" : "full";
    const tree = await getPhoneElements(scope, phoneOwnerTag);
    return {
      content: [{ type: "text", text: JSON.stringify(tree).slice(0, 24_000) }],
    };
  }

  if (name === "phone_screenshot") {
    const consumer = await getConsumerPhoneStatus(false);
    // Screen channel works whenever Consumer Mode is active (even on static screens or view-only mode)
    if (isConsumerModeActive(consumer, null)) {
      if (isConsumerPhoneStoppedByUser()) {
        throw new Error("用户已中止本次 Agent 手机任务；请等待用户发起新的对话或重新授权。");
      }
      if (!consumer.screenChannel.streaming && consumer.frameCount === 0) {
        throw new Error(
          consumer.disconnectReason ||
            (consumer.controlChannel.connected
              ? "iPhone 无线投屏（ReplayKit）暂未推流，请先在 iPhone 上点击「开始共享手机屏幕」（当前蓝牙控制已连接，仍可直接操作）。"
              : formatConsumerBtDisconnectedMessage(consumer)),
        );
      }
      // Auto-claim Agent ownership on screenshot when human hasn't paused Agent,
      // so the live 1:1 Floating Phone PiP immediately appears in the Chat view.
      if (!consumer.agentPausedByHuman) {
        await setConsumerPhoneTakeover("claim", phoneOwnerTag).catch(() => {});
      }
      // Run screenshot capture + native Vision button-tree extraction in parallel (~25-35ms)
      const [cShot, elementsRes] = await Promise.all([
        captureConsumerScreenshotBase64(),
        extractConsumerScreenElements({ annotate: false }).catch(() => null),
      ]);
      if (!cShot) {
        throw new Error("iPhone 无线投屏暂无可用画面帧，请确认 iPhone 正在「共享手机屏幕」。");
      }
      const saved = saveBase64Media(cShot.dataBase64, cShot.mimeType, "phone");
      const content: Array<Record<string, unknown>> = [
        {
          type: "image",
          data: cShot.dataBase64,
          mimeType: cShot.mimeType,
        },
      ];
      if (saved) {
        content.push({ type: "text", text: `[screenshot_media: ${saved.url}]` });
      }
      if (elementsRes?.ok && elementsRes.elements.length > 0) {
        content.push({
          type: "text",
          text: formatConsumerElementsForPrompt(elementsRes),
        });
      }
      return { content };
    }
    assertBoundPhone();
    const maxSide =
      typeof args.max_side === "number"
        ? Math.max(320, Math.min(1600, Math.round(args.max_side)))
        : 1080;
    const shot = await capturePhoneScreenshotBase64(maxSide, phoneOwnerTag);
    const saved = saveBase64Media(shot.dataBase64, shot.mimeType, "phone");
    const content: Array<Record<string, unknown>> = [
      {
        type: "image",
        data: shot.dataBase64,
        mimeType: shot.mimeType,
      },
    ];
    if (saved) {
      content.push({ type: "text", text: `[screenshot_media: ${saved.url}]` });
    }
    if (shot.redacted) {
      content.unshift({
        type: "text",
        text: "Note: Capture is privacy-redacted on sensitive system screen. Use phone_act(action='hold_for_human') if user input is needed.",
      });
    }
    return { content };
  }

  if (name === "phone_act") {
    const consumer = await getConsumerPhoneStatus(false);
    // Control channel (Bluetooth HID) is decoupled from screen channel:
    // - Executes whenever Consumer Mode is active (even on static screens or view-only mode).
    // - If only screenChannel is active (view-only), sendConsumerPhoneInput returns the descriptive BT hint.
    if (isConsumerModeActive(consumer, null)) {
      const action = String(args.action ?? "").trim().toLowerCase();
      if (!action) throw new Error("phone_act requires `action`.");
      if (action === "hold_for_human") {
        const updated = await setConsumerPhoneTakeover("takeover", phoneOwnerTag);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ mode: "consumer", ok: true, heldForHuman: true, consumer: updated }, null, 2),
            },
          ],
        };
      }
      if (isConsumerPhoneStoppedByUser()) {
        throw new Error("用户已中止本次 Agent 手机任务；请等待用户发起新的对话或重新授权。");
      }
      if (consumer.agentPausedByHuman) {
        throw new Error(AGENT_PAUSED_BY_HUMAN_TAKEOVER_MSG);
      }
      await setConsumerPhoneTakeover("claim", phoneOwnerTag);

      // Resolve optional `element` (#id) or `targetText` against cached/fresh Vision screen elements
      const rawElementArg =
        typeof args.element === "number"
          ? args.element
          : typeof args.elementId === "number"
            ? args.elementId
            : typeof args.element === "string" && /^\d+$/.test(args.element.trim())
              ? Number(args.element.trim())
              : undefined;
      const rawTargetText =
        typeof args.targetText === "string" && args.targetText.trim()
          ? args.targetText.trim()
          : typeof args.label === "string" && args.label.trim()
            ? args.label.trim()
            : undefined;

      let resolvedElementMarker = "";
      let resolvedX: number | undefined;
      let resolvedY: number | undefined;

      if (
        (rawElementArg !== undefined || rawTargetText !== undefined) &&
        (action === "tap" ||
          action === "double_tap" ||
          action === "long_press" ||
          action === "move" ||
          action === "swipe" ||
          action === "text" ||
          action === "type" ||
          action === "paste" ||
          action === "clear_field" ||
          action === "clear")
      ) {
        const lookup = await resolveConsumerElementTarget({
          element: rawElementArg,
          targetText: rawTargetText,
        });
        if (!lookup.matched) {
          const hint =
            lookup.sampleLabels.length > 0
              ? ` Visible elements (${lookup.availableCount}): ${lookup.sampleLabels.join(", ")}`
              : " Call phone_screenshot or phone_elements first.";
          throw new Error(
            `Could not find screen element for ${
              rawElementArg !== undefined ? `element=#${rawElementArg}` : `targetText="${rawTargetText}"`
            }.${hint}`,
          );
        }
        resolvedX = lookup.matched.x;
        resolvedY = lookup.matched.y;
        const safeLabel = lookup.matched.label.replace(/"/g, "'");
        resolvedElementMarker = `[resolved_element: #${lookup.matched.id} "${safeLabel}" @ (${resolvedX.toFixed(3)}, ${resolvedY.toFixed(3)})]`;
      }

      const mapStepToConsumerInput = (
        stepArgs: Record<string, unknown>,
        stepResolvedX?: number,
        stepResolvedY?: number,
      ): ConsumerInputPayload => {
        const stepAction = String(stepArgs.action ?? "").trim().toLowerCase();
        if (stepAction === "clear_field" || stepAction === "clear") {
          return { action: "clear_field" };
        }
        if (stepAction === "text" || stepAction === "type" || stepAction === "paste") {
          const pickVal = typeof stepArgs.pick === "number" ? stepArgs.pick : undefined;
          const modeVal =
            stepArgs.mode === "clipboard" || stepAction === "paste"
              ? "clipboard"
              : stepArgs.mode === "han"
                ? "han"
                : undefined;
          const textVal = String(stepArgs.text ?? stepArgs.value ?? stepArgs.input ?? "");
          const clearVal =
            stepArgs.clear === true ||
            stepArgs.clear_before === true ||
            stepArgs.clearBefore === true;
          const submitVal =
            stepArgs.submit === true ||
            stepArgs.press_enter === true ||
            stepArgs.pressEnter === true ||
            stepArgs.enter === true;
          const commitImeVal =
            stepArgs.commit_ime === true || stepArgs.commitIme === true;
          return {
            action: "type",
            text: textVal,
            ...(clearVal ? { clear: true } : {}),
            ...(submitVal ? { submit: true } : {}),
            ...(commitImeVal ? { commit_ime: true } : {}),
            ...(pickVal !== undefined ? { pick: pickVal } : {}),
            ...(modeVal ? { mode: modeVal } : {}),
          };
        }
        if (stepAction === "shortcut") {
          const shortcutName = String(stepArgs.name ?? stepArgs.key ?? "").trim().toLowerCase();
          if (shortcutName === "home") return { action: "home" };
          if (shortcutName === "spotlight" || shortcutName === "search") {
            return { action: "spotlight" };
          }
          if (shortcutName === "back") return { action: "back" };
          throw new Error(
            `Unsupported Consumer Mode shortcut "${shortcutName}". Supported shortcuts: home, spotlight, back.`,
          );
        }
        if (
          stepAction === "home" ||
          stepAction === "back" ||
          stepAction === "spotlight" ||
          stepAction === "reset_cursor" ||
          stepAction === "calibrate"
        ) {
          return { action: stepAction };
        }
        if (stepAction === "keyboard") {
          const kbAction = String(stepArgs.name ?? stepArgs.key ?? "switch").trim().toLowerCase();
          if (kbAction === "dismiss" || kbAction === "hide" || kbAction === "escape") {
            return { action: "key", key: "escape" };
          }
          return { action: "key", key: "ctrl+space" };
        }
        if (stepAction === "move") {
          return {
            action: "move",
            x: stepResolvedX ?? (typeof stepArgs.x === "number" ? stepArgs.x : 0.5),
            y: stepResolvedY ?? (typeof stepArgs.y === "number" ? stepArgs.y : 0.5),
          };
        }
        if (stepAction === "swipe") {
          return {
            action: "swipe",
            x:
              stepResolvedX ??
              (typeof stepArgs.x1 === "number"
                ? stepArgs.x1
                : typeof stepArgs.x === "number"
                  ? stepArgs.x
                  : 0.5),
            y:
              stepResolvedY ??
              (typeof stepArgs.y1 === "number"
                ? stepArgs.y1
                : typeof stepArgs.y === "number"
                  ? stepArgs.y
                  : 0.7),
            x2:
              typeof stepArgs.x2 === "number"
                ? stepArgs.x2
                : typeof stepArgs.endX === "number"
                  ? stepArgs.endX
                  : 0.5,
            y2:
              typeof stepArgs.y2 === "number"
                ? stepArgs.y2
                : typeof stepArgs.endY === "number"
                  ? stepArgs.endY
                  : 0.3,
          };
        }
        if (stepAction === "scroll") {
          const dir = String(stepArgs.direction ?? "down").toLowerCase();
          const dy = dir === "up" ? 180 : -180;
          return {
            action: "scroll",
            x: stepResolvedX ?? (typeof stepArgs.x === "number" ? stepArgs.x : 0.5),
            y: stepResolvedY ?? (typeof stepArgs.y === "number" ? stepArgs.y : 0.5),
            dy,
          };
        }
        if (stepAction === "key") {
          const rawKey = String(stepArgs.name ?? stepArgs.key ?? "return").trim();
          const modifiers = Array.isArray(stepArgs.modifiers)
            ? stepArgs.modifiers.map((m) => String(m).trim()).filter(Boolean)
            : undefined;
          return {
            action: "key",
            key: rawKey || "return",
            ...(modifiers && modifiers.length > 0 ? { modifiers } : {}),
          };
        }
        if (stepAction === "double_tap") {
          return {
            action: "double_tap",
            x: stepResolvedX ?? (typeof stepArgs.x === "number" ? stepArgs.x : 0.5),
            y: stepResolvedY ?? (typeof stepArgs.y === "number" ? stepArgs.y : 0.5),
          };
        }
        if (stepAction === "long_press") {
          const durationMs =
            typeof stepArgs.durationMs === "number"
              ? stepArgs.durationMs
              : typeof stepArgs.duration === "number"
                ? Math.round(stepArgs.duration * 1000)
                : 650;
          return {
            action: "long_press",
            x: stepResolvedX ?? (typeof stepArgs.x === "number" ? stepArgs.x : 0.5),
            y: stepResolvedY ?? (typeof stepArgs.y === "number" ? stepArgs.y : 0.5),
            durationMs,
          };
        }
        if (stepAction === "tap") {
          return {
            action: "tap",
            x: stepResolvedX ?? (typeof stepArgs.x === "number" ? stepArgs.x : 0.5),
            y: stepResolvedY ?? (typeof stepArgs.y === "number" ? stepArgs.y : 0.5),
          };
        }
        throw new Error(`Unsupported Consumer Mode phone_act action "${stepAction}".`);
      };

      // Atomic pre-focus tap when element/targetText or explicit x+y is supplied with text/clear_field
      const isTextOrClear =
        action === "text" ||
        action === "type" ||
        action === "paste" ||
        action === "clear_field" ||
        action === "clear";
      if (isTextOrClear) {
        const focusX = resolvedX ?? (typeof args.x === "number" ? args.x : undefined);
        const focusY = resolvedY ?? (typeof args.y === "number" ? args.y : undefined);
        if (focusX !== undefined && focusY !== undefined) {
          const focusRes = await sendConsumerPhoneInput({ action: "tap", x: focusX, y: focusY }, "agent");
          if (!focusRes.ok) {
            return {
              content: [{ type: "text", text: JSON.stringify({ mode: "consumer", ...focusRes }, null, 2) }],
            };
          }
          await new Promise((r) => setTimeout(r, 350));
        }
      }

      let res: Awaited<ReturnType<typeof sendConsumerPhoneInput>>;
      if (action === "keys") {
        const keyList = Array.isArray(args.keys)
          ? args.keys.map((k) => String(k).trim()).filter(Boolean)
          : [];
        if (keyList.length === 0) {
          throw new Error("phone_act action='keys' requires a non-empty `keys` string array.");
        }
        res = { ok: true, statusCode: 200, message: "keys ok" };
        for (const k of keyList) {
          res = await sendConsumerPhoneInput({ action: "key", key: k }, "agent");
          if (!res.ok) break;
          await new Promise((r) => setTimeout(r, 90));
        }
      } else if (action === "batch") {
        const steps = Array.isArray(args.steps)
          ? (args.steps as Array<Record<string, unknown>>)
          : [];
        if (steps.length === 0) {
          throw new Error("phone_act action='batch' requires a non-empty `steps` array.");
        }
        const results: Array<Record<string, unknown>> = [];
        res = { ok: true, statusCode: 200, message: `batch (${steps.length} steps) ok` };
        for (const step of steps) {
          const stepPayload = mapStepToConsumerInput(step);
          const stepRes = await sendConsumerPhoneInput(stepPayload, "agent");
          results.push({ action: stepPayload.action, ...stepRes });
          if (!stepRes.ok) {
            res = stepRes;
            break;
          }
          await new Promise((r) => setTimeout(r, 150));
        }
        if (res.ok) {
          res = { ...res, message: `batch (${results.length}/${steps.length} steps) ok` };
        }
      } else {
        res = await sendConsumerPhoneInput(mapStepToConsumerInput(args, resolvedX, resolvedY), "agent");
      }
      let postElementsText = "";
      let postShotMarker = "";
      if (
        res.ok &&
        (consumer.screenChannel.streaming || consumer.frameCount > 0) &&
        !isConsumerPhoneStoppedByUser() &&
        action !== "reset_cursor" &&
        action !== "calibrate"
      ) {
        await new Promise((r) => setTimeout(r, 380));
        if (!isConsumerPhoneStoppedByUser()) {
          const [postShot, postEl] = await Promise.all([
            captureConsumerScreenshotBase64().catch(() => null),
            extractConsumerScreenElements({ annotate: false }).catch(() => null),
          ]);
          if (postShot) {
            const saved = saveBase64Media(postShot.dataBase64, postShot.mimeType, "phone");
            if (saved) postShotMarker = `[screenshot_media: ${saved.url}]`;
          }
          if (postEl?.ok) {
            postElementsText = formatConsumerElementsForPrompt(postEl);
          }
        }
      }
      const outJson = JSON.stringify({ mode: "consumer", ...res }, null, 2);
      const parts = [resolvedElementMarker, postShotMarker, outJson, postElementsText].filter(Boolean);
      return {
        content: [
          {
            type: "text",
            text: parts.join("\n"),
          },
        ],
      };
    }
    assertBoundPhone();
    assertPhoneNotTakenOverByHuman();
    claimPhoneForAgent(phoneOwnerTag);
    const action = String(args.action ?? "").trim();
    if (!action) throw new Error("phone_act requires `action`.");
    if (action === "hold_for_human") {
      const secs = typeof args.secs === "number" ? Math.max(0, Math.min(900, args.secs)) : 300;
      const res = await holdPhoneForHuman(secs, secs > 0, phoneOwnerTag);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ ok: true, heldSecs: secs, result: res }, null, 2),
          },
        ],
      };
    }
    if (action === "batch") {
      const steps = Array.isArray(args.steps)
        ? (args.steps as Array<Record<string, unknown>>)
        : [];
      if (steps.length === 0) throw new Error("phone_act batch requires non-empty `steps`.");
      const res = await runPhoneBatchActions(steps, "agent");
      return {
        content: [{ type: "text", text: JSON.stringify(res).slice(0, 18_000) }],
      };
    }

    const payload: Record<string, unknown> = { type: action };
    if (typeof args.x === "number") payload.x = args.x;
    if (typeof args.y === "number") payload.y = args.y;
    if (typeof args.x1 === "number") payload.x1 = args.x1;
    if (typeof args.y1 === "number") payload.y1 = args.y1;
    if (typeof args.x2 === "number") payload.x2 = args.x2;
    if (typeof args.y2 === "number") payload.y2 = args.y2;
    if (typeof args.duration === "number") payload.duration = args.duration;
    if (typeof args.direction === "string") payload.direction = args.direction;
    if (typeof args.distance === "number") payload.distance = args.distance;
    if (typeof args.text === "string") payload.text = args.text;
    if (typeof args.name === "string") payload.name = args.name;
    if (typeof args.repeat === "number") payload.repeat = args.repeat;
    if (typeof args.useClipboard === "boolean") payload.useClipboard = args.useClipboard;
    if (Array.isArray(args.modifiers)) payload.modifiers = args.modifiers;
    if (Array.isArray(args.keys)) payload.keys = args.keys;

    const res = await sendPhoneInput(payload, "agent", true);
    return {
      content: [{ type: "text", text: JSON.stringify(res).slice(0, 18_000) }],
    };
  }

  throw new Error(`Unknown Disbot tool: ${rawName}`);
}

/**
 * Local MCP JSON-RPC HTTP endpoint (/mcp/:threadId) for Disbot's Built-in Browser Bridge.
 *
 * Supports two exposure modes:
 * - Default (Claude Code native ToolSearch / Codex native deferred): exposes the clean Disbot browser tools.
 * - `?exposure=deferred-proxy` (Antigravity ACP): exposes ONLY `browser_tool_search` + `browser_tool_call`
 *   so browser tool schemas occupy near-zero context tokens until a browser task is actually requested.
 */
export async function handleSurfaceMcpRequest(
  threadId: string,
  req: IncomingMessage,
  res: ServerResponse,
  surfaces: SurfaceRegistry,
  deviceRegistry?: DisbotDeviceRegistry,
): Promise<void> {
  if (req.method === "DELETE") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method !== "POST") {
    res.writeHead(405, {
      "content-type": "application/json",
      allow: "POST, DELETE",
    });
    res.end(JSON.stringify({ error: "Method not allowed" }));
    return;
  }

  const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
  const exposure = reqUrl.searchParams.get("exposure");
  const isDeferredProxy = exposure === "deferred-proxy";

  let raw = "";
  for await (const chunk of req) raw += chunk.toString();

  let msg: { jsonrpc?: string; id?: number | string; method?: string; params?: Record<string, unknown> };
  try {
    msg = JSON.parse(raw);
  } catch {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32700, message: "Invalid JSON" } }));
    return;
  }

  const sessionId =
    (typeof req.headers["mcp-session-id"] === "string" && req.headers["mcp-session-id"]) ||
    `disbot-${threadId}`;

  const reply = (result: unknown) => {
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "mcp-session-id": sessionId,
    });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, result }));
  };

  const replyErr = (code: number, message: string) => {
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "mcp-session-id": sessionId,
    });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, error: { code, message } }));
  };

  const method = msg.method ?? "";
  if (method === "initialize") {
    const requestedVersion =
      typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : "";
    const supportedVersions = new Set(["2024-11-05", "2025-03-26", "2025-06-18"]);
    const protocolVersion = supportedVersions.has(requestedVersion)
      ? requestedVersion
      : "2025-03-26";
    return reply({
      protocolVersion,
      serverInfo: { name: "disbot-browser", version: "0.2.0" },
      capabilities: { tools: {} },
      instructions: isDeferredProxy
        ? "Disbot local surface bridge: (1) Built-in Chromium browser sharing imported login cookies; (2) Background macOS CUA for native desktop apps; (3) Built-in physical iPhone control (phone_status, phone_connect, phone_elements, phone_screenshot, phone_launch_app, phone_act, phone_release) with zero external skill required. Call browser_tool_search(query) to discover tools, then browser_tool_call(name, arguments). For phone tasks, prefer phone_elements (AX tree) first, never auto-connect unless user requested phone work, and use phone_act(action='hold_for_human') for passwords/2FA/payment."
        : "Disbot local surface bridge: (1) Built-in Chromium browser (browser_open, surface_snapshot, browser_screenshot, surface_click, surface_type, browser_scroll); (2) Background macOS CUA (cua_list_windows, cua_launch_app, cua_window_state, cua_act); (3) Built-in physical iPhone control (phone_status, phone_connect, phone_apps, phone_launch_app, phone_elements, phone_screenshot, phone_act, phone_release). Prefer AX elements first; call surface_handoff or phone_act(action='hold_for_human') for login, 2FA, CAPTCHA, or payment.",
    });
  }

  // Handle all JSON-RPC notifications (no id) cleanly per Streamable HTTP MCP spec
  if (method.startsWith("notifications/") || msg.id === undefined) {
    res.writeHead(202, { "mcp-session-id": sessionId });
    res.end();
    return;
  }

  if (method === "ping") {
    return reply({});
  }

  if (method === "resources/list") {
    return reply({ resources: [] });
  }

  if (method === "prompts/list") {
    return reply({ prompts: [] });
  }

  if (method === "tools/list") {
    return reply({
      tools: isDeferredProxy
        ? [...EAGER_PHONE_TOOLS, ...DEFERRED_PROXY_TOOLS]
        : DISBOT_BROWSER_TOOLS,
    });
  }

  if (method === "tools/call") {
    const params = msg.params ?? {};
    const name = String(params.name ?? "");
    const args = (params.arguments ?? {}) as Record<string, unknown>;

    try {
      if (name === "browser_tool_search") {
        const query = String(args.query ?? "browser");
        const matched = searchBrowserTools(query);
        return reply({
          content: [{ type: "text", text: JSON.stringify({ tools: matched }, null, 2) }],
        });
      }

      if (name === "browser_tool_call") {
        const targetName = String(args.name ?? "").trim();
        if (!targetName) {
          throw new Error("browser_tool_call requires `name` (e.g. 'browser_open' or 'surface_snapshot').");
        }
        let targetArgs: Record<string, unknown> = {};
        if (args.arguments && typeof args.arguments === "object" && !Array.isArray(args.arguments)) {
          targetArgs = args.arguments as Record<string, unknown>;
        } else if (typeof args.arguments === "string" && args.arguments.trim()) {
          try {
            const parsed = JSON.parse(args.arguments);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              targetArgs = parsed as Record<string, unknown>;
            }
          } catch {
            // ignore malformed JSON string; fall through to top-level args
          }
        } else {
          // Support flat argument passing if a model puts tool args at top level alongside `name`
          for (const [k, v] of Object.entries(args)) {
            if (k !== "name" && k !== "arguments") targetArgs[k] = v;
          }
        }
        const result = await executeBrowserTool(
          threadId,
          targetName,
          targetArgs,
          surfaces,
          deviceRegistry,
        );
        return reply(result);
      }

      const result = await executeBrowserTool(threadId, name, args, surfaces, deviceRegistry);
      return reply(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return reply({
        content: [{ type: "text", text: `Error: ${message}` }],
        isError: true,
      });
    }
  }

  return replyErr(-32601, `Method not found: ${method}`);
}
