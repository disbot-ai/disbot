import CoreGraphics
import Foundation

// MARK: - Minimal Shim for Vendored MIT `YueChen-C/iPhone-use` Modules
// Keeps all files under `vendor/iphone-use/` virtually 100% unmodified upstream.

func log(_ message: String) {
    fputs("[iphone-use] \(message)\n", stderr)
}

extension DeviceError {
    init(_ message: String) {
        self.init(message: message)
    }
}

struct StringsAPI {
    static let current = StringsAPI()

    let untypeable: (String) -> String = { "cannot type \($0) with a US keyboard" }
    let unknownKey: (String) -> String = { "unknown key \($0)" }
    let pointerBusy: String = "pointer drag in progress"
    let calibrationMismatch: String = "pointer calibration missing or mismatched"
    let invalidSwipePrefix: (String) -> String = { "invalid swipe: \($0)" }
    let pairingProbeUnavailable: String = "bluetooth pointer probe unavailable"
    let swipeReasonPoints: String = "points must contain at least two finite coordinates in 0...1"
    let swipeReasonDuration: String = "duration must be a finite positive number"
    let swipeReasonReportCount: String = "invalid report count for duration and step"
}

struct StringsWorkbench {
    static let current = StringsWorkbench()

    let recalibrationUnavailable: String = "bluetooth recalibration unavailable"
    let bluetoothMatchAmbiguous: String = "bluetooth match ambiguous"
    let bluetoothMatchNotObserved: String = "bluetooth pointer motion not observed"
}

// MARK: - Unified HID Backend Protocol (Path A: BLE HOGP `iPhone-use`, optional Classic fallback)

protocol PhoneHIDBackend: AnyObject {
    var onSendClipboardToIos: ((String) -> Int)? { get set }

    func start()
    func shutdown()
    func isHidConnected() -> Bool
    func markHidActivity()
    func currentAbortEpochPublic() -> Int
    func isAbortedPublic(since epoch: Int) -> Bool
    func abortCurrentInput() -> Int

    func prepare(enableDiscoverable: Bool, cleanStale: Bool, targetDeviceName: String?)
    func stopDiscoverable()
    func attemptOutboundHIDConnect(targetQuery: String?, reason: String, force: Bool)
    func cleanStalePairing(targetDeviceName: String?, forceSavedAndDisconnectedPhones: Bool) -> [String]
    func startInAppPair(deviceName: String?, assistiveTouchRunning: Bool?) -> [String: Any]
    func forgetPairedPhone() -> [String: Any]
    func setMacControl(enabled: Bool) -> [String: Any]
    func releaseToStandby()
    func ensureBleConnectedForSession(reason: String, timeoutMs: Int) -> Bool
    func setActiveActionLabel(_ label: String?)
    func markAssistiveTouchVerifiedFromIos()
    func onBroadcastStreamingStateChanged(streaming: Bool)

    func handleHumanPointerAsync(_ payload: [String: Any], completion: @escaping (Int, [String: Any]) -> Void)
    func executeInput(_ payload: [String: Any]) -> (ok: Bool, statusCode: Int, message: String, screenChanged: Bool?, method: String?, telemetry: [String: Any]?)
    func executeCalibrate() -> (ok: Bool, statusCode: Int, message: String, info: [String: Any])
    func setPointerMode(_ requested: String) -> (ok: Bool, mode: String)
    func executeProbeAbs(_ payload: [String: Any]) -> (ok: Bool, statusCode: Int, info: [String: Any])

    func sendKeyComboSync(_ combo: String, abortEpoch epoch: Int) throws
    func sendAsciiSync(_ text: String, abortEpoch epoch: Int) throws
    func tapNormalizedSync(x: Double, y: Double, abortEpoch epoch: Int) throws
}

extension PhoneHIDBackend {
    func attemptOutboundHIDConnect(targetQuery: String? = nil, reason: String, force: Bool = false) {
        attemptOutboundHIDConnect(targetQuery: targetQuery, reason: reason, force: force)
    }

    func markAssistiveTouchVerifiedFromIos() {}
    func onBroadcastStreamingStateChanged(streaming: Bool) {}
}
