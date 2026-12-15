import CoreGraphics
import Foundation

// Minimal macOS platform shim so vendored MIT-licensed upstream Swift modules from
// `esp32-iphone-agent/ios/IPhoneAgent/Agent/` compile 100% unmodified on macOS arm64.

enum DebugLog {
    static func write(_ message: String) {
        fputs("[upstream-esp32] \(message)\n", stderr)
    }
}

enum DeviceKind {
    static let isPad = false
    static let name = "iPhone"
}

struct DeviceError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

enum SendGuard {
    static let sendWords: Set<String> = [
        "send", "发送", "传送", "傳送", "送信", "보내기", "envoyer", "enviar", "senden", "invia",
    ]
    static func isSend(_ label: String?) -> Bool {
        guard let label = label?.trimmingCharacters(in: .whitespaces).lowercased(), !label.isEmpty else {
            return false
        }
        return sendWords.contains(label)
    }
}

/// Minimal `Screen` interface used by upstream `FieldClearer` / `Pointer` extensions.
protocol UpstreamScreenSource: AnyObject {
    var live: Bool { get }
    var frame: Data? { get }
    func settled(quiet: Double, least: Double, most: Double) async
    func fresh(since: Date, timeout: Double) async -> Data?
}

/// Minimal `Gestures` protocol referenced by upstream `FieldClearer.swift`.
@MainActor protocol Gestures {
    func key(_ combo: String) async throws
}

/// Minimal `Pointer` host class satisfying upstream extensions (`Accents`, `HanTyper`, `AppOpener`, `FieldClearer`)
/// while preserving `DisbotConsumerBridge`'s Classic Bluetooth HID L2CAP transport, proportional wiggle,
/// slow linear secant damping (`2.7 pt`), and `0.6ms` abortEpoch Hard Stop.
@MainActor final class Pointer: Gestures {
    var screen: UpstreamScreenSource?
    var onKey: ((String) async throws -> Void)?
    var onLog: ((String) -> Void)?

    init(
        screen: UpstreamScreenSource? = nil,
        onKey: ((String) async throws -> Void)? = nil,
        onLog: ((String) -> Void)? = nil
    ) {
        self.screen = screen
        self.onKey = onKey
        self.onLog = onLog
    }

    func key(_ combo: String) async throws {
        if let onKey {
            try await onKey(combo)
        }
    }

    func log(_ message: String) {
        if let onLog {
            onLog(message)
        } else {
            DebugLog.write(message)
        }
    }

    // Verbatim from upstream `esp32-iphone-agent/ios/IPhoneAgent/Agent/Pointer+Keys.swift:139-192`
    nonisolated static let chinesePunctuation: [Character: Character] = [
        "。": ".", "、": "\\", "“": "\"", "”": "\"", "‘": "'", "’": "'", "《": "<", "》": ">", "【": "[", "】": "]",
        "…": "^", "—": "_", "·": "`",
    ]

    nonisolated static func typeable(_ text: String, trim: Bool = true) -> String {
        guard !text.unicodeScalars.allSatisfy({ (0x20...0x7e).contains($0.value) }) else { return text }
        let key = ((trim ? "1" : "0") + text) as NSString
        if let hit = typeableCache.object(forKey: key) { return hit as String }
        let out = typeableUncached(text, trim: trim)
        typeableCache.setObject(out as NSString, forKey: key)
        return out
    }

    nonisolated(unsafe) static let typeableCache = NSCache<NSString, NSString>()

    nonisolated static func warmUpTypeable() {
        Task.detached(priority: .utility) { _ = HanReading.readings("音乐银行") }
    }

    private nonisolated static func typeableUncached(_ text: String, trim: Bool) -> String {
        var out = ""
        var prevHan = false
        var last: Character?
        let readings = HanReading.readings(text)
        for (at, ch) in text.enumerated() {
            defer { last = ch }
            if "…—".contains(ch), last == ch { continue }
            let s = String(ch)
            let isHan = s.unicodeScalars.contains {
                (0x4e00...0x9fff).contains($0.value) || (0x3400...0x4dbf).contains($0.value)
            }
            let punct = Self.chinesePunctuation[ch].map(String.init)
                ?? (s.applyingTransform(.fullwidthToHalfwidth, reverse: false) ?? s)
            let latin = (punct.applyingTransform(.toLatin, reverse: false) ?? punct)
                .applyingTransform(.stripDiacritics, reverse: false) ?? punct
            let kept = String(String.UnicodeScalarView(latin.unicodeScalars.filter { (0x20...0x7e).contains($0.value) }))
            if isHan {
                let syllable = readings[at] ?? kept.replacingOccurrences(of: " ", with: "")
                if prevHan, let first = syllable.first, "aeo".contains(first) { out += "'" }
                out += syllable
            } else {
                out += kept
            }
            prevHan = isHan
        }
        return trim ? out.trimmingCharacters(in: .whitespaces) : out
    }
}
