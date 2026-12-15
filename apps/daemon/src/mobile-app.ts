import type { ServerResponse } from "node:http";

/**
 * Self-contained Apple × Intent dark-graphite Mobile Companion Client (/m).
 * Zero external CDN dependencies — instant over local Wi-Fi, installable to iPhone Home Screen (PWA).
 * Features:
 *   1. 5-second LAN QR auto-pair or 6-digit pairing code gate
 *   2. Agent Command Center (live WS timeline, tool pills, inline approvals, quick new task, stop/send)
 *   3. Inbox Approvals & Reviews (thumb-friendly 1-tap approve/reject)
 *   4. UU-Remote Mode (Mac full-display & single-window ScreenCaptureKit stream + touch click/scroll/keyboard)
 *   5. Symmetrical "My Devices" sheet (identical peer node view as Mac)
 */
const MOBILE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <meta name="apple-mobile-web-app-title" content="Disbot" />
  <meta name="theme-color" content="#111113" />
  <title>Disbot · 随身 Agent 指挥台</title>
  <style>
    :root {
      --bg: #111113;
      --panel: #19191c;
      --frame: #222226;
      --raised: #2b2b30;
      --border: rgba(255, 255, 255, 0.1);
      --border-subtle: rgba(255, 255, 255, 0.065);
      --text: #f4f4f6;
      --text-2: #b4b4bd;
      --text-3: #83838e;
      --text-4: #5f5f6a;
      --signal: #58d5e3;
      --signal-soft: rgba(88, 213, 227, 0.14);
      --signal-ring: rgba(88, 213, 227, 0.42);
      --live: #34d399;
      --warn: #fbbf24;
      --danger: #f87171;
      --danger-soft: rgba(248, 113, 113, 0.14);
      --claude: #d97757;
      --codex: #7c9fff;
      --agy: #4285f4;
      --font: -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "PingFang SC", sans-serif;
      --mono: ui-monospace, "SF Mono", Menlo, monospace;
      --safe-t: env(safe-area-inset-top, 0px);
      --safe-b: env(safe-area-inset-bottom, 0px);
    }

    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background: var(--bg);
      color: var(--text);
      font-family: var(--font);
      font-size: 15px;
      line-height: 1.45;
      overflow: hidden;
      -webkit-font-smoothing: antialiased;
    }

    button, input, textarea, select {
      font-family: inherit;
      color: inherit;
      outline: none;
    }

    button {
      border: none;
      background: transparent;
      cursor: pointer;
      transition: transform 120ms ease, background-color 140ms ease, border-color 140ms ease, opacity 140ms ease;
    }
    button:active:not(:disabled) { transform: scale(0.97); }
    button:disabled { opacity: 0.45; cursor: not-allowed; }

    #app {
      position: fixed;
      inset: 0;
      display: flex;
      flex-direction: column;
      background: var(--bg);
    }

    /* ── Pairing Gate ── */
    .pair-screen {
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: calc(24px + var(--safe-t)) 22px calc(24px + var(--safe-b));
      gap: 20px;
      overflow-y: auto;
    }
    .pair-card {
      width: 100%;
      max-width: 360px;
      padding: 24px 20px;
      border-radius: 16px;
      background: var(--panel);
      border: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .brand-mark {
      width: 36px;
      height: 36px;
      border-radius: 9px;
      background: var(--frame);
      border: 1px solid var(--border);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-weight: 700;
      font-size: 16px;
      letter-spacing: -0.02em;
      color: var(--signal);
    }
    .pair-head {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .pair-title { font-size: 19px; font-weight: 650; letter-spacing: -0.02em; }
    .pair-sub { font-size: 13px; color: var(--text-3); margin-top: 2px; }
    .pair-label { font-size: 12.5px; color: var(--text-2); margin-bottom: 6px; display: block; }
    .pair-code-input {
      width: 100%;
      height: 52px;
      padding: 0 14px;
      border-radius: 11px;
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--text);
      font-family: var(--mono);
      font-size: 24px;
      font-weight: 600;
      letter-spacing: 0.24em;
      text-align: center;
    }
    .pair-code-input:focus, .field-input:focus { border-color: var(--signal-ring); }
    .field-input {
      width: 100%;
      height: 42px;
      padding: 0 12px;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--text);
      font-size: 14px;
    }
    .btn-primary {
      height: 44px;
      padding: 0 16px;
      border-radius: 11px;
      border: 1px solid var(--signal-ring);
      background: var(--signal-soft);
      color: var(--text);
      font-size: 14.5px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      width: 100%;
    }
    .btn-secondary {
      height: 40px;
      padding: 0 14px;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: var(--frame);
      color: var(--text);
      font-size: 13.5px;
      font-weight: 550;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
    }
    .btn-danger {
      height: 40px;
      padding: 0 14px;
      border-radius: 10px;
      border: 1px solid rgba(248, 113, 113, 0.38);
      background: var(--danger-soft);
      color: var(--danger);
      font-size: 13.5px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
    }
    .err-banner {
      padding: 10px 12px;
      border-radius: 9px;
      border: 1px solid rgba(248, 113, 113, 0.35);
      background: var(--danger-soft);
      color: var(--danger);
      font-size: 13px;
    }

    /* ── Main App Shell ── */
    .topbar {
      padding: calc(10px + var(--safe-t)) 14px 10px;
      background: var(--panel);
      border-bottom: 1px solid var(--border-subtle);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-shrink: 0;
    }
    .topbar-left {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .host-meta {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }
    .host-title-row {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .host-name {
      font-size: 15px;
      font-weight: 650;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      letter-spacing: -0.015em;
    }
    .host-sub {
      font-size: 11.5px;
      color: var(--text-3);
      display: flex;
      align-items: center;
      gap: 5px;
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 999px;
      background: var(--text-4);
      flex-shrink: 0;
    }
    .dot.live { background: var(--live); }
    .dot.signal { background: var(--signal); }
    .dot.warn { background: var(--warn); }

    .topbar-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .pill-btn {
      height: 32px;
      padding: 0 11px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--frame);
      color: var(--text-2);
      font-size: 12.5px;
      font-weight: 550;
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .pill-btn.accent {
      border-color: var(--signal-ring);
      background: var(--signal-soft);
      color: var(--text);
    }

    .main-view {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .scroll-area {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      -webkit-overflow-scrolling: touch;
      overscroll-behavior: contain;
      padding: 12px 14px 20px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    /* ── Summary Metrics Strip ── */
    .summary-strip {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 8px;
    }
    .stat-tile {
      padding: 10px 12px;
      border-radius: 11px;
      background: var(--panel);
      border: 1px solid var(--border-subtle);
      display: flex;
      flex-direction: column;
      gap: 2px;
      text-align: left;
    }
    .stat-tile.alert { border-color: var(--signal-ring); background: var(--signal-soft); }
    .stat-val { font-size: 18px; font-weight: 700; font-variant-numeric: tabular-nums; }
    .stat-lbl { font-size: 11.5px; color: var(--text-3); }

    /* ── Filter Chips ── */
    .chip-row {
      display: flex;
      align-items: center;
      gap: 6px;
      overflow-x: auto;
      padding-bottom: 2px;
      scrollbar-width: none;
    }
    .chip-row::-webkit-scrollbar { display: none; }
    .chip {
      height: 30px;
      padding: 0 11px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle);
      background: var(--panel);
      color: var(--text-3);
      font-size: 12.5px;
      font-weight: 500;
      white-space: nowrap;
      flex-shrink: 0;
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .chip.active {
      border-color: var(--signal-ring);
      background: var(--signal-soft);
      color: var(--text);
    }

    /* ── Thread Cards ── */
    .thread-card {
      width: 100%;
      padding: 13px 14px;
      border-radius: 12px;
      background: var(--panel);
      border: 1px solid var(--border-subtle);
      display: flex;
      flex-direction: column;
      gap: 7px;
      text-align: left;
    }
    .thread-card.running { border-color: var(--signal-ring); }
    .thread-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .thread-title {
      font-size: 15px;
      font-weight: 600;
      color: var(--text);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }
    .thread-age {
      font-size: 11.5px;
      color: var(--text-4);
      font-family: var(--mono);
      flex-shrink: 0;
    }
    .thread-meta {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      font-size: 12px;
      color: var(--text-3);
    }
    .harness-tag {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 7px;
      border-radius: 5px;
      background: var(--frame);
      color: var(--text-2);
      font-size: 11.5px;
      font-weight: 550;
    }
    .harness-dot { width: 6px; height: 6px; border-radius: 999px; }
    .harness-dot.claude { background: var(--claude); }
    .harness-dot.codex { background: var(--codex); }
    .harness-dot.antigravity { background: var(--agy); }
    .tag-signal {
      padding: 2px 7px;
      border-radius: 5px;
      background: var(--signal-soft);
      border: 1px solid var(--signal-ring);
      color: var(--signal);
      font-size: 11px;
      font-weight: 600;
    }
    .tag-warn {
      padding: 2px 7px;
      border-radius: 5px;
      background: rgba(251, 191, 36, 0.14);
      border: 1px solid rgba(251, 191, 36, 0.35);
      color: var(--warn);
      font-size: 11px;
      font-weight: 600;
    }
    .wave {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      height: 11px;
    }
    .wave i {
      width: 2px;
      height: 100%;
      border-radius: 1px;
      background: var(--signal);
      animation: wavePulse 0.9s ease-in-out infinite;
    }
    .wave i:nth-child(2) { animation-delay: 0.16s; }
    .wave i:nth-child(3) { animation-delay: 0.32s; }
    @keyframes wavePulse {
      0%, 100% { transform: scaleY(0.35); opacity: 0.55; }
      50% { transform: scaleY(1); opacity: 1; }
    }

    /* ── Approval Cards ── */
    .approval-card {
      padding: 14px;
      border-radius: 12px;
      background: var(--panel);
      border: 1px solid var(--signal-ring);
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .approval-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      color: var(--text-3);
    }
    .approval-title {
      font-size: 15px;
      font-weight: 600;
      color: var(--text);
    }
    .approval-detail {
      padding: 10px;
      border-radius: 8px;
      background: var(--bg);
      border: 1px solid var(--border-subtle);
      font-family: var(--mono);
      font-size: 12px;
      color: var(--text-2);
      white-space: pre-wrap;
      word-break: break-word;
      max-height: 140px;
      overflow-y: auto;
    }
    .approval-actions {
      display: grid;
      grid-template-columns: 1fr 1.5fr;
      gap: 8px;
    }

    /* ── Chat Detail Screen ── */
    .chat-overlay {
      position: fixed;
      inset: 0;
      z-index: 30;
      background: var(--bg);
      display: flex;
      flex-direction: column;
    }
    .chat-head {
      padding: calc(10px + var(--safe-t)) 12px 10px;
      background: var(--panel);
      border-bottom: 1px solid var(--border-subtle);
      display: flex;
      align-items: center;
      gap: 10px;
      flex-shrink: 0;
    }
    .chat-back {
      height: 34px;
      padding: 0 10px;
      border-radius: 8px;
      background: var(--frame);
      border: 1px solid var(--border-subtle);
      font-size: 13px;
      font-weight: 550;
      flex-shrink: 0;
    }
    .chat-head-info { flex: 1; min-width: 0; }
    .chat-head-title {
      font-size: 14.5px;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .chat-head-sub {
      font-size: 11.5px;
      color: var(--text-3);
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .chat-messages {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      -webkit-overflow-scrolling: touch;
      overscroll-behavior: contain;
      padding: 14px 14px 18px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .msg-user {
      align-self: flex-end;
      max-width: 86%;
      padding: 10px 13px;
      border-radius: 14px 14px 4px 14px;
      background: var(--raised);
      border: 1px solid var(--border);
      color: var(--text);
      font-size: 14.5px;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .msg-agent {
      align-self: flex-start;
      max-width: 96%;
      padding: 11px 13px;
      border-radius: 14px 14px 14px 4px;
      background: var(--panel);
      border: 1px solid var(--border-subtle);
      color: var(--text);
      font-size: 14.5px;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .msg-agent code {
      font-family: var(--mono);
      font-size: 12.5px;
      background: var(--bg);
      padding: 1px 5px;
      border-radius: 4px;
    }
    .msg-tool {
      align-self: flex-start;
      max-width: 94%;
      padding: 7px 10px;
      border-radius: 8px;
      background: var(--panel);
      border: 1px solid var(--border-subtle);
      font-family: var(--mono);
      font-size: 12px;
      color: var(--text-3);
      display: flex;
      align-items: center;
      gap: 7px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .msg-tool.ok { color: var(--text-2); }
    .msg-tool.err { color: var(--danger); border-color: rgba(248, 113, 113, 0.35); }
    .msg-thinking {
      align-self: flex-start;
      max-width: 94%;
      padding: 6px 10px;
      border-radius: 8px;
      background: rgba(255, 255, 255, 0.03);
      border: 1px dashed var(--border-subtle);
      font-size: 12px;
      color: var(--text-3);
      white-space: pre-wrap;
      word-break: break-word;
    }
    .chat-inline-approvals {
      padding: 8px 12px;
      background: var(--panel);
      border-top: 1px solid var(--signal-ring);
      display: flex;
      flex-direction: column;
      gap: 8px;
      flex-shrink: 0;
    }
    .chat-composer {
      padding: 10px 12px calc(10px + var(--safe-b));
      background: var(--panel);
      border-top: 1px solid var(--border-subtle);
      display: flex;
      align-items: flex-end;
      gap: 8px;
      flex-shrink: 0;
    }
    .chat-input {
      flex: 1;
      min-height: 40px;
      max-height: 112px;
      padding: 9px 12px;
      border-radius: 11px;
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--text);
      font-size: 14.5px;
      resize: none;
      line-height: 1.4;
    }
    .chat-input:focus { border-color: var(--signal-ring); }
    .send-btn {
      width: 40px;
      height: 40px;
      border-radius: 11px;
      border: 1px solid var(--signal-ring);
      background: var(--signal-soft);
      color: var(--signal);
      font-size: 17px;
      font-weight: 700;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .stop-btn {
      height: 32px;
      padding: 0 10px;
      border-radius: 8px;
      border: 1px solid rgba(248, 113, 113, 0.42);
      background: var(--danger-soft);
      color: var(--danger);
      font-size: 12px;
      font-weight: 600;
      flex-shrink: 0;
    }

    /* ── Remote Desktop (UU Remote Mode) ── */
    .remote-wrap {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      padding: 10px 12px 10px;
      gap: 10px;
      overflow: hidden;
    }
    .remote-stage {
      position: relative;
      flex: 1;
      min-height: 180px;
      border-radius: 12px;
      background: #0a0a0c;
      border: 1px solid var(--border);
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
      touch-action: manipulation;
    }
    .remote-img {
      max-width: 100%;
      max-height: 100%;
      width: auto;
      height: auto;
      object-fit: contain;
      display: block;
      user-select: none;
    }
    .remote-ripple {
      position: absolute;
      width: 26px;
      height: 26px;
      margin: -13px 0 0 -13px;
      border-radius: 999px;
      border: 2px solid var(--signal);
      background: var(--signal-soft);
      pointer-events: none;
      animation: rpl 380ms ease-out forwards;
    }
    @keyframes rpl {
      from { transform: scale(0.35); opacity: 0.95; }
      to { transform: scale(1.7); opacity: 0; }
    }
    .remote-controls {
      display: flex;
      flex-direction: column;
      gap: 8px;
      flex-shrink: 0;
    }
    .remote-btn-row {
      display: flex;
      align-items: center;
      gap: 6px;
      overflow-x: auto;
      scrollbar-width: none;
    }
    .remote-btn-row::-webkit-scrollbar { display: none; }
    .remote-key-btn {
      height: 32px;
      padding: 0 10px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--panel);
      color: var(--text-2);
      font-size: 12px;
      font-weight: 550;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .remote-key-btn.active {
      border-color: var(--signal-ring);
      background: var(--signal-soft);
      color: var(--text);
    }
    .remote-input-row {
      display: flex;
      gap: 6px;
    }
    .remote-text-in {
      flex: 1;
      height: 36px;
      padding: 0 11px;
      border-radius: 9px;
      border: 1px solid var(--border);
      background: var(--panel);
      color: var(--text);
      font-size: 13.5px;
    }
    .remote-text-in:focus { border-color: var(--signal-ring); }
    .remote-toast {
      position: absolute;
      bottom: 10px;
      left: 50%;
      transform: translateX(-50%);
      padding: 5px 11px;
      border-radius: 999px;
      background: rgba(17, 17, 19, 0.92);
      border: 1px solid var(--border);
      color: var(--text);
      font-size: 12px;
      white-space: nowrap;
      pointer-events: none;
    }

    /* ── Bottom Tab Bar ── */
    .tabbar {
      padding: 6px 12px calc(6px + var(--safe-b));
      background: var(--panel);
      border-top: 1px solid var(--border-subtle);
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 6px;
      flex-shrink: 0;
    }
    .tab-btn {
      position: relative;
      height: 44px;
      border-radius: 10px;
      color: var(--text-3);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 2px;
      font-size: 11px;
      font-weight: 550;
    }
    .tab-btn.active {
      background: var(--frame);
      color: var(--signal);
    }
    .tab-icon { font-size: 16px; line-height: 1; }
    .tab-badge {
      position: absolute;
      top: 4px;
      right: calc(50% - 22px);
      min-width: 17px;
      height: 17px;
      padding: 0 4px;
      border-radius: 999px;
      background: var(--signal);
      color: #0b1114;
      font-size: 10.5px;
      font-weight: 700;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }

    /* ── Bottom Sheet Modal (Devices / New Task) ── */
    .sheet-scrim {
      position: fixed;
      inset: 0;
      z-index: 50;
      background: rgba(0, 0, 0, 0.62);
      display: flex;
      align-items: flex-end;
      justify-content: center;
    }
    .sheet {
      width: 100%;
      max-width: 480px;
      max-height: 82vh;
      overflow-y: auto;
      background: var(--panel);
      border-top: 1px solid var(--border);
      border-radius: 18px 18px 0 0;
      padding: 16px 16px calc(18px + var(--safe-b));
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .sheet-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .sheet-title { font-size: 16px; font-weight: 650; }
    .device-row {
      padding: 12px;
      border-radius: 11px;
      background: var(--bg);
      border: 1px solid var(--border-subtle);
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .device-row.this { border-color: var(--signal-ring); }
    .device-row-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .device-row-name { font-size: 14px; font-weight: 600; display: flex; align-items: center; gap: 7px; }
    .device-caps { display: flex; flex-wrap: wrap; gap: 5px; }
    .cap-pill {
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 5px;
      background: var(--frame);
      color: var(--text-2);
    }
    .cap-pill.on { background: var(--signal-soft); color: var(--signal); }

    .empty-box {
      padding: 44px 18px;
      text-align: center;
      color: var(--text-3);
      font-size: 13.5px;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
    }
  </style>
</head>
<body>
  <div id="app"></div>
  <script>
    (() => {
      const app = document.getElementById("app");
      const TOKEN_KEY = "disbot_mobile_device_token";

      const state = {
        loading: true,
        authenticated: false,
        deviceToken: localStorage.getItem(TOKEN_KEY) || "",
        host: null,
        me: null,
        devices: [],
        lanIp: null,
        pairError: "",
        pairingBusy: false,
        codeInput: "",
        nameInput: "",
        tab: "agents", // agents | inbox | remote
        agentFilter: "all", // all | running | review
        wsConnected: false,
        providers: [],
        defaultCwd: "",
        threads: [],
        approvals: [],
        eventsByThread: {},
        activeThreadId: null,
        composerText: "",
        sending: false,
        // Remote desktop (UU mode)
        remoteWindows: [],
        remoteTarget: "display", // "display" | windowId number
        remoteClickMode: "click", // click | double_click | right_click
        remoteText: "",
        remoteNonce: 1,
        remoteToast: "",
        remoteFullscreen: false,
        // Sheets
        sheet: null, // null | "devices" | "new-task"
        newProvider: "claude",
        newRepo: "",
        newPrompt: "",
        newBusy: false,
      };

      let ws = null;
      let wsTimer = null;
      let toastTimer = null;
      let renderScheduled = false;

      function scheduleRender() {
        if (renderScheduled) return;
        renderScheduled = true;
        requestAnimationFrame(() => {
          renderScheduled = false;
          render();
        });
      }

      function esc(s) {
        return String(s ?? "")
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;");
      }

      function age(ts) {
        if (!ts) return "";
        const d = Math.max(0, Math.floor((Date.now() - ts) / 1000));
        if (d < 60) return "刚刚";
        const m = Math.floor(d / 60);
        if (m < 60) return m + "m";
        const h = Math.floor(m / 60);
        if (h < 24) return h + "h";
        return Math.floor(h / 24) + "d";
      }

      function harnessLabel(p) {
        if (p === "claude") return "Claude Code";
        if (p === "codex") return "Codex";
        return "Antigravity";
      }

      function folderName(p) {
        if (!p) return "";
        const clean = p.replace(/\\/+$/, "");
        const parts = clean.split("/");
        return parts[parts.length - 1] || clean;
      }

      async function apiFetch(path, init = {}) {
        const headers = Object.assign({ "content-type": "application/json" }, init.headers || {});
        if (state.deviceToken) {
          headers["authorization"] = "Bearer " + state.deviceToken;
        }
        const res = await fetch(path, Object.assign({}, init, { headers, credentials: "same-origin" }));
        const data = await res.json().catch(() => ({}));
        if (res.status === 401) {
          state.authenticated = false;
          state.deviceToken = "";
          localStorage.removeItem(TOKEN_KEY);
          disconnectWs();
          scheduleRender();
          throw new Error("设备授权已失效，请重新配对");
        }
        if (!res.ok) throw new Error(data.error || ("HTTP " + res.status));
        return data;
      }

      function flashRemoteToast(msg) {
        state.remoteToast = msg;
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
          state.remoteToast = "";
          scheduleRender();
        }, 2000);
        scheduleRender();
      }

      function disconnectWs() {
        if (wsTimer) { clearTimeout(wsTimer); wsTimer = null; }
        if (ws) { try { ws.close(); } catch {} ws = null; }
        state.wsConnected = false;
      }

      function connectWs() {
        disconnectWs();
        if (!state.authenticated) return;
        const proto = location.protocol === "https:" ? "wss:" : "ws:";
        const qs = state.deviceToken ? "?deviceToken=" + encodeURIComponent(state.deviceToken) : "";
        const sock = new WebSocket(proto + "//" + location.host + "/ws" + qs);
        ws = sock;
        sock.onopen = () => {
          state.wsConnected = true;
          scheduleRender();
        };
        sock.onmessage = (ev) => {
          let msg;
          try { msg = JSON.parse(ev.data); } catch { return; }
          if (msg.type === "hello") {
            state.providers = msg.providers || state.providers;
            state.threads = (msg.threads || []).filter((t) => t.kind !== "personal");
            state.approvals = (msg.pendingApprovals || []).filter((a) => a.status === "pending");
            scheduleRender();
          } else if (msg.type === "thread.updated") {
            if (msg.thread.kind === "personal") return;
            const exists = state.threads.some((t) => t.id === msg.thread.id);
            state.threads = exists
              ? state.threads.map((t) => (t.id === msg.thread.id ? msg.thread : t))
              : [msg.thread, ...state.threads];
            scheduleRender();
          } else if (msg.type === "thread.deleted") {
            state.threads = state.threads.filter((t) => t.id !== msg.threadId);
            if (state.activeThreadId === msg.threadId) state.activeThreadId = null;
            scheduleRender();
          } else if (msg.type === "thread.event") {
            const evObj = msg.event;
            const list = (state.eventsByThread[evObj.threadId] || []).slice();
            const idx = list.findIndex((x) => x.seq === evObj.seq);
            if (idx >= 0) list[idx] = evObj;
            else list.push(evObj);
            state.eventsByThread[evObj.threadId] = list;
            if (state.activeThreadId === evObj.threadId) {
              const box = document.getElementById("chat-messages");
              if (box) {
                const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
                box.innerHTML = renderEvents(list);
                if (nearBottom) box.scrollTop = box.scrollHeight;
              } else {
                scheduleRender();
              }
            }
          } else if (msg.type === "approval.created") {
            if (!state.approvals.some((a) => a.id === msg.approval.id)) {
              state.approvals = [...state.approvals, msg.approval];
              scheduleRender();
            }
          } else if (msg.type === "approval.updated") {
            state.approvals = state.approvals.filter((a) => a.id !== msg.approval.id);
            scheduleRender();
          }
        };
        sock.onclose = () => {
          state.wsConnected = false;
          scheduleRender();
          if (state.authenticated) {
            wsTimer = setTimeout(connectWs, 2000);
          }
        };
      }

      function scrollChatToBottom() {
        const el = document.getElementById("chat-messages");
        if (el) el.scrollTop = el.scrollHeight;
      }

      async function loadWorkspace() {
        const [boot, devSnap] = await Promise.all([
          apiFetch("/api/bootstrap"),
          apiFetch("/api/devices"),
        ]);
        state.providers = boot.providers || [];
        state.defaultCwd = boot.defaultCwd || "";
        if (!state.newRepo) state.newRepo = state.defaultCwd;
        const installedProv = state.providers.find((p) => p.installed);
        if (installedProv) state.newProvider = installedProv.id;
        state.threads = (boot.threads || []).filter((t) => t.kind !== "personal");
        state.approvals = (boot.pendingApprovals || []).filter((a) => a.status === "pending");
        state.host = devSnap.host;
        state.devices = devSnap.devices || [];
        state.lanIp = devSnap.lanIp;
        connectWs();
        scheduleRender();
      }

      async function loadRemoteWindows() {
        try {
          const res = await apiFetch("/api/remote/windows");
          state.remoteWindows = res.windows || [];
          scheduleRender();
        } catch {}
      }

      async function openThread(tid) {
        state.activeThreadId = tid;
        scheduleRender();
        try {
          const res = await apiFetch("/api/threads/" + encodeURIComponent(tid) + "/events");
          state.eventsByThread[tid] = res.events || [];
          scheduleRender();
          requestAnimationFrame(scrollChatToBottom);
        } catch {}
      }

      async function claimPair(payload) {
        state.pairingBusy = true;
        state.pairError = "";
        scheduleRender();
        try {
          const res = await fetch("/api/mobile/pair/claim", {
            method: "POST",
            headers: { "content-type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify(payload),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || "配对失败");
          state.deviceToken = data.deviceToken || "";
          if (state.deviceToken) localStorage.setItem(TOKEN_KEY, state.deviceToken);
          state.me = data.device;
          state.host = data.host;
          state.authenticated = true;
          history.replaceState({}, "", "/m");
          await loadWorkspace();
        } catch (err) {
          state.pairError = err.message || "配对失败";
        } finally {
          state.pairingBusy = false;
          state.loading = false;
          scheduleRender();
        }
      }

      async function init() {
        const params = new URLSearchParams(location.search);
        const pairToken = params.get("pair");
        if (pairToken) {
          await claimPair({ token: pairToken });
          return;
        }
        try {
          const headers = state.deviceToken ? { authorization: "Bearer " + state.deviceToken } : {};
          const res = await fetch("/api/mobile/session", { headers, credentials: "same-origin" });
          const data = await res.json();
          if (data.authenticated) {
            state.authenticated = true;
            state.host = data.host;
            state.me = data.device || null;
            await loadWorkspace();
          }
        } catch {}
        state.loading = false;
        scheduleRender();
      }

      function renderEvents(events) {
        if (!events || events.length === 0) {
          return '<div class="empty-box"><div>暂无对话消息</div><div style="font-size:12px;color:var(--text-4)">在下方输入指令，直接远程驱动 Mac 上的 Agent</div></div>';
        }
        const out = [];
        for (const row of events) {
          const ev = row.event || {};
          if (ev.type === "user.message") {
            out.push('<div class="msg-user">' + esc(ev.text) + "</div>");
          } else if (ev.type === "message.delta" || ev.type === "message.final") {
            if (ev.text && ev.text.trim()) {
              out.push('<div class="msg-agent">' + esc(ev.text) + "</div>");
            }
          } else if (ev.type === "thinking.delta") {
            if (ev.text && ev.text.trim()) {
              out.push('<div class="msg-thinking">思考：' + esc(ev.text.slice(0, 320)) + (ev.text.length > 320 ? "…" : "") + "</div>");
            }
          } else if (ev.type === "tool.started") {
            out.push('<div class="msg-tool">⚡ ' + esc(ev.name || "工具") + (ev.summary ? " · " + esc(ev.summary) : "") + "</div>");
          } else if (ev.type === "tool.finished") {
            const cls = ev.ok === false ? "err" : "ok";
            out.push('<div class="msg-tool ' + cls + '">' + (ev.ok === false ? "✕ " : "✓ ") + esc(ev.name || "工具") + (ev.summary ? " · " + esc(ev.summary) : "") + "</div>");
          } else if (ev.type === "run.failed") {
            out.push('<div class="err-banner">' + esc(ev.error || "执行出错") + "</div>");
          }
        }
        return out.join("");
      }

      function renderPairing() {
        if (state.loading || state.pairingBusy) {
          return '<div class="pair-screen"><div class="pair-card"><div class="pair-head"><span class="brand-mark">D</span><div><div class="pair-title">Disbot 无线连接中</div><div class="pair-sub">正在与局域网 Mac 建立加密配对…</div></div></div></div></div>';
        }
        return (
          '<div class="pair-screen">' +
            '<div class="pair-card">' +
              '<div class="pair-head">' +
                '<span class="brand-mark">D</span>' +
                '<div><div class="pair-title">连接我的 Mac</div><div class="pair-sub">局域网 Wi-Fi 直连 · 零第三方账号</div></div>' +
              '</div>' +
              '<div>' +
                '<label class="pair-label">输入 Mac 端 Disbot 显示的 6 位配对码</label>' +
                '<input id="pair-code" class="pair-code-input" inputmode="numeric" maxlength="7" placeholder="000 000" value="' + esc(state.codeInput) + '" />' +
              '</div>' +
              '<div>' +
                '<label class="pair-label">给这台手机起个名字（可选）</label>' +
                '<input id="pair-name" class="field-input" placeholder="例如：我的 iPhone 17 Pro" value="' + esc(state.nameInput) + '" />' +
              '</div>' +
              (state.pairError ? '<div class="err-banner">' + esc(state.pairError) + "</div>" : "") +
              '<button id="pair-submit" class="btn-primary">立即配对并进入指挥台</button>' +
              '<div style="font-size:12px;color:var(--text-4);text-align:center">提示：直接用 iPhone 相机扫 Mac 端二维码可自动完成配对</div>' +
            '</div>' +
          '</div>'
        );
      }

      function renderAgentsTab() {
        const runningCount = state.threads.filter((t) => t.status === "running").length;
        const approvalCount = state.approvals.length;
        const approvalsByThread = {};
        for (const a of state.approvals) {
          approvalsByThread[a.threadId] = (approvalsByThread[a.threadId] || 0) + 1;
        }
        const sorted = [...state.threads].sort((a, b) => {
          const aRun = a.status === "running" ? 1 : 0;
          const bRun = b.status === "running" ? 1 : 0;
          if (aRun !== bRun) return bRun - aRun;
          return (b.updatedAt || 0) - (a.updatedAt || 0);
        });
        const filtered = sorted.filter((t) => {
          if (state.agentFilter === "running") return t.status === "running";
          if (state.agentFilter === "review") return t.attentionBucket === "ready_for_review";
          return true;
        });

        let cards = "";
        if (filtered.length === 0) {
          cards =
            '<div class="empty-box">' +
              '<div>暂无匹配的 Agent 会话</div>' +
              '<button class="pill-btn accent" data-action="open-new-task">+ 新建 Agent 任务</button>' +
            '</div>';
        } else {
          cards = filtered.map((t) => {
            const isRun = t.status === "running";
            const apCnt = approvalsByThread[t.id] || 0;
            return (
              '<button class="thread-card ' + (isRun ? "running" : "") + '" data-open-thread="' + esc(t.id) + '">' +
                '<div class="thread-top">' +
                  '<span class="thread-title">' + esc(t.title) + '</span>' +
                  '<span class="thread-age">' + esc(age(t.updatedAt)) + '</span>' +
                '</div>' +
                '<div class="thread-meta">' +
                  '<span class="harness-tag"><span class="harness-dot ' + esc(t.provider) + '"></span>' + esc(harnessLabel(t.provider)) + '</span>' +
                  (isRun ? '<span class="tag-signal"><span class="wave"><i></i><i></i><i></i></span> 运行中</span>' : "") +
                  (apCnt > 0 ? '<span class="tag-warn">' + apCnt + ' 项待审批</span>' : "") +
                  (t.repoRoot ? '<span>' + esc(folderName(t.repoRoot)) + '</span>' : "") +
                  (t.branch ? '<span style="font-family:var(--mono);font-size:11px;color:var(--text-4)">' + esc(t.branch) + '</span>' : "") +
                '</div>' +
              '</button>'
            );
          }).join("");
        }

        return (
          '<div class="scroll-area">' +
            '<div class="summary-strip">' +
              '<button class="stat-tile" data-filter="running"><span class="stat-val" style="color:var(--signal)">' + runningCount + '</span><span class="stat-lbl">运行中</span></button>' +
              '<button class="stat-tile ' + (approvalCount > 0 ? "alert" : "") + '" data-tab="inbox"><span class="stat-val">' + approvalCount + '</span><span class="stat-lbl">待审批</span></button>' +
              '<button class="stat-tile" data-filter="all"><span class="stat-val">' + state.threads.length + '</span><span class="stat-lbl">全部会话</span></button>' +
            '</div>' +
            '<div class="chip-row">' +
              '<button class="chip ' + (state.agentFilter === "all" ? "active" : "") + '" data-filter="all">全部</button>' +
              '<button class="chip ' + (state.agentFilter === "running" ? "active" : "") + '" data-filter="running">运行中</button>' +
              '<button class="chip ' + (state.agentFilter === "review" ? "active" : "") + '" data-filter="review">待审阅</button>' +
            '</div>' +
            cards +
          '</div>'
        );
      }

      function renderInboxTab() {
        const byId = new Map(state.threads.map((t) => [t.id, t]));
        const reviews = state.threads.filter((t) => t.attentionBucket === "ready_for_review");
        if (state.approvals.length === 0 && reviews.length === 0) {
          return '<div class="scroll-area"><div class="empty-box"><div style="font-size:16px;color:var(--text);font-weight:600">收件箱已清空</div><div>待审批命令与已完成任务会实时推送到这里</div></div></div>';
        }
        const apHtml = state.approvals.map((ap) => {
          const owner = byId.get(ap.threadId);
          return (
            '<div class="approval-card">' +
              '<div class="approval-head">' +
                '<span>' + esc(owner ? owner.title : "权限审批") + '</span>' +
                '<span>' + esc(age(ap.createdAt)) + '</span>' +
              '</div>' +
              '<div class="approval-title">' + esc(ap.title) + '</div>' +
              (ap.detail ? '<div class="approval-detail">' + esc(ap.detail) + '</div>' : "") +
              '<div class="approval-actions">' +
                '<button class="btn-danger" data-approve-id="' + esc(ap.id) + '" data-decision="deny">拒绝</button>' +
                '<button class="btn-primary" style="height:40px" data-approve-id="' + esc(ap.id) + '" data-decision="allow">批准执行</button>' +
              '</div>' +
            '</div>'
          );
        }).join("");

        const revHtml = reviews.map((t) => (
          '<button class="thread-card" data-open-thread="' + esc(t.id) + '">' +
            '<div class="thread-top">' +
              '<span class="thread-title">' + esc(t.title) + '</span>' +
              '<span class="tag-signal">待审阅</span>' +
            '</div>' +
            '<div class="thread-meta">' +
              '<span class="harness-tag"><span class="harness-dot ' + esc(t.provider) + '"></span>' + esc(harnessLabel(t.provider)) + '</span>' +
              '<span>点击查看回复</span>' +
            '</div>' +
          '</button>'
        )).join("");

        return '<div class="scroll-area">' + apHtml + revHtml + '</div>';
      }

      function renderRemoteTab() {
        const tokQs = state.deviceToken ? "&deviceToken=" + encodeURIComponent(state.deviceToken) : "";
        const isDisplay = state.remoteTarget === "display";
        const streamSrc = isDisplay
          ? "/api/remote/display/stream?scale=1&t=" + state.remoteNonce + tokQs
          : "/api/surfaces/cua-desktop/stream?windowId=" + encodeURIComponent(String(state.remoteTarget)) + "&scale=1&slot=mobile&t=" + state.remoteNonce + tokQs;

        const sources =
          '<button class="chip ' + (isDisplay ? "active" : "") + '" data-remote-src="display">整块 Mac 桌面</button>' +
          state.remoteWindows.slice(0, 12).map((w) => {
            const active = String(state.remoteTarget) === String(w.window_id);
            return '<button class="chip ' + (active ? "active" : "") + '" data-remote-src="' + esc(w.window_id) + '">' + esc(w.app_name) + '</button>';
          }).join("");

        return (
          '<div class="remote-wrap">' +
            '<div class="chip-row">' + sources + '</div>' +
            '<div id="remote-stage" class="remote-stage">' +
              '<img id="remote-img" class="remote-img" src="' + streamSrc + '" alt="Mac 实时画面" draggable="false" />' +
              (state.remoteToast ? '<div class="remote-toast">' + esc(state.remoteToast) + '</div>' : "") +
            '</div>' +
            '<div class="remote-controls">' +
              '<div class="remote-btn-row">' +
                '<button class="remote-key-btn ' + (state.remoteClickMode === "click" ? "active" : "") + '" data-click-mode="click">左键</button>' +
                '<button class="remote-key-btn ' + (state.remoteClickMode === "double_click" ? "active" : "") + '" data-click-mode="double_click">双击</button>' +
                '<button class="remote-key-btn ' + (state.remoteClickMode === "right_click" ? "active" : "") + '" data-click-mode="right_click">右键</button>' +
                '<button class="remote-key-btn" data-remote-scroll="160">上滚</button>' +
                '<button class="remote-key-btn" data-remote-scroll="-160">下滚</button>' +
                '<button class="remote-key-btn" data-remote-key="spotlight">⌘Space</button>' +
                '<button class="remote-key-btn" data-remote-key="escape">Esc</button>' +
                '<button class="remote-key-btn" data-remote-key="backspace">退格</button>' +
                '<button class="remote-key-btn" data-action="remote-refresh">刷新</button>' +
              '</div>' +
              '<div class="remote-input-row">' +
                '<input id="remote-text-in" class="remote-text-in" placeholder="输入文字发送到 Mac 光标处…" value="' + esc(state.remoteText) + '" />' +
                '<button class="pill-btn accent" style="height:36px" data-action="remote-send-text">发送并回车</button>' +
              '</div>' +
            '</div>' +
          '</div>'
        );
      }

      function renderChatOverlay() {
        const thread = state.threads.find((t) => t.id === state.activeThreadId);
        if (!thread) return "";
        const events = state.eventsByThread[thread.id] || [];
        const pending = state.approvals.filter((a) => a.threadId === thread.id);
        const isRun = thread.status === "running";

        const inlineAp = pending.length === 0 ? "" : (
          '<div class="chat-inline-approvals">' +
            pending.map((ap) => (
              '<div style="display:flex;flex-direction:column;gap:6px">' +
                '<div style="font-size:13px;font-weight:600;color:var(--signal)">待审批：' + esc(ap.title) + '</div>' +
                (ap.detail ? '<div class="approval-detail" style="max-height:76px">' + esc(ap.detail) + '</div>' : "") +
                '<div class="approval-actions">' +
                  '<button class="btn-danger" style="height:36px" data-approve-id="' + esc(ap.id) + '" data-decision="deny">拒绝</button>' +
                  '<button class="btn-primary" style="height:36px" data-approve-id="' + esc(ap.id) + '" data-decision="allow">批准</button>' +
                '</div>' +
              '</div>'
            )).join("") +
          '</div>'
        );

        return (
          '<div class="chat-overlay">' +
            '<div class="chat-head">' +
              '<button class="chat-back" data-action="close-chat">← 返回</button>' +
              '<div class="chat-head-info">' +
                '<div class="chat-head-title">' + esc(thread.title) + '</div>' +
                '<div class="chat-head-sub">' +
                  '<span class="harness-dot ' + esc(thread.provider) + '"></span>' +
                  '<span>' + esc(harnessLabel(thread.provider)) + '</span>' +
                  (isRun ? '<span style="color:var(--signal)">· 运行中</span>' : "") +
                '</div>' +
              '</div>' +
              (isRun ? '<button class="stop-btn" data-action="stop-thread">停止</button>' : "") +
            '</div>' +
            '<div id="chat-messages" class="chat-messages">' + renderEvents(events) + '</div>' +
            inlineAp +
            '<div class="chat-composer">' +
              '<textarea id="chat-input" class="chat-input" rows="1" placeholder="继续给 Agent 下达指令…">' + esc(state.composerText) + '</textarea>' +
              '<button id="chat-send" class="send-btn" ' + (state.sending ? "disabled" : "") + '>↑</button>' +
            '</div>' +
          '</div>'
        );
      }

      function renderSheet() {
        if (!state.sheet) return "";
        if (state.sheet === "devices") {
          const allNodes = [state.host, ...state.devices].filter(Boolean);
          const rows = allNodes.map((d) => {
            const isHost = d.platform === "macos";
            const isMe = state.me && d.id === state.me.id;
            return (
              '<div class="device-row ' + (isMe ? "this" : "") + '">' +
                '<div class="device-row-top">' +
                  '<span class="device-row-name">' +
                    '<span class="dot live"></span>' +
                    '<span>' + esc(d.name) + '</span>' +
                  '</span>' +
                  '<span style="font-size:11.5px;color:var(--text-3)">' + (isHost ? "主工作站" : isMe ? "当前手机" : "已配对") + '</span>' +
                '</div>' +
                '<div class="device-caps">' +
                  '<span class="cap-pill on">' + (isHost ? "Mac 桌面 & Agent 主机" : "局域网 Wi-Fi 直连") + '</span>' +
                  (d.agentExecution && d.agentExecution.enabled && !isHost ? '<span class="cap-pill on">支持 Mac 真机操控</span>' : "") +
                '</div>' +
              '</div>'
            );
          }).join("");

          return (
            '<div class="sheet-scrim" data-action="close-sheet">' +
              '<div class="sheet" onclick="event.stopPropagation()">' +
                '<div class="sheet-head">' +
                  '<span class="sheet-title">我的设备（对称互联）</span>' +
                  '<button class="pill-btn" data-action="close-sheet">关闭</button>' +
                '</div>' +
                '<div style="font-size:12px;color:var(--text-3)">Mac 与手机共享同一张显式授权设备列表 · 本机地址 ' + esc(state.lanIp || location.host) + '</div>' +
                rows +
                '<button class="btn-danger" data-action="logout-device" style="margin-top:4px">解除当前手机连接</button>' +
              '</div>' +
            '</div>'
          );
        }

        if (state.sheet === "new-task") {
          const provBtns = (state.providers.length ? state.providers : [
            { id: "claude", label: "Claude Code", installed: true },
            { id: "codex", label: "Codex", installed: true },
            { id: "antigravity", label: "Antigravity", installed: true },
          ]).filter((p) => p.installed !== false).map((p) => (
            '<button class="chip ' + (state.newProvider === p.id ? "active" : "") + '" data-new-provider="' + esc(p.id) + '">' + esc(p.label || harnessLabel(p.id)) + '</button>'
          )).join("");

          return (
            '<div class="sheet-scrim" data-action="close-sheet">' +
              '<div class="sheet" onclick="event.stopPropagation()">' +
                '<div class="sheet-head">' +
                  '<span class="sheet-title">远程新建 Agent 任务</span>' +
                  '<button class="pill-btn" data-action="close-sheet">关闭</button>' +
                '</div>' +
                '<div>' +
                  '<label class="pair-label">选择 Mac 端 Harness 引擎</label>' +
                  '<div class="chip-row">' + provBtns + '</div>' +
                '</div>' +
                '<div>' +
                  '<label class="pair-label">工作目录（Mac 路径）</label>' +
                  '<input id="new-repo" class="field-input" style="font-family:var(--mono);font-size:12.5px" value="' + esc(state.newRepo || state.defaultCwd) + '" />' +
                '</div>' +
                '<div>' +
                  '<label class="pair-label">要交给 Agent 完成的任务</label>' +
                  '<textarea id="new-prompt" class="chat-input" style="width:100%;min-height:84px" placeholder="例如：帮我检查一下最新提交并跑一遍单测…">' + esc(state.newPrompt) + '</textarea>' +
                '</div>' +
                '<button id="create-task-btn" class="btn-primary" ' + (state.newBusy ? "disabled" : "") + '>' + (state.newBusy ? "正在启动 Agent…" : "立即在 Mac 上启动") + '</button>' +
              '</div>' +
            '</div>'
          );
        }
        return "";
      }

      function render() {
        const activeEl = document.activeElement;
        const activeId = activeEl && activeEl.id ? activeEl.id : null;
        const selStart = activeEl && typeof activeEl.selectionStart === "number" ? activeEl.selectionStart : null;
        const selEnd = activeEl && typeof activeEl.selectionEnd === "number" ? activeEl.selectionEnd : null;

        if (!state.authenticated) {
          app.innerHTML = renderPairing();
          bindEvents();
          if (activeId) {
            const restored = document.getElementById(activeId);
            if (restored) {
              restored.focus();
              if (selStart !== null && restored.setSelectionRange) {
                try { restored.setSelectionRange(selStart, selEnd ?? selStart); } catch {}
              }
            }
          }
          return;
        }

        const hostName = (state.host && state.host.name) || "Disbot Mac";
        const inboxBadge = state.approvals.length;

        const bodyHtml =
          state.tab === "agents"
            ? renderAgentsTab()
            : state.tab === "inbox"
              ? renderInboxTab()
              : renderRemoteTab();

        app.innerHTML =
          '<header class="topbar">' +
            '<div class="topbar-left">' +
              '<span class="brand-mark" style="width:30px;height:30px;font-size:14px">D</span>' +
              '<div class="host-meta">' +
                '<div class="host-title-row"><span class="host-name">' + esc(hostName) + '</span></div>' +
                '<div class="host-sub"><span class="dot ' + (state.wsConnected ? "live" : "warn") + '"></span><span>' + (state.wsConnected ? "局域网 Wi-Fi 实时直连" : "正在重连…") + '</span></div>' +
              '</div>' +
            '</div>' +
            '<div class="topbar-actions">' +
              '<button class="pill-btn" data-action="open-devices">设备</button>' +
              '<button class="pill-btn accent" data-action="open-new-task">+ 任务</button>' +
            '</div>' +
          '</header>' +
          '<main class="main-view">' + bodyHtml + '</main>' +
          '<nav class="tabbar">' +
            '<button class="tab-btn ' + (state.tab === "agents" ? "active" : "") + '" data-tab="agents"><span class="tab-icon">✦</span><span>Agent</span></button>' +
            '<button class="tab-btn ' + (state.tab === "inbox" ? "active" : "") + '" data-tab="inbox"><span class="tab-icon">▤</span><span>审批</span>' + (inboxBadge > 0 ? '<span class="tab-badge">' + (inboxBadge > 9 ? "9+" : inboxBadge) + '</span>' : "") + '</button>' +
            '<button class="tab-btn ' + (state.tab === "remote" ? "active" : "") + '" data-tab="remote"><span class="tab-icon">▣</span><span>控电脑</span></button>' +
          '</nav>' +
          renderChatOverlay() +
          renderSheet();

        bindEvents();
        if (activeId) {
          const restored = document.getElementById(activeId);
          if (restored) {
            restored.focus();
            if (selStart !== null && restored.setSelectionRange) {
              try { restored.setSelectionRange(selStart, selEnd ?? selStart); } catch {}
            }
          }
        }
      }

      function bindEvents() {
        const pairCode = document.getElementById("pair-code");
        if (pairCode) {
          pairCode.oninput = (e) => { state.codeInput = e.target.value; };
          pairCode.onkeydown = (e) => { if (e.key === "Enter") document.getElementById("pair-submit")?.click(); };
        }
        const pairName = document.getElementById("pair-name");
        if (pairName) pairName.oninput = (e) => { state.nameInput = e.target.value; };
        const pairSubmit = document.getElementById("pair-submit");
        if (pairSubmit) {
          pairSubmit.onclick = () => {
            const clean = state.codeInput.replace(/\\s+/g, "").trim();
            if (clean.length < 6) {
              state.pairError = "请输入完整的 6 位数字配对码";
              scheduleRender();
              return;
            }
            void claimPair({ code: clean, deviceName: state.nameInput.trim() || undefined });
          };
        }

        document.querySelectorAll("[data-tab]").forEach((el) => {
          el.onclick = () => {
            const next = el.getAttribute("data-tab");
            state.tab = next;
            if (next === "remote") void loadRemoteWindows();
            scheduleRender();
          };
        });

        document.querySelectorAll("[data-filter]").forEach((el) => {
          el.onclick = () => {
            state.agentFilter = el.getAttribute("data-filter");
            scheduleRender();
          };
        });

        document.querySelectorAll("[data-open-thread]").forEach((el) => {
          el.onclick = () => void openThread(el.getAttribute("data-open-thread"));
        });

        document.querySelectorAll("[data-approve-id]").forEach((el) => {
          el.onclick = async () => {
            const id = el.getAttribute("data-approve-id");
            const decision = el.getAttribute("data-decision");
            el.disabled = true;
            try {
              await apiFetch("/api/approvals/" + encodeURIComponent(id), {
                method: "POST",
                body: JSON.stringify({ decision }),
              });
              state.approvals = state.approvals.filter((a) => a.id !== id);
              scheduleRender();
            } catch (err) {
              el.disabled = false;
              alert(err.message);
            }
          };
        });

        document.querySelectorAll("[data-remote-src]").forEach((el) => {
          el.onclick = () => {
            const v = el.getAttribute("data-remote-src");
            state.remoteTarget = v === "display" ? "display" : Number(v);
            state.remoteNonce += 1;
            scheduleRender();
          };
        });

        document.querySelectorAll("[data-click-mode]").forEach((el) => {
          el.onclick = () => {
            state.remoteClickMode = el.getAttribute("data-click-mode");
            scheduleRender();
          };
        });

        document.querySelectorAll("[data-remote-scroll]").forEach((el) => {
          el.onclick = async () => {
            const dy = Number(el.getAttribute("data-remote-scroll"));
            try {
              const res = await apiFetch("/api/remote/display/input", {
                method: "POST",
                body: JSON.stringify({ type: "scroll", x: 0.5, y: 0.5, deltaY: dy }),
              });
              if (!res.ok) flashRemoteToast(res.error || "滚动失败");
            } catch (e) { flashRemoteToast(e.message); }
          };
        });

        document.querySelectorAll("[data-remote-key]").forEach((el) => {
          el.onclick = async () => {
            const name = el.getAttribute("data-remote-key");
            try {
              const res = await apiFetch("/api/remote/display/input", {
                method: "POST",
                body: JSON.stringify({ type: "key", name }),
              });
              flashRemoteToast(res.ok ? ("已发送 " + name) : (res.error || "发送失败"));
            } catch (e) { flashRemoteToast(e.message); }
          };
        });

        const remoteImg = document.getElementById("remote-img");
        const remoteStage = document.getElementById("remote-stage");
        if (remoteImg && remoteStage) {
          remoteImg.onclick = async (e) => {
            if (state.remoteTarget !== "display") {
              flashRemoteToast("切回「整块 Mac 桌面」可直接触控点击");
              return;
            }
            const rect = remoteImg.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;
            const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));

            const stRect = remoteStage.getBoundingClientRect();
            const dot = document.createElement("span");
            dot.className = "remote-ripple";
            dot.style.left = (e.clientX - stRect.left) + "px";
            dot.style.top = (e.clientY - stRect.top) + "px";
            remoteStage.appendChild(dot);
            setTimeout(() => dot.remove(), 400);

            try {
              const res = await apiFetch("/api/remote/display/input", {
                method: "POST",
                body: JSON.stringify({
                  type: state.remoteClickMode,
                  x: Number(nx.toFixed(4)),
                  y: Number(ny.toFixed(4)),
                }),
              });
              if (!res.ok) flashRemoteToast(res.error || "点击失败");
            } catch (err) {
              flashRemoteToast(err.message);
            }
          };
        }

        const remoteTextIn = document.getElementById("remote-text-in");
        if (remoteTextIn) {
          remoteTextIn.oninput = (e) => { state.remoteText = e.target.value; };
          remoteTextIn.onkeydown = (e) => {
            if (e.key === "Enter") document.querySelector('[data-action="remote-send-text"]')?.click();
          };
        }

        const chatIn = document.getElementById("chat-input");
        if (chatIn) {
          chatIn.oninput = (e) => { state.composerText = e.target.value; };
        }
        const chatSend = document.getElementById("chat-send");
        if (chatSend) {
          chatSend.onclick = async () => {
            const text = state.composerText.trim();
            if (!text || !state.activeThreadId || state.sending) return;
            state.sending = true;
            scheduleRender();
            try {
              await apiFetch("/api/threads/" + encodeURIComponent(state.activeThreadId) + "/messages", {
                method: "POST",
                body: JSON.stringify({ prompt: text }),
              });
              state.composerText = "";
            } catch (err) {
              alert(err.message);
            } finally {
              state.sending = false;
              scheduleRender();
            }
          };
        }

        document.querySelectorAll("[data-new-provider]").forEach((el) => {
          el.onclick = () => {
            state.newProvider = el.getAttribute("data-new-provider");
            scheduleRender();
          };
        });
        const newRepo = document.getElementById("new-repo");
        if (newRepo) newRepo.oninput = (e) => { state.newRepo = e.target.value; };
        const newPrompt = document.getElementById("new-prompt");
        if (newPrompt) newPrompt.oninput = (e) => { state.newPrompt = e.target.value; };
        const createBtn = document.getElementById("create-task-btn");
        if (createBtn) {
          createBtn.onclick = async () => {
            if (state.newBusy) return;
            state.newBusy = true;
            scheduleRender();
            try {
              const res = await apiFetch("/api/threads", {
                method: "POST",
                body: JSON.stringify({
                  kind: "project",
                  provider: state.newProvider,
                  repoRoot: (state.newRepo || state.defaultCwd).trim(),
                  createWorktree: true,
                  initialPrompt: state.newPrompt.trim() || undefined,
                }),
              });
              state.newPrompt = "";
              state.sheet = null;
              if (res.thread) {
                state.threads = [res.thread, ...state.threads.filter((t) => t.id !== res.thread.id)];
                await openThread(res.thread.id);
              }
            } catch (err) {
              alert(err.message);
            } finally {
              state.newBusy = false;
              scheduleRender();
            }
          };
        }

        document.querySelectorAll("[data-action]").forEach((el) => {
          const act = el.getAttribute("data-action");
          el.onclick = async () => {
            if (act === "open-devices") {
              state.sheet = "devices";
              scheduleRender();
              try {
                const snap = await apiFetch("/api/devices");
                state.host = snap.host;
                state.devices = snap.devices || [];
                state.lanIp = snap.lanIp;
                scheduleRender();
              } catch {}
            } else if (act === "open-new-task") {
              state.sheet = "new-task";
              scheduleRender();
            } else if (act === "close-sheet") {
              state.sheet = null;
              scheduleRender();
            } else if (act === "close-chat") {
              state.activeThreadId = null;
              scheduleRender();
            } else if (act === "stop-thread" && state.activeThreadId) {
              await apiFetch("/api/threads/" + encodeURIComponent(state.activeThreadId) + "/interrupt", {
                method: "POST",
              }).catch(() => {});
            } else if (act === "remote-refresh") {
              state.remoteNonce += 1;
              void loadRemoteWindows();
              scheduleRender();
            } else if (act === "remote-send-text") {
              const txt = state.remoteText;
              if (!txt) return;
              try {
                const res = await apiFetch("/api/remote/display/input", {
                  method: "POST",
                  body: JSON.stringify({ type: "text", text: txt, submit: true }),
                });
                if (res.ok) {
                  state.remoteText = "";
                  flashRemoteToast("已发送到 Mac");
                } else {
                  flashRemoteToast(res.error || "发送失败");
                }
              } catch (err) { flashRemoteToast(err.message); }
            } else if (act === "logout-device") {
              if (state.me && state.me.id) {
                await apiFetch("/api/devices/" + encodeURIComponent(state.me.id), { method: "DELETE" }).catch(() => {});
              }
              localStorage.removeItem(TOKEN_KEY);
              state.deviceToken = "";
              state.authenticated = false;
              state.sheet = null;
              disconnectWs();
              scheduleRender();
            }
          };
        });
      }

      void init();
    })();
  </script>
</body>
</html>`;

export function serveMobileApp(res: ServerResponse): void {
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(MOBILE_HTML);
}
