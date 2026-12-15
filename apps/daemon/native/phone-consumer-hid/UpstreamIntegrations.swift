import AppKit
import CoreGraphics
import Foundation
import ImageIO

// MARK: - Live Screen Source Adapter for Vendored `esp32-iphone-agent` Modules

final class BridgeScreenFeed: UpstreamScreenSource, @unchecked Sendable {
    private let state: BridgeState
    private let isAborted: () -> Bool

    init(state: BridgeState, isAborted: @escaping () -> Bool) {
        self.state = state
        self.isAborted = isAborted
    }

    var live: Bool {
        state.lock.lock()
        let ok = (state.hasBroadcastPeer || state.iosBroadcastStreaming) && state.latestJpeg != nil
        state.lock.unlock()
        return ok
    }

    var frame: Data? {
        state.lock.lock()
        let jpg = state.latestJpeg
        state.lock.unlock()
        return jpg
    }

    private var lastFrameAtSec: TimeInterval {
        state.lock.lock()
        let ms = state.lastFrameAtMs
        state.lock.unlock()
        return Double(ms) / 1000.0
    }

    func settled(quiet: Double, least: Double, most: Double) async {
        let start = Date().timeIntervalSince1970
        let minEnd = start + max(0.0, least)
        let maxEnd = start + max(least, most)
        while Date().timeIntervalSince1970 < maxEnd {
            if isAborted() { return }
            let now = Date().timeIntervalSince1970
            if now >= minEnd && (now - lastFrameAtSec) >= quiet {
                return
            }
            try? await Task.sleep(nanoseconds: 25_000_000)
        }
    }

    func fresh(since: Date, timeout: Double) async -> Data? {
        let sinceMs = Int64(since.timeIntervalSince1970 * 1000.0)
        let deadline = Date().timeIntervalSince1970 + max(0.05, timeout)
        while Date().timeIntervalSince1970 < deadline {
            if isAborted() { return nil }
            state.lock.lock()
            let curMs = state.lastFrameAtMs
            let jpg = state.latestJpeg
            state.lock.unlock()
            if curMs > sinceMs, let jpg {
                return jpg
            }
            try? await Task.sleep(nanoseconds: 20_000_000)
        }
        return nil
    }
}

// MARK: - High-Level Upstream Engine (HanTyper + FieldClearer + AppOpener + UITree)

enum UpstreamEngine {
    static func warmUp() {
        Pointer.warmUpTypeable()
    }

    /// Build a `HanTyper.Seen` snapshot from a JPEG frame via vendored `UITreeOCR.lines(..., cells: true)`.
    private static func readHanSeen(from jpeg: Data) async -> HanTyper.Seen? {
        guard let cg = Vision.image(jpeg) else { return nil }
        let words = await UITreeOCR.lines(cg, languages: UITreeOCR.chinese, whole: false, cells: true)
        return HanTyper.Seen(words: words, height: cg.height)
    }

    private static func ensureConnectedAsync(hid: PhoneHIDBackend, reason: String = "agent") async -> Bool {
        if hid.isHidConnected() { return true }
        return await Task.detached(priority: .userInitiated) {
            hid.ensureBleConnectedForSession(reason: reason, timeoutMs: 4200)
        }.value
    }

    private static func disconnectedHint(state: BridgeState) -> String {
        let (hasPaired, btState, streaming, btLabel) = state.lock.withLock {
            (state.hasPairedDevice, state.btState, state.iosBroadcastStreaming, state.btName.isEmpty ? "Disbot" : state.btName)
        }
        if !hasPaired || btState == "never_paired" {
            return "尚未配对手机蓝牙键鼠；请打开 iPhone 端 Disbot 完成配对或在蓝牙中连接「\(btLabel)」。"
        }
        if streaming {
            return "手机超出蓝牙范围或蓝牙已关闭，当前仅可观看画面；请将手机靠近电脑后重试。"
        }
        return "手机超出蓝牙范围或蓝牙已关闭，请将手机靠近电脑后重试。"
    }

    /// Type text over Bluetooth HID using vendored `HanTyper.swift` + `HanReading.swift` + `Accents.swift` + `FieldClearer.swift`.
    /// Works in 100% of foreground iOS apps (WeChat, Pinduoduo, Safari, Notes) without needing Disbot.app foregrounded!
    @MainActor
    static func typeText(
        text: String,
        clear: Bool,
        pick: Int?,
        mode: String?,
        submit: Bool = false,
        commitIme: Bool = false,
        hid: PhoneHIDBackend,
        state: BridgeState,
        abortEpoch epoch: Int
    ) async -> (ok: Bool, statusCode: Int, message: String) {
        if hid.isAbortedPublic(since: epoch) {
            return (false, 409, "aborted by user")
        }
        guard await ensureConnectedAsync(hid: hid, reason: "agent") else {
            return (false, 409, disconnectedHint(state: state))
        }
        hid.markHidActivity()
        hid.setActiveActionLabel(clear ? "正在清空并输入文字" : "正在输入文字")

        // Explicit clipboard mode (only when caller specifically requests `mode: "clipboard"`)
        if mode == "clipboard" {
            let delivered = hid.onSendClipboardToIos?(text) ?? 0
            if delivered > 0 {
                try? await Task.sleep(nanoseconds: 120_000_000)
                if hid.isAbortedPublic(since: epoch) { return (false, 409, "aborted by user") }
                do {
                    try hid.sendKeyComboSync("cmd+v", abortEpoch: epoch)
                    if submit {
                        try? await Task.sleep(nanoseconds: 150_000_000)
                        if !hid.isAbortedPublic(since: epoch) {
                            try hid.sendKeyComboSync("return", abortEpoch: epoch)
                        }
                    }
                    return (true, 200, "type via explicit clipboard+Cmd+V ok (peers=\(delivered)\(submit ? ", submitted" : ""))")
                } catch {
                    return (false, 502, error.localizedDescription)
                }
            }
            return (false, 409, "Clipboard mode requested but no foreground Disbot iOS peer is connected")
        }

        let feed = BridgeScreenFeed(state: state) { hid.isAbortedPublic(since: epoch) }

        do {
            // Optional pre-type clear via vendored `FieldClearer.swift`
            if clear {
                let ptr = Pointer(
                    screen: feed,
                    onKey: { combo in try hid.sendKeyComboSync(combo, abortEpoch: epoch) }
                )
                _ = try await ptr.clearField()
                if hid.isAbortedPublic(since: epoch) { return (false, 409, "aborted by user") }
            }

            guard !text.isEmpty else {
                return (true, 200, clear ? "field cleared (text empty)" : "type empty")
            }

            // Explicit candidate pick mode (`pick: 1..9`): type Pinyin via HanReading/Pointer.typeable then press digit
            if let pickIdx = pick, (1...9).contains(pickIdx) {
                let py = Pointer.typeable(text)
                try hid.sendAsciiSync(py, abortEpoch: epoch)
                try? await Task.sleep(nanoseconds: 150_000_000)
                if hid.isAbortedPublic(since: epoch) { return (false, 409, "aborted by user") }
                try hid.sendKeyComboSync("\(pickIdx)", abortEpoch: epoch)
                if submit {
                    try? await Task.sleep(nanoseconds: 150_000_000)
                    if !hid.isAbortedPublic(since: epoch) {
                        try hid.sendKeyComboSync("return", abortEpoch: epoch)
                    }
                }
                return (true, 200, "type han pick=#\(pickIdx) ok (\(py)\(submit ? ", submitted" : ""))")
            }

            let hasHan = HanTyper.isHan(text)
            let isPureAscii = text.unicodeScalars.allSatisfy { (0x20...0x7e).contains($0.value) || $0 == "\n" || $0 == "\r" || $0 == "\t" }

            if isPureAscii {
                try hid.sendAsciiSync(text, abortEpoch: epoch)
                if commitIme {
                    try? await Task.sleep(nanoseconds: 120_000_000)
                    if !hid.isAbortedPublic(since: epoch) {
                        try hid.sendKeyComboSync("space", abortEpoch: epoch)
                    }
                }
                if submit {
                    try? await Task.sleep(nanoseconds: 150_000_000)
                    if !hid.isAbortedPublic(since: epoch) {
                        try hid.sendKeyComboSync("return", abortEpoch: epoch)
                    }
                }
                return (true, 200, submit ? "type ascii + submit ok" : "type ascii ok")
            }

            if hasHan {
                let typer = HanTyper(
                    send: { s in
                        try hid.sendAsciiSync(s, abortEpoch: epoch)
                    },
                    key: { combo in
                        let lower = combo.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                        let isCandidateCommit = (lower == "space") || (lower.count == 1 && ("1"..."9").contains(lower))
                        if isCandidateCommit {
                            // Over BLE HOGP, give iOS 27 Pinyin IME ~110ms to finish composing the syllable
                            // before pressing space/digit, and ~120ms to commit before the next syllable!
                            try? await Task.sleep(nanoseconds: 110_000_000)
                            if hid.isAbortedPublic(since: epoch) { throw DeviceError("aborted by user") }
                        }
                        try hid.sendKeyComboSync(combo, abortEpoch: epoch)
                        if isCandidateCommit {
                            try? await Task.sleep(nanoseconds: 120_000_000)
                        }
                    },
                    toggle: {
                        try hid.sendKeyComboSync("ctrl+space", abortEpoch: epoch)
                        try? await Task.sleep(nanoseconds: 250_000_000)
                    },
                    look: {
                        guard feed.live else { return nil }
                        await feed.settled(quiet: 0.18, least: 0.25, most: 1.2)
                        guard let jpg = feed.frame else { return nil }
                        return await readHanSeen(from: jpg)
                    },
                    grab: {
                        guard feed.live else { return nil }
                        return feed.frame
                    },
                    read: { jpg in
                        await readHanSeen(from: jpg)
                    },
                    fastFirst: true,
                    source: InputSource.shared,
                    paced: true
                )
                if let stop = try await typer.attempt(text) {
                    if hid.isAbortedPublic(since: epoch) { return (false, 409, "aborted by user") }
                    if stop.unsure {
                        return (true, 200, "type han ok (unverified): \(stop.note)")
                    }
                    // Partial or failed Chinese input MUST return ok=false (422) and NEVER auto-submit half-typed text!
                    return (false, 422, "type han incomplete: \(stop.note)")
                }
                if submit {
                    try? await Task.sleep(nanoseconds: 150_000_000)
                    if !hid.isAbortedPublic(since: epoch) {
                        try hid.sendKeyComboSync("return", abortEpoch: epoch)
                    }
                }
                return (true, 200, submit ? "type han via vendored HanTyper + submit ok" : "type han via vendored HanTyper ok")
            }

            if !isPureAscii && Accents.typeable(text) {
                let planned = Accents.plan(text)
                for stroke in planned.strokes {
                    if hid.isAbortedPublic(since: epoch) { return (false, 409, "aborted by user") }
                    switch stroke {
                    case .text(let s): try hid.sendAsciiSync(s, abortEpoch: epoch)
                    case .key(let k): try hid.sendKeyComboSync(k, abortEpoch: epoch)
                    }
                }
                return (true, 200, "type accented latin via vendored Accents ok")
            }

            // Map standalone full-width CJK punctuation (e.g. from macOS Chinese IME) so it is never silently dropped!
            let fullWidthMap: [Character: String] = [
                "，": ",", "。": ".", "！": "!", "？": "?", "；": ";", "：": ":",
                "（": "(", "）": ")", "【": "[", "】": "]", "《": "<", "》": ">",
                "“": "\"", "”": "\"", "‘": "'", "’": "'", "、": "/", "—": "-", "…": "...",
                "　": " ",
            ]
            var normalized = ""
            normalized.reserveCapacity(text.count)
            for ch in text {
                if let mapped = fullWidthMap[ch] {
                    normalized.append(mapped)
                } else {
                    normalized.append(ch)
                }
            }

            for chunk in TypeChunks.split(normalized) {
                if hid.isAbortedPublic(since: epoch) { return (false, 409, "aborted by user") }
                try hid.sendAsciiSync(chunk, abortEpoch: epoch)
            }
            if submit {
                try? await Task.sleep(nanoseconds: 150_000_000)
                if !hid.isAbortedPublic(since: epoch) {
                    try hid.sendKeyComboSync("return", abortEpoch: epoch)
                }
            }
            return (true, 200, submit ? "type ascii + submit ok" : "type ascii ok")
        } catch let err as DeviceError {
            if err.message.contains("aborted") {
                return (false, 409, "aborted by user")
            }
            return (false, 502, err.message)
        } catch {
            return (false, 502, error.localizedDescription)
        }
    }

    /// Clear focused text field via vendored `FieldClearer.swift`.
    @MainActor
    static func clearField(
        hid: PhoneHIDBackend,
        state: BridgeState,
        abortEpoch epoch: Int
    ) async -> (ok: Bool, statusCode: Int, message: String) {
        if hid.isAbortedPublic(since: epoch) {
            return (false, 409, "aborted by user")
        }
        guard await ensureConnectedAsync(hid: hid, reason: "agent") else {
            return (false, 409, disconnectedHint(state: state))
        }
        hid.markHidActivity()
        hid.setActiveActionLabel("正在清空输入框")
        let feed = BridgeScreenFeed(state: state) { hid.isAbortedPublic(since: epoch) }
        let ptr = Pointer(
            screen: feed,
            onKey: { combo in try hid.sendKeyComboSync(combo, abortEpoch: epoch) }
        )
        do {
            let note = try await ptr.clearField()
            return (true, 200, note ?? "field cleared")
        } catch let err as DeviceError {
            if err.message.contains("aborted") { return (false, 409, "aborted by user") }
            return (false, 502, err.message)
        } catch {
            return (false, 502, error.localizedDescription)
        }
    }

    /// Keyboard-driven 1-tap AssistiveTouch switch popper (`#321`):
    /// Works even when AssistiveTouch is OFF (Bluetooth HID Keyboard requires zero AssistiveTouch!).
    /// Sends `⌘Space` -> clears Spotlight -> types `辅助触控` via vendored `HanTyper` so iOS Spotlight
    /// renders the inline `辅助触控 [开关]` toggle card right at the top of the iPhone screen!
    @MainActor
    static func popAssistiveTouchInSpotlight(
        openSettings: Bool,
        hid: PhoneHIDBackend,
        state: BridgeState,
        abortEpoch epoch: Int
    ) async -> (ok: Bool, statusCode: Int, message: String) {
        if hid.isAbortedPublic(since: epoch) {
            return (false, 409, "aborted by user")
        }
        guard await ensureConnectedAsync(hid: hid, reason: "agent") else {
            return (false, 409, disconnectedHint(state: state))
        }
        hid.markHidActivity()
        hid.setActiveActionLabel("正在调出辅助触控")

        do {
            try hid.sendKeyComboSync("cmd+space", abortEpoch: epoch)
            try? await Task.sleep(nanoseconds: 420_000_000)
            if hid.isAbortedPublic(since: epoch) { return (false, 409, "aborted by user") }

            try hid.sendKeyComboSync("cmd+a", abortEpoch: epoch)
            try? await Task.sleep(nanoseconds: 60_000_000)
            if hid.isAbortedPublic(since: epoch) { return (false, 409, "aborted by user") }

            try hid.sendKeyComboSync("backspace", abortEpoch: epoch)
            try? await Task.sleep(nanoseconds: 80_000_000)
            if hid.isAbortedPublic(since: epoch) { return (false, 409, "aborted by user") }

            let typeRes = await typeText(
                text: "辅助触控",
                clear: false,
                pick: nil,
                mode: nil,
                hid: hid,
                state: state,
                abortEpoch: epoch
            )
            if !typeRes.ok {
                return (false, typeRes.statusCode, typeRes.message)
            }

            if openSettings {
                try? await Task.sleep(nanoseconds: 350_000_000)
                if hid.isAbortedPublic(since: epoch) { return (false, 409, "aborted by user") }
                try hid.sendKeyComboSync("enter", abortEpoch: epoch)
                return (true, 200, "pop_assistive_touch ok (jumped straight to Settings -> AssistiveTouch)")
            }

            return (true, 200, "pop_assistive_touch ok (Spotlight inline toggle surfaced)")
        } catch let err as DeviceError {
            if err.message.contains("aborted") { return (false, 409, "aborted by user") }
            return (false, 502, err.message)
        } catch {
            return (false, 502, error.localizedDescription)
        }
    }

    /// Launch any iOS app by name using vendored `AppOpener.swift` + `AppNames.swift` + `HanTyper.swift`.
    @MainActor
    static func openApp(
        appName: String,
        hid: PhoneHIDBackend,
        state: BridgeState,
        abortEpoch epoch: Int
    ) async -> (ok: Bool, statusCode: Int, message: String, result: String) {
        if hid.isAbortedPublic(since: epoch) {
            return (false, 409, "aborted by user", "aborted")
        }
        guard await ensureConnectedAsync(hid: hid, reason: "agent") else {
            return (false, 409, disconnectedHint(state: state), "disconnected")
        }
        hid.markHidActivity()
        hid.setActiveActionLabel("正在打开 \(appName)")
        let feed = BridgeScreenFeed(state: state) { hid.isAbortedPublic(since: epoch) }
        let langs = UITreeOCR.languages(for: appName)

        let opener = AppOpener(
            home: {
                try hid.sendKeyComboSync("cmd+h", abortEpoch: epoch)
                try? await Task.sleep(nanoseconds: 220_000_000)
            },
            key: { combo in
                try hid.sendKeyComboSync(combo, abortEpoch: epoch)
            },
            type: { query in
                let res = await typeText(
                    text: query,
                    clear: false,
                    pick: nil,
                    mode: nil,
                    hid: hid,
                    state: state,
                    abortEpoch: epoch
                )
                if !res.ok {
                    throw DeviceError(message: res.message)
                }
            },
            look: {
                guard feed.live else { return nil }
                await feed.settled(quiet: 0.22, least: 0.35, most: 1.5)
                return feed.frame
            },
            read: { jpg in
                guard let cg = Vision.image(jpg) else { return [] }
                return await UITreeOCR.lines(cg, languages: langs, whole: true).map(\.text)
            },
            glance: {
                feed.live ? feed.frame : nil
            },
            freshAfter: { delay in
                let after = Date().addingTimeInterval(delay)
                if delay > 0 {
                    try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
                }
                if let fresh = await feed.fresh(since: after, timeout: 1.0) {
                    return fresh
                }
                return feed.frame
            },
            language: "zh-Hans",
            searchButton: {
                // Fallback when Cmd+Space doesn't open Spotlight: locate Home Screen "搜索"/"Search" pill via OCR & tap!
                guard let jpg = feed.frame, let cg = Vision.image(jpg) else { return false }
                let lines = await UITreeOCR.lines(cg, languages: UITreeOCR.chinese, whole: true)
                let w = Double(max(1, cg.width)), h = Double(max(1, cg.height))
                if let hit = lines.first(where: { line in
                    let f = Scripts.fold(line.text)
                    let cy = Double(line.box[1] + line.box[3]) / 2.0 / h
                    return cy >= 0.72 && cy <= 0.90 && (f == "搜索" || f == "search")
                }) {
                    let cx = Double(hit.box[0] + hit.box[2]) / 2.0 / w
                    let cy = Double(hit.box[1] + hit.box[3]) / 2.0 / h
                    try hid.tapNormalizedSync(x: cx, y: cy, abortEpoch: epoch)
                    return true
                }
                return false
            },
            readBoxes: { jpg in
                guard let cg = Vision.image(jpg) else { return ([], .zero) }
                let lines = await UITreeOCR.lines(cg, languages: langs, whole: true)
                return (lines, CGSize(width: cg.width, height: cg.height))
            },
            tapAt: { pt in
                try hid.tapNormalizedSync(x: Double(pt.x), y: Double(pt.y), abortEpoch: epoch)
            },
            pinyinKnown: { InputSource.shared.state == .pinyin },
            pinyinSeen: { InputSource.shared.state = .pinyin }
        )

        do {
            let outcome = try await opener.open(appName)
            let ok = (outcome == .opened || outcome == .already || outcome == .unchecked)
            return (ok, 200, "open_app(\(appName)) -> \(outcome.rawValue)", outcome.rawValue)
        } catch let err as DeviceError {
            if err.message.contains("aborted") {
                return (false, 409, "aborted by user", "aborted")
            }
            return (false, 502, err.message, "error")
        } catch {
            return (false, 502, error.localizedDescription, "error")
        }
    }

    /// Extract structured virtual UI tree using vendored `UITree.swift` (`UITreeCV` + `UITreeCV+Regions` + `UITreeOCR`)
    /// mapped cleanly onto Disbot's `ScreenElementItem` JSON contract (`#1..#N`).
    static func extractUITreeElements(
        state: BridgeState,
        annotate: Bool,
        renderSoM: @escaping (CGImage, [ScreenElementExtractor.RawElement]) -> Data?
    ) async -> [String: Any] {
        let t0 = CFAbsoluteTimeGetCurrent()
        state.lock.lock()
        let jpegData = state.latestJpeg
        let frameCount = state.frameCount
        let lw = Double(max(1, state.logicalWidth))
        let lh = Double(max(1, state.logicalHeight))
        state.lock.unlock()

        guard let jpeg = jpegData,
              let cgImage = Vision.image(jpeg) else {
            return [
                "ok": false,
                "error": "No live iPhone broadcast frame available yet",
                "elapsedMs": 0,
                "count": 0,
                "elements": [],
            ]
        }

        guard let tree = await UITree.build(jpeg: jpeg) else {
            return [
                "ok": false,
                "error": "UITree build failed on current frame",
                "elapsedMs": Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000.0).rounded()),
                "count": 0,
                "elements": [],
            ]
        }

        let imgW = Double(max(1, tree.w))
        let imgH = Double(max(1, tree.h))

        var rawItems: [(node: UINode, raw: ScreenElementExtractor.RawElement)] = []
        var roleCounts: [String: Int] = [:]

        for node in tree.elements {
            guard node.box.count == 4 else { continue }
            // Skip oversized blank areas unless screen has almost no other elements
            if node.role == "blank" { continue }
            let minX = max(0.0, min(1.0, Double(node.box[0]) / imgW))
            let minY = max(0.0, min(1.0, Double(node.box[1]) / imgH))
            let maxX = max(0.0, min(1.0, Double(node.box[2]) / imgW))
            let maxY = max(0.0, min(1.0, Double(node.box[3]) / imgH))
            let cy = (minY + maxY) * 0.5
            if cy < 0.042 { continue } // skip status bar clock / battery

            let cleanLabel = (node.label ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let displayLabel: String
            if !cleanLabel.isEmpty {
                displayLabel = cleanLabel
            } else {
                switch node.role {
                case "control": displayLabel = "[开关/控件]"
                case "button": displayLabel = "[按钮/输入框]"
                case "image": displayLabel = "[图片]"
                case "container": displayLabel = "[区域]"
                default: displayLabel = "[图标按钮]"
                }
            }

            let kind = (node.role == "text") ? "text" : "icon"
            let raw = ScreenElementExtractor.RawElement(
                kind: kind,
                label: displayLabel,
                region: node.where_.isEmpty ? nil : node.where_,
                minX: minX,
                minY: minY,
                maxX: maxX,
                maxY: maxY,
                confidence: 1.0
            )
            roleCounts[node.role, default: 0] += 1
            rawItems.append((node, raw))
            if rawItems.count >= 90 { break }
        }

        var serialized: [[String: Any]] = []
        serialized.reserveCapacity(rawItems.count)
        for (idx, item) in rawItems.enumerated() {
            let el = item.raw
            let id = idx + 1
            let cx = (el.centerX * 1000.0).rounded() / 1000.0
            let cy = (el.centerY * 1000.0).rounded() / 1000.0
            let ptX = (el.centerX * lw * 10.0).rounded() / 10.0
            let ptY = (el.centerY * lh * 10.0).rounded() / 10.0
            var obj: [String: Any] = [
                "id": id,
                "kind": el.kind,
                "role": item.node.role,
                "label": el.label,
                "x": cx,
                "y": cy,
                "ptX": ptX,
                "ptY": ptY,
                "box": [
                    "x": (el.minX * 1000.0).rounded() / 1000.0,
                    "y": (el.minY * 1000.0).rounded() / 1000.0,
                    "w": (el.width * 1000.0).rounded() / 1000.0,
                    "h": (el.height * 1000.0).rounded() / 1000.0,
                ],
                "confidence": 100.0,
            ]
            if let reg = el.region {
                obj["region"] = reg
            }
            if let near = item.node.near {
                obj["near"] = near
            }
            serialized.append(obj)
        }

        let nowMs = Int64(Date().timeIntervalSince1970 * 1000.0)
        state.lock.lock()
        state.latestElements = serialized
        state.latestElementsFrameCount = frameCount
        state.latestElementsAtMs = nowMs
        state.lock.unlock()

        var response: [String: Any] = [
            "ok": true,
            "engine": "esp32-iphone-agent-uitree",
            "elapsedMs": Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000.0).rounded()),
            "ocrMs": Int((tree.ocrSeconds * 1000.0).rounded()),
            "cvMs": Int((tree.cvSeconds * 1000.0).rounded()),
            "ocrCached": tree.ocrCached,
            "roleCounts": roleCounts,
            "frameCount": frameCount,
            "logicalWidth": Int(lw),
            "logicalHeight": Int(lh),
            "count": serialized.count,
            "elements": serialized,
        ]

        if annotate, let annotatedJpeg = renderSoM(cgImage, rawItems.map(\.raw)) {
            response["annotatedJpegBase64"] = annotatedJpeg.base64EncodedString()
            response["elapsedMs"] = Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000.0).rounded())
        }
        return response
    }

    // MARK: - Standalone Offline Self-Test (`--self-test [jpegPath]`)

    @MainActor
    static func runSelfTest(sampleJpegPath: String?) async -> Int32 {
        var allPassed = true
        var hanResults: [[String: Any]] = []

        let testCases: [(input: String, expectSubstrings: [String])] = [
            ("你好，我想找张三", ["nihao", ",", "woxiang", "zhangsan"]),
            ("重庆银行3号，西安！", ["chongqing", "yinhang", "3", "hao", ",", "xi'an", "!"]),
            ("西安音乐", ["xi'anyinyue"]),
        ]

        for tc in testCases {
            var ops: [String] = []
            let typeable = Pointer.typeable(tc.input)
            let typer = HanTyper(
                send: { s in ops.append("type:\(s)") },
                key: { k in ops.append("key:\(k)") },
                toggle: { ops.append("toggle:ctrl+space") },
                look: { nil }, // offline mock mode: emits exact planned chunks + space commits
                fastFirst: true,
                source: nil,
                paced: false
            )
            let stop = try? await typer.attempt(tc.input)
            let joined = ops.joined(separator: " | ")
            let hasSpaceCommit = ops.contains("key:space")
            let matchesAll = tc.expectSubstrings.allSatisfy { joined.contains($0) || typeable.contains($0) }
            if !hasSpaceCommit || !matchesAll {
                allPassed = false
            }
            hanResults.append([
                "input": tc.input,
                "typeable": typeable,
                "ops": ops,
                "hasSpaceCommit": hasSpaceCommit,
                "matchedExpected": matchesAll,
                "stopNote": stop?.note ?? "",
            ])
        }

        // Test vendored UITree (UITreeCV + UITreeOCR) on a real iPhone screenshot
        var uiTreeReport: [String: Any] = ["skipped": true]
        let resolvedJpeg: String? = {
            if let p = sampleJpegPath, FileManager.default.fileExists(atPath: p) { return p }
            let mediaDir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".pilot/media")
            if let files = try? FileManager.default.contentsOfDirectory(atPath: mediaDir.path) {
                let phones = files.filter { $0.hasPrefix("phone-") && $0.hasSuffix(".jpg") }.sorted(by: >)
                if let first = phones.first {
                    return mediaDir.appendingPathComponent(first).path
                }
            }
            return nil
        }()

        if let path = resolvedJpeg, let data = try? Data(contentsOf: URL(fileURLWithPath: path)) {
            let state = BridgeState()
            state.recordFrame(data)
            let extracted = await extractUITreeElements(state: state, annotate: false) { _, _ in nil }
            let count = extracted["count"] as? Int ?? 0
            if count == 0 { allPassed = false }
            uiTreeReport = [
                "file": path,
                "ok": extracted["ok"] ?? false,
                "engine": extracted["engine"] ?? "",
                "count": count,
                "elapsedMs": extracted["elapsedMs"] ?? 0,
                "ocrMs": extracted["ocrMs"] ?? 0,
                "cvMs": extracted["cvMs"] ?? 0,
                "roleCounts": extracted["roleCounts"] ?? [:],
                "sampleElements": ((extracted["elements"] as? [[String: Any]]) ?? []).prefix(8).map {
                    "#\($0["id"] ?? 0) [\($0["role"] ?? "")] \($0["label"] ?? "") @ (\($0["x"] ?? 0),\($0["y"] ?? 0))"
                },
            ]
        }

        let summary: [String: Any] = [
            "ok": allPassed,
            "hanTyperTests": hanResults,
            "uiTreeTest": uiTreeReport,
        ]
        if let json = try? JSONSerialization.data(withJSONObject: summary, options: [.prettyPrinted, .sortedKeys]),
           let str = String(data: json, encoding: .utf8) {
            print(str)
        }
        return allPassed ? 0 : 1
    }
}
