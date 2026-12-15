import SwiftUI
import UIKit

// MARK: - Disbot Matte Intent Design Tokens (iOS 17+)

enum DisbotTheme {
    static let bg = Color(uiColor: UIColor { trait in
        trait.userInterfaceStyle == .dark
            ? UIColor(red: 0x0D / 255.0, green: 0x0E / 255.0, blue: 0x11 / 255.0, alpha: 1)
            : UIColor(red: 0xF6 / 255.0, green: 0xF7 / 255.0, blue: 0xF9 / 255.0, alpha: 1)
    })

    static let surface = Color(uiColor: UIColor { trait in
        trait.userInterfaceStyle == .dark
            ? UIColor(red: 0x15 / 255.0, green: 0x17 / 255.0, blue: 0x1C / 255.0, alpha: 1)
            : UIColor(red: 0xFF / 255.0, green: 0xFF / 255.0, blue: 0xFF / 255.0, alpha: 1)
    })

    static let surfaceElevated = Color(uiColor: UIColor { trait in
        trait.userInterfaceStyle == .dark
            ? UIColor(red: 0x1C / 255.0, green: 0x1F / 255.0, blue: 0x26 / 255.0, alpha: 1)
            : UIColor(red: 0xF1 / 255.0, green: 0xF2 / 255.0, blue: 0xF6 / 255.0, alpha: 1)
    })

    static let surfaceWell = Color(uiColor: UIColor { trait in
        trait.userInterfaceStyle == .dark
            ? UIColor(red: 0x0A / 255.0, green: 0x0B / 255.0, blue: 0x0E / 255.0, alpha: 1)
            : UIColor(red: 0xEC / 255.0, green: 0xEE / 255.0, blue: 0xF2 / 255.0, alpha: 1)
    })

    static let hairline = Color(uiColor: UIColor { trait in
        trait.userInterfaceStyle == .dark
            ? UIColor.white.withAlphaComponent(0.08)
            : UIColor(red: 0x0F / 255.0, green: 0x11 / 255.0, blue: 0x18 / 255.0, alpha: 0.08)
    })

    static let hairlineStrong = Color(uiColor: UIColor { trait in
        trait.userInterfaceStyle == .dark
            ? UIColor.white.withAlphaComponent(0.16)
            : UIColor(red: 0x0F / 255.0, green: 0x11 / 255.0, blue: 0x18 / 255.0, alpha: 0.16)
    })

    static let textPrimary = Color(uiColor: UIColor { trait in
        trait.userInterfaceStyle == .dark
            ? UIColor(red: 0xF3 / 255.0, green: 0xF4 / 255.0, blue: 0xF6 / 255.0, alpha: 1)
            : UIColor(red: 0x10 / 255.0, green: 0x12 / 255.0, blue: 0x17 / 255.0, alpha: 1)
    })

    static let textSecondary = Color(uiColor: UIColor { trait in
        trait.userInterfaceStyle == .dark
            ? UIColor(red: 0xA1 / 255.0, green: 0xA6 / 255.0, blue: 0xB3 / 255.0, alpha: 1)
            : UIColor(red: 0x52 / 255.0, green: 0x57 / 255.0, blue: 0x66 / 255.0, alpha: 1)
    })

    static let textTertiary = Color(uiColor: UIColor { trait in
        trait.userInterfaceStyle == .dark
            ? UIColor(red: 0x6E / 255.0, green: 0x73 / 255.0, blue: 0x82 / 255.0, alpha: 1)
            : UIColor(red: 0x80 / 255.0, green: 0x85 / 255.0, blue: 0x94 / 255.0, alpha: 1)
    })

    static let primaryFill = Color(uiColor: UIColor { trait in
        trait.userInterfaceStyle == .dark
            ? UIColor(red: 0xF3 / 255.0, green: 0xF4 / 255.0, blue: 0xF6 / 255.0, alpha: 1)
            : UIColor(red: 0x14 / 255.0, green: 0x16 / 255.0, blue: 0x1C / 255.0, alpha: 1)
    })

    static let primaryFillText = Color(uiColor: UIColor { trait in
        trait.userInterfaceStyle == .dark
            ? UIColor(red: 0x0C / 255.0, green: 0x0D / 255.0, blue: 0x10 / 255.0, alpha: 1)
            : UIColor.white
    })

    // Cool instrument signal accent (#38BDF8)
    static let signal = Color(red: 0x38 / 255.0, green: 0xBD / 255.0, blue: 0xF8 / 255.0)
    static let signalSoft = Color(red: 0x38 / 255.0, green: 0xBD / 255.0, blue: 0xF8 / 255.0).opacity(0.14)
    static let signalRing = Color(red: 0x38 / 255.0, green: 0xBD / 255.0, blue: 0xF8 / 255.0).opacity(0.36)

    static let success = Color(red: 0x34 / 255.0, green: 0xD3 / 255.0, blue: 0x99 / 255.0)
    static let warning = Color(red: 0xF0 / 255.0, green: 0xB4 / 255.0, blue: 0x4C / 255.0)
    static let warningSoft = Color(red: 0xF0 / 255.0, green: 0xB4 / 255.0, blue: 0x4C / 255.0).opacity(0.14)
    static let danger = Color(red: 0xF8 / 255.0, green: 0x71 / 255.0, blue: 0x71 / 255.0)
    static let dangerSoft = Color(red: 0xEF / 255.0, green: 0x44 / 255.0, blue: 0x44 / 255.0).opacity(0.14)
}

// MARK: - Haptics

@MainActor
enum DisbotHaptics {
    static func light() {
        let gen = UIImpactFeedbackGenerator(style: .light)
        gen.prepare()
        gen.impactOccurred()
    }

    static func medium() {
        let gen = UIImpactFeedbackGenerator(style: .medium)
        gen.prepare()
        gen.impactOccurred()
    }

    static func success() {
        let gen = UINotificationFeedbackGenerator()
        gen.prepare()
        gen.notificationOccurred(.success)
    }

    static func warning() {
        let gen = UINotificationFeedbackGenerator()
        gen.prepare()
        gen.notificationOccurred(.warning)
    }

    static func error() {
        let gen = UINotificationFeedbackGenerator()
        gen.prepare()
        gen.notificationOccurred(.error)
    }
}

// MARK: - Disbot Architectural Nested-Frame Emblem

struct DisbotLogoMark: View {
    var size: CGFloat = 28
    var showContainer: Bool = true

    var body: some View {
        ZStack {
            if showContainer {
                RoundedRectangle(cornerRadius: size * 0.25, style: .continuous)
                    .fill(
                        LinearGradient(
                            colors: [
                                Color(red: 0x20 / 255.0, green: 0x23 / 255.0, blue: 0x2B / 255.0),
                                Color(red: 0x11 / 255.0, green: 0x13 / 255.0, blue: 0x18 / 255.0),
                            ],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: size * 0.25, style: .continuous)
                            .strokeBorder(Color.white.opacity(0.16), lineWidth: 0.75)
                    )
            }

            let glyph = showContainer ? size * 0.62 : size
            ZStack {
                RoundedRectangle(cornerRadius: glyph * 0.24, style: .continuous)
                    .strokeBorder(Color.white.opacity(0.92), lineWidth: max(1.2, glyph * 0.085))
                    .frame(width: glyph, height: glyph)

                RoundedRectangle(cornerRadius: glyph * 0.14, style: .continuous)
                    .strokeBorder(Color.white.opacity(0.76), lineWidth: max(1.0, glyph * 0.075))
                    .frame(width: glyph * 0.54, height: glyph * 0.54)

                RoundedRectangle(cornerRadius: glyph * 0.06, style: .continuous)
                    .fill(DisbotTheme.signal)
                    .frame(width: glyph * 0.20, height: glyph * 0.20)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

// MARK: - Provider Badge

struct ProviderBadge: View {
    let provider: String
    var compact: Bool = false

    private var spec: (label: String, accent: Color) {
        switch provider.lowercased() {
        case "claude", "claude-code", "claude_code":
            return ("Claude", Color(red: 0xD9 / 255.0, green: 0x77 / 255.0, blue: 0x57 / 255.0))
        case "codex", "openai":
            return ("Codex", Color(red: 0x7C / 255.0, green: 0x9F / 255.0, blue: 0xFF / 255.0))
        case "antigravity", "agy", "gemini":
            return ("AGY", DisbotTheme.signal)
        default:
            return (provider.isEmpty ? "Agent" : provider.capitalized, DisbotTheme.textSecondary)
        }
    }

    var body: some View {
        HStack(spacing: 5) {
            Circle()
                .fill(spec.accent)
                .frame(width: compact ? 5 : 6, height: compact ? 5 : 6)

            Text(spec.label)
                .font(.system(size: compact ? 10.5 : 11.5, weight: .semibold))
                .tracking(-0.1)
                .foregroundStyle(DisbotTheme.textPrimary)
        }
        .padding(.horizontal, compact ? 6.5 : 8)
        .padding(.vertical, compact ? 2.5 : 3.5)
        .background(DisbotTheme.surfaceElevated, in: Capsule())
        .overlay(Capsule().strokeBorder(DisbotTheme.hairline, lineWidth: 0.5))
    }
}

// MARK: - Thread Status Dot

struct ThreadStatusDot: View {
    let status: String
    @State private var pulsing = false

    private var isRunning: Bool {
        let s = status.lowercased()
        return s == "running" || s == "streaming" || s == "busy"
    }

    private var color: Color {
        switch status.lowercased() {
        case "running", "streaming", "busy":
            return DisbotTheme.signal
        case "waiting", "approval", "needs_attention":
            return DisbotTheme.warning
        case "error", "failed":
            return DisbotTheme.danger
        default:
            return DisbotTheme.textTertiary.opacity(0.6)
        }
    }

    var body: some View {
        ZStack {
            if isRunning {
                Circle()
                    .stroke(color.opacity(pulsing ? 0.0 : 0.6), lineWidth: 1.2)
                    .frame(width: pulsing ? 15 : 8, height: pulsing ? 15 : 8)
                    .animation(.easeOut(duration: 1.5).repeatForever(autoreverses: false), value: pulsing)
                    .onAppear { pulsing = true }
            }
            Circle()
                .fill(color)
                .frame(width: 7, height: 7)
        }
        .frame(width: 12, height: 12)
    }
}

// MARK: - Formatting Helpers

enum DisbotFormat {
    static func projectName(from cwd: String) -> String {
        let trimmed = cwd.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "工作区" }
        let cleaned = trimmed.hasSuffix("/") && trimmed.count > 1
            ? String(trimmed.dropLast())
            : trimmed
        return (cleaned as NSString).lastPathComponent.isEmpty ? cleaned : (cleaned as NSString).lastPathComponent
    }

    static func relativeTime(_ rawTimestamp: Double) -> String {
        guard rawTimestamp > 0 else { return "" }
        let epochSeconds = rawTimestamp > 1_000_000_000_000 ? rawTimestamp / 1000.0 : rawTimestamp
        let diff = max(0, Date().timeIntervalSince1970 - epochSeconds)
        if diff < 45 { return "刚刚" }
        let mins = Int(diff / 60)
        if mins < 60 { return "\(mins)m" }
        let hrs = Int(diff / 3600)
        if hrs < 24 { return "\(hrs)h" }
        let days = Int(diff / 86400)
        return "\(days)d"
    }
}

// MARK: - Surface Card Modifier

struct MatteCardModifier: ViewModifier {
    var cornerRadius: CGFloat = 14
    var background: Color = DisbotTheme.surface
    var borderColor: Color = DisbotTheme.hairline

    func body(content: Content) -> some View {
        content
            .background(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .fill(background)
            )
            .overlay(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .strokeBorder(borderColor, lineWidth: 0.5)
            )
    }
}

extension View {
    func matteCard(
        cornerRadius: CGFloat = 14,
        background: Color = DisbotTheme.surface,
        borderColor: Color = DisbotTheme.hairline
    ) -> some View {
        modifier(MatteCardModifier(cornerRadius: cornerRadius, background: background, borderColor: borderColor))
    }
}
