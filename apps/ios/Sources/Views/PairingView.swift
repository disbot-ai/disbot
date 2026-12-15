import AVFoundation
import SwiftUI
import UIKit

struct PairingView: View {
    @EnvironmentObject var store: DisbotStore
    @ObservedObject private var consumerClient = AWDLConsumerClient.shared

    @State private var hostInput: String = ""
    @State private var codeInput: String = ""
    @State private var pairingBusy: Bool = false
    @State private var directBusy: Bool = false
    @State private var errorMessage: String?
    @State private var cameraState: CameraScanState = .checking
    @State private var scannerPaused: Bool = false

    enum CameraScanState: Equatable {
        case checking
        case promptNeeded
        case ready
        case unavailable
        case denied
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 20) {
                heroHeader
                consumerWirelessEntryCard
                qrScannerCard
                manualPairCard
                quickDirectButton
            }
            .padding(.horizontal, 20)
            .padding(.top, 24)
            .padding(.bottom, 36)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(DisbotTheme.bg.ignoresSafeArea())
        .onAppear {
            if hostInput.isEmpty {
                hostInput = store.savedHost
            }
            checkCameraAvailability()
        }
    }

    // MARK: - Hero

    private var heroHeader: some View {
        VStack(spacing: 12) {
            DisbotLogoMark(size: 56)

            VStack(spacing: 5) {
                Text("连接你的 Mac 工作台")
                    .font(.system(size: 22, weight: .bold))
                    .tracking(-0.5)
                    .foregroundStyle(DisbotTheme.textPrimary)

                Text("扫一下电脑上的二维码，自动连好工作台与手机跨屏投屏")
                    .font(.system(size: 13.5))
                    .foregroundStyle(DisbotTheme.textSecondary)
                    .multilineTextAlignment(.center)
                    .lineSpacing(2)
            }
        }
        .padding(.top, 4)
    }

    // MARK: - Consumer Wireless Mode Entry Card (AWDL + Bluetooth HID + ReplayKit)

    private var discoveredMacName: String {
        if !consumerClient.bridgeState.macName.isEmpty { return consumerClient.bridgeState.macName }
        if let first = consumerClient.discoveredPeers.first { return first.macName }
        return "Mac"
    }

    private var hasAutoDiscoveredMac: Bool {
        consumerClient.isConnected || !consumerClient.discoveredPeers.isEmpty || consumerClient.lastHttpReachable
    }

    private var consumerEntryTitle: String {
        if consumerClient.bridgeState.controlOwner == "agent" {
            return "✦ Agent 占用中 · 点此查看或接管"
        }
        if consumerClient.bridgeState.btConnected {
            return "蓝牙已连好 · 一键开启屏幕共享"
        }
        if consumerClient.bridgeState.btState == "standby" && hasAutoDiscoveredMac {
            return "已连上「\(discoveredMacName)」· 手机自由使用中"
        }
        if hasAutoDiscoveredMac {
            return "已发现同一局域网电脑「\(discoveredMacName)」"
        }
        return "手机跨屏共享 · 一键投屏"
    }

    private var consumerEntrySubtitle: String {
        if consumerClient.bridgeState.btConnected {
            return "点此直接开启手机屏幕共享，无需任何额外配置"
        }
        if consumerClient.bridgeState.btState == "standby" && hasAutoDiscoveredMac {
            return "点此进入跨屏面板（可开启共享画面或测试/重连蓝牙）"
        }
        if hasAutoDiscoveredMac {
            return "点此一键进入跨屏连接与蓝牙配对"
        }
        return "同 Wi-Fi 下自动发现电脑，或直接用系统相机扫电脑二维码"
    }

    private var consumerWirelessEntryCard: some View {
        Button {
            DisbotHaptics.light()
            store.presentConsumerSetupSheet = true
        } label: {
            HStack(spacing: 12) {
                Image(systemName: "iphone.radiowaves.left.and.right")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(hasAutoDiscoveredMac ? DisbotTheme.success : DisbotTheme.signal)
                    .frame(width: 40, height: 40)
                    .background((hasAutoDiscoveredMac ? DisbotTheme.success.opacity(0.14) : DisbotTheme.signalSoft), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 11, style: .continuous)
                            .strokeBorder(hasAutoDiscoveredMac ? DisbotTheme.success.opacity(0.35) : DisbotTheme.signalRing, lineWidth: 0.5)
                    )

                VStack(alignment: .leading, spacing: 3) {
                    Text(consumerEntryTitle)
                        .font(.system(size: 14.5, weight: .semibold))
                        .foregroundStyle(DisbotTheme.textPrimary)
                    Text(consumerEntrySubtitle)
                        .font(.system(size: 12))
                        .foregroundStyle(hasAutoDiscoveredMac ? DisbotTheme.success : DisbotTheme.textSecondary)
                        .lineLimit(2)
                }

                Spacer(minLength: 4)

                Image(systemName: "chevron.right")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(DisbotTheme.textTertiary)
            }
            .padding(14)
            .matteCard(cornerRadius: 16, borderColor: hasAutoDiscoveredMac ? DisbotTheme.success.opacity(0.4) : DisbotTheme.signalRing)
        }
        .buttonStyle(.plain)
    }

    // MARK: - Native Camera QR Scanner Card

    private var qrScannerCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("扫码配对", systemImage: "qrcode.viewfinder")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(DisbotTheme.textPrimary)
                Spacer()
                Text(cameraStatusLabel)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(cameraState == .ready ? DisbotTheme.signal : DisbotTheme.textTertiary)
            }

            ZStack {
                switch cameraState {
                case .ready:
                    QRScannerRepresentable(isPaused: scannerPaused) { scanned in
                        handleScannedQR(scanned)
                    }
                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(scannerReticle)

                    if pairingBusy {
                        Color.black.opacity(0.62)
                            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                            .overlay {
                                VStack(spacing: 8) {
                                    ProgressView().tint(.white)
                                    Text("正在验证配对令牌…")
                                        .font(.system(size: 12.5, weight: .medium))
                                        .foregroundStyle(.white)
                                }
                            }
                    }

                case .checking:
                    matteScannerPlaceholder(
                        icon: "camera.viewfinder",
                        title: "正在准备相机…",
                        subtitle: "允许相机权限后即可直接扫描 Mac 端配对二维码"
                    )

                case .promptNeeded:
                    matteScannerPlaceholder(
                        icon: "qrcode.viewfinder",
                        title: "点击开启相机扫码",
                        subtitle: "按需授权相机，不干扰局域网 Wi-Fi 自动发现",
                        actionTitle: "开启相机"
                    ) {
                        requestCameraAccess()
                    }

                case .denied:
                    matteScannerPlaceholder(
                        icon: "camera.fill",
                        title: "未开启相机权限",
                        subtitle: "可在系统设置中允许 Disbot 使用相机，或直接使用下方 6 位配对码",
                        actionTitle: "前往设置"
                    ) {
                        if let url = URL(string: UIApplication.openSettingsURLString) {
                            UIApplication.shared.open(url)
                        }
                    }

                case .unavailable:
                    matteScannerPlaceholder(
                        icon: "qrcode.viewfinder",
                        title: "当前设备无可用相机",
                        subtitle: "请在下方输入 Mac 局域网地址与 6 位配对码，或一键直连本机"
                    )
                }
            }
            .frame(height: 196)
        }
        .padding(14)
        .matteCard(cornerRadius: 16)
    }

    private var scannerReticle: some View {
        RoundedRectangle(cornerRadius: 12, style: .continuous)
            .strokeBorder(Color.white.opacity(0.18), lineWidth: 0.75)
            .overlay {
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(DisbotTheme.signal.opacity(0.75), style: StrokeStyle(lineWidth: 1.5, dash: [18, 12]))
                    .frame(width: 132, height: 132)
            }
            .allowsHitTesting(false)
    }

    private func matteScannerPlaceholder(
        icon: String,
        title: String,
        subtitle: String,
        actionTitle: String? = nil,
        action: (() -> Void)? = nil
    ) -> some View {
        VStack(spacing: 8) {
            Image(systemName: icon)
                .font(.system(size: 24, weight: .light))
                .foregroundStyle(DisbotTheme.textTertiary)
                .frame(width: 44, height: 44)
                .background(DisbotTheme.surfaceElevated, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 11, style: .continuous)
                        .strokeBorder(DisbotTheme.hairline, lineWidth: 0.5)
                )

            Text(title)
                .font(.system(size: 13.5, weight: .semibold))
                .foregroundStyle(DisbotTheme.textPrimary)

            Text(subtitle)
                .font(.system(size: 12))
                .foregroundStyle(DisbotTheme.textSecondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 18)

            if let actionTitle, let action {
                Button(actionTitle, action: action)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(DisbotTheme.signal)
                    .padding(.top, 2)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(DisbotTheme.surfaceWell, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(DisbotTheme.hairline, lineWidth: 0.5)
        )
    }

    // MARK: - Manual / LAN Pair Card

    private var manualPairCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("手动 / 局域网配对")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(DisbotTheme.textPrimary)

            VStack(alignment: .leading, spacing: 6) {
                Text("Mac 地址")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(DisbotTheme.textSecondary)

                TextField("192.168.x.x:4315", text: $hostInput)
                    .font(.system(size: 14, design: .monospaced))
                    .foregroundStyle(DisbotTheme.textPrimary)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.URL)
                    .padding(.horizontal, 12)
                    .frame(height: 42)
                    .background(DisbotTheme.surfaceWell, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(DisbotTheme.hairlineStrong, lineWidth: 0.5)
                    )
            }

            VStack(alignment: .leading, spacing: 6) {
                Text("6 位配对码")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(DisbotTheme.textSecondary)

                TextField("000000", text: $codeInput)
                    .font(.system(size: 18, weight: .semibold, design: .monospaced))
                    .tracking(4)
                    .foregroundStyle(DisbotTheme.textPrimary)
                    .keyboardType(.numberPad)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .padding(.horizontal, 12)
                    .frame(height: 44)
                    .background(DisbotTheme.surfaceWell, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(DisbotTheme.hairlineStrong, lineWidth: 0.5)
                    )
            }

            if let errorMessage {
                HStack(spacing: 6) {
                    Image(systemName: "exclamationmark.circle.fill")
                        .font(.system(size: 12))
                    Text(errorMessage)
                        .font(.system(size: 12))
                }
                .foregroundStyle(DisbotTheme.danger)
                .padding(.top, 2)
            }

            Button {
                submitManualCode()
            } label: {
                HStack(spacing: 8) {
                    if pairingBusy {
                        ProgressView()
                            .tint(DisbotTheme.primaryFillText)
                            .scaleEffect(0.85)
                    }
                    Text(pairingBusy ? "正在配对…" : "验证并连接")
                        .font(.system(size: 14.5, weight: .semibold))
                }
                .foregroundStyle(DisbotTheme.primaryFillText)
                .frame(maxWidth: .infinity)
                .frame(height: 44)
                .background(
                    DisbotTheme.primaryFill.opacity(canSubmitCode ? 1 : 0.4),
                    in: RoundedRectangle(cornerRadius: 11, style: .continuous)
                )
            }
            .buttonStyle(.plain)
            .disabled(!canSubmitCode || pairingBusy)
        }
        .padding(14)
        .matteCard(cornerRadius: 16)
    }

    // MARK: - One-Tap Direct / Saved Token Button

    private var quickDirectButton: some View {
        Button {
            DisbotHaptics.light()
            errorMessage = nil
            directBusy = true
            let trimmedHost = hostInput.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmedHost.isEmpty {
                store.savedHost = trimmedHost
            }
            Task {
                await store.connectDirectLocalhostOrSaved()
                directBusy = false
                if !store.isPaired {
                    switch store.connectionState {
                    case .error(let msg):
                        errorMessage = msg
                        DisbotHaptics.error()
                    default:
                        errorMessage = "未检测到已保存令牌或本机直连通道，请扫码或输入 6 位配对码"
                        DisbotHaptics.warning()
                    }
                } else {
                    DisbotHaptics.success()
                }
            }
        } label: {
            HStack(spacing: 8) {
                if directBusy {
                    ProgressView()
                        .scaleEffect(0.8)
                } else {
                    Image(systemName: "bolt.horizontal.fill")
                        .font(.system(size: 13))
                        .foregroundStyle(DisbotTheme.signal)
                }
                Text(directBusy ? "正在直连…" : "直连本机 / 已保存令牌")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(DisbotTheme.textPrimary)
            }
            .frame(maxWidth: .infinity)
            .frame(height: 44)
            .matteCard(cornerRadius: 12, background: DisbotTheme.surface, borderColor: DisbotTheme.hairlineStrong)
        }
        .buttonStyle(.plain)
        .disabled(directBusy || pairingBusy)
    }

    // MARK: - Logic

    private var canSubmitCode: Bool {
        let digits = codeInput.filter { $0.isNumber || $0.isLetter }
        return !hostInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && digits.count >= 6
    }

    private var cameraStatusLabel: String {
        switch cameraState {
        case .ready: return "对准 Mac 端二维码"
        case .promptNeeded: return "点此开启"
        case .checking: return "检测中"
        case .denied: return "无权限"
        case .unavailable: return "手动模式"
        }
    }

    private func checkCameraAvailability() {
        #if targetEnvironment(simulator)
        cameraState = .unavailable
        #else
        guard AVCaptureDevice.default(for: .video) != nil else {
            cameraState = .unavailable
            return
        }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            cameraState = .ready
        case .notDetermined:
            // Do NOT fire camera permission modal automatically on launch so iOS Local Network permission isn't blocked
            cameraState = .promptNeeded
        case .denied, .restricted:
            cameraState = .denied
        @unknown default:
            cameraState = .unavailable
        }
        #endif
    }

    private func requestCameraAccess() {
        cameraState = .checking
        AVCaptureDevice.requestAccess(for: .video) { granted in
            Task { @MainActor in
                cameraState = granted ? .ready : .denied
            }
        }
    }

    private func handleScannedQR(_ raw: String) {
        guard !pairingBusy, !scannerPaused else { return }
        scannerPaused = true
        pairingBusy = true
        errorMessage = nil
        DisbotHaptics.medium()
        Task {
            do {
                try await store.pairWithQRUrl(raw)
                DisbotHaptics.success()
            } catch {
                errorMessage = error.localizedDescription
                DisbotHaptics.error()
                try? await Task.sleep(nanoseconds: 1_400_000_000)
                scannerPaused = false
            }
            pairingBusy = false
        }
    }

    private func submitManualCode() {
        guard canSubmitCode, !pairingBusy else { return }
        DisbotHaptics.medium()
        pairingBusy = true
        errorMessage = nil
        let targetHost = hostInput.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanCode = codeInput.replacingOccurrences(of: "-", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
        Task {
            do {
                try await store.pairWithCode(hostPort: targetHost, code: cleanCode)
                DisbotHaptics.success()
            } catch {
                errorMessage = error.localizedDescription
                DisbotHaptics.error()
            }
            pairingBusy = false
        }
    }
}

// MARK: - AVCaptureSession QR Scanner UIViewRepresentable

private struct QRScannerRepresentable: UIViewRepresentable {
    let isPaused: Bool
    let onScan: @MainActor (String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onScan: onScan)
    }

    func makeUIView(context: Context) -> CameraPreviewView {
        let view = CameraPreviewView()
        context.coordinator.configure(in: view)
        return view
    }

    func updateUIView(_ uiView: CameraPreviewView, context: Context) {
        context.coordinator.setPaused(isPaused)
    }

    static func dismantleUIView(_ uiView: CameraPreviewView, coordinator: Coordinator) {
        coordinator.stop()
    }

    final class CameraPreviewView: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var previewLayer: AVCaptureVideoPreviewLayer {
            layer as! AVCaptureVideoPreviewLayer
        }
    }

    final class Coordinator: NSObject, AVCaptureMetadataOutputObjectsDelegate, @unchecked Sendable {
        private let onScan: @MainActor (String) -> Void
        private let session = AVCaptureSession()
        private let queue = DispatchQueue(label: "com.disbot.ios.qr-scanner")
        private var configured = false
        private var paused = false

        init(onScan: @escaping @MainActor (String) -> Void) {
            self.onScan = onScan
        }

        @MainActor
        func configure(in view: CameraPreviewView) {
            guard !configured else { return }
            configured = true
            view.backgroundColor = UIColor(red: 0x0A / 255.0, green: 0x0B / 255.0, blue: 0x0E / 255.0, alpha: 1)
            view.previewLayer.session = session
            view.previewLayer.videoGravity = .resizeAspectFill

            queue.async { [weak self] in
                guard let self else { return }
                self.session.beginConfiguration()
                if let device = AVCaptureDevice.default(for: .video),
                   let input = try? AVCaptureDeviceInput(device: device),
                   self.session.canAddInput(input) {
                    self.session.addInput(input)
                }
                let output = AVCaptureMetadataOutput()
                if self.session.canAddOutput(output) {
                    self.session.addOutput(output)
                    output.setMetadataObjectsDelegate(self, queue: self.queue)
                    if output.availableMetadataObjectTypes.contains(.qr) {
                        output.metadataObjectTypes = [.qr]
                    }
                }
                self.session.commitConfiguration()
                self.session.startRunning()
            }
        }

        func setPaused(_ value: Bool) {
            queue.async { [weak self] in
                self?.paused = value
            }
        }

        func stop() {
            queue.async { [weak self] in
                guard let self else { return }
                if self.session.isRunning {
                    self.session.stopRunning()
                }
            }
        }

        nonisolated func metadataOutput(
            _ output: AVCaptureMetadataOutput,
            didOutput metadataObjects: [AVMetadataObject],
            from connection: AVCaptureConnection
        ) {
            guard !paused else { return }
            for obj in metadataObjects {
                if let readable = obj as? AVMetadataMachineReadableCodeObject,
                   let value = readable.stringValue,
                   !value.isEmpty {
                    paused = true
                    let handler = onScan
                    Task { @MainActor in
                        handler(value)
                    }
                    break
                }
            }
        }
    }
}
