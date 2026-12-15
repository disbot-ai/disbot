import SwiftUI
import UIKit

struct MacRemoteTabView: View {
    @EnvironmentObject var store: DisbotStore

    @State private var touchControlEnabled: Bool = true
    @State private var zoomScale: CGFloat = 1.0
    @State private var panOffset: CGSize = .zero
    @State private var tapRipple: TapRipple?
    @State private var activeModifiers: Set<MacModifierKey> = []
    @State private var showKeyboardInput: Bool = false
    @State private var textToSend: String = ""
    @FocusState private var textInputFocused: Bool

    private struct TapRipple: Identifiable {
        let id = UUID()
        let point: CGPoint
        let isRightClick: Bool
    }

    private enum MacModifierKey: String, CaseIterable, Identifiable {
        case command
        case control
        case option
        case shift

        var id: String { rawValue }

        var symbol: String {
            switch self {
            case .command: return "⌘"
            case .control: return "⌃"
            case .option: return "⌥"
            case .shift: return "⇧"
            }
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            topControlStrip

            ZStack {
                DisbotTheme.surfaceWell

                if let frame = store.latestMacFrame {
                    ZoomableMacCanvas(
                        image: frame,
                        touchControlEnabled: touchControlEnabled,
                        zoomScale: $zoomScale,
                        panOffset: $panOffset,
                        onTap: { normPoint, viewPoint in
                            guard touchControlEnabled else { return }
                            DisbotHaptics.light()
                            spawnRipple(at: viewPoint, rightClick: false)
                            store.sendMacMouse(type: "click", normX: normPoint.x, normY: normPoint.y)
                        },
                        onLongPress: { normPoint, viewPoint in
                            guard touchControlEnabled else { return }
                            DisbotHaptics.medium()
                            spawnRipple(at: viewPoint, rightClick: true)
                            store.sendMacMouse(type: "right_click", normX: normPoint.x, normY: normPoint.y)
                        },
                        onScroll: { normPoint, dx, dy in
                            guard touchControlEnabled else { return }
                            store.sendMacMouse(
                                type: "scroll",
                                normX: normPoint.x,
                                normY: normPoint.y,
                                deltaX: dx,
                                deltaY: dy
                            )
                        }
                    )
                    .overlay(alignment: .topLeading) {
                        if let ripple = tapRipple {
                            Circle()
                                .strokeBorder(ripple.isRightClick ? DisbotTheme.warning : DisbotTheme.signal, lineWidth: 2)
                                .background(
                                    Circle().fill((ripple.isRightClick ? DisbotTheme.warning : DisbotTheme.signal).opacity(0.22))
                                )
                                .frame(width: 28, height: 28)
                                .position(ripple.point)
                                .allowsHitTesting(false)
                                .transition(.scale.combined(with: .opacity))
                        }
                    }
                    .overlay(alignment: .topTrailing) {
                        if zoomScale > 1.05 {
                            Button {
                                DisbotHaptics.light()
                                withAnimation(.spring(response: 0.28, dampingFraction: 0.85)) {
                                    zoomScale = 1.0
                                    panOffset = .zero
                                }
                            } label: {
                                Text(String(format: "%.1fx · 复位", zoomScale))
                                    .font(.system(size: 11, weight: .semibold, design: .monospaced))
                                    .foregroundStyle(Color.white)
                                    .padding(.horizontal, 9)
                                    .padding(.vertical, 5)
                                    .background(Color.black.opacity(0.76), in: Capsule())
                                    .overlay(Capsule().strokeBorder(Color.white.opacity(0.18), lineWidth: 0.5))
                            }
                            .buttonStyle(.plain)
                            .padding(10)
                        }
                    }
                } else {
                    connectingCanvasPlaceholder
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(DisbotTheme.hairlineStrong, lineWidth: 0.75)
            )
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            if showKeyboardInput {
                directTextInputBar
            }

            bottomShortcutKeyboardBar
        }
        .background(DisbotTheme.bg.ignoresSafeArea())
        .onAppear {
            store.startMacStream()
        }
        .onDisappear {
            if !store.isPiPActive {
                store.stopMacStream()
            }
        }
    }

    // MARK: - Top Control Strip

    private var topControlStrip: some View {
        HStack(spacing: 8) {
            Menu {
                Button {
                    DisbotHaptics.light()
                    store.selectedWindowId = nil
                    store.startMacStream()
                } label: {
                    Label("全屏桌面", systemImage: store.selectedWindowId == nil ? "checkmark" : "display")
                }

                if !store.remoteWindows.isEmpty {
                    Divider()
                    ForEach(store.remoteWindows) { win in
                        Button {
                            DisbotHaptics.light()
                            store.selectedWindowId = win.id
                            store.startMacStream()
                        } label: {
                            let label = win.title.isEmpty ? win.appName : "\(win.appName) — \(win.title)"
                            Label(label, systemImage: store.selectedWindowId == win.id ? "checkmark" : "macwindow")
                        }
                    }
                }
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: store.selectedWindowId == nil ? "display" : "macwindow")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(DisbotTheme.signal)
                    Text(selectedWindowLabel)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(DisbotTheme.textPrimary)
                        .lineLimit(1)
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundStyle(DisbotTheme.textTertiary)
                }
                .padding(.horizontal, 9)
                .frame(height: 30)
                .background(DisbotTheme.surface, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .strokeBorder(DisbotTheme.hairline, lineWidth: 0.5)
                )
            }

            HStack(spacing: 4) {
                Circle()
                    .fill(store.macStreamFps > 0 ? DisbotTheme.success : DisbotTheme.warning)
                    .frame(width: 5.5, height: 5.5)
                Text(store.macStreamFps > 0 ? String(format: "%.0f FPS", store.macStreamFps) : "连接中")
                    .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                    .foregroundStyle(DisbotTheme.textSecondary)
            }
            .padding(.horizontal, 7.5)
            .frame(height: 30)
            .background(DisbotTheme.surface, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(DisbotTheme.hairline, lineWidth: 0.5)
            )

            Spacer(minLength: 4)

            Button {
                DisbotHaptics.light()
                store.togglePiP()
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: store.isPiPActive ? "pip.exit" : "pip.enter")
                        .font(.system(size: 11.5, weight: .semibold))
                    Text("画中画")
                        .font(.system(size: 11.5, weight: .semibold))
                }
                .foregroundStyle(store.isPiPActive ? DisbotTheme.signal : DisbotTheme.textPrimary)
                .padding(.horizontal, 9)
                .frame(height: 30)
                .background(
                    store.isPiPActive ? DisbotTheme.signalSoft : DisbotTheme.surface,
                    in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .strokeBorder(store.isPiPActive ? DisbotTheme.signalRing : DisbotTheme.hairline, lineWidth: 0.5)
                )
            }
            .buttonStyle(.plain)

            Button {
                DisbotHaptics.light()
                touchControlEnabled.toggle()
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: touchControlEnabled ? "hand.tap" : "eye")
                        .font(.system(size: 11.5, weight: .semibold))
                    Text(touchControlEnabled ? "触控操控" : "仅观看")
                        .font(.system(size: 11.5, weight: .semibold))
                }
                .foregroundStyle(touchControlEnabled ? DisbotTheme.textPrimary : DisbotTheme.textSecondary)
                .padding(.horizontal, 9)
                .frame(height: 30)
                .background(
                    touchControlEnabled ? DisbotTheme.surfaceElevated : DisbotTheme.surface,
                    in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .strokeBorder(
                            touchControlEnabled ? DisbotTheme.hairlineStrong : DisbotTheme.hairline,
                            lineWidth: 0.5
                        )
                )
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 12)
        .padding(.top, 8)
        .padding(.bottom, 4)
    }

    private var selectedWindowLabel: String {
        guard let wid = store.selectedWindowId,
              let win = store.remoteWindows.first(where: { $0.id == wid }) else {
            return "全屏桌面"
        }
        return win.appName.isEmpty ? "窗口 #\(wid)" : win.appName
    }

    // MARK: - Placeholder

    private var connectingCanvasPlaceholder: some View {
        VStack(spacing: 12) {
            ProgressView()
                .tint(DisbotTheme.signal)
            Text("正在连接 Mac 实时桌面画面…")
                .font(.system(size: 13.5, weight: .medium))
                .foregroundStyle(DisbotTheme.textSecondary)
            Button {
                DisbotHaptics.light()
                store.startMacStream()
            } label: {
                Text("重新连接")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(DisbotTheme.textPrimary)
                    .padding(.horizontal, 14)
                    .frame(height: 32)
                    .matteCard(cornerRadius: 8, background: DisbotTheme.surface, borderColor: DisbotTheme.hairlineStrong)
            }
            .buttonStyle(.plain)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    // MARK: - Direct Text Input Bar (Full Chinese / English)

    private var directTextInputBar: some View {
        HStack(spacing: 8) {
            TextField("输入中文或英文直接发送到 Mac 光标处…", text: $textToSend)
                .font(.system(size: 14))
                .foregroundStyle(DisbotTheme.textPrimary)
                .focused($textInputFocused)
                .submitLabel(.send)
                .onSubmit {
                    flushTextToMac(sendReturn: true)
                }
                .padding(.horizontal, 11)
                .frame(height: 36)
                .background(DisbotTheme.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(DisbotTheme.signalRing, lineWidth: 0.5)
                )

            Button {
                flushTextToMac(sendReturn: false)
            } label: {
                Text("发送")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(DisbotTheme.primaryFillText)
                    .padding(.horizontal, 12)
                    .frame(height: 36)
                    .background(DisbotTheme.primaryFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(textToSend.isEmpty)

            Button {
                textInputFocused = false
                showKeyboardInput = false
            } label: {
                Image(systemName: "keyboard.chevron.compact.down")
                    .font(.system(size: 14))
                    .foregroundStyle(DisbotTheme.textSecondary)
                    .frame(width: 34, height: 36)
                    .background(DisbotTheme.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 10)
        .padding(.bottom, 6)
    }

    // MARK: - Bottom Mac Shortcut Keyboard Strip

    private var bottomShortcutKeyboardBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                Button {
                    DisbotHaptics.light()
                    showKeyboardInput.toggle()
                    if showKeyboardInput {
                        textInputFocused = true
                    } else {
                        textInputFocused = false
                    }
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "keyboard")
                            .font(.system(size: 11.5, weight: .semibold))
                        Text("键盘输入")
                            .font(.system(size: 11.5, weight: .semibold))
                    }
                    .foregroundStyle(showKeyboardInput ? DisbotTheme.signal : DisbotTheme.textPrimary)
                    .padding(.horizontal, 10)
                    .frame(height: 32)
                    .background(
                        showKeyboardInput ? DisbotTheme.signalSoft : DisbotTheme.surfaceElevated,
                        in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .strokeBorder(showKeyboardInput ? DisbotTheme.signalRing : DisbotTheme.hairlineStrong, lineWidth: 0.5)
                    )
                }
                .buttonStyle(.plain)

                keyButton("Esc") { sendKey("escape") }
                keyButton("Tab") { sendKey("tab") }

                ForEach(MacModifierKey.allCases) { mod in
                    let armed = activeModifiers.contains(mod)
                    Button {
                        DisbotHaptics.light()
                        if armed {
                            activeModifiers.remove(mod)
                        } else {
                            activeModifiers.insert(mod)
                        }
                    } label: {
                        Text(mod.symbol)
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundStyle(armed ? DisbotTheme.signal : DisbotTheme.textPrimary)
                            .frame(minWidth: 32, minHeight: 32)
                            .background(
                                armed ? DisbotTheme.signalSoft : DisbotTheme.surface,
                                in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    .strokeBorder(armed ? DisbotTheme.signalRing : DisbotTheme.hairline, lineWidth: 0.5)
                            )
                    }
                    .buttonStyle(.plain)
                }

                keyButton("←") { sendKey("left") }
                keyButton("↓") { sendKey("down") }
                keyButton("↑") { sendKey("up") }
                keyButton("→") { sendKey("right") }

                keyButton("⌘C") {
                    DisbotHaptics.light()
                    store.sendMacKey("c", modifiers: ["command"])
                }
                keyButton("⌘V") {
                    DisbotHaptics.light()
                    store.sendMacKey("v", modifiers: ["command"])
                }
                keyButton("⌫") { sendKey("backspace") }
                keyButton("↵") { sendKey("return") }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
        }
        .background(DisbotTheme.bg)
        .overlay(alignment: .top) {
            Rectangle()
                .fill(DisbotTheme.hairline)
                .frame(height: 0.5)
        }
    }

    private func keyButton(_ label: String, action: @escaping () -> Void) -> some View {
        Button {
            action()
        } label: {
            Text(label)
                .font(.system(size: 12, weight: .semibold, design: .monospaced))
                .foregroundStyle(DisbotTheme.textPrimary)
                .padding(.horizontal, 9)
                .frame(minWidth: 34, minHeight: 32)
                .background(DisbotTheme.surface, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .strokeBorder(DisbotTheme.hairline, lineWidth: 0.5)
                )
        }
        .buttonStyle(.plain)
    }

    // MARK: - Actions

    private func sendKey(_ key: String) {
        DisbotHaptics.light()
        let mods = activeModifiers.map(\.rawValue)
        store.sendMacKey(key, modifiers: mods)
        activeModifiers.removeAll()
    }

    private func flushTextToMac(sendReturn: Bool) {
        let text = textToSend
        guard !text.isEmpty else { return }
        DisbotHaptics.light()
        store.sendMacText(text)
        if sendReturn {
            store.sendMacKey("return", modifiers: [])
        }
        textToSend = ""
    }

    private func spawnRipple(at point: CGPoint, rightClick: Bool) {
        withAnimation(.easeOut(duration: 0.14)) {
            tapRipple = TapRipple(point: point, isRightClick: rightClick)
        }
        let currentId = tapRipple?.id
        Task {
            try? await Task.sleep(nanoseconds: 340_000_000)
            if tapRipple?.id == currentId {
                withAnimation(.easeOut(duration: 0.16)) {
                    tapRipple = nil
                }
            }
        }
    }
}

// MARK: - Interactive 1:1 Aspect-Fit Zoomable Mac Canvas

private struct ZoomableMacCanvas: View {
    let image: UIImage
    let touchControlEnabled: Bool
    @Binding var zoomScale: CGFloat
    @Binding var panOffset: CGSize
    let onTap: (CGPoint, CGPoint) -> Void
    let onLongPress: (CGPoint, CGPoint) -> Void
    let onScroll: (CGPoint, Double, Double) -> Void

    var body: some View {
        GeometryReader { geo in
            let containerSize = geo.size
            let fitted = aspectFitRect(imageSize: image.size, in: containerSize)

            ZStack {
                Image(uiImage: image)
                    .resizable()
                    .interpolation(.high)
                    .aspectRatio(contentMode: .fit)
                    .frame(width: fitted.width, height: fitted.height)
                    .scaleEffect(zoomScale)
                    .offset(panOffset)

                MacGestureOverlay(
                    containerSize: containerSize,
                    fittedRect: fitted,
                    touchControlEnabled: touchControlEnabled,
                    zoomScale: $zoomScale,
                    panOffset: $panOffset,
                    onTap: onTap,
                    onLongPress: onLongPress,
                    onScroll: onScroll
                )
            }
            .frame(width: containerSize.width, height: containerSize.height)
            .clipped()
        }
    }

    private func aspectFitRect(imageSize: CGSize, in container: CGSize) -> CGRect {
        guard imageSize.width > 0, imageSize.height > 0, container.width > 0, container.height > 0 else {
            return CGRect(origin: .zero, size: container)
        }
        let scale = min(container.width / imageSize.width, container.height / imageSize.height)
        let w = imageSize.width * scale
        let h = imageSize.height * scale
        let x = (container.width - w) / 2
        let y = (container.height - h) / 2
        return CGRect(x: x, y: y, width: w, height: h)
    }
}

private struct MacGestureOverlay: UIViewRepresentable {
    let containerSize: CGSize
    let fittedRect: CGRect
    let touchControlEnabled: Bool
    @Binding var zoomScale: CGFloat
    @Binding var panOffset: CGSize
    let onTap: (CGPoint, CGPoint) -> Void
    let onLongPress: (CGPoint, CGPoint) -> Void
    let onScroll: (CGPoint, Double, Double) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.backgroundColor = .clear
        view.isMultipleTouchEnabled = true

        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.handleTap(_:)))
        tap.numberOfTapsRequired = 1

        let longPress = UILongPressGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.handleLongPress(_:)))
        longPress.minimumPressDuration = 0.42

        let pinch = UIPinchGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.handlePinch(_:)))
        pinch.delegate = context.coordinator

        let twoFingerPan = UIPanGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.handleTwoFingerPan(_:)))
        twoFingerPan.minimumNumberOfTouches = 2
        twoFingerPan.maximumNumberOfTouches = 2
        twoFingerPan.delegate = context.coordinator

        let oneFingerScroll = UIPanGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.handleOneFingerPan(_:)))
        oneFingerScroll.minimumNumberOfTouches = 1
        oneFingerScroll.maximumNumberOfTouches = 1
        oneFingerScroll.delegate = context.coordinator

        tap.require(toFail: longPress)

        view.addGestureRecognizer(tap)
        view.addGestureRecognizer(longPress)
        view.addGestureRecognizer(pinch)
        view.addGestureRecognizer(twoFingerPan)
        view.addGestureRecognizer(oneFingerScroll)
        return view
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        context.coordinator.parent = self
    }

    @MainActor
    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var parent: MacGestureOverlay
        private var pinchBaseScale: CGFloat = 1.0
        private var panBaseOffset: CGSize = .zero
        private var lastScrollTranslation: CGPoint = .zero

        init(parent: MacGestureOverlay) {
            self.parent = parent
        }

        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer,
            shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
        ) -> Bool {
            if (gestureRecognizer is UIPinchGestureRecognizer && otherGestureRecognizer is UIPanGestureRecognizer) ||
                (gestureRecognizer is UIPanGestureRecognizer && otherGestureRecognizer is UIPinchGestureRecognizer) {
                return true
            }
            return false
        }

        private func normalizedPoint(for viewPoint: CGPoint) -> CGPoint? {
            let cx = parent.containerSize.width / 2
            let cy = parent.containerSize.height / 2
            let scale = max(1.0, parent.zoomScale)

            let unscaledX = (viewPoint.x - cx - parent.panOffset.width) / scale + cx
            let unscaledY = (viewPoint.y - cy - parent.panOffset.height) / scale + cy

            let rect = parent.fittedRect
            guard rect.width > 0, rect.height > 0 else { return nil }
            let nx = (unscaledX - rect.minX) / rect.width
            let ny = (unscaledY - rect.minY) / rect.height
            guard nx >= 0, nx <= 1, ny >= 0, ny <= 1 else { return nil }
            return CGPoint(x: nx, y: ny)
        }

        private func clampedOffset(_ offset: CGSize, scale: CGFloat) -> CGSize {
            guard scale > 1.0 else { return .zero }
            let maxX = max(0, (parent.fittedRect.width * scale - parent.containerSize.width) / 2 + 40)
            let maxY = max(0, (parent.fittedRect.height * scale - parent.containerSize.height) / 2 + 40)
            return CGSize(
                width: min(maxX, max(-maxX, offset.width)),
                height: min(maxY, max(-maxY, offset.height))
            )
        }

        @objc func handleTap(_ recognizer: UITapGestureRecognizer) {
            guard recognizer.state == .ended else { return }
            let pt = recognizer.location(in: recognizer.view)
            guard let norm = normalizedPoint(for: pt) else { return }
            parent.onTap(norm, pt)
        }

        @objc func handleLongPress(_ recognizer: UILongPressGestureRecognizer) {
            guard recognizer.state == .began else { return }
            let pt = recognizer.location(in: recognizer.view)
            guard let norm = normalizedPoint(for: pt) else { return }
            parent.onLongPress(norm, pt)
        }

        @objc func handlePinch(_ recognizer: UIPinchGestureRecognizer) {
            switch recognizer.state {
            case .began:
                pinchBaseScale = parent.zoomScale
            case .changed:
                let next = min(4.0, max(1.0, pinchBaseScale * recognizer.scale))
                parent.zoomScale = next
                parent.panOffset = clampedOffset(parent.panOffset, scale: next)
            case .ended, .cancelled:
                if parent.zoomScale < 1.03 {
                    withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) {
                        parent.zoomScale = 1.0
                        parent.panOffset = .zero
                    }
                }
            default:
                break
            }
        }

        @objc func handleTwoFingerPan(_ recognizer: UIPanGestureRecognizer) {
            switch recognizer.state {
            case .began:
                panBaseOffset = parent.panOffset
            case .changed:
                let t = recognizer.translation(in: recognizer.view)
                let proposed = CGSize(width: panBaseOffset.width + t.x, height: panBaseOffset.height + t.y)
                parent.panOffset = clampedOffset(proposed, scale: parent.zoomScale)
            default:
                break
            }
        }

        @objc func handleOneFingerPan(_ recognizer: UIPanGestureRecognizer) {
            // In view-only mode (or when zoomed with touch locked), allow 1-finger panning
            if !parent.touchControlEnabled {
                handleTwoFingerPan(recognizer)
                return
            }

            switch recognizer.state {
            case .began:
                lastScrollTranslation = .zero
            case .changed:
                let t = recognizer.translation(in: recognizer.view)
                let dx = t.x - lastScrollTranslation.x
                let dy = t.y - lastScrollTranslation.y
                if abs(dx) >= 6 || abs(dy) >= 6 {
                    lastScrollTranslation = t
                    let pt = recognizer.location(in: recognizer.view)
                    let norm = normalizedPoint(for: pt) ?? CGPoint(x: 0.5, y: 0.5)
                    parent.onScroll(norm, Double(dx), Double(dy))
                }
            default:
                lastScrollTranslation = .zero
            }
        }
    }
}
