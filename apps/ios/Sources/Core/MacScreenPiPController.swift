import AVFoundation
import AVKit
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import UIKit

/// Real iOS Picture-in-Picture controller backed by `AVSampleBufferDisplayLayer`.
/// Feeds live Mac desktop JPEG frames as `CMSampleBuffer` (`CVPixelBuffer`) frames
/// so iOS floats the live Mac desktop even when switching to WeChat or the Home Screen.
@MainActor
public final class MacScreenPiPController: NSObject {
    public var onPiPStateChanged: ((Bool) -> Void)?
    public private(set) var isPiPActive: Bool = false

    private let displayLayer = AVSampleBufferDisplayLayer()
    private var pipController: AVPictureInPictureController?
    private weak var hostView: UIView?
    private var latestImage: UIImage?
    private var frameCount: Int64 = 0
    private var isSetup = false

    public override init() {
        super.init()
        displayLayer.videoGravity = .resizeAspect
        displayLayer.backgroundColor = UIColor.black.cgColor
    }

    /// Configures audio session, attaches the backing `AVSampleBufferDisplayLayer` to the key window,
    /// and initializes `AVPictureInPictureController`.
    public func prepareIfNeeded() {
        configureAudioSession()
        attachHostViewIfNeeded()

        guard !isSetup else { return }
        guard AVPictureInPictureController.isPictureInPictureSupported() else {
            return
        }

        let contentSource = AVPictureInPictureController.ContentSource(
            sampleBufferDisplayLayer: displayLayer,
            playbackDelegate: self
        )
        let controller = AVPictureInPictureController(contentSource: contentSource)
        controller.delegate = self
        controller.canStartPictureInPictureAutomaticallyFromInline = true
        self.pipController = controller
        self.isSetup = true
    }

    public func enqueueFrame(_ image: UIImage) {
        latestImage = image
        guard isSetup || isPiPActive else { return }

        if displayLayer.status == .failed {
            displayLayer.flush()
        }

        guard let sampleBuffer = makeSampleBuffer(from: image) else { return }
        if displayLayer.isReadyForMoreMediaData {
            displayLayer.enqueue(sampleBuffer)
        } else {
            displayLayer.flush()
            displayLayer.enqueue(sampleBuffer)
        }
        frameCount += 1
    }

    public func startPiP() {
        prepareIfNeeded()

        if let latestImage {
            enqueueFrame(latestImage)
        } else if let placeholder = makePlaceholderImage() {
            enqueueFrame(placeholder)
        }

        guard let pipController else {
            onPiPStateChanged?(false)
            return
        }

        if pipController.isPictureInPictureActive {
            updateActiveState(true)
            return
        }

        // Slight delay on first frame enqueue ensures AVSampleBufferDisplayLayer has decoded dimensions
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { [weak self] in
            guard let self, let ctrl = self.pipController else { return }
            if ctrl.isPictureInPicturePossible {
                ctrl.startPictureInPicture()
            } else if let img = self.latestImage ?? self.makePlaceholderImage() {
                self.enqueueFrame(img)
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { [weak self] in
                    self?.pipController?.startPictureInPicture()
                }
            }
        }
    }

    public func stopPiP() {
        guard let pipController, pipController.isPictureInPictureActive else {
            updateActiveState(false)
            return
        }
        pipController.stopPictureInPicture()
    }

    public func togglePiP() {
        if isPiPActive || (pipController?.isPictureInPictureActive ?? false) {
            stopPiP()
        } else {
            startPiP()
        }
    }

    // MARK: - Private Helpers

    private func updateActiveState(_ active: Bool) {
        guard isPiPActive != active else { return }
        isPiPActive = active
        onPiPStateChanged?(active)
    }

    private func configureAudioSession() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playback, mode: .moviePlayback, options: [.mixWithOthers])
            try session.setActive(true)
        } catch {
            // Best effort; Simulator or restricted audio contexts may ignore this
        }
    }

    private func attachHostViewIfNeeded() {
        if let hostView, hostView.superview != nil {
            displayLayer.frame = hostView.bounds
            return
        }

        guard let window = activeKeyWindow() else { return }
        let container = PiPHostLayerView(displayLayer: displayLayer)
        container.frame = CGRect(x: 0, y: 0, width: 16, height: 10)
        container.alpha = 0.001
        container.isUserInteractionEnabled = false
        container.backgroundColor = .clear
        window.addSubview(container)
        self.hostView = container
    }

    private func activeKeyWindow() -> UIWindow? {
        for scene in UIApplication.shared.connectedScenes {
            guard let windowScene = scene as? UIWindowScene else { continue }
            if let key = windowScene.windows.first(where: \.isKeyWindow) {
                return key
            }
            if let first = windowScene.windows.first {
                return first
            }
        }
        return nil
    }

    private func makePlaceholderImage() -> UIImage? {
        let size = CGSize(width: 640, height: 360)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1.0
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            UIColor(red: 0.05, green: 0.055, blue: 0.07, alpha: 1.0).setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
        }
    }

    private func makeSampleBuffer(from image: UIImage) -> CMSampleBuffer? {
        guard let cgImage = image.cgImage else { return nil }
        // Keep width/height even for hardware video scaler compatibility
        let width = max(2, cgImage.width & ~1)
        let height = max(2, cgImage.height & ~1)

        var pixelBuffer: CVPixelBuffer?
        let attrs: [CFString: Any] = [
            kCVPixelBufferCGImageCompatibilityKey: true,
            kCVPixelBufferCGBitmapContextCompatibilityKey: true,
            kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary,
        ]
        let status = CVPixelBufferCreate(
            kCFAllocatorDefault,
            width,
            height,
            kCVPixelFormatType_32BGRA,
            attrs as CFDictionary,
            &pixelBuffer
        )
        guard status == kCVReturnSuccess, let pb = pixelBuffer else { return nil }

        CVPixelBufferLockBaseAddress(pb, [])
        defer { CVPixelBufferUnlockBaseAddress(pb, []) }

        guard let baseAddress = CVPixelBufferGetBaseAddress(pb) else { return nil }
        let bytesPerRow = CVPixelBufferGetBytesPerRow(pb)
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue

        guard let ctx = CGContext(
            data: baseAddress,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: bytesPerRow,
            space: colorSpace,
            bitmapInfo: bitmapInfo
        ) else {
            return nil
        }

        ctx.interpolationQuality = .medium
        ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))

        var formatDesc: CMVideoFormatDescription?
        let fmtStatus = CMVideoFormatDescriptionCreateForImageBuffer(
            allocator: kCFAllocatorDefault,
            imageBuffer: pb,
            formatDescriptionOut: &formatDesc
        )
        guard fmtStatus == noErr, let formatDescription = formatDesc else { return nil }

        let now = CMClockGetTime(CMClockGetHostTimeClock())
        var timing = CMSampleTimingInfo(
            duration: CMTime(value: 1, timescale: 30),
            presentationTimeStamp: now,
            decodeTimeStamp: .invalid
        )

        var sampleBuffer: CMSampleBuffer?
        let sbStatus = CMSampleBufferCreateReadyWithImageBuffer(
            allocator: kCFAllocatorDefault,
            imageBuffer: pb,
            formatDescription: formatDescription,
            sampleTiming: &timing,
            sampleBufferOut: &sampleBuffer
        )
        guard sbStatus == noErr, let buffer = sampleBuffer else { return nil }

        if let attachments = CMSampleBufferGetSampleAttachmentsArray(buffer, createIfNecessary: true) {
            let dict = unsafeBitCast(CFArrayGetValueAtIndex(attachments, 0), to: CFMutableDictionary.self)
            CFDictionarySetValue(
                dict,
                Unmanaged.passUnretained(kCMSampleAttachmentKey_DisplayImmediately).toOpaque(),
                Unmanaged.passUnretained(kCFBooleanTrue).toOpaque()
            )
        }

        return buffer
    }
}

private final class PiPHostLayerView: UIView {
    private let displayLayer: AVSampleBufferDisplayLayer

    init(displayLayer: AVSampleBufferDisplayLayer) {
        self.displayLayer = displayLayer
        super.init(frame: .zero)
        layer.addSublayer(displayLayer)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        displayLayer.frame = bounds
    }
}

// MARK: - AVPictureInPictureControllerDelegate

extension MacScreenPiPController: AVPictureInPictureControllerDelegate {
    public nonisolated func pictureInPictureControllerWillStartPictureInPicture(
        _ pictureInPictureController: AVPictureInPictureController
    ) {
        Task { @MainActor in
            self.updateActiveState(true)
        }
    }

    public nonisolated func pictureInPictureControllerDidStartPictureInPicture(
        _ pictureInPictureController: AVPictureInPictureController
    ) {
        Task { @MainActor in
            self.updateActiveState(true)
        }
    }

    public nonisolated func pictureInPictureController(
        _ pictureInPictureController: AVPictureInPictureController,
        failedToStartPictureInPictureWithError error: Error
    ) {
        Task { @MainActor in
            self.updateActiveState(false)
        }
    }

    public nonisolated func pictureInPictureControllerDidStopPictureInPicture(
        _ pictureInPictureController: AVPictureInPictureController
    ) {
        Task { @MainActor in
            self.updateActiveState(false)
        }
    }
}

// MARK: - AVPictureInPictureSampleBufferPlaybackDelegate

extension MacScreenPiPController: AVPictureInPictureSampleBufferPlaybackDelegate {
    public nonisolated func pictureInPictureController(
        _ pictureInPictureController: AVPictureInPictureController,
        setPlaying playing: Bool
    ) {
        // Live stream is continuously pushed; nothing to pause/resume locally.
    }

    public nonisolated func pictureInPictureControllerTimeRangeForPlayback(
        _ pictureInPictureController: AVPictureInPictureController
    ) -> CMTimeRange {
        CMTimeRange(start: .zero, duration: .positiveInfinity)
    }

    public nonisolated func pictureInPictureControllerIsPlaybackPaused(
        _ pictureInPictureController: AVPictureInPictureController
    ) -> Bool {
        false
    }

    public nonisolated func pictureInPictureController(
        _ pictureInPictureController: AVPictureInPictureController,
        didTransitionToRenderSize newRenderSize: CMVideoDimensions
    ) {
        // Rendered dynamically from incoming Mac desktop frames.
    }

    public nonisolated func pictureInPictureController(
        _ pictureInPictureController: AVPictureInPictureController,
        skipByInterval skipInterval: CMTime,
        completion completionHandler: @escaping () -> Void
    ) {
        completionHandler()
    }
}
