# Disbot

**Local-first, zero-telemetry Multi-Agent Workbench & Zero-Developer-Mode Mac ↔ iPhone Cross-Screen Control.**

**本地优先、零遥测的多 Agent 协同工作台，内置免开发者模式的 Mac ↔ iPhone 无线跨屏操控。**

---

## Highlights / 核心特性

### 1. Multi-Agent Coding & Computer-Use Harness
- **Unified Engine Adapters**: Orchestrate **Claude Code** (`stream-json`), **Codex CLI** (`codex app-server` JSON-RPC 2.0), **Google Antigravity** (`agy acp`), and generic ACP engines inside one local workbench.
- **Structured Turn UX**: Unified top-level `<TurnTaskChecklist />` (consolidating `TodoWrite`, `update_plan`, and `update_steps`), collapsible worklog drawers, diff reviews, and an Attention Inbox for human approvals & handoffs.
- **Shared Surface MCP Bridge (`/mcp/:threadId`)**: Every attached surface — logged-in browser (`ego-browser`), local & SSH terminals, macOS desktop apps (`cua-driver`), and real iPhones — is exposed to all agents through one local MCP bridge.

### 2. Zero-Developer-Mode Mac ↔ iPhone Cross-Screen Control (`Consumer Mode`)
- **100% App Store Compliant iOS Companion (`apps/ios`)**: Zero `XCTest` / `WDA` / private `App-Prefs` URLs. Uses native **ReplayKit** (`DisbotBroadcast.appex`) for low-latency LAN Wi-Fi screen streaming (`_disbot._tcp` Bonjour + TCP `:19202`) and native **CoreBluetooth BLE HOGP** for input.
- **Explicit 3-Mode Session Boundary (`standby` / `agent` / `mac_human`)**:
  - **Standby (Default)**: Mac releases BLE HID immediately so your iPhone's native soft keyboard and 120Hz touch work completely undisturbed.
  - **On-Demand AI & Mac Takeover**: When an AI agent runs a phone tool or you click **Use Mac Keyboard & Mouse** (`用电脑键鼠接管`), Disbot acquires BLE HID automatically in ~1s with zero taps on the phone, then releases back to standby immediately after the turn (or after 15s idle / 5s window blur).
- **Adaptive Dual-Service BLE HID**: 1:1 window-mapped absolute pointer (`AbsolutePointer`), Universal-Control-style relative pointer lock with smooth velocity curves, FIFO Mac IME keyboard forwarding, and paced Chinese Pinyin / English typing over BLE.
- **iPhone-Side Live Visibility**:
  - Global in-app status capsule across all tabs (`✦ Agent 占用中` / `⌨️ 电脑键鼠接管中` / `📱 手机自由使用`).
  - **Dynamic Island & Lock Screen Live Activity** (`DisbotLiveActivity.appex`) with a 1-tap `disbot://release-control` reclaim button.
  - Deduplicated system heads-up banners delivered even while `Disbot.app` is backgrounded during screen sharing.
- **Sticky Floating Phone PiP**: Watch or directly tap/swipe the iPhone in a draggable picture-in-picture overlay right inside Agent Chat.

---

## Architecture / 系统架构

```mermaid
flowchart LR
  subgraph Desktop["macOS Desktop / Web UI (@pilot/web + @pilot/desktop)"]
    UI["Workbench UI\nThreads · Inbox · Surfaces · PhoneStage · Sticky PiP"]
  end

  subgraph Daemon["Local Daemon (@pilot/daemon · SQLite WAL)"]
    API["HTTP + WebSocket API\n& /mcp/:threadId"]
    Engines["Agent Engines\nClaude Code · Codex · Antigravity · ACP"]
    Surfaces["SurfaceAdapters\nBrowser · Terminal · macOS CUA · iPhone"]
    Bridge["disbot-consumer-bridge\nSwift BLE HOGP + LAN :19201/:19202"]
  end

  subgraph Phone["iPhone Companion (Disbot.app · Zero Dev Mode)"]
    App["Disbot.app\nBonjour _disbot._tcp · Live Status"]
    Broadcast["DisbotBroadcast.appex\nReplayKit Screen Stream"]
    Island["DisbotLiveActivity.appex\nDynamic Island · Lock Screen"]
  end

  UI <--> API
  API <--> Engines
  API <--> Surfaces
  Surfaces <--> Bridge
  Bridge <-- "Wi-Fi LAN (:19202)\nFrames & Live State" --> Broadcast
  Bridge <-- "Wi-Fi LAN (:19202)\nControl & Pairing" --> App
  Bridge <-- "On-Demand BLE HOGP\nAbsolute/Relative Mouse + Keyboard" --> Phone
  App --> Island
  Broadcast --> Island
```

---

## Repository Structure / 目录结构

```text
.
├── apps/
│   ├── daemon/                  # Local Node.js daemon, SQLite store, engine adapters, MCP bridge
│   │   └── native/
│   │       └── phone-consumer-hid/  # Swift macOS BLE HOGP peripheral + LAN broadcast receiver
│   ├── web/                     # React + Vite workbench UI (PhoneStage, Sticky PiP, SurfaceViewport)
│   ├── desktop/                 # Electron macOS desktop shell & packaging config
│   └── ios/                     # Native SwiftUI iOS companion + ReplayKit + Dynamic Island Live Activity
└── packages/
    └── contracts/               # Shared TypeScript protocol & surface types
```

---

## Quick Start / 快速开始

### Prerequisites / 环境要求
- **macOS** (Apple Silicon recommended for Desktop & BLE HOGP Consumer Bridge)
- **Node.js** `>= 22.13.0` and **pnpm**
- **Xcode** (only required if compiling `disbot-consumer-bridge` or installing the iOS companion app)

### 1. Local Development / 本地开发

```bash
pnpm install

# Build the native macOS BLE HOGP + Wi-Fi bridge (macOS only)
bash apps/daemon/native/phone-consumer-hid/build.sh

# Run daemon + Vite web UI in parallel
pnpm dev
```

- Daemon API: `http://127.0.0.1:4310` (SQLite WAL stored at `~/.pilot/pilot.db`)
- Web UI: `http://127.0.0.1:5173`
- Desktop app (unpackaged): `pnpm desktop`

### 2. Build & Package macOS Desktop App / 打包 macOS 桌面端

```bash
# Build all workspace packages
pnpm build

# Package standalone macOS .dmg & .zip (apps/desktop/release/)
pnpm --filter @pilot/desktop package
```

> Or download prebuilt **`Disbot-0.1.0-arm64.dmg`** / **`Disbot-0.1.0-arm64.zip`** directly from [GitHub Releases](../../releases).

### 3. Build iOS Companion App / 编译 iOS 客户端

Personal Apple Developer Team IDs are intentionally excluded from git. Create a local, gitignored signing override before building in Xcode:

```bash
cat > apps/ios/Config/LocalSigning.xcconfig << 'EOF'
DEVELOPMENT_TEAM = YOUR_APPLE_TEAM_ID
EOF
```

Then open `apps/ios/Disbot.xcodeproj` in Xcode (or run `apps/ios/scripts/build_ios.sh`) to build and install `Disbot.app` (including `DisbotBroadcast.appex` and `DisbotLiveActivity.appex`) onto your iPhone.

---

## Acknowledgements / 致谢

Disbot builds on and takes inspiration from the following open-source MIT projects:

- **[pingdotgg/t3code](https://github.com/pingdotgg/t3code)** — inspiration for local multi-agent coding workbench UX & interaction patterns.
- **[YueChen-C/iPhone-use](https://github.com/YueChen-C/iPhone-use)** — macOS CoreBluetooth BLE HOGP dual-service HID peripheral architecture (`AbsolutePointer`, `HIDPeripheral`, `DeviceInput`, `HanTyper`).
- **[onehumanbeing/esp32-iphone-agent](https://github.com/onehumanbeing/esp32-iphone-agent)** — iOS AssistiveTouch & BLE HID onboarding insights.
- **[Snouzy/glisse](https://github.com/Snouzy/glisse)** — smooth relative pointer velocity response curve for pointer-lock control.

---

## License

Released under the [MIT License](./LICENSE).
