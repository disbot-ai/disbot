import AppKit
import CoreGraphics
import Darwin
import Foundation
import ImageIO
import IOBluetooth
import Network
import ObjectiveC
import Vision

// =============================================================================
// DisbotConsumerBridge
// Unified macOS native helper for Consumer Wireless iPhone Mode:
//   1. AWDL / Bonjour P2P Server (`_disbot._tcp`, `includePeerToPeer = true`)
//      speaking 9-byte "DSBT" framed control (0x01) + ReplayKit JPEG (0x02)
//   2. Local MJPEG + Latest JPEG HTTP Server (`127.0.0.1:19200`)
//   3. Automated IOBluetooth Classic HID Peripheral (`0x1124` Keyboard + Mouse,
//      L2CAP PSM 0x0011 + 0x0013) + dynamic Discoverable toggle + 180s auto-off
//   4. Local Control & Native AirDrop HTTP Server (`127.0.0.1:19201`)
// =============================================================================

private let DSBT_MAGIC: [UInt8] = [0x44, 0x53, 0x42, 0x54] // "DSBT"
private let DSBT_TYPE_JSON: UInt8 = 0x01
private let DSBT_TYPE_JPEG: UInt8 = 0x02
private let MAX_DSBT_PAYLOAD = 8 * 1024 * 1024

private let MJPEG_PORT: UInt16 = UInt16(ProcessInfo.processInfo.environment["DISBOT_CONSUMER_MJPEG_PORT"] ?? "19200") ?? 19200
private let CTRL_PORT: UInt16 = UInt16(ProcessInfo.processInfo.environment["DISBOT_CONSUMER_CTRL_PORT"] ?? "19201") ?? 19201
private let DSBT_TCP_PORT: UInt16 = UInt16(ProcessInfo.processInfo.environment["DISBOT_CONSUMER_TCP_PORT"] ?? "19202") ?? 19202
private let DAEMON_HTTP_PORT: Int = Int(ProcessInfo.processInfo.environment["DISBOT_DAEMON_PORT"] ?? "4310") ?? 4310

// MARK: - Dynamic IOBluetooth Discoverable C Symbols

private enum BluetoothDiscoverableBridge {
    private typealias GetFn = @convention(c) () -> Int32
    private typealias SetFn = @convention(c) (Int32) -> Void

    private static let handle: UnsafeMutableRawPointer? = dlopen(
        "/System/Library/Frameworks/IOBluetooth.framework/IOBluetooth",
        RTLD_NOW
    )

    static func setDiscoverable(_ on: Bool) -> Bool {
        guard let h = handle,
              let sym = dlsym(h, "IOBluetoothPreferenceSetDiscoverableState") else {
            return false
        }
        let fn = unsafeBitCast(sym, to: SetFn.self)
        fn(on ? 1 : 0)
        return true
    }

    static func getDiscoverable() -> Bool {
        guard let h = handle,
              let sym = dlsym(h, "IOBluetoothPreferenceGetDiscoverableState") else {
            return false
        }
        let fn = unsafeBitCast(sym, to: GetFn.self)
        return fn() != 0
    }
}

// MARK: - macOS IOBluetooth/CoreBluetooth Classic L2CAP Callback Shim
//
// Workaround for an Apple IOBluetooth.framework shim bug on modern macOS (incl. macOS 25.2):
// IOBluetoothCoreBluetoothCoordinator ONLY sets `CBClassicPeer.connectL2CAPCallback` inside
// `CBClassicManager.connectionStatusHandler` when `peer.internalState == 2 && peer.state == 2`.
// During incoming initial Bluetooth Classic pairing from an unpaired iPhone, `bluetoothd` delivers:
//   pairingAgent:peerDidRequestPairing: -> pairingAgent:peerDidCompletePairing: ->
//   -[CBClassicPeer handleL2CAPChannelOpened:] (PSM 0x0011 / 0x0013)
// WITHOUT firing `connectionStatusHandler(connected)`. Because `connectL2CAPCallback` is still nil,
// `-[CBClassicPeer handleL2CAPChannelOpened:]` immediately releases `CBL2CAPChannel`, whose `-dealloc`
// sends `CBClassicMsgIdCloseL2CAPChannel` on PSM 0x0011 & 0x0013 within 1ms, causing iOS pairing to fail.
//
// This shim hooks `-[CBClassicPeer handleL2CAPChannelOpened:]` and `handleL2CAPChannelClosed:` and,
// whenever `connectL2CAPCallback` / `disconnectL2CAPCallback` is nil on the peer, installs callbacks
// forwarding to `[[IOBluetoothCoreBluetoothCoordinator sharedInstance] peerL2CAPChannelConnected:error:]`
// (and `Disconnected:error:`), matching Apple's own coordinator blocks so `IOBluetoothConcreteUserNotification`
// receives and retains the `IOBluetoothL2CAPChannel` (and underlying `CBL2CAPChannel`) cleanly.

private enum CoreBluetoothClassicL2CAPFix {
    private typealias HandleL2CAPImp = @convention(c) (AnyObject, Selector, AnyObject?) -> Void
    private typealias L2CAPCallbackBlock = @convention(block) (AnyObject?, Int) -> Void
    private typealias MsgSendClassRetObj = @convention(c) (AnyClass, Selector) -> Unmanaged<AnyObject>?
    private typealias MsgSendObjRetObj = @convention(c) (AnyObject, Selector) -> Unmanaged<AnyObject>?
    private typealias MsgSendObjObjRetObj = @convention(c) (AnyObject, Selector, AnyObject) -> Unmanaged<AnyObject>?
    private typealias MsgSendObjObj = @convention(c) (AnyObject, Selector, AnyObject) -> Void
    private typealias MsgSendObjObjObj = @convention(c) (AnyObject, Selector, AnyObject, AnyObject?) -> Void
    private typealias MsgSendObjU16 = @convention(c) (AnyObject, Selector, UInt16) -> Void
    private typealias MsgSendObjRetInt = @convention(c) (AnyObject, Selector) -> Int
    private typealias MsgSendSetBlock = @convention(c) (AnyObject, Selector, L2CAPCallbackBlock) -> Void
    private typealias MsgSendObjObjInt = @convention(c) (AnyObject, Selector, AnyObject?, Int) -> Void
    private typealias MsgSendRetU16 = @convention(c) (AnyObject, Selector) -> UInt16
    private typealias MsgSendRetBool = @convention(c) (AnyObject, Selector) -> ObjCBool

    private static let lock = NSLock()
    private(set) static var isInstalled: Bool = false

    private static let msgSendPtr: UnsafeMutableRawPointer? = dlsym(
        UnsafeMutableRawPointer(bitPattern: -2), // RTLD_DEFAULT
        "objc_msgSend"
    )

    private static let selSharedInstance = NSSelectorFromString("sharedInstance")
    private static let selPeerForAddress = NSSelectorFromString("peerForAddressString:")
    private static let selConnectPeerOptions = NSSelectorFromString("connectPeer:options:")
    private static let selCancelPeerConnection = NSSelectorFromString("cancelPeerConnection:")
    private static let selOpenL2CAPChannel = NSSelectorFromString("openL2CAPChannel:")
    private static let selState = NSSelectorFromString("state")
    private static let selGetConnectCb = NSSelectorFromString("connectL2CAPCallback")
    private static let selSetConnectCb = NSSelectorFromString("setConnectL2CAPCallback:")
    private static let selGetDisconnectCb = NSSelectorFromString("disconnectL2CAPCallback")
    private static let selSetDisconnectCb = NSSelectorFromString("setDisconnectL2CAPCallback:")
    private static let selPeerL2CAPConnected = NSSelectorFromString("peerL2CAPChannelConnected:error:")
    private static let selPeerL2CAPDisconnected = NSSelectorFromString("peerL2CAPChannelDisconnected:error:")
    private static let selPSM = NSSelectorFromString("PSM")
    private static let selIsIncoming = NSSelectorFromString("isIncoming")
    private static let selAddressString = NSSelectorFromString("addressString")

    @discardableResult
    static func installOnce() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if isInstalled { return true }

        guard msgSendPtr != nil,
              let peerCls: AnyClass = NSClassFromString("CBClassicPeer"),
              NSClassFromString("IOBluetoothCoreBluetoothCoordinator") != nil else {
            fputs("[hid] CoreBluetoothClassicL2CAPFix: CBClassicPeer or IOBluetoothCoreBluetoothCoordinator not found\n", stderr)
            return false
        }

        let selOpen = NSSelectorFromString("handleL2CAPChannelOpened:")
        let selClose = NSSelectorFromString("handleL2CAPChannelClosed:")

        guard let openMethod = class_getInstanceMethod(peerCls, selOpen) else {
            fputs("[hid] CoreBluetoothClassicL2CAPFix: handleL2CAPChannelOpened: not found\n", stderr)
            return false
        }

        let origOpenImp = unsafeBitCast(method_getImplementation(openMethod), to: HandleL2CAPImp.self)
        let openBlock: @convention(block) (AnyObject, AnyObject?) -> Void = { peerObj, info in
            Self.ensurePeerL2CAPCallbacks(peerObj, reason: "open")
            origOpenImp(peerObj, selOpen, info)
        }
        method_setImplementation(openMethod, imp_implementationWithBlock(openBlock))

        if let closeMethod = class_getInstanceMethod(peerCls, selClose) {
            let origCloseImp = unsafeBitCast(method_getImplementation(closeMethod), to: HandleL2CAPImp.self)
            let closeBlock: @convention(block) (AnyObject, AnyObject?) -> Void = { peerObj, info in
                Self.ensurePeerL2CAPCallbacks(peerObj, reason: "close")
                origCloseImp(peerObj, selClose, info)
            }
            method_setImplementation(closeMethod, imp_implementationWithBlock(closeBlock))
        }

        isInstalled = true
        fputs("[hid] CoreBluetoothClassicL2CAPFix installed on CBClassicPeer\n", stderr)
        return true
    }

    private static func sharedCoordinator() -> AnyObject? {
        guard let sendPtr = msgSendPtr,
              let coordCls: AnyClass = NSClassFromString("IOBluetoothCoreBluetoothCoordinator") else {
            return nil
        }
        let getShared = unsafeBitCast(sendPtr, to: MsgSendClassRetObj.self)
        return getShared(coordCls, selSharedInstance)?.takeUnretainedValue()
    }

    private static func ensurePeerL2CAPCallbacks(_ peerObj: AnyObject, reason: String) {
        guard let sendPtr = msgSendPtr else { return }
        let getObj = unsafeBitCast(sendPtr, to: MsgSendObjRetObj.self)
        let setBlock = unsafeBitCast(sendPtr, to: MsgSendSetBlock.self)
        let sendObjInt = unsafeBitCast(sendPtr, to: MsgSendObjObjInt.self)
        let getU16 = unsafeBitCast(sendPtr, to: MsgSendRetU16.self)
        let getBool = unsafeBitCast(sendPtr, to: MsgSendRetBool.self)

        let existingConnect = getObj(peerObj, selGetConnectCb)
        let existingDisconnect = getObj(peerObj, selGetDisconnectCb)
        if existingConnect != nil && existingDisconnect != nil {
            return
        }

        let peerAddr = (getObj(peerObj, selAddressString)?.takeUnretainedValue() as? String) ?? "unknown"
        fputs("[hid] Wiring missing CBClassicPeer L2CAP callbacks (reason=\(reason), peer=\(peerAddr), connectNil=\(existingConnect == nil), disconnectNil=\(existingDisconnect == nil))\n", stderr)

        if existingConnect == nil {
            let connectCb: L2CAPCallbackBlock = { cbChannel, errorCode in
                if let ch = cbChannel {
                    let psm = getU16(ch, selPSM)
                    let incoming = getBool(ch, selIsIncoming).boolValue
                    fputs("[hid] CBClassicPeer shim connectL2CAPCallback psm=0x\(String(format: "%04X", psm)) incoming=\(incoming) err=\(errorCode) peer=\(peerAddr)\n", stderr)
                }
                if let coord = Self.sharedCoordinator() {
                    sendObjInt(coord, selPeerL2CAPConnected, cbChannel, errorCode)
                }
            }
            setBlock(peerObj, selSetConnectCb, connectCb)
        }

        if existingDisconnect == nil {
            let disconnectCb: L2CAPCallbackBlock = { cbChannel, errorCode in
                if let ch = cbChannel {
                    let psm = getU16(ch, selPSM)
                    fputs("[hid] CBClassicPeer shim disconnectL2CAPCallback psm=0x\(String(format: "%04X", psm)) err=\(errorCode) peer=\(peerAddr)\n", stderr)
                }
                if let coord = Self.sharedCoordinator() {
                    sendObjInt(coord, selPeerL2CAPDisconnected, cbChannel, errorCode)
                }
            }
            setBlock(peerObj, selSetDisconnectCb, disconnectCb)
        }
    }

    /// Non-blocking CoreBluetooth Classic outbound ACL + event-driven L2CAP open.
    /// Waits until `peer.state == 2` (ACL connected) before calling `openL2CAPChannel:`, never firing early on `cbState == 0`.
    static func requestACLAndOpenPSM(
        address: String,
        psm: UInt16,
        resetStaleACLIfConnected: Bool = false,
        shouldAbort: @escaping () -> Bool
    ) -> Bool {
        guard let sendPtr = msgSendPtr,
              let coord = sharedCoordinator() else {
            return false
        }
        let colonAddr = address.replacingOccurrences(of: "-", with: ":").uppercased()
        let peerForAddr = unsafeBitCast(sendPtr, to: MsgSendObjObjRetObj.self)
        let getInt = unsafeBitCast(sendPtr, to: MsgSendObjRetInt.self)
        let connectPeer = unsafeBitCast(sendPtr, to: MsgSendObjObjObj.self)
        let cancelPeer = unsafeBitCast(sendPtr, to: MsgSendObjObj.self)
        let openL2CAP = unsafeBitCast(sendPtr, to: MsgSendObjU16.self)

        guard let peer = peerForAddr(coord, selPeerForAddress, colonAddr as NSString)?.takeUnretainedValue() else {
            fputs("[hid] CBClassicPeer not found for address=\(colonAddr)\n", stderr)
            return false
        }

        ensurePeerL2CAPCallbacks(peer, reason: "outbound-open")

        func pollUntilConnectedAndOpen(attempt: Int) {
            if shouldAbort() { return }
            let st = getInt(peer, selState)
            if st == 2 {
                fputs("[hid] Opening outbound PSM 0x\(String(format: "%04X", psm)) for connected peer=\(colonAddr) (cbState=2, attempt=\(attempt))\n", stderr)
                ensurePeerL2CAPCallbacks(peer, reason: "outbound-open-post-acl")
                openL2CAP(peer, selOpenL2CAPChannel, psm)
                return
            }
            if attempt >= 20 { // up to 4.0s (20 * 200ms)
                fputs("[hid] Outbound ACL connect timed out for peer=\(colonAddr) (cbState=\(st))\n", stderr)
                return
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
                pollUntilConnectedAndOpen(attempt: attempt + 1)
            }
        }

        let startConnect = {
            if shouldAbort() { return }
            fputs("[hid] Requesting Classic ACL connect for peer=\(colonAddr) (cbState=\(getInt(peer, selState))) before PSM 0x\(String(format: "%04X", psm))\n", stderr)
            connectPeer(coord, selConnectPeerOptions, peer, nil)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                pollUntilConnectedAndOpen(attempt: 1)
            }
        }

        let initialState = getInt(peer, selState)
        if initialState == 2 && resetStaleACLIfConnected {
            fputs("[hid] Resetting stale non-HID ACL for peer=\(colonAddr) before fresh HID reconnect...\n", stderr)
            cancelPeer(coord, selCancelPeerConnection, peer)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.65) {
                startConnect()
            }
            return true
        }

        if initialState == 2 {
            fputs("[hid] Opening outbound PSM 0x\(String(format: "%04X", psm)) immediately for connected peer=\(colonAddr) (cbState=2)\n", stderr)
            openL2CAP(peer, selOpenL2CAPChannel, psm)
            return true
        }

        startConnect()
        return true
    }

    static func openPSMImmediately(address: String, psm: UInt16) -> Bool {
        guard let sendPtr = msgSendPtr,
              let coord = sharedCoordinator() else {
            return false
        }
        let colonAddr = address.replacingOccurrences(of: "-", with: ":").uppercased()
        let peerForAddr = unsafeBitCast(sendPtr, to: MsgSendObjObjRetObj.self)
        let openL2CAP = unsafeBitCast(sendPtr, to: MsgSendObjU16.self)
        guard let peer = peerForAddr(coord, selPeerForAddress, colonAddr as NSString)?.takeUnretainedValue() else {
            return false
        }
        ensurePeerL2CAPCallbacks(peer, reason: "outbound-immediate")
        fputs("[hid] Opening outbound PSM 0x\(String(format: "%04X", psm)) immediately for peer=\(colonAddr)\n", stderr)
        openL2CAP(peer, selOpenL2CAPChannel, psm)
        return true
    }
}

// MARK: - Shared Thread-Safe State & Frame Hub

final class BridgeState {
    let lock = NSLock()
    let binMtimeMs: Int64 = {
        let exePath = Bundle.main.executablePath ?? CommandLine.arguments.first ?? ""
        let resolved = (exePath as NSString).resolvingSymlinksInPath
        if let attrs = try? FileManager.default.attributesOfItem(atPath: resolved),
           let modDate = attrs[.modificationDate] as? Date {
            return Int64((modDate.timeIntervalSince1970 * 1000.0).rounded())
        }
        return 0
    }()

    var macName: String = Host.current().localizedName ?? ProcessInfo.processInfo.hostName
    var btName: String = ""
    var btAddress: String = ""

    var awdlAdvertising: Bool = false
    var awdlServiceName: String = ""
    var awdlTcpPort: UInt16 = 0

    var btDiscoverable: Bool = false
    var blePairingAdvertising: Bool = false
    var bleCentralReady: Bool = false
    var hidPublished: Bool = false
    var btHidConnected: Bool = false
    var btHidSuspended: Bool = false
    var btConnectedDeviceName: String? = nil

    var iosAppConnected: Bool = false
    var hasBroadcastPeer: Bool = false
    var broadcastStalled: Bool = false
    var lastPeerRxAtMs: Int64 = 0
    var iosBroadcastStreaming: Bool = false
    var iosAssistiveTouchRunning: Bool? = nil
    var peerDeviceName: String? = nil
    var hasPairedDevice: Bool = false
    var lastKnownDeviceName: String? = nil
    var btState: String = "never_paired" // "standby" | "connected" | "suspended" | "reconnecting" | "out_of_range" | "never_paired"
    var hidDemandMode: String = "standby" // "standby" | "agent" | "mac_human" | "pairing"
    var macControlActive: Bool = false
    var logicalWidth: Int = 402
    var logicalHeight: Int = 874
    var scale: Int = 3

    var pointerCalibrated: Bool = false
    var pointerSpanW: Int = 460
    var pointerSpanH: Int = 998
    var pointerOriginX: Double = 0.0
    var pointerOriginY: Double = 0.0
    var pointerMode: String = "absolute" // "absolute" | "relative-calibrated" | "relative"
    var transportMode: String = "ble-hogp" // "ble-hogp" (Path A: YueChen-C/iPhone-use) | "classic-hid"
    var absSupported: Bool? = true

    var controlOwner: String = "human" // "human" | "agent"
    var agentOwner: String? = nil
    var agentPausedByHuman: Bool = false
    var activeActionLabel: String? = nil

    var latestJpeg: Data? = nil
    var frameCount: Int = 0
    var lastFrameAtMs: Int64 = 0
    private var frameTimestamps: [TimeInterval] = []
    var fps: Double = 0.0

    var latestElements: [[String: Any]] = []
    var latestElementsFrameCount: Int = -1
    var latestElementsAtMs: Int64 = 0

    func recordFrame(_ jpeg: Data) {
        let nowSec = Date().timeIntervalSince1970
        let nowMs = Int64(nowSec * 1000.0)
        lock.lock()
        latestJpeg = jpeg
        frameCount += 1
        lastFrameAtMs = nowMs
        lastPeerRxAtMs = nowMs
        broadcastStalled = false
        iosBroadcastStreaming = true
        frameTimestamps.append(nowSec)
        let cutoff = nowSec - 1.5
        while let first = frameTimestamps.first, first < cutoff {
            frameTimestamps.removeFirst()
        }
        if frameTimestamps.count >= 2, let first = frameTimestamps.first, let last = frameTimestamps.last {
            let span = max(0.25, last - first)
            fps = Double(frameTimestamps.count - 1) / span
        } else {
            fps = 1.0
        }
        lock.unlock()
    }

    func snapshot() -> [String: Any] {
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000.0)
        lock.lock()
        defer { lock.unlock() }

        let lastFrameAgeMs: Int64? = lastFrameAtMs > 0 ? max(0, nowMs - lastFrameAtMs) : nil
        let recentBroadcastRx = hasBroadcastPeer && !broadcastStalled
        let recentFrame = iosBroadcastStreaming && (lastFrameAtMs == 0 || (nowMs - lastFrameAtMs) < 5000)
        let streamingActive = recentBroadcastRx || recentFrame
        let screenState: String
        if hasBroadcastPeer && broadcastStalled {
            screenState = "stalled"
        } else if streamingActive {
            screenState = "streaming"
        } else {
            screenState = "disconnected"
        }
        let effectiveFps: Double
        if !streamingActive || (lastFrameAtMs > 0 && (nowMs - lastFrameAtMs) > 2000) {
            effectiveFps = 0.0
        } else {
            effectiveFps = (fps * 10.0).rounded() / 10.0
        }

        let effectiveBtState: String
        if btHidConnected {
            effectiveBtState = btHidSuspended ? "suspended" : "connected"
        } else if !btState.isEmpty && btState != "connected" && btState != "suspended" {
            effectiveBtState = btState
        } else {
            effectiveBtState = hasPairedDevice ? "standby" : "never_paired"
        }

        let disconnectReason: String?
        if effectiveBtState == "standby" {
            if screenState == "stalled" {
                disconnectReason = "手机画面信号已中断（可能超出 Wi‑Fi 范围或共享已暂停）"
            } else {
                disconnectReason = nil
            }
        } else if effectiveBtState == "suspended" {
            disconnectReason = "手机已锁屏休眠，点亮解锁屏幕即可恢复键鼠控制"
        } else if screenState == "stalled" {
            disconnectReason = "手机画面信号已中断（可能超出 Wi‑Fi 范围或共享已暂停）"
        } else if effectiveBtState == "out_of_range" || effectiveBtState == "reconnecting" {
            if streamingActive {
                disconnectReason = "蓝牙键鼠已断开（手机距离较远或蓝牙已关闭），当前仅可观看画面，靠近电脑后自动恢复控制"
            } else {
                disconnectReason = "手机已超出蓝牙/局域网范围或连接已断开，靠近电脑后将自动重连"
            }
        } else {
            disconnectReason = nil
        }

        var dict: [String: Any] = [
            "ok": true,
            "bridgeRunning": true,
            "binMtimeMs": binMtimeMs,
            "pid": Int(getpid()),
            "awdlAdvertising": awdlAdvertising,
            "awdlServiceName": awdlServiceName,
            "awdlTcpPort": Int(awdlTcpPort),
            "macName": macName,
            "btName": btName.isEmpty ? macName : btName,
            "btAddress": btAddress,
            "btDiscoverable": btDiscoverable,
            "blePairingAdvertising": blePairingAdvertising,
            "bleCentralReady": bleCentralReady,
            "hidPublished": hidPublished,
            "btHidConnected": btHidConnected,
            "btHidSuspended": btHidSuspended,
            "btL2capShimActive": CoreBluetoothClassicL2CAPFix.isInstalled,
            "hasPairedDevice": hasPairedDevice,
            "btState": effectiveBtState,
            "hidDemandMode": hidDemandMode,
            "macControlActive": macControlActive,
            "screenState": screenState,
            "iosAppConnected": iosAppConnected,
            "iosBroadcastStreaming": streamingActive,
            "iosAssistiveTouchRunning": iosAssistiveTouchRunning ?? NSNull(),
            "assistiveTouchVerified": iosAssistiveTouchRunning ?? NSNull(),
            "logicalWidth": logicalWidth,
            "logicalHeight": logicalHeight,
            "fps": effectiveFps,
            "frameCount": frameCount,
            "lastFrameAt": lastFrameAtMs,
            "lastFrameAgeMs": lastFrameAgeMs ?? NSNull(),
            "controlOwner": controlOwner,
            "agentPausedByHuman": agentPausedByHuman,
            "pointerCalibrated": pointerCalibrated,
            "pointerSpanW": pointerSpanW,
            "pointerSpanH": pointerSpanH,
            "pointerOriginX": (pointerOriginX * 10000.0).rounded() / 10000.0,
            "pointerOriginY": (pointerOriginY * 10000.0).rounded() / 10000.0,
            "pointerMode": pointerMode,
            "transportMode": transportMode,
            "absSupported": absSupported ?? NSNull(),
            "streamUrl": "/api/phone/consumer/stream",
        ]
        dict["btConnectedDeviceName"] = btConnectedDeviceName ?? NSNull()
        dict["peerDeviceName"] = peerDeviceName ?? NSNull()
        dict["lastKnownDeviceName"] = lastKnownDeviceName ?? peerDeviceName ?? btConnectedDeviceName ?? NSNull()
        dict["disconnectReason"] = disconnectReason ?? NSNull()
        dict["activeActionLabel"] = activeActionLabel ?? NSNull()
        dict["agentOwner"] = agentOwner ?? NSNull()
        return dict
    }

    func peerStatePacket() -> [String: Any] {
        let snap = snapshot()
        return [
            "type": "state",
            "macName": snap["macName"] as? String ?? macName,
            "btName": snap["btName"] as? String ?? macName,
            "httpPort": DAEMON_HTTP_PORT,
            "discoverable": snap["btDiscoverable"] as? Bool ?? false,
            "hidReady": snap["hidPublished"] as? Bool ?? false,
            "btConnected": snap["btHidConnected"] as? Bool ?? false,
            "btState": snap["btState"] as? String ?? "never_paired",
            "macControlActive": snap["macControlActive"] as? Bool ?? false,
            "hasPairedDevice": snap["hasPairedDevice"] as? Bool ?? false,
            "screenState": snap["screenState"] as? String ?? "disconnected",
            "disconnectReason": snap["disconnectReason"] ?? NSNull(),
            "activeActionLabel": snap["activeActionLabel"] ?? NSNull(),
            "streaming": snap["iosBroadcastStreaming"] as? Bool ?? false,
            "controlOwner": snap["controlOwner"] as? String ?? "human",
            "agentOwner": snap["agentOwner"] ?? NSNull(),
            "assistiveTouchVerified": snap["iosAssistiveTouchRunning"] ?? NSNull(),
            "iosAssistiveTouchRunning": snap["iosAssistiveTouchRunning"] ?? NSNull(),
            "fps": snap["fps"] as? Double ?? 0.0,
        ]
    }
}

// MARK: - Composite Bluetooth Classic HID Peripheral (0x1124 Keyboard + Mouse)

final class ClassicBluetoothHIDPeripheral: NSObject, IOBluetoothL2CAPChannelDelegate, PhoneHIDBackend {
    func start() {
        _ = publishHIDServiceIfNeeded()
    }

    func startInAppPair(deviceName: String?, assistiveTouchRunning: Bool?) -> [String: Any] {
        return state.snapshot()
    }

    func forgetPairedPhone() -> [String: Any] {
        state.lock.lock()
        state.hasPairedDevice = false
        state.lastKnownDeviceName = nil
        state.btState = "never_paired"
        state.lock.unlock()
        return state.snapshot()
    }

    func setMacControl(enabled: Bool) -> [String: Any] {
        state.lock.lock()
        state.macControlActive = enabled && state.btHidConnected
        state.lock.unlock()
        return state.snapshot()
    }

    func releaseToStandby() {
        state.lock.lock()
        state.macControlActive = false
        state.lock.unlock()
    }

    func ensureBleConnectedForSession(reason: String, timeoutMs: Int) -> Bool {
        return isHidConnected()
    }

    func setActiveActionLabel(_ label: String?) {
        state.lock.lock()
        state.activeActionLabel = label
        state.lock.unlock()
    }
    private let state: BridgeState
    private let onStateChanged: () -> Void
    var onSendClipboardToIos: ((String) -> Int)?

    private var sdpRecord: IOBluetoothSDPServiceRecord?
    private var notifCtrl: IOBluetoothUserNotification?
    private var notifIntr: IOBluetoothUserNotification?
    private var notifDeviceConnect: IOBluetoothUserNotification?

    private var ctrlChannel: IOBluetoothL2CAPChannel?
    private var intrChannel: IOBluetoothL2CAPChannel?
    private var discoverableTimer: DispatchSourceTimer?
    private var keepAwakeTimer: DispatchSourceTimer?
    private var lastHidActivityAt: TimeInterval = Date().timeIntervalSince1970
    private var keepAwakeJiggleCount: Int = 0

    private let hidQueue = DispatchQueue(label: "com.disbot.consumer.hid", qos: .userInteractive)
    private let btConnectQueue = DispatchQueue(label: "com.disbot.consumer.bt-connect", qos: .userInitiated)
    private let outboundLock = NSLock()
    private var isOutboundConnecting: Bool = false
    private var lastOutboundAttemptAt: TimeInterval = 0
    private var pausedOutboundUntil: TimeInterval = 0
    private var outboundFailureCounts: [String: Int] = [:]
    private struct PointerCalibration: Codable {
        var spanW: Int
        var spanH: Int
        var fineSpanW: Int?
        var fineSpanH: Int?
        var pulseSpanW: Int?
        var pulseSpanH: Int?
        var originX: Double
        var originY: Double
        var seenX: [[Double]]
        var seenY: [[Double]]
        var calibrated: Bool
        var updatedAtMs: Int64
    }

    struct AimResult {
        var foundX: Double?
        var foundY: Double?
        var errPt: Double?
        var passes: Int
        var rehomed: Bool
        var wiggleMethod: String?
    }

    private var posUnits: (x: Int, y: Int)? = nil
    private var movesSinceHome: Int = 0
    private var farMissCount: Int = 0
    private var lastVerifiedNorm: (x: Double, y: Double)? = nil
    private var lastVerifiedTime: CFAbsoluteTime = 0
    private let calLock = NSLock()
    private var cal = PointerCalibration(
        spanW: 205,
        spanH: 445,
        fineSpanW: nil,
        fineSpanH: nil,
        pulseSpanW: nil,
        pulseSpanH: nil,
        originX: 0.027,
        originY: 0.012,
        seenX: [],
        seenY: [],
        calibrated: false,
        updatedAtMs: 0
    )
    private let abortLock = NSLock()
    private var abortEpoch: Int = 0

    enum PointerMode: String {
        case hybrid = "hybrid"
        case pureAbs = "pure_abs"
        case hybridNudge = "hybrid_nudge"
        case relative = "relative"
    }

    private var pointerMode: PointerMode = {
        if let raw = ProcessInfo.processInfo.environment["DISBOT_HID_POINTER_MODE"]?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
           let parsed = PointerMode(rawValue: raw) {
            return parsed
        }
        return .relative
    }()
    private var absScaleX: Double = 1.0
    private var absScaleY: Double = 1.0
    private var absOffsetX: Double = 0.0
    private var absOffsetY: Double = 0.0
    private var lastAbsX: UInt16 = 16384
    private var lastAbsY: UInt16 = 16384
    private var lastAbsNorm: (x: Double, y: Double) = (0.5, 0.5)
    private var humanTargetNorm: (x: Double, y: Double)? = nil
    private var humanDragLastNorm: (x: Double, y: Double)? = nil

    // Non-blocking 250Hz Human Direct Pointer Pacer state (#338)
    private let humanPointerLock = NSLock()
    private var humanTargetUnits: (tx: Int, ty: Int)? = nil
    private var humanDesiredButtons: UInt8 = 0
    private var humanAppliedButtons: UInt8 = 0
    private var humanNeedsFastHome: Bool = false
    private var humanLastActivityAt: TimeInterval = 0
    private var humanPendingWheel: Int = 0
    private var humanEdgeClampX: Int = 0
    private var humanEdgeClampY: Int = 0
    private var humanIdleTicks: Int = 0
    private var humanPacerTimer: DispatchSourceTimer? = nil
    private var humanPacerRunning: Bool = false

    // Single-Cursor Pointer Lock Raw Delta Accumulator (#369) + 250ms Dead-Man Watchdog (#374)
    private var lastHumanHttpInputAt: CFAbsoluteTime = 0
    private var humanDeltaAccumX: Double = 0.0
    private var humanDeltaAccumY: Double = 0.0
    private var humanDeltaButtons: UInt8 = 0
    private var humanDeltaButtonsDirty: Bool = false
    private var humanDeltaDrainActive: Bool = false

    private static var calibrationFileURL: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".pilot", isDirectory: true)
            .appendingPathComponent("consumer-hid-calibration.json")
    }

    private func syncCalibrationToState() {
        state.lock.lock()
        state.pointerCalibrated = cal.calibrated
        state.pointerSpanW = cal.spanW
        state.pointerSpanH = cal.spanH
        state.pointerOriginX = cal.originX
        state.pointerOriginY = cal.originY
        state.lock.unlock()
    }

    private func loadCalibration() {
        guard let data = try? Data(contentsOf: Self.calibrationFileURL),
              let loaded = try? JSONDecoder().decode(PointerCalibration.self, from: data),
              loaded.spanW >= 100 && loaded.spanW <= 5000,
              loaded.spanH >= 100 && loaded.spanH <= 5000,
              abs(loaded.originX) <= 0.25 && abs(loaded.originY) <= 0.25 else {
            syncCalibrationToState()
            return
        }
        let aspectRatio = Double(loaded.spanH) / Double(max(1, loaded.spanW))
        // Invalidate legacy curved top-left corner-arc calibrations (`originX > 0.08`) or negative/skewed origins
        // so flat-bezel anchoring (`originX ∈ [-0.02, 0.08]`, `originY ∈ [-0.05, 0.06]`) immediately takes over (#339/#342/#347).
        if loaded.originX > 0.08 || loaded.originX < -0.02 || loaded.originY < -0.05 || loaded.originY > 0.06 || aspectRatio < 1.35 || aspectRatio > 2.95 {
            let estSpanW = max(140, min(360, loaded.spanW))
            state.lock.lock()
            let lw = Double(max(1, state.logicalWidth))
            let lh = Double(max(1, state.logicalHeight))
            state.lock.unlock()
            let estSpanH = Int((Double(estSpanW) * (lh / lw)).rounded())
            calLock.lock()
            cal = PointerCalibration(
                spanW: estSpanW,
                spanH: max(240, min(900, estSpanH)),
                fineSpanW: nil,
                fineSpanH: nil,
                pulseSpanW: nil,
                pulseSpanH: nil,
                originX: 0.027,
                originY: 0.012,
                seenX: [],
                seenY: [],
                calibrated: false,
                updatedAtMs: 0
            )
            calLock.unlock()
            syncCalibrationToState()
            fputs(String(format: "[hid-calibrate] invalidated legacy corner-arc calibration (old originX=%.4f span=%dx%d ratio=%.2f) -> flat-bezel estimate %dx%d origin=(0.027,0.012)\n", loaded.originX, loaded.spanW, loaded.spanH, aspectRatio, estSpanW, estSpanH), stderr)
            return
        }
        calLock.lock()
        cal = loaded
        calLock.unlock()
        syncCalibrationToState()
        fputs(String(format: "[hid-calibrate] loaded span=%dx%d origin=(%.4f,%.4f) calibrated=%@ seen=(%d,%d)\n", loaded.spanW, loaded.spanH, loaded.originX, loaded.originY, loaded.calibrated ? "true" : "false", loaded.seenX.count, loaded.seenY.count), stderr)
    }

    private func saveCalibration() {
        calLock.lock()
        cal.updatedAtMs = Int64(Date().timeIntervalSince1970 * 1000.0)
        let snapshot = cal
        calLock.unlock()
        syncCalibrationToState()
        let dir = Self.calibrationFileURL.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        if let data = try? JSONEncoder().encode(snapshot) {
            try? data.write(to: Self.calibrationFileURL, options: .atomic)
        }
    }

    private func currentAbortEpoch() -> Int {
        abortLock.lock()
        let v = abortEpoch
        abortLock.unlock()
        return v
    }

    private func isAborted(since epoch: Int) -> Bool {
        return currentAbortEpoch() != epoch
    }

    /// Immediately aborts any in-flight HID gesture/typing loop (<5ms) without waiting on hidQueue,
    /// and schedules an immediate button/key release report.
    func abortCurrentInput() -> Int {
        abortLock.lock()
        abortEpoch &+= 1
        let nextEpoch = abortEpoch
        abortLock.unlock()
        fputs("[hid] Hard abort triggered (epoch=\(nextEpoch))\n", stderr)
        hidQueue.async { [weak self] in
            guard let self, self.intrChannel != nil else { return }
            _ = self.sendMouseRaw(buttons: 0x00, dx: 0, dy: 0)
            _ = self.sendKeyboardRaw(modifiers: 0x00, keycode: 0x00)
        }
        return nextEpoch
    }

    private static var lastDeviceFileURL: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".pilot", isDirectory: true)
            .appendingPathComponent("consumer-bt-device.txt")
    }

    private func loadLastConnectedBtAddress() -> String? {
        guard let raw = try? String(contentsOf: Self.lastDeviceFileURL, encoding: .utf8) else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    private func saveLastConnectedBtAddress(_ address: String?) {
        guard let addr = address?.trimmingCharacters(in: .whitespacesAndNewlines), !addr.isEmpty else { return }
        let dir = Self.lastDeviceFileURL.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try? (addr + "\n").write(to: Self.lastDeviceFileURL, atomically: true, encoding: .utf8)
    }

    // Composite HID Report Descriptor (Proven 2-Report-ID Classic BT HID — #356/#357):
    //   Report ID 1: Standard 8-byte Boot/Report Keyboard
    //   Report ID 2: 3-Button Relative Mouse + Vertical Wheel
    // NOTE: Verified empirically on iPhone 17 Pro (iOS 27.2): adding a 3rd Absolute Mouse collection
    // triggers iOS 27's dual-mouse / BT absolute click drop (clicks ignored on BOTH ID2 & ID3, matching
    // upstream esp32-iphone-agent hid_dual.cpp:18-20 & ptr_mode.h:8-10). Keep ONLY 1 Relative Mouse collection!
    private static let compositeReportDescriptor: [UInt8] = [
        // --- Report ID 1: Keyboard ---
        0x05, 0x01,       // Usage Page (Generic Desktop)
        0x09, 0x06,       // Usage (Keyboard)
        0xA1, 0x01,       // Collection (Application)
        0x85, 0x01,       //   Report ID (1)
        0x05, 0x07,       //   Usage Page (Keyboard/Keypad)
        0x19, 0xE0,       //   Usage Minimum (Left Control)
        0x29, 0xE7,       //   Usage Maximum (Right GUI)
        0x15, 0x00,       //   Logical Minimum (0)
        0x25, 0x01,       //   Logical Maximum (1)
        0x75, 0x01,       //   Report Size (1)
        0x95, 0x08,       //   Report Count (8)
        0x81, 0x02,       //   Input (Data, Var, Abs) - Modifier byte
        0x95, 0x01,       //   Report Count (1)
        0x75, 0x08,       //   Report Size (8)
        0x81, 0x01,       //   Input (Const) - Reserved byte
        0x95, 0x06,       //   Report Count (6)
        0x75, 0x08,       //   Report Size (8)
        0x15, 0x00,       //   Logical Minimum (0)
        0x25, 0x65,       //   Logical Maximum (101)
        0x05, 0x07,       //   Usage Page (Keyboard/Keypad)
        0x19, 0x00,       //   Usage Minimum (0)
        0x29, 0x65,       //   Usage Maximum (101)
        0x81, 0x00,       //   Input (Data, Array) - 6 Keycodes
        0x05, 0x08,       //   Usage Page (LEDs)
        0x19, 0x01,       //   Usage Minimum (Num Lock)
        0x29, 0x05,       //   Usage Maximum (Kana)
        0x95, 0x05,       //   Report Count (5)
        0x75, 0x01,       //   Report Size (1)
        0x91, 0x02,       //   Output (Data, Var, Abs) - 5 LED bits
        0x95, 0x01,       //   Report Count (1)
        0x75, 0x03,       //   Report Size (3)
        0x91, 0x01,       //   Output (Const) - 3 padding bits
        0xC0,             // End Collection

        // --- Report ID 2: Relative Mouse ---
        0x05, 0x01,       // Usage Page (Generic Desktop)
        0x09, 0x02,       // Usage (Mouse)
        0xA1, 0x01,       // Collection (Application)
        0x85, 0x02,       //   Report ID (2)
        0x09, 0x01,       //   Usage (Pointer)
        0xA1, 0x00,       //   Collection (Physical)
        0x05, 0x09,       //     Usage Page (Button)
        0x19, 0x01,       //     Usage Minimum (Button 1)
        0x29, 0x03,       //     Usage Maximum (Button 3)
        0x15, 0x00,       //     Logical Minimum (0)
        0x25, 0x01,       //     Logical Maximum (1)
        0x95, 0x03,       //     Report Count (3)
        0x75, 0x01,       //     Report Size (1)
        0x81, 0x02,       //     Input (Data, Var, Abs)
        0x95, 0x01,       //     Report Count (1)
        0x75, 0x05,       //     Report Size (5)
        0x81, 0x01,       //     Input (Const) - 5 padding bits
        0x05, 0x01,       //     Usage Page (Generic Desktop)
        0x09, 0x30,       //     Usage (X)
        0x09, 0x31,       //     Usage (Y)
        0x09, 0x38,       //     Usage (Wheel)
        0x15, 0x81,       //     Logical Minimum (-127)
        0x25, 0x7F,       //     Logical Maximum (127)
        0x75, 0x08,       //     Report Size (8)
        0x95, 0x03,       //     Report Count (3)
        0x81, 0x06,       //     Input (Data, Var, Rel)
        0xC0,             //   End Collection
        0xC0,             // End Collection
    ]

    init(state: BridgeState, onStateChanged: @escaping () -> Void) {
        self.state = state
        self.onStateChanged = onStateChanged
        super.init()
        state.lock.lock()
        state.pointerMode = pointerMode.rawValue
        state.lock.unlock()
        loadCalibration()
        refreshControllerIdentity()
        startKeepAwakeTimer()
    }

    func markHidActivity() {
        lastHidActivityAt = Date().timeIntervalSince1970
    }

    /// Active-turn Bluetooth keep-awake micro-jiggle (`esp32-iphone-agent` pattern):
    /// Prevents iOS auto-lock during long LLM thinking pauses ONLY while `controlOwner == "agent"`
    /// and `!agentPausedByHuman` and `!btHidSuspended` after >= 16s idle. Zero net cursor drift!
    private func startKeepAwakeTimer() {
        let timer = DispatchSource.makeTimerSource(queue: hidQueue)
        timer.schedule(deadline: .now() + 2.0, repeating: 2.0)
        timer.setEventHandler { [weak self] in
            guard let self, self.intrChannel != nil else { return }
            self.state.lock.lock()
            let activeAgent = self.state.btHidConnected
                && !self.state.btHidSuspended
                && self.state.controlOwner == "agent"
                && !self.state.agentPausedByHuman
            self.state.lock.unlock()
            guard activeAgent else { return }
            let now = Date().timeIntervalSince1970
            let idleSec = now - self.lastHidActivityAt
            guard idleSec >= 16.0 else { return }
            let ep = self.currentAbortEpoch()
            let ok1 = self.sendMouseRaw(buttons: 0, dx: 1, dy: 0)
            usleep(25_000)
            if self.isAborted(since: ep) { return }
            let ok2 = self.sendMouseRaw(buttons: 0, dx: -1, dy: 0)
            if ok1 && ok2 {
                self.lastHidActivityAt = Date().timeIntervalSince1970
                self.keepAwakeJiggleCount += 1
                fputs(String(format: "[hid-keepawake] micro-jiggle (+1,-1) sent (idle=%.1fs, count=%d)\n", idleSec, self.keepAwakeJiggleCount), stderr)
            }
        }
        timer.resume()
        keepAwakeTimer = timer
    }

    func refreshControllerIdentity() {
        if let hc = IOBluetoothHostController.default() {
            let btName = hc.nameAsString() ?? state.macName
            let btAddr = hc.addressAsString() ?? ""
            state.lock.lock()
            state.btName = btName
            state.btAddress = btAddr
            state.lock.unlock()
        }
    }

    func publishHIDServiceIfNeeded() -> Bool {
        if sdpRecord != nil {
            return true
        }
        refreshControllerIdentity()

        let reportData = Data(Self.compositeReportDescriptor)
        let u8: (UInt8) -> [String: Any] = { ["DataElementType": 1, "DataElementSize": 1, "DataElementValue": Int($0)] }
        let u16: (UInt16) -> [String: Any] = { ["DataElementType": 1, "DataElementSize": 2, "DataElementValue": Int($0)] }
        let b: (Bool) -> [String: Any] = { ["DataElementType": 5, "DataElementSize": 1, "DataElementValue": $0] }

        let sdpDict: [String: Any] = [
            "0001 - ServiceClassIDList": [
                IOBluetoothSDPUUID(uuid16: 0x1124)!,
            ],
            "0004 - ProtocolDescriptorList": [
                [IOBluetoothSDPUUID(uuid16: 0x0100)!, u16(0x0011)],
                [IOBluetoothSDPUUID(uuid16: 0x0011)!],
            ],
            "0005 - BrowseGroupList": [
                IOBluetoothSDPUUID(uuid16: 0x1002)!,
            ],
            "0006 - LanguageBaseAttributeIDList": [
                u16(0x656E),
                u16(0x006A),
                u16(0x0100),
            ],
            "0009 - BluetoothProfileDescriptorList": [
                [IOBluetoothSDPUUID(uuid16: 0x1124)!, u16(0x0100)],
            ],
            "000D - AdditionalProtocolDescriptorLists": [
                [
                    [IOBluetoothSDPUUID(uuid16: 0x0100)!, u16(0x0013)],
                    [IOBluetoothSDPUUID(uuid16: 0x0011)!],
                ],
            ],
            "0100 - ServiceName*": "Disbot Keyboard & Mouse",
            "0101 - ServiceDescription*": "Disbot Wireless Input Bridge",
            "0102 - ProviderName*": "Disbot",
            "0200 - HIDDeviceReleaseNumber": u16(0x0201),
            "0201 - HIDParserVersion": u16(0x0111),
            "0202 - HIDDeviceSubclass": u8(0xC0),
            "0203 - HIDCountryCode": u8(0x21),
            "0204 - HIDVirtualCable": b(true),
            "0205 - HIDReconnectInitiate": b(true),
            "0206 - HIDDescriptorList": [
                [u8(0x22), ["DataElementType": 4, "DataElementSize": reportData.count, "DataElementValue": reportData]],
            ],
            "0207 - HIDLANGIDBaseList": [
                [u16(0x0409), u16(0x0100)],
            ],
            "020B - HIDProfileVersion": u16(0x0100),
            "020C - HIDSupervisionTimeout": u16(0x0C80),
            "020D - HIDNormallyConnectable": b(true),
            "020E - HIDBootDevice": b(false),
        ]

        _ = CoreBluetoothClassicL2CAPFix.installOnce()

        if let rec = IOBluetoothSDPServiceRecord.publishedServiceRecord(with: sdpDict) {
            sdpRecord = rec
            notifCtrl = IOBluetoothL2CAPChannel.register(
                forChannelOpenNotifications: self,
                selector: #selector(handleIncomingL2CAP(_:channel:)),
                withPSM: 0x0011,
                direction: kIOBluetoothUserNotificationChannelDirectionAny
            )
            notifIntr = IOBluetoothL2CAPChannel.register(
                forChannelOpenNotifications: self,
                selector: #selector(handleIncomingL2CAP(_:channel:)),
                withPSM: 0x0013,
                direction: kIOBluetoothUserNotificationChannelDirectionAny
            )
            notifDeviceConnect = IOBluetoothDevice.register(
                forConnectNotifications: self,
                selector: #selector(handleDeviceACLConnected(_:device:))
            )
            fputs("[hid] Published SDP 0x1124 (2-Report-ID Proven Composite: Kbd+RelMouse, desc=\(reportData.count)B, rel=0x0201) + registered L2CAP (0x0011/0x0013) + ACL connect notifications (l2capShim=\(CoreBluetoothClassicL2CAPFix.isInstalled))\n", stderr)
            state.lock.lock()
            state.hidPublished = true
            state.lock.unlock()
            onStateChanged()
            return true
        }
        return false
    }

    func pauseOutboundReconnect(seconds: Double) {
        outboundLock.lock()
        pausedOutboundUntil = max(pausedOutboundUntil, Date().timeIntervalSince1970 + seconds)
        outboundLock.unlock()
    }

    func setDiscoverableOnly(_ enable: Bool) {
        _ = publishHIDServiceIfNeeded()
        if enable {
            let ok = BluetoothDiscoverableBridge.setDiscoverable(true)
            state.lock.lock()
            state.btDiscoverable = ok
            state.lock.unlock()
            armDiscoverableSafetyTimer(seconds: 600)
            onStateChanged()
        } else {
            stopDiscoverable()
        }
    }

    func prepare(enableDiscoverable: Bool, cleanStale: Bool, targetDeviceName: String?) {
        _ = publishHIDServiceIfNeeded()

        if cleanStale {
            _ = cleanStalePairing(targetDeviceName: targetDeviceName, forceSavedAndDisconnectedPhones: true)
        }

        if enableDiscoverable {
            let ok = BluetoothDiscoverableBridge.setDiscoverable(true)
            state.lock.lock()
            state.btDiscoverable = ok
            state.lock.unlock()
            armDiscoverableSafetyTimer(seconds: 600)
            onStateChanged()
        }

        // For already-paired iPhones, also proactively initiate outbound HID L2CAP (0x0011 -> 0x0013)
        // so the user doesn't have to fight iOS "我的设备" reconnect timeouts.
        if !cleanStale {
            attemptOutboundHIDConnect(targetQuery: targetDeviceName, reason: "prepare", force: true)
        }
    }

    private func candidatePairedPhones(preferredDevice: IOBluetoothDevice?, targetQuery: String?) -> [IOBluetoothDevice] {
        var result: [IOBluetoothDevice] = []
        var seen = Set<String>()
        func addIfNew(_ dev: IOBluetoothDevice?) {
            guard let dev, dev.isPaired(), let addr = dev.addressString?.lowercased(), !addr.isEmpty else { return }
            if seen.insert(addr).inserted {
                result.append(dev)
            }
        }

        if let pref = preferredDevice {
            addIfNew(pref)
        }

        guard let paired = IOBluetoothDevice.pairedDevices() as? [IOBluetoothDevice] else {
            return result
        }

        // 1. Last successfully connected HID iPhone
        if let savedAddr = loadLastConnectedBtAddress()?.lowercased() {
            for dev in paired where (dev.addressString ?? "").lowercased() == savedAddr {
                addIfNew(dev)
            }
        }

        // 2. Specific target name/address if provided and non-generic
        let q = targetQuery?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        if !q.isEmpty && q != "iphone" {
            for dev in paired {
                let name = (dev.name ?? "").lowercased()
                let addr = (dev.addressString ?? "").lowercased()
                if name == q || name.contains(q) || addr == q {
                    addIfNew(dev)
                }
            }
        }

        // 3. Any paired Phone (CoD major class == 2 = kBluetoothDeviceClassMajorPhone)
        for dev in paired where dev.deviceClassMajor == 2 {
            addIfNew(dev)
        }
        return result
    }

    func attemptOutboundHIDConnect(
        preferredDevice: IOBluetoothDevice? = nil,
        targetQuery: String? = nil,
        reason: String,
        force: Bool = false
    ) {
        if ProcessInfo.processInfo.environment["DISBOT_CONSUMER_NO_AUTOCONNECT"] == "1" {
            return
        }
        state.lock.lock()
        let alreadyConnected = state.btHidConnected
        state.lock.unlock()
        if alreadyConnected {
            return
        }

        let now = Date().timeIntervalSince1970
        let isCtkdOrManual = reason.hasPrefix("ble-ctkd") || reason == "http-connect"
        outboundLock.lock()
        if !isCtkdOrManual && now < pausedOutboundUntil {
            outboundLock.unlock()
            return
        }
        if isOutboundConnecting || (!force && (now - lastOutboundAttemptAt) < 4.0) {
            outboundLock.unlock()
            return
        }
        isOutboundConnecting = true
        lastOutboundAttemptAt = now
        outboundLock.unlock()

        let candidates = candidatePairedPhones(preferredDevice: preferredDevice, targetQuery: targetQuery)
        guard let dev = candidates.first, let devAddr = dev.addressString, !devAddr.isEmpty else {
            outboundLock.lock()
            isOutboundConnecting = false
            outboundLock.unlock()
            return
        }

        let devAddrLower = devAddr.lowercased()
        outboundLock.lock()
        let priorFailures = outboundFailureCounts[devAddrLower] ?? 0
        outboundLock.unlock()
        if !isCtkdOrManual && priorFailures >= 3 {
            fputs("[hid] Suppressing dead outbound reconnect for \(devAddr) (\(priorFailures) consecutive failures; asymmetric stale bond suspected)\n", stderr)
            outboundLock.lock()
            isOutboundConnecting = false
            outboundLock.unlock()
            return
        }

        let devName = dev.name ?? devAddr
        let resetStale = (reason != "acl-connect")
        fputs("[hid] Auto-connect (\(reason)): non-blocking CoreBluetooth outbound HID 0x0011 -> 0x0013 to \(devName) (\(devAddr))...\n", stderr)
        _ = CoreBluetoothClassicL2CAPFix.requestACLAndOpenPSM(
            address: devAddr,
            psm: 0x0011,
            resetStaleACLIfConnected: resetStale,
            shouldAbort: { [weak self] in
                guard let self else { return true }
                return self.ctrlChannel != nil || self.intrChannel != nil
            }
        )

        // Release guard after 2.0s for CTKD/manual probes (so +0.8s, +3.2s, +6.0s retries aren't swallowed!)
        // or 4.5s for background reconnects. Don't penalize stale-bond failure counter during initial CTKD probes.
        let lockReleaseSec: Double = isCtkdOrManual ? 2.0 : 4.5
        DispatchQueue.main.asyncAfter(deadline: .now() + lockReleaseSec) { [weak self] in
            guard let self else { return }
            self.outboundLock.lock()
            self.isOutboundConnecting = false
            if self.intrChannel == nil && !isCtkdOrManual {
                let nextFails = (self.outboundFailureCounts[devAddrLower] ?? 0) + 1
                self.outboundFailureCounts[devAddrLower] = nextFails
                if nextFails == 3 {
                    fputs("[hid] Marked \(devAddr) as stale after 3 consecutive failed PSM 0x0011 attempts; pausing automatic reconnect spam.\n", stderr)
                }
            }
            self.outboundLock.unlock()
        }
    }

    @objc private func handleDeviceACLConnected(_ notif: IOBluetoothUserNotification, device: IOBluetoothDevice) {
        // Only act on paired phones (CoD major class == 2); ignore AirPods/keyboards/mice
        guard device.isPaired(), device.deviceClassMajor == 2 else { return }
        outboundLock.lock()
        let paused = Date().timeIntervalSince1970 < pausedOutboundUntil
        let fails = outboundFailureCounts[(device.addressString ?? "").lowercased()] ?? 0
        outboundLock.unlock()
        if paused || fails >= 3 { return }
        let devName = device.name ?? device.addressString ?? "iPhone"
        fputs("[hid] Paired phone ACL connected: \(devName) (\(device.addressString ?? "")); waiting 250ms for incoming HID before outbound reconnect...\n", stderr)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            guard let self else { return }
            if self.ctrlChannel == nil || self.intrChannel == nil {
                self.attemptOutboundHIDConnect(preferredDevice: device, reason: "acl-connect", force: true)
            }
        }
    }

    func stopDiscoverable() {
        discoverableTimer?.cancel()
        discoverableTimer = nil
        _ = BluetoothDiscoverableBridge.setDiscoverable(false)
        state.lock.lock()
        state.btDiscoverable = false
        state.lock.unlock()
        onStateChanged()
    }

    private func armDiscoverableSafetyTimer(seconds: Int) {
        discoverableTimer?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: DispatchQueue.main)
        timer.schedule(deadline: .now() + .seconds(seconds))
        timer.setEventHandler { [weak self] in
            self?.stopDiscoverable()
        }
        timer.resume()
        discoverableTimer = timer
    }

    @discardableResult
    func cleanStalePairing(targetDeviceName: String?, forceSavedAndDisconnectedPhones: Bool = false) -> [String] {
        var removed: [String] = []
        let savedAddr = loadLastConnectedBtAddress()?.lowercased()
        let query = targetDeviceName?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        state.lock.lock()
        let hidLive = state.btHidConnected
        let peerName = (state.peerDeviceName ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        state.lock.unlock()

        if let paired = IOBluetoothDevice.pairedDevices() as? [IOBluetoothDevice] {
            let selLinkKey = NSSelectorFromString("removeLinkKey")
            let selForce = NSSelectorFromString("forceRemove")
            let selRemove = NSSelectorFromString("remove")

            for dev in paired {
                let name = (dev.name ?? "").lowercased()
                let addr = (dev.addressString ?? "").lowercased()
                let isDisconnected = !dev.isConnected()

                let matchesQuery = !query.isEmpty && query != "iphone" && (name == query || name.contains(query) || addr == query)
                let matchesPeer = !peerName.isEmpty && peerName != "iphone" && (name == peerName || name.contains(peerName))
                let matchesSaved = !hidLive && savedAddr != nil && !savedAddr!.isEmpty && addr == savedAddr
                let matchesDisconnectedPhone = forceSavedAndDisconnectedPhones && !hidLive && isDisconnected &&
                    (dev.deviceClassMajor == 0x02 || name.contains("iphone") || name.contains("phone"))

                if matchesQuery || matchesPeer || matchesSaved || matchesDisconnectedPhone {
                    fputs("[hid] Purging stale Mac Bluetooth bond: '\(dev.name ?? "")' (\(dev.addressString ?? "")) [br/le removeLinkKey+forceRemove+remove]\n", stderr)
                    if dev.responds(to: selLinkKey) { _ = dev.perform(selLinkKey) }
                    if dev.responds(to: selForce) { _ = dev.perform(selForce) }
                    if dev.responds(to: selRemove) { _ = dev.perform(selRemove) }
                    removed.append("\(dev.name ?? "unknown") (\(dev.addressString ?? ""))")
                }
            }
        }

        if !hidLive && (forceSavedAndDisconnectedPhones || savedAddr != nil) {
            try? FileManager.default.removeItem(at: Self.lastDeviceFileURL)
        }
        outboundLock.lock()
        outboundFailureCounts.removeAll()
        outboundLock.unlock()
        return removed
    }

    func shutdown() {
        keepAwakeTimer?.cancel()
        keepAwakeTimer = nil
        discoverableTimer?.cancel()
        discoverableTimer = nil
        _ = BluetoothDiscoverableBridge.setDiscoverable(false)
        ctrlChannel?.close()
        intrChannel?.close()
        ctrlChannel = nil
        intrChannel = nil
        notifCtrl?.unregister()
        notifIntr?.unregister()
        notifDeviceConnect?.unregister()
        notifCtrl = nil
        notifIntr = nil
        notifDeviceConnect = nil
        sdpRecord?.remove()
        sdpRecord = nil
        state.lock.lock()
        state.btDiscoverable = false
        state.hidPublished = false
        state.btHidConnected = false
        state.btConnectedDeviceName = nil
        state.lock.unlock()
    }

    @objc private func handleIncomingL2CAP(_ notif: IOBluetoothUserNotification, channel: IOBluetoothL2CAPChannel) {
        attachL2CAPChannel(channel, source: "notification")
    }

    private func attachL2CAPChannel(_ channel: IOBluetoothL2CAPChannel, source: String) {
        if channel.psm == 0x0011 && ctrlChannel === channel { return }
        if channel.psm == 0x0013 && intrChannel === channel { return }
        if channel.psm == 0x0011, let existing = ctrlChannel, existing.psm == 0x0011, source == "notification" {
            // Avoid clobbering an already-attached outbound channel from the same device
            if existing.device?.addressString == channel.device?.addressString { return }
        }
        if channel.psm == 0x0013, let existing = intrChannel, existing.psm == 0x0013, source == "notification" {
            if existing.device?.addressString == channel.device?.addressString { return }
        }

        let devName = channel.device?.name ?? channel.device?.addressString ?? "iPhone"
        fputs("[hid] Attached L2CAP channel (source=\(source)) psm=0x\(String(format: "%04X", channel.psm)) incoming=\(channel.isIncoming()) device=\(devName)\n", stderr)
        channel.setDelegate(self)
        if channel.psm == 0x0011 {
            ctrlChannel = channel
        } else if channel.psm == 0x0013 {
            intrChannel = channel
            posUnits = nil
            movesSinceHome = 0
            outboundLock.lock()
            outboundFailureCounts.removeAll()
            outboundLock.unlock()
        }

        saveLastConnectedBtAddress(channel.device?.addressString)

        let bothReady = (intrChannel != nil)
        state.lock.lock()
        state.btHidConnected = bothReady
        state.btConnectedDeviceName = devName
        state.lock.unlock()

        // Automatically disable Discoverable once both Control (0x11) and Interrupt (0x13) attach
        if ctrlChannel != nil && intrChannel != nil {
            fputs("[hid] Both Control (0x0011) and Interrupt (0x0013) L2CAP channels connected to \(devName); disabling Discoverable.\n", stderr)
            stopDiscoverable()
        } else {
            // If outbound Control (0x0011) just attached and Interrupt (0x0013) is not open yet, open 0x0013 immediately!
            if channel.psm == 0x0011 && !channel.isIncoming() && intrChannel == nil,
               let addr = channel.device?.addressString, !addr.isEmpty {
                fputs("[hid] Outbound Control (0x0011) attached; opening Interrupt (0x0013) for \(devName)...\n", stderr)
                _ = CoreBluetoothClassicL2CAPFix.openPSMImmediately(address: addr, psm: 0x0013)
            }
            onStateChanged()
        }
    }

    func l2capChannelOpenComplete(_ l2capChannel: IOBluetoothL2CAPChannel!, status error: IOReturn) {
        let psm = l2capChannel?.psm ?? 0
        fputs("[hid] l2capChannelOpenComplete psm=0x\(String(format: "%04X", psm)) status=\(error)\n", stderr)
    }

    func l2capChannelData(_ l2capChannel: IOBluetoothL2CAPChannel!, data dataPointer: UnsafeMutableRawPointer!, length dataLength: Int) {
        guard dataLength >= 1, let ptr = dataPointer else { return }
        let bytes = UnsafeBufferPointer(start: ptr.assumingMemoryBound(to: UInt8.self), count: dataLength)
        let header = bytes[0]

        // Interrupt channel (0x0013): host may send Output reports (e.g. keyboard LEDs 0xA2 0x01 <leds>)
        if l2capChannel.psm == 0x0013 {
            return
        }
        guard l2capChannel.psm == 0x0011 else { return }

        let msgType = (header >> 4) & 0x0F
        let param = header & 0x0F
        fputs("[hid] Control RX hdr=0x\(String(format: "%02X", header)) msgType=0x\(String(format: "%X", msgType)) param=0x\(String(format: "%X", param)) len=\(dataLength)\n", stderr)
        switch msgType {
        case 0x01: // HID_CONTROL (NOP=0, HARD_RESET=1, SOFT_RESET=2, SUSPEND=3, EXIT_SUSPEND=4, VIRTUAL_CABLE_UNPLUG=5)
            fputs("[hid] Control HID_CONTROL param=0x\(String(format: "%X", param))\n", stderr)
            if param == 0x03 || param == 0x04 {
                state.lock.lock()
                state.btHidSuspended = (param == 0x03)
                state.lock.unlock()
            }
        case 0x04: // GET_REPORT -> respond with DATA | reportType + [reportId, ...zero payload]
            let reportType = param & 0x03
            let reportId: UInt8 = dataLength >= 2 ? bytes[1] : 0x01
            let dataHdr: UInt8 = 0xA0 | (reportType == 0 ? 0x01 : reportType)
            var resp: [UInt8]
            if reportType == 0x02 { // OUTPUT (LED byte)
                resp = [dataHdr, reportId, 0x00]
            } else if reportId == 0x02 { // Mouse INPUT (4 bytes)
                resp = [dataHdr, 0x02, 0x00, 0x00, 0x00, 0x00]
            } else { // Keyboard INPUT (8 bytes)
                resp = [dataHdr, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
            }
            let rc = l2capChannel.writeSync(&resp, length: UInt16(resp.count))
            if rc != kIOReturnSuccess {
                fputs("[hid] Control GET_REPORT writeSync failed rc=\(rc)\n", stderr)
            }
        case 0x05, 0x07, 0x09: // SET_REPORT, SET_PROTOCOL, SET_IDLE -> HANDSHAKE Successful (0x00)
            var ack: [UInt8] = [0x00]
            let rc = l2capChannel.writeSync(&ack, length: UInt16(ack.count))
            if rc != kIOReturnSuccess {
                fputs("[hid] Control ACK writeSync failed rc=\(rc)\n", stderr)
            }
        case 0x06: // GET_PROTOCOL -> DATA|OTHER (0xA0) + Report Protocol (0x01)
            var resp: [UInt8] = [0xA0, 0x01]
            _ = l2capChannel.writeSync(&resp, length: UInt16(resp.count))
        case 0x08: // GET_IDLE -> DATA|OTHER (0xA0) + Idle Rate (0x00)
            var resp: [UInt8] = [0xA0, 0x00]
            _ = l2capChannel.writeSync(&resp, length: UInt16(resp.count))
        default:
            var unsupported: [UInt8] = [0x03] // HANDSHAKE ERR_UNSUPPORTED_REQUEST
            _ = l2capChannel.writeSync(&unsupported, length: UInt16(unsupported.count))
        }
    }

    func l2capChannelClosed(_ l2capChannel: IOBluetoothL2CAPChannel!) {
        let psm = l2capChannel?.psm ?? 0
        fputs("[hid] L2CAP channel closed psm=0x\(String(format: "%04X", psm))\n", stderr)
        if l2capChannel === ctrlChannel {
            ctrlChannel = nil
        }
        if l2capChannel === intrChannel {
            intrChannel = nil
            posUnits = nil
            movesSinceHome = 0
            lastVerifiedNorm = nil
            lastVerifiedTime = 0
            stopHumanPacerLocked()
        }
        let stillConnected = (intrChannel != nil)
        state.lock.lock()
        state.btHidConnected = stillConnected
        if !stillConnected {
            state.btConnectedDeviceName = nil
        }
        state.lock.unlock()
        onStateChanged()
    }

    // MARK: - HID Report Senders

    private var lastWriteRc: IOReturn = kIOReturnSuccess

    private func sendInterruptReport(_ bytes: [UInt8]) -> Bool {
        guard let ch = intrChannel else {
            lastWriteRc = kIOReturnNotOpen
            return false
        }
        var buf = bytes
        let rc = ch.writeSync(&buf, length: UInt16(buf.count))
        lastWriteRc = rc
        if rc != kIOReturnSuccess {
            fputs("[hid] Interrupt writeSync failed rc=0x\(String(format: "%08X", UInt32(bitPattern: rc))) len=\(buf.count)\n", stderr)
            return false
        }
        return true
    }

    private func sendMouseRaw(buttons: UInt8, dx: Int8, dy: Int8, wheel: Int8 = 0) -> Bool {
        let packet: [UInt8] = [
            0xA1, // HIDP DATA | INPUT
            0x02, // Report ID 2 (Relative Mouse)
            buttons,
            UInt8(bitPattern: dx),
            UInt8(bitPattern: dy),
            UInt8(bitPattern: wheel),
        ]
        return sendInterruptReport(packet)
    }

    private func sendAbsoluteRaw(buttons: UInt8, absX: UInt16, absY: UInt16, wheel: Int8 = 0) -> Bool {
        let packet: [UInt8] = [
            0xA1, // HIDP DATA | INPUT
            0x03, // Report ID 3 (16-bit Absolute Pointer 0..32767)
            buttons,
            UInt8(absX & 0xFF),
            UInt8((absX >> 8) & 0xFF),
            UInt8(absY & 0xFF),
            UInt8((absY >> 8) & 0xFF),
            UInt8(bitPattern: wheel),
        ]
        lastAbsX = absX
        lastAbsY = absY
        return sendInterruptReport(packet)
    }

    private func currentPointerMode() -> PointerMode {
        calLock.lock()
        let m = pointerMode
        calLock.unlock()
        return m
    }

    func setPointerMode(_ raw: String) -> (ok: Bool, mode: String) {
        let lower = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard let parsed = PointerMode(rawValue: lower) else {
            return (false, currentPointerMode().rawValue)
        }
        calLock.lock()
        pointerMode = parsed
        calLock.unlock()
        state.lock.lock()
        state.pointerMode = parsed.rawValue
        state.lock.unlock()
        fputs("[hid-abs] pointerMode switched -> \(parsed.rawValue)\n", stderr)
        return (true, parsed.rawValue)
    }

    private func normToAbs16(normX: Double, normY: Double) -> (UInt16, UInt16) {
        calLock.lock()
        let sx = absScaleX
        let sy = absScaleY
        let ox = absOffsetX
        let oy = absOffsetY
        calLock.unlock()
        let cx = max(0.0, min(1.0, normX * sx + ox))
        let cy = max(0.0, min(1.0, normY * sy + oy))
        let ax = UInt16(max(0, min(32767, Int((cx * 32767.0).rounded()))))
        let ay = UInt16(max(0, min(32767, Int((cy * 32767.0).rounded()))))
        return (ax, ay)
    }

    @discardableResult
    private func sendAbsoluteMove(normX: Double, normY: Double, buttons: UInt8 = 0, wheel: Int8 = 0) -> Bool {
        let clampedX = max(0.0, min(1.0, normX))
        let clampedY = max(0.0, min(1.0, normY))
        let (ax, ay) = normToAbs16(normX: clampedX, normY: clampedY)
        let ok = sendAbsoluteRaw(buttons: buttons, absX: ax, absY: ay, wheel: wheel)
        lastAbsNorm = (clampedX, clampedY)
        let u = targetUnitsFor(normX: clampedX, normY: clampedY)
        posUnits = (u.tx, u.ty)
        return ok
    }

    /// Press according to active absolute/hybrid strategy (#352):
    /// - `pure_abs`: ID3(btn=0, X, Y) -> 8ms -> ID3(btn=1, X, Y)
    /// - `hybrid`: ID3(btn=0, X, Y) -> 6ms -> ID2(btn=1, 0, 0)
    /// - `hybrid_nudge`: ID3(btn=0, X, Y) -> 6ms -> ID2(btn=0, +1, 0) -> 4ms -> ID2(btn=1, -1, 0)
    private func sendHybridPress(mode: PointerMode, normX: Double, normY: Double) -> Bool {
        let okMove = sendAbsoluteMove(normX: normX, normY: normY, buttons: 0)
        switch mode {
        case .pureAbs:
            usleep(8_000)
            let okDown = sendAbsoluteMove(normX: normX, normY: normY, buttons: 0x01)
            return okMove && okDown
        case .hybrid:
            usleep(6_000)
            let okDown = sendMouseRaw(buttons: 0x01, dx: 0, dy: 0)
            return okMove && okDown
        case .hybridNudge:
            usleep(6_000)
            _ = sendMouseRaw(buttons: 0x00, dx: 1, dy: 0)
            usleep(4_000)
            let okDown = sendMouseRaw(buttons: 0x01, dx: -1, dy: 0)
            return okMove && okDown
        case .relative:
            return sendMouseRaw(buttons: 0x01, dx: 0, dy: 0)
        }
    }

    private func sendHybridRelease(mode: PointerMode, normX: Double, normY: Double) -> Bool {
        switch mode {
        case .pureAbs:
            return sendAbsoluteMove(normX: normX, normY: normY, buttons: 0x00)
        case .hybrid, .hybridNudge:
            let okRel = sendMouseRaw(buttons: 0x00, dx: 0, dy: 0)
            return okRel
        case .relative:
            return sendMouseRaw(buttons: 0x00, dx: 0, dy: 0)
        }
    }

    private func sendAbsoluteClick(mode: PointerMode, normX: Double, normY: Double, holdUs: useconds_t = 35_000) -> Bool {
        let okDown = sendHybridPress(mode: mode, normX: normX, normY: normY)
        usleep(holdUs)
        let okUp = sendHybridRelease(mode: mode, normX: normX, normY: normY)
        return okDown && okUp
    }

    private func sendKeyboardRaw(modifiers: UInt8, keycode: UInt8) -> Bool {
        let packet: [UInt8] = [
            0xA1, // HIDP DATA | INPUT
            0x01, // Report ID 1 (Keyboard)
            modifiers,
            0x00,
            keycode, 0x00, 0x00, 0x00, 0x00, 0x00,
        ]
        return sendInterruptReport(packet)
    }

    private func tapKey(modifiers: UInt8, keycode: UInt8, fast: Bool = true) -> Bool {
        let downUs: useconds_t = fast ? 9_000 : 18_000
        let upUs: useconds_t = fast ? 9_000 : 14_000
        let ok1 = sendKeyboardRaw(modifiers: modifiers, keycode: keycode)
        usleep(downUs)
        let ok2 = sendKeyboardRaw(modifiers: 0, keycode: 0)
        usleep(upUs)
        return ok1 && ok2
    }

    private static let pointerScale: Double = {
        if let raw = ProcessInfo.processInfo.environment["DISBOT_HID_POINTER_SCALE"],
           let val = Double(raw), val >= 0.5, val <= 2.5 {
            return val
        }
        // Calibrated for iOS 27 AssistiveTouch relative HID pointer (~0.875x compression -> ~1.14x scale)
        return 1.14
    }()

    private static func transliterateToAsciiPinyin(_ text: String) -> String {
        let latin = text.applyingTransform(.toLatin, reverse: false) ?? text
        let stripped = latin.applyingTransform(.stripCombiningMarks, reverse: false) ?? latin
        let condensed = stripped.replacingOccurrences(of: " ", with: "")
        return String(condensed.unicodeScalars.filter { $0.isASCII })
    }

    /// Flat-Bezel Home (`~180 ms` total, #339 + #342):
    /// Avoids the iPhone 17 Pro ~60pt rounded top-left corner arc (`x ≈ 0.15`) and Control Center top-right notch,
    /// using TRUE LINEAR speed (`5u @ 6ms`, `<= 833 u/s`) for the `+50` right escape and `+50` down step so
    /// iOS pointer acceleration NEVER inflates `posY = 50`!
    /// 1) Push LEFT (`-127 × 14 @ 2.2ms`) -> clears right side (never hits Control Center)
    /// 2) Step RIGHT (`+50` linear units @ `5u/6ms`) -> center-left under the FLAT top bezel
    /// 3) Push UP (`-127 × 14 @ 2.2ms`) -> slams squarely on the FLAT top bezel (`posY = 0`, `trueTopY ≈ 0.012`)
    /// 4) Step DOWN (`+50` linear units @ `5u/6ms`) -> drops to `y ≈ 0.13`, safely below the rounded corner arc
    /// 5) Push LEFT (`-127 × 14 @ 2.2ms`) -> slams squarely on the FLAT left bezel (`posX = 0`, `posY = 50`, `trueLeftX ≈ 0.027`)
    private func flatBezelHome(abortEpoch epoch: Int? = nil) {
        lastVerifiedNorm = nil
        lastVerifiedTime = 0
        for _ in 0..<14 {
            if let ep = epoch, isAborted(since: ep) { return }
            _ = sendMouseRaw(buttons: 0, dx: -127, dy: 0)
            usleep(2_200)
        }
        sendPacedDelta(dx: 50.0, dy: 0.0, buttons: 0, maxStep: 5.0, stepDelayUs: 6_500, abortEpoch: epoch)
        usleep(22_000)
        for _ in 0..<14 {
            if let ep = epoch, isAborted(since: ep) { return }
            _ = sendMouseRaw(buttons: 0, dx: 0, dy: -127)
            usleep(2_200)
        }
        sendPacedDelta(dx: 0.0, dy: 50.0, buttons: 0, maxStep: 5.0, stepDelayUs: 6_500, abortEpoch: epoch)
        usleep(22_000)
        for _ in 0..<14 {
            if let ep = epoch, isAborted(since: ep) { return }
            _ = sendMouseRaw(buttons: 0, dx: -127, dy: 0)
            usleep(2_200)
        }
        posUnits = (0, 50)
        movesSinceHome = 0
        usleep(14_000)
    }

    private func homeCursorToTopLeft(abortEpoch epoch: Int? = nil) {
        flatBezelHome(abortEpoch: epoch)
    }

    private func stopHumanPacerLocked() {
        humanPointerLock.lock()
        humanTargetUnits = nil
        humanTargetNorm = nil
        humanDragLastNorm = nil
        humanDesiredButtons = 0
        humanAppliedButtons = 0
        humanNeedsFastHome = false
        humanPendingWheel = 0
        humanEdgeClampX = 0
        humanEdgeClampY = 0
        humanIdleTicks = 0
        humanDeltaAccumX = 0.0
        humanDeltaAccumY = 0.0
        humanDeltaButtons = 0
        humanDeltaButtonsDirty = false
        humanDeltaDrainActive = false
        if let timer = humanPacerTimer {
            timer.cancel()
            humanPacerTimer = nil
        }
        humanPacerRunning = false
        humanPointerLock.unlock()
    }

    /// Thread-safe projection of normalized `(x, y)` -> calibrated flat-bezel HID units (safe to call off `hidQueue`).
    private func targetUnitsThreadSafe(normX: Double, normY: Double) -> (tx: Int, ty: Int) {
        calLock.lock()
        let c = cal
        calLock.unlock()
        let nx = max(0.0, min(1.0, normX))
        let ny = max(0.0, min(1.0, normY))
        let fx = max(0.0, min(1.0, fixAxis(nx, samples: c.seenX)))
        let fy = max(0.0, min(1.0, fixAxis(ny, samples: c.seenY)))
        let tx = Int(((fx - c.originX) * Double(c.spanW)).rounded())
        let ty = Int(((fy - c.originY) * Double(c.spanH)).rounded())
        return (tx, ty)
    }

    private func ensureHumanPacerStartedLocked() {
        if humanPacerRunning && humanPacerTimer != nil { return }
        let timer = DispatchSource.makeTimerSource(flags: [], queue: hidQueue)
        timer.schedule(deadline: .now(), repeating: .milliseconds(4), leeway: .milliseconds(1))
        timer.setEventHandler { [weak self] in
            self?.humanPacerTickOnHidQueue()
        }
        humanPacerTimer = timer
        humanPacerRunning = true
        timer.resume()
    }

    /// 250Hz (`4ms`) non-blocking human pointer pacer running strictly serialized on `hidQueue`.
    /// Drains `posUnits -> humanTargetUnits` using small linear diagonal steps (`<= 7` units/tick)
    /// staying inside iOS's linear non-accelerated pointer regime while preserving `buttons` for live drag!
    private func humanPacerTickOnHidQueue() {
        guard intrChannel != nil else {
            stopHumanPacerLocked()
            return
        }

        let mode = currentPointerMode()

        humanPointerLock.lock()
        let lastHttpAt = lastHumanHttpInputAt
        let needsHome = humanNeedsFastHome
        let target = humanTargetUnits
        let targetNorm = humanTargetNorm
        let desiredButtons = humanDesiredButtons
        let appliedButtons = humanAppliedButtons
        let pendingWheel = humanPendingWheel
        let clampX = humanEdgeClampX
        let clampY = humanEdgeClampY
        if needsHome {
            humanNeedsFastHome = false
        }
        humanPointerLock.unlock()

        // Hard 250ms Dead-Man Watchdog (#374):
        // `lastHumanHttpInputAt` is ONLY stamped inside HTTP POST /hid/pointer, never inside the pacer.
        // If >250ms elapsed with no HTTP pointer input, unconditionally zero any residual motion & suspend pacer!
        if lastHttpAt == 0 || (CFAbsoluteTimeGetCurrent() - lastHttpAt) > 0.25 {
            humanPointerLock.lock()
            humanTargetUnits = nil
            humanTargetNorm = nil
            humanPendingWheel = 0
            humanEdgeClampX = 0
            humanEdgeClampY = 0
            humanNeedsFastHome = false
            if let timer = humanPacerTimer {
                timer.cancel()
                humanPacerTimer = nil
            }
            humanPacerRunning = false
            humanPointerLock.unlock()
            return
        }

        // Absolute / Hybrid Pacer Fast Path (#352):
        // - Hover (`buttons == 0`): 1 instant Report ID 3 packet (0 homing, 0 stepping, 0 drift!)
        // - Live Drag (`buttons == 1`): ID3 in `pure_abs`, OR smooth ID2 relative deltas from `humanDragLastNorm` in `hybrid` / `hybrid_nudge`!
        if mode != .relative {
            var didSendAbs = false
            var wheelNow: Int8 = 0
            if pendingWheel != 0 {
                let clamped = max(-5, min(5, pendingWheel))
                wheelNow = Int8(clamped)
                humanPointerLock.lock()
                humanPendingWheel -= clamped
                humanPointerLock.unlock()
            }

            if let tn = targetNorm {
                if desiredButtons == 0 {
                    let (ax, ay) = normToAbs16(normX: tn.x, normY: tn.y)
                    if ax != lastAbsX || ay != lastAbsY || wheelNow != 0 || appliedButtons != 0 {
                        if appliedButtons != 0 {
                            _ = sendHybridRelease(mode: mode, normX: tn.x, normY: tn.y)
                            _ = sendMouseRaw(buttons: 0, dx: 0, dy: 0)
                            _ = sendAbsoluteMove(normX: tn.x, normY: tn.y, buttons: 0, wheel: wheelNow)
                        } else {
                            _ = sendAbsoluteMove(normX: tn.x, normY: tn.y, buttons: 0, wheel: wheelNow)
                        }
                        humanPointerLock.lock()
                        humanAppliedButtons = 0
                        humanDragLastNorm = nil
                        humanIdleTicks = 0
                        humanPointerLock.unlock()
                        didSendAbs = true
                    }
                } else {
                    // Active drag (`buttons == 1`)
                    if mode == .pureAbs {
                        let (ax, ay) = normToAbs16(normX: tn.x, normY: tn.y)
                        if ax != lastAbsX || ay != lastAbsY || appliedButtons != 1 || wheelNow != 0 {
                            _ = sendAbsoluteMove(normX: tn.x, normY: tn.y, buttons: 0x01, wheel: wheelNow)
                            humanPointerLock.lock()
                            humanAppliedButtons = 0x01
                            humanDragLastNorm = tn
                            humanIdleTicks = 0
                            humanPointerLock.unlock()
                            didSendAbs = true
                        }
                    } else {
                        // Hybrid drag: stream smooth Report ID 2 relative deltas from `humanDragLastNorm`
                        // so dragging/scrolling works even if iOS ignores held buttons on Report ID 3!
                        let prev = humanDragLastNorm ?? lastAbsNorm
                        calLock.lock()
                        let sw = Double(max(100, cal.spanW))
                        let sh = Double(max(120, cal.spanH))
                        calLock.unlock()
                        let dxTotal = (tn.x - prev.x) * sw
                        let dyTotal = (tn.y - prev.y) * sh
                        let dist = hypot(dxTotal, dyTotal)
                        if dist >= 0.75 || appliedButtons != 1 || wheelNow != 0 {
                            let maxStep = 7.0
                            let stepX: Double
                            let stepY: Double
                            if dist <= maxStep {
                                stepX = dxTotal
                                stepY = dyTotal
                            } else {
                                let sc = maxStep / dist
                                stepX = dxTotal * sc
                                stepY = dyTotal * sc
                            }
                            let ix = Int8(max(-7, min(7, Int(stepX.rounded()))))
                            let iy = Int8(max(-7, min(7, Int(stepY.rounded()))))
                            if appliedButtons != 1 {
                                _ = sendHybridPress(mode: mode, normX: prev.x, normY: prev.y)
                            }
                            if ix != 0 || iy != 0 || wheelNow != 0 {
                                _ = sendMouseRaw(buttons: 0x01, dx: ix, dy: iy, wheel: wheelNow)
                            }
                            let nextNorm = (
                                x: max(0.0, min(1.0, prev.x + Double(ix) / sw)),
                                y: max(0.0, min(1.0, prev.y + Double(iy) / sh))
                            )
                            lastAbsNorm = nextNorm
                            humanPointerLock.lock()
                            humanDragLastNorm = nextNorm
                            humanAppliedButtons = 0x01
                            humanIdleTicks = 0
                            humanPointerLock.unlock()
                            didSendAbs = true
                        }
                    }
                }
            } else if wheelNow != 0 {
                _ = sendMouseRaw(buttons: desiredButtons, dx: 0, dy: 0, wheel: wheelNow)
                humanPointerLock.lock()
                humanIdleTicks = 0
                humanPointerLock.unlock()
                didSendAbs = true
            }

            if !didSendAbs {
                humanPointerLock.lock()
                humanIdleTicks += 1
                if humanIdleTicks >= 50, humanPendingWheel == 0, humanAppliedButtons == humanDesiredButtons {
                    if let timer = humanPacerTimer {
                        timer.cancel()
                        humanPacerTimer = nil
                    }
                    humanPacerRunning = false
                }
                humanPointerLock.unlock()
            }
            return
        }

        if needsHome {
            flatBezelHome(abortEpoch: nil)
            humanPointerLock.lock()
            humanIdleTicks = 0
            humanPointerLock.unlock()
            return
        }

        var didSend = false

        // Consume up to 5 wheel ticks per 4ms frame smoothly
        var wheelNow: Int8 = 0
        if pendingWheel != 0 {
            let clamped = max(-5, min(5, pendingWheel))
            wheelNow = Int8(clamped)
            humanPointerLock.lock()
            humanPendingWheel -= clamped
            humanPointerLock.unlock()
        }

        if let tgt = target {
            if posUnits == nil {
                flatBezelHome(abortEpoch: nil)
            }
            let cur = posUnits ?? (0, 50)
            let dx = tgt.tx - cur.x
            let dy = tgt.ty - cur.y

            if dx != 0 || dy != 0 {
                let dist = hypot(Double(dx), Double(dy))
                let maxStep = 7.0
                let sx: Int
                let sy: Int
                if dist <= maxStep {
                    sx = dx
                    sy = dy
                } else {
                    let scale = maxStep / dist
                    var rx = Int((Double(dx) * scale).rounded())
                    var ry = Int((Double(dy) * scale).rounded())
                    if rx == 0 && dx != 0 { rx = dx > 0 ? 1 : -1 }
                    if ry == 0 && dy != 0 { ry = dy > 0 ? 1 : -1 }
                    sx = max(-7, min(7, rx))
                    sy = max(-7, min(7, ry))
                }
                _ = sendMouseRaw(
                    buttons: desiredButtons,
                    dx: Int8(max(-127, min(127, sx))),
                    dy: Int8(max(-127, min(127, sy))),
                    wheel: wheelNow
                )
                posUnits = (cur.x + sx, cur.y + sy)
                humanPointerLock.lock()
                humanAppliedButtons = desiredButtons
                humanIdleTicks = 0
                humanPointerLock.unlock()
                didSend = true
            } else if desiredButtons != appliedButtons || wheelNow != 0 {
                _ = sendMouseRaw(buttons: desiredButtons, dx: 0, dy: 0, wheel: wheelNow)
                humanPointerLock.lock()
                humanAppliedButtons = desiredButtons
                humanIdleTicks = 0
                humanPointerLock.unlock()
                didSend = true
            } else if desiredButtons == 0 && (clampX != 0 || clampY != 0) {
                // Corner/Edge Self-Healing: gently push 2 extra units into extreme bezel so accumulated drift self-zeroes!
                _ = sendMouseRaw(
                    buttons: 0,
                    dx: Int8(max(-4, min(4, clampX))),
                    dy: Int8(max(-4, min(4, clampY))),
                    wheel: 0
                )
                humanPointerLock.lock()
                humanEdgeClampX = 0
                humanEdgeClampY = 0
                humanIdleTicks = 0
                humanPointerLock.unlock()
                didSend = true
            }
        } else if wheelNow != 0 || desiredButtons != appliedButtons {
            _ = sendMouseRaw(buttons: desiredButtons, dx: 0, dy: 0, wheel: wheelNow)
            humanPointerLock.lock()
            humanAppliedButtons = desiredButtons
            humanIdleTicks = 0
            humanPointerLock.unlock()
            didSend = true
        }

        if !didSend {
            humanPointerLock.lock()
            humanIdleTicks += 1
            // Suspend timer after ~200ms idle (zero CPU wakeups when user isn't moving mouse)
            if humanIdleTicks >= 50, humanPendingWheel == 0, humanAppliedButtons == humanDesiredButtons {
                if let timer = humanPacerTimer {
                    timer.cancel()
                    humanPacerTimer = nil
                }
                humanPacerRunning = false
            }
            humanPointerLock.unlock()
        }
    }

    /// Drains accumulated Pointer-Lock raw deltas (`humanDeltaAccumX/Y`) + `buttons` onto `PSM 0x0013`
    /// serialized on `hidQueue`, keeping sub-pixel fractional remainders so zero hand motion is ever dropped (#369)!
    private func drainHumanDeltaOnHidQueue() {
        while true {
            guard intrChannel != nil else {
                humanPointerLock.lock()
                humanDeltaAccumX = 0.0
                humanDeltaAccumY = 0.0
                humanDeltaButtons = 0
                humanDeltaButtonsDirty = false
                humanDeltaDrainActive = false
                humanPointerLock.unlock()
                return
            }

            humanPointerLock.lock()
            let lastHttpAt = lastHumanHttpInputAt
            let ax = humanDeltaAccumX
            let ay = humanDeltaAccumY
            let btn = humanDeltaButtons
            let btnChanged = humanDeltaButtonsDirty || (btn != humanAppliedButtons)
            // Hard 250ms Dead-Man Watchdog (#374): zero any residual delta if >250ms since last HTTP input!
            if (lastHttpAt == 0 || (CFAbsoluteTimeGetCurrent() - lastHttpAt) > 0.25) && !btnChanged {
                humanDeltaAccumX = 0.0
                humanDeltaAccumY = 0.0
                humanDeltaDrainActive = false
                humanPointerLock.unlock()
                return
            }
            let ixTotal = Int(ax.rounded(.towardZero))
            let iyTotal = Int(ay.rounded(.towardZero))
            if ixTotal == 0 && iyTotal == 0 && !btnChanged {
                humanDeltaDrainActive = false
                humanPointerLock.unlock()
                return
            }
            // Normal |dx|,|dy| <= 32 fires in 1 immediate packet (0ms sleep); larger flicks split into <=32 sub-steps @ 2.5ms
            let sx = max(-32, min(32, ixTotal))
            let sy = max(-32, min(32, iyTotal))
            let moreSteps = (abs(ixTotal) > 32 || abs(iyTotal) > 32)
            humanDeltaAccumX -= Double(sx)
            humanDeltaAccumY -= Double(sy)
            humanDeltaButtonsDirty = false
            humanAppliedButtons = btn
            humanDesiredButtons = btn
            humanIdleTicks = 0
            humanPointerLock.unlock()

            _ = sendMouseRaw(buttons: btn, dx: Int8(sx), dy: Int8(sy))
            posUnits = nil
            lastVerifiedNorm = nil
            lastVerifiedTime = 0

            if moreSteps {
                usleep(2_500)
            }
        }
    }

    /// Non-blocking Human Direct Pointer API (`POST /hid/pointer` & fast `/hid/input` actions):
    /// - `pointer_enter`, `pointer_move`, `wheel`: returns in `< 0.5 ms` immediately (coalesced single-slot!)
    /// - `pointer_down`, `pointer_up`, `pointer_cancel`: flushes remaining delta (`0ms` if hovered!) and
    ///   sends raw button press/release immediately (`< 20ms` click!).
    func handleHumanPointerAsync(_ payload: [String: Any], completion: @escaping (Int, [String: Any]) -> Void) {
        let t0 = CFAbsoluteTimeGetCurrent()
        let action = (payload["action"] as? String ?? "pointer_move").lowercased()

        state.lock.lock()
        let connected = state.btHidConnected
        let lw = Double(max(1, state.logicalWidth))
        let lh = Double(max(1, state.logicalHeight))
        state.lock.unlock()

        guard connected else {
            completion(409, [
                "ok": false,
                "message": "Bluetooth HID is not connected to iPhone yet.",
                "btHidConnected": false,
            ])
            return
        }

        func parseNorm(_ raw: Any?, limit: Double) -> Double? {
            guard let num = (raw as? NSNumber)?.doubleValue else { return nil }
            if num >= 0.0 && num <= 1.0 { return num }
            return max(0.0, min(1.0, num / max(1.0, limit)))
        }

        let nx = parseNorm(payload["x"], limit: lw)
        let ny = parseNorm(payload["y"], limit: lh)
        let now = Date().timeIntervalSince1970
        let mode = currentPointerMode()
        lastVerifiedNorm = nil
        lastVerifiedTime = 0
        humanPointerLock.lock()
        lastHumanHttpInputAt = CFAbsoluteTimeGetCurrent()
        humanPointerLock.unlock()

        switch action {
        case "pointer_delta":
            let dxRaw = (payload["dx"] as? NSNumber)?.doubleValue ?? 0.0
            let dyRaw = (payload["dy"] as? NSNumber)?.doubleValue ?? 0.0
            let btnOpt = (payload["buttons"] as? NSNumber)?.intValue
            let clampedDx = dxRaw.isFinite ? max(-512.0, min(512.0, dxRaw)) : 0.0
            let clampedDy = dyRaw.isFinite ? max(-512.0, min(512.0, dyRaw)) : 0.0

            var shouldScheduleDrain = false
            humanPointerLock.lock()
            humanTargetUnits = nil
            humanTargetNorm = nil
            humanNeedsFastHome = false
            humanDeltaAccumX += clampedDx
            humanDeltaAccumY += clampedDy
            if let b = btnOpt {
                let nextBtn: UInt8 = (b & 1) != 0 ? 0x01 : 0x00
                if nextBtn != humanDeltaButtons || nextBtn != humanAppliedButtons {
                    humanDeltaButtons = nextBtn
                    humanDeltaButtonsDirty = true
                }
            }
            humanLastActivityAt = now
            humanIdleTicks = 0
            if !humanDeltaDrainActive {
                humanDeltaDrainActive = true
                shouldScheduleDrain = true
            }
            humanPointerLock.unlock()
            markHidActivity()

            if shouldScheduleDrain {
                hidQueue.async { [weak self] in
                    self?.drainHumanDeltaOnHidQueue()
                }
            }
            let ms = Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000.0).rounded())
            completion(200, ["ok": true, "action": "pointer_delta", "btHidConnected": true, "elapsedMs": ms])

        case "pointer_enter":
            let xVal = nx ?? 0.5
            let yVal = ny ?? 0.5
            let tgt = targetUnitsThreadSafe(normX: xVal, normY: yVal)
            humanPointerLock.lock()
            let staleIdle = (now - humanLastActivityAt) > 20.0
            if mode == .relative && (posUnits == nil || staleIdle) {
                humanNeedsFastHome = true
            }
            humanTargetUnits = tgt
            humanTargetNorm = (xVal, yVal)
            humanEdgeClampX = xVal <= 0.01 ? -2 : (xVal >= 0.99 ? 2 : 0)
            humanEdgeClampY = yVal <= 0.01 ? -2 : (yVal >= 0.99 ? 2 : 0)
            humanLastActivityAt = now
            humanIdleTicks = 0
            ensureHumanPacerStartedLocked()
            humanPointerLock.unlock()
            markHidActivity()
            let ms = Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000.0).rounded())
            completion(200, ["ok": true, "action": "pointer_enter", "pointerMode": mode.rawValue, "btHidConnected": true, "elapsedMs": ms])

        case "pointer_move":
            if let xVal = nx, let yVal = ny {
                let tgt = targetUnitsThreadSafe(normX: xVal, normY: yVal)
                let btnOpt = (payload["buttons"] as? NSNumber)?.intValue
                humanPointerLock.lock()
                humanTargetUnits = tgt
                humanTargetNorm = (xVal, yVal)
                if let b = btnOpt {
                    humanDesiredButtons = (b & 1) != 0 ? 0x01 : 0x00
                }
                humanEdgeClampX = xVal <= 0.01 ? -2 : (xVal >= 0.99 ? 2 : 0)
                humanEdgeClampY = yVal <= 0.01 ? -2 : (yVal >= 0.99 ? 2 : 0)
                humanLastActivityAt = now
                humanIdleTicks = 0
                ensureHumanPacerStartedLocked()
                humanPointerLock.unlock()
                markHidActivity()
            }
            let ms = Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000.0).rounded())
            completion(200, ["ok": true, "action": "pointer_move", "pointerMode": mode.rawValue, "btHidConnected": true, "elapsedMs": ms])

        case "wheel":
            let dy = (payload["dy"] as? NSNumber)?.doubleValue ?? 0.0
            let ticks: Int
            if abs(dy) < 1.0 {
                ticks = 0
            } else {
                // Smooth trackpad / mouse wheel mapping (positive dy -> scroll up, negative -> down)
                let mag = max(1, min(12, Int((abs(dy) / 28.0).rounded())))
                ticks = dy >= 0 ? mag : -mag
            }
            humanPointerLock.lock()
            if let xVal = nx, let yVal = ny, (mode != .relative || posUnits != nil) {
                humanTargetUnits = targetUnitsThreadSafe(normX: xVal, normY: yVal)
                humanTargetNorm = (xVal, yVal)
            }
            humanPendingWheel = max(-24, min(24, humanPendingWheel + ticks))
            humanLastActivityAt = now
            humanIdleTicks = 0
            ensureHumanPacerStartedLocked()
            humanPointerLock.unlock()
            markHidActivity()
            let ms = Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000.0).rounded())
            completion(200, ["ok": true, "action": "wheel", "pointerMode": mode.rawValue, "btHidConnected": true, "elapsedMs": ms])

        case "pointer_down", "pointer_up", "pointer_cancel", "tap":
            let isTap = (action == "tap")
            let isDown = (action == "pointer_down")
            let btnMask: UInt8 = isDown ? 0x01 : 0x00
            let tgtOpt: (tx: Int, ty: Int)? = (nx != nil && ny != nil)
                ? targetUnitsThreadSafe(normX: nx!, normY: ny!)
                : nil

            humanPointerLock.lock()
            if let tgt = tgtOpt {
                humanTargetUnits = tgt
            }
            if let xVal = nx, let yVal = ny {
                humanTargetNorm = (xVal, yVal)
            }
            humanDesiredButtons = isTap ? 0x00 : btnMask
            humanLastActivityAt = now
            humanIdleTicks = 0
            let needsHome = humanNeedsFastHome
            humanNeedsFastHome = false
            humanPointerLock.unlock()
            markHidActivity()

            hidQueue.async { [weak self] in
                guard let self else {
                    completion(503, ["ok": false, "message": "bridge shutting down", "btHidConnected": false])
                    return
                }
                guard self.intrChannel != nil else {
                    completion(409, ["ok": false, "message": "Bluetooth HID not connected", "btHidConnected": false])
                    return
                }
                let liveMode = self.currentPointerMode()
                let ok: Bool
                if liveMode != .relative {
                    let tx = nx ?? self.lastAbsNorm.x
                    let ty = ny ?? self.lastAbsNorm.y
                    if isTap {
                        ok = self.sendAbsoluteClick(mode: liveMode, normX: tx, normY: ty, holdUs: 35_000)
                        self.humanPointerLock.lock()
                        self.humanAppliedButtons = 0x00
                        self.humanDragLastNorm = nil
                        self.humanPointerLock.unlock()
                    } else if isDown {
                        ok = self.sendHybridPress(mode: liveMode, normX: tx, normY: ty)
                        self.humanPointerLock.lock()
                        self.humanAppliedButtons = 0x01
                        self.humanDragLastNorm = (tx, ty)
                        self.humanIdleTicks = 0
                        self.ensureHumanPacerStartedLocked()
                        self.humanPointerLock.unlock()
                    } else {
                        // Release on BOTH ID2 and ID3 so buttons can never stick across modes!
                        let okRel = self.sendMouseRaw(buttons: 0x00, dx: 0, dy: 0)
                        let okAbs = self.sendAbsoluteMove(normX: tx, normY: ty, buttons: 0x00)
                        ok = okRel || okAbs
                        self.humanPointerLock.lock()
                        self.humanAppliedButtons = 0x00
                        self.humanDragLastNorm = nil
                        self.humanIdleTicks = 0
                        self.humanPointerLock.unlock()
                    }
                } else {
                    if needsHome || self.posUnits == nil {
                        self.flatBezelHome(abortEpoch: nil)
                    }
                    if let tgt = tgtOpt, let cur = self.posUnits {
                        let dx = tgt.tx - cur.x
                        let dy = tgt.ty - cur.y
                        if dx != 0 || dy != 0 {
                            self.humanPointerLock.lock()
                            let travelBtns: UInt8 = isTap ? 0x00 : self.humanAppliedButtons
                            self.humanPointerLock.unlock()
                            self.sendFastLinearDiagonal(dx: dx, dy: dy, buttons: travelBtns, maxStep: 7.0, stepDelayUs: 3_500, abortEpoch: nil)
                            self.posUnits = (tgt.tx, tgt.ty)
                        }
                    }
                    if isTap {
                        let downOk = self.sendMouseRaw(buttons: 0x01, dx: 0, dy: 0)
                        usleep(35_000)
                        let upOk = self.sendMouseRaw(buttons: 0x00, dx: 0, dy: 0)
                        ok = downOk && upOk
                    } else {
                        ok = self.sendMouseRaw(buttons: btnMask, dx: 0, dy: 0)
                    }
                    self.humanPointerLock.lock()
                    self.humanAppliedButtons = isTap ? 0x00 : btnMask
                    self.humanIdleTicks = 0
                    if isDown {
                        self.ensureHumanPacerStartedLocked()
                    }
                    self.humanPointerLock.unlock()
                }
                let ms = Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000.0).rounded())
                completion(ok ? 200 : 502, [
                    "ok": ok,
                    "action": action,
                    "pointerMode": liveMode.rawValue,
                    "btHidConnected": self.intrChannel != nil,
                    "elapsedMs": ms,
                ])
            }

        default:
            completion(400, ["ok": false, "message": "Unsupported pointer action: \(action)", "btHidConnected": true])
        }
    }

    /// Fast linear diagonal movement (`<= 7` units/step @ `3.5–4.0ms`) staying inside iOS's non-accelerated regime.
    private func sendFastLinearDiagonal(dx: Int, dy: Int, buttons: UInt8, maxStep: Double = 7.0, stepDelayUs: useconds_t = 3_500, abortEpoch epoch: Int?) {
        let dist = hypot(Double(dx), Double(dy))
        if dist < 1.0 { return }
        sendPacedDelta(dx: Double(dx), dy: Double(dy), buttons: buttons, maxStep: maxStep, stepDelayUs: stepDelayUs, abortEpoch: epoch)
    }

    private func hasLiveScreen() -> Bool {
        state.lock.lock()
        let ok = (state.hasBroadcastPeer || state.iosBroadcastStreaming) && state.latestJpeg != nil
        state.lock.unlock()
        return ok
    }

    private func currentFrameSeqAndJpeg() -> (seq: Int, jpeg: Data?) {
        state.lock.lock()
        let seq = state.frameCount
        let jpg = state.latestJpeg
        state.lock.unlock()
        return (seq, jpg)
    }

    private func sleepAbortableMs(_ ms: Int, abortEpoch epoch: Int?) -> Bool {
        let slices = max(1, ms / 10)
        let rem = ms % 10
        for _ in 0..<slices {
            if let ep = epoch, isAborted(since: ep) { return false }
            usleep(10_000)
        }
        if rem > 0 {
            if let ep = epoch, isAborted(since: ep) { return false }
            usleep(useconds_t(rem * 1000))
        }
        return true
    }

    /// Wait for ReplayKit to deliver a fresh frame (`frameCount > afterSeq`) up to `timeoutMs`,
    /// then settle for `settleMs` so iOS pointer spring animation completes before capture.
    private func waitFreshFrame(afterSeq: Int, timeoutMs: Int, settleMs: Int, abortEpoch epoch: Int?) -> Data? {
        let polls = max(1, timeoutMs / 6)
        var arrived = false
        for _ in 0..<polls {
            if let ep = epoch, isAborted(since: ep) { return nil }
            state.lock.lock()
            let curSeq = state.frameCount
            state.lock.unlock()
            if curSeq > afterSeq {
                arrived = true
                break
            }
            usleep(6_000)
        }
        if !arrived { return nil }
        if settleMs > 0 {
            if !sleepAbortableMs(settleMs, abortEpoch: epoch) { return nil }
        }
        state.lock.lock()
        let jpg = state.latestJpeg
        state.lock.unlock()
        return jpg
    }

    private static func hasScreenChanged(before64: [UInt8], after64: [UInt8], minRatio: Double = 0.05) -> Bool {
        guard before64.count == after64.count, !before64.isEmpty else { return false }
        var diffPixels = 0
        for i in 0..<before64.count {
            if abs(Int(after64[i]) - Int(before64[i])) > 22 {
                diffPixels += 1
            }
        }
        return Double(diffPixels) > (minRatio * Double(before64.count))
    }

    private static func decodeCGImage(from jpegData: Data) -> CGImage? {
        guard let src = CGImageSourceCreateWithData(jpegData as CFData, nil) else { return nil }
        return CGImageSourceCreateImageAtIndex(src, 0, nil)
    }

    private static func downsampleLuma(_ jpegData: Data, width: Int = 64, height: Int = 64) -> [UInt8]? {
        guard let cg = decodeCGImage(from: jpegData) else { return nil }
        var buf = [UInt8](repeating: 0, count: width * height)
        let ok: Bool = buf.withUnsafeMutableBytes { rawPtr in
            guard let base = rawPtr.baseAddress,
                  let ctx = CGContext(
                    data: base,
                    width: width,
                    height: height,
                    bitsPerComponent: 8,
                    bytesPerRow: width,
                    space: CGColorSpaceCreateDeviceGray(),
                    bitmapInfo: CGImageAlphaInfo.none.rawValue
                  ) else {
                return false
            }
            ctx.interpolationQuality = .low
            ctx.draw(cg, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        return ok ? buf : nil
    }

    private static func downsampleRGBA(_ jpegData: Data, width: Int = 240, height: Int = 522) -> [UInt8]? {
        guard let cg = decodeCGImage(from: jpegData) else { return nil }
        var buf = [UInt8](repeating: 0, count: width * height * 4)
        let ok: Bool = buf.withUnsafeMutableBytes { rawPtr in
            guard let base = rawPtr.baseAddress,
                  let ctx = CGContext(
                    data: base,
                    width: width,
                    height: height,
                    bitsPerComponent: 8,
                    bytesPerRow: width * 4,
                    space: CGColorSpaceCreateDeviceRGB(),
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
                  ) else {
                return false
            }
            ctx.interpolationQuality = .low
            ctx.draw(cg, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        return ok ? buf : nil
    }

    /// Render a native-resolution pixel ROI `[rect]` from `CGImage` into tightly-packed RGBA bytes (`0.56 pt/px` on 720×1564!).
    private static func cropRGBA(_ cg: CGImage, rect: CGRect) -> [UInt8]? {
        let rw = Int(rect.width)
        let rh = Int(rect.height)
        guard rw >= 16, rh >= 16, let cropped = cg.cropping(to: rect) else { return nil }
        var buf = [UInt8](repeating: 0, count: rw * rh * 4)
        let ok: Bool = buf.withUnsafeMutableBytes { rawPtr in
            guard let base = rawPtr.baseAddress,
                  let ctx = CGContext(
                    data: base,
                    width: rw,
                    height: rh,
                    bitsPerComponent: 8,
                    bytesPerRow: rw * 4,
                    space: CGColorSpaceCreateDeviceRGB(),
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
                  ) else {
                return false
            }
            ctx.interpolationQuality = .none
            ctx.draw(cropped, in: CGRect(x: 0, y: 0, width: rw, height: rh))
            return true
        }
        return ok ? buf : nil
    }

    private static func downsampleCGImageRGBA(_ cg: CGImage, width: Int, height: Int) -> [UInt8]? {
        var buf = [UInt8](repeating: 0, count: width * height * 4)
        let ok: Bool = buf.withUnsafeMutableBytes { rawPtr in
            guard let base = rawPtr.baseAddress,
                  let ctx = CGContext(
                    data: base,
                    width: width,
                    height: height,
                    bitsPerComponent: 8,
                    bytesPerRow: width * 4,
                    space: CGColorSpaceCreateDeviceRGB(),
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
                  ) else {
                return false
            }
            ctx.interpolationQuality = .low
            ctx.draw(cg, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        return ok ? buf : nil
    }

    /// Sub-Pixel Ghost-Free Tri-Frame Adaptive Cursor Detector (#361 + #362):
    /// Given `finalBuf` (resting at `C`), `plusBuf` (at `C + nudge`), and `minusBuf` (at `C - nudge`):
    /// Computes `M(x, y) = min(maxRGB|F_final - F_+|, maxRGB|F_final - F_-|)`.
    /// Both shifted ghosts (`C + nudge` and `C - nudge`) cancel mathematically to `0`, leaving ONLY
    /// the exact resting AssistiveTouch circle at `C` with `< 0.5 pt` intensity-weighted centroid accuracy!
    private static func locateTriFrameAdaptive(
        finalBuf: [UInt8],
        plusBuf: [UInt8],
        minusBuf: [UInt8],
        bufW: Int,
        bufH: Int,
        originPxX: Double,
        originPxY: Double,
        fullW: Double,
        fullH: Double,
        scaleToFull: Double
    ) -> (x: Double, y: Double, blobPx: Int, peakDiff: Int)? {
        guard finalBuf.count == bufW * bufH * 4,
              plusBuf.count == bufW * bufH * 4,
              minusBuf.count == bufW * bufH * 4 else { return nil }

        // Mask out top status-bar clock strip (`y < 0.042 * fullH`) so clock ticks NEVER pollute diffs!
        let minFullY = 0.042 * fullH
        let startY = max(0, Int(ceil((minFullY - originPxY) / max(0.001, scaleToFull))))
        guard startY < bufH else { return nil }

        var scoreMap = [UInt8](repeating: 0, count: bufW * bufH)
        var peakDiff = 0

        for y in startY..<bufH {
            let row = y * bufW
            for x in 0..<bufW {
                let idx = (row + x) * 4
                let dp = max(
                    abs(Int(finalBuf[idx]) - Int(plusBuf[idx])),
                    max(
                        abs(Int(finalBuf[idx + 1]) - Int(plusBuf[idx + 1])),
                        abs(Int(finalBuf[idx + 2]) - Int(plusBuf[idx + 2]))
                    )
                )
                if dp < 5 { continue }
                let dm = max(
                    abs(Int(finalBuf[idx]) - Int(minusBuf[idx])),
                    max(
                        abs(Int(finalBuf[idx + 1]) - Int(minusBuf[idx + 1])),
                        abs(Int(finalBuf[idx + 2]) - Int(minusBuf[idx + 2]))
                    )
                )
                let m = min(dp, dm)
                if m >= 5 {
                    scoreMap[row + x] = UInt8(min(255, m))
                    if m > peakDiff { peakDiff = m }
                }
            }
        }

        // Minimum SNR guard (`peakDiff >= 6` catches faint grey-on-white WeChat cards while rejecting sensor noise)
        guard peakDiff >= 6 else { return nil }

        let adaptThresh = max(5, Int((Double(peakDiff) * 0.38).rounded()))
        let tiers: [Int] = peakDiff >= 36 ? [max(24, adaptThresh), adaptThresh] : [adaptThresh]

        // Expected AssistiveTouch circle diameter in buffer pixels (~40 px at 720w, ~20 px at 360w)
        let expectedDiamPx = max(10.0, 42.0 / max(1.0, scaleToFull))
        let minBlobPx = max(10, Int((expectedDiamPx * expectedDiamPx * 0.14).rounded()))
        let maxBboxPx = max(36.0, expectedDiamPx * 2.8)
        let cell = max(3, Int((expectedDiamPx * 0.25).rounded()))
        let gridW = (bufW + cell - 1) / cell
        let area = max(1, bufW * (bufH - startY))

        for thresh in tiers {
            var grid: [Int: [(Int, Int, Int)]] = [:]
            var totalPts = 0
            for y in startY..<bufH {
                let row = y * bufW
                for x in 0..<bufW {
                    let v = Int(scoreMap[row + x])
                    if v >= thresh {
                        let key = (y / cell) * gridW + (x / cell)
                        grid[key, default: []].append((x, y, v))
                        totalPts += 1
                    }
                }
            }
            guard totalPts >= minBlobPx else { continue }

            var visited = Set<Int>()
            visited.reserveCapacity(grid.count)
            var bestComp: [(Int, Int, Int)] = []
            var bestWeightSum = 0.0

            for startKey in grid.keys {
                if visited.contains(startKey) { continue }
                var stack = [startKey]
                visited.insert(startKey)
                var comp: [(Int, Int, Int)] = []
                while let k = stack.popLast() {
                    if let cpts = grid[k] {
                        comp.append(contentsOf: cpts)
                    }
                    let cy = k / gridW
                    let cx = k % gridW
                    for dy in -1...1 {
                        let ny = cy + dy
                        if ny < 0 { continue }
                        for dx in -1...1 {
                            if dx == 0 && dy == 0 { continue }
                            let nx = cx + dx
                            if nx < 0 || nx >= gridW { continue }
                            let nk = ny * gridW + nx
                            if grid[nk] != nil && !visited.contains(nk) {
                                visited.insert(nk)
                                stack.append(nk)
                            }
                        }
                    }
                }

                let n = comp.count
                if n < minBlobPx || n > area / 4 { continue }

                var minX = bufW, maxX = 0, minY = bufH, maxY = 0
                var wSum = 0.0
                for (px, py, pv) in comp {
                    if px < minX { minX = px }
                    if px > maxX { maxX = px }
                    if py < minY { minY = py }
                    if py > maxY { maxY = py }
                    wSum += Double(pv)
                }
                let bw = Double(maxX - minX + 1)
                let bh = Double(maxY - minY + 1)
                if bw > maxBboxPx || bh > maxBboxPx { continue }
                let aspect = max(bw, bh) / max(1.0, min(bw, bh))
                if aspect > 2.6 { continue }
                let density = Double(n) / max(1.0, bw * bh)
                if density < 0.10 { continue }

                if wSum > bestWeightSum {
                    bestWeightSum = wSum
                    bestComp = comp
                }
            }

            if !bestComp.isEmpty, bestWeightSum > 0 {
                var sumWX = 0.0
                var sumWY = 0.0
                for (px, py, pv) in bestComp {
                    let w = Double(pv)
                    sumWX += (Double(px) + 0.5) * w
                    sumWY += (Double(py) + 0.5) * w
                }
                let cxBuf = sumWX / bestWeightSum
                let cyBuf = sumWY / bestWeightSum
                let fullX = (originPxX + cxBuf * scaleToFull) / fullW
                let fullY = (originPxY + cyBuf * scaleToFull) / fullH
                return (x: fullX, y: fullY, blobPx: bestComp.count, peakDiff: peakDiff)
            }
        }
        return nil
    }

    /// Execute Symmetric Tri-Frame Ghost-Free Localization (`+nudge -> F_+ -> -nudge, pause, -nudge -> F_- -> +nudge -> F_final`)
    /// at full native `720×1564` ROI (`360×360 px`, `0.56 pt/px`) with `360×782` full-frame fallback and adaptive contrast!
    /// Measures `M = min(|F_final - F_+|, |F_final - F_-|)` directly on the resting post-wiggle frame (zero return hysteresis!).
    private func triFrameLocate(
        expectedX: Double,
        expectedY: Double,
        vertical: Bool,
        allowFullscreenFallback: Bool,
        abortEpoch epoch: Int
    ) -> (x: Double, y: Double, blobPx: Int, method: String)? {
        // Choose nudge magnitude (~18-26pt > 22pt AssistiveTouch disk) so F_+ and F_- cleanly clear resting circle C!
        let nx = vertical ? 0 : 9
        let ny = vertical ? 11 : 0
        let axisTag = vertical ? "v" : "h"

        // All 4 half-wiggles share IDENTICAL burst length & cadence (2u @ 6.5ms) -> zero net return drift!
        sendPacedDelta(dx: Double(nx), dy: Double(ny), buttons: 0, maxStep: 2.0, stepDelayUs: 6_500, abortEpoch: epoch)
        if isAborted(since: epoch) { return nil }
        let seqPlus = currentFrameSeqAndJpeg().seq
        let plusData = waitFreshFrame(afterSeq: seqPlus, timeoutMs: 200, settleMs: 65, abortEpoch: epoch) ?? currentFrameSeqAndJpeg().jpeg

        sendPacedDelta(dx: Double(-nx), dy: Double(-ny), buttons: 0, maxStep: 2.0, stepDelayUs: 6_500, abortEpoch: epoch)
        if isAborted(since: epoch) { return nil }
        // Wait 55ms (> iOS ~40ms pointer velocity IIR decay) so both -nudge halves are 100% velocity-isolated (0.0pt net wiggle drift, #371)!
        _ = sleepAbortableMs(55, abortEpoch: epoch)
        if isAborted(since: epoch) { return nil }
        sendPacedDelta(dx: Double(-nx), dy: Double(-ny), buttons: 0, maxStep: 2.0, stepDelayUs: 6_500, abortEpoch: epoch)
        if isAborted(since: epoch) { return nil }
        let seqMinus = currentFrameSeqAndJpeg().seq
        let minusData = waitFreshFrame(afterSeq: seqMinus, timeoutMs: 200, settleMs: 65, abortEpoch: epoch) ?? currentFrameSeqAndJpeg().jpeg

        // ALWAYS restore pointer back to C even if an intermediate frame timed out!
        sendPacedDelta(dx: Double(nx), dy: Double(ny), buttons: 0, maxStep: 2.0, stepDelayUs: 6_500, abortEpoch: epoch)
        if isAborted(since: epoch) { return nil }
        let seqFinal = currentFrameSeqAndJpeg().seq
        let finalData = waitFreshFrame(afterSeq: seqFinal, timeoutMs: 200, settleMs: 70, abortEpoch: epoch) ?? currentFrameSeqAndJpeg().jpeg

        guard let pData = plusData, let mData = minusData, let fData = finalData,
              let pCG = Self.decodeCGImage(from: pData),
              let mCG = Self.decodeCGImage(from: mData),
              let fCG = Self.decodeCGImage(from: fData) else {
            return nil
        }

        let fullW = Double(fCG.width)
        let fullH = Double(fCG.height)
        guard fullW >= 120, fullH >= 200 else { return nil }

        // Stage A: Native Full-Resolution `360×360 px` ROI crop around expected coordinate (`0.56 pt/px` on 720w!)
        let roiSide = min(360.0, min(fullW, fullH))
        let half = roiSide * 0.5
        let minTopY = ceil(0.042 * fullH)
        let rx0 = max(0.0, min(fullW - roiSide, floor(expectedX * fullW - half)))
        let ry0 = max(minTopY, min(fullH - roiSide, floor(expectedY * fullH - half)))
        let roiRect = CGRect(x: rx0, y: ry0, width: roiSide, height: roiSide)
            .intersection(CGRect(x: 0, y: 0, width: fullW, height: fullH))

        if roiRect.width >= 32, roiRect.height >= 32,
           let fRoi = Self.cropRGBA(fCG, rect: roiRect),
           let pRoi = Self.cropRGBA(pCG, rect: roiRect),
           let mRoi = Self.cropRGBA(mCG, rect: roiRect),
           let hit = Self.locateTriFrameAdaptive(
            finalBuf: fRoi,
            plusBuf: pRoi,
            minusBuf: mRoi,
            bufW: Int(roiRect.width),
            bufH: Int(roiRect.height),
            originPxX: Double(roiRect.origin.x),
            originPxY: Double(roiRect.origin.y),
            fullW: fullW,
            fullH: fullH,
            scaleToFull: 1.0
           ) {
            return (x: hit.x, y: hit.y, blobPx: hit.blobPx, method: "roi-720-\(axisTag)")
        }

        // Stage B: Full-Frame `360×782` (`2×` sharper than legacy `240×522`) fallback on the SAME 3 decoded frames!
        if allowFullscreenFallback {
            let fw = 360
            let fh = max(360, Int((Double(fw) * (fullH / fullW)).rounded()))
            if let fFull = Self.downsampleCGImageRGBA(fCG, width: fw, height: fh),
               let pFull = Self.downsampleCGImageRGBA(pCG, width: fw, height: fh),
               let mFull = Self.downsampleCGImageRGBA(mCG, width: fw, height: fh),
               let hit = Self.locateTriFrameAdaptive(
                finalBuf: fFull,
                plusBuf: pFull,
                minusBuf: mFull,
                bufW: fw,
                bufH: fh,
                originPxX: 0.0,
                originPxY: 0.0,
                fullW: fullW,
                fullH: fullH,
                scaleToFull: fullW / Double(fw)
               ) {
                return (x: hit.x, y: hit.y, blobPx: hit.blobPx, method: "full-360-\(axisTag)")
            }
        }
        return nil
    }

    /// High-precision cursor locator: chooses non-clipping axis first (vertical near left/right edges,
    /// horizontal elsewhere), runs Symmetric Tri-Frame Ghost-Free Localization (`720w` ROI -> `360w` full),
    /// and automatically retries on the perpendicular axis if the first axis has low SNR!
    private func locateCursorPrecision(
        expectedX: Double,
        expectedY: Double,
        allowFullscreenFallback: Bool,
        abortEpoch epoch: Int
    ) -> (x: Double, y: Double, blobPx: Int, method: String)? {
        let nearHorizEdge = (expectedX < 0.08 || expectedX > 0.92)
        let firstVertical = nearHorizEdge && (expectedY >= 0.08 && expectedY <= 0.92)
        if let hit = triFrameLocate(
            expectedX: expectedX,
            expectedY: expectedY,
            vertical: firstVertical,
            allowFullscreenFallback: allowFullscreenFallback,
            abortEpoch: epoch
        ) {
            return hit
        }
        if !isAborted(since: epoch) {
            return triFrameLocate(
                expectedX: expectedX,
                expectedY: expectedY,
                vertical: !firstVertical,
                allowFullscreenFallback: allowFullscreenFallback,
                abortEpoch: epoch
            )
        }
        return nil
    }

    /// Ported from `esp32-iphone-agent/cli/internal/pointer/vision.go:49-149` (`LocateBack` + `biggestBlob`),
    /// enhanced with configurable `threshold`/`backTol` (for 2-tier sensitive fallback on white cards)
    /// and optional vertical shift support (`shiftX`, `shiftY`).
    private static func locateBack(
        before: [UInt8],
        after: [UInt8],
        back: [UInt8]?,
        w: Int,
        h: Int,
        nearX: Double,
        nearY: Double,
        shiftX: Double,
        shiftY: Double,
        reachX: Double,
        reachY: Double,
        threshold: Int = 28,
        backTol: Int = 28
    ) -> (x: Double, y: Double, rawX: Double, rawY: Double, blobPx: Int)? {
        guard before.count == w * h * 4, after.count == w * h * 4 else { return nil }
        if let bk = back, bk.count != w * h * 4 { return nil }

        let fw = Double(w)
        let fh = Double(h)
        let x0 = max(0, Int((nearX - reachX) * fw))
        let x1 = min(w, Int((nearX + reachX) * fw))
        // Skip top 5% status bar / Dynamic Island clock
        let y0 = max(Int(0.05 * fh), Int((nearY - reachY) * fh))
        let y1 = min(h, Int((nearY + reachY) * fh))
        guard x1 > x0, y1 > y0 else { return nil }

        var pts: [(Int, Int)] = []
        pts.reserveCapacity(512)

        for y in y0..<y1 {
            let row = y * w
            for x in x0..<x1 {
                let idx = (row + x) * 4
                let dr1 = abs(Int(after[idx]) - Int(before[idx]))
                let dg1 = abs(Int(after[idx + 1]) - Int(before[idx + 1]))
                let db1 = abs(Int(after[idx + 2]) - Int(before[idx + 2]))
                if max(dr1, max(dg1, db1)) <= threshold { continue }

                if let bk = back {
                    let dr2 = abs(Int(bk[idx]) - Int(after[idx]))
                    let dg2 = abs(Int(bk[idx + 1]) - Int(after[idx + 1]))
                    let db2 = abs(Int(bk[idx + 2]) - Int(after[idx + 2]))
                    if max(dr2, max(dg2, db2)) <= threshold { continue }

                    let dr3 = abs(Int(bk[idx]) - Int(before[idx]))
                    let dg3 = abs(Int(bk[idx + 1]) - Int(before[idx + 1]))
                    let db3 = abs(Int(bk[idx + 2]) - Int(before[idx + 2]))
                    if max(dr3, max(dg3, db3)) > backTol { continue }
                }
                pts.append((x, y))
            }
        }

        guard pts.count >= 12 else { return nil }

        // biggestBlob: 8-way connected component on grid cell = max(4, w/80)
        let cell = max(4, w / 80)
        let gridW = (w + cell - 1) / cell
        var grid: [Int: [(Int, Int)]] = [:]
        grid.reserveCapacity(pts.count / 4 + 8)
        for p in pts {
            let key = (p.1 / cell) * gridW + (p.0 / cell)
            grid[key, default: []].append(p)
        }

        var visited = Set<Int>()
        visited.reserveCapacity(grid.count)
        var bestPts: [(Int, Int)] = []

        for startKey in grid.keys {
            if visited.contains(startKey) { continue }
            var stack = [startKey]
            visited.insert(startKey)
            var comp: [(Int, Int)] = []
            while let k = stack.popLast() {
                if let cellPts = grid[k] {
                    comp.append(contentsOf: cellPts)
                }
                let cy = k / gridW
                let cx = k % gridW
                for dy in -1...1 {
                    let ny = cy + dy
                    if ny < 0 { continue }
                    for dx in -1...1 {
                        if dx == 0 && dy == 0 { continue }
                        let nx = cx + dx
                        if nx < 0 || nx >= gridW { continue }
                        let nk = ny * gridW + nx
                        if grid[nk] != nil && !visited.contains(nk) {
                            visited.insert(nk)
                            stack.append(nk)
                        }
                    }
                }
            }
            if comp.count > bestPts.count {
                bestPts = comp
            }
        }

        let n = bestPts.count
        let area = max(1, (x1 - x0) * (y1 - y0))
        guard n >= 12, n <= area / 4 else { return nil }

        var minX = w
        var maxX = 0
        var minY = h
        var maxY = 0
        var sumX = 0.0
        var sumY = 0.0
        for (px, py) in bestPts {
            if px < minX { minX = px }
            if px > maxX { maxX = px }
            if py < minY { minY = py }
            if py > maxY { maxY = py }
            sumX += Double(px)
            sumY += Double(py)
        }

        let bboxW = Double(maxX - minX)
        let bboxH = Double(maxY - minY)
        guard bboxW <= 0.16 * fw, bboxH <= 0.08 * fh else { return nil }

        let rawX = (sumX / Double(n)) / fw
        let rawY = (sumY / Double(n)) / fh
        return (x: rawX - shiftX / 2.0, y: rawY - shiftY / 2.0, rawX: rawX, rawY: rawY, blobPx: n)
    }

    /// Execute a single 3-frame wiggle (`before` -> `+(nudgeX,nudgeY)` -> `after` -> `-(nudgeX,nudgeY)` -> `back`)
    /// and detect pointer using a 2-tier contrast threshold (`28` strict -> `14` sensitive for light-grey dot over white cards)
    /// locally first, then full-screen on the SAME 3 captured frames (zero extra HID wiggles!).
    private func wiggleLocate(
        nearX: Double,
        nearY: Double,
        reachX: Double,
        reachY: Double,
        nudgeX: Int,
        nudgeY: Int = 0,
        shiftX: Double,
        shiftY: Double = 0.0,
        allowFullscreenFallback: Bool,
        abortEpoch epoch: Int
    ) -> (x: Double, y: Double, rawX: Double, rawY: Double, blobPx: Int)? {
        let snap1 = currentFrameSeqAndJpeg()
        guard let beforeData = snap1.jpeg else { return nil }

        // Slow linear micro-steps for the wiggle so +nudge and -nudge share identical gain (zero net drift!)
        sendPacedDelta(dx: Double(nudgeX), dy: Double(nudgeY), buttons: 0, maxStep: 2.0, stepDelayUs: 9_000, abortEpoch: epoch)
        if isAborted(since: epoch) { return nil }
        let seqAfterPlus = currentFrameSeqAndJpeg().seq
        let afterData = waitFreshFrame(afterSeq: seqAfterPlus, timeoutMs: 260, settleMs: 75, abortEpoch: epoch) ?? currentFrameSeqAndJpeg().jpeg

        // ALWAYS restore pointer back by (-nudgeX, -nudgeY) even if afterData missed!
        sendPacedDelta(dx: Double(-nudgeX), dy: Double(-nudgeY), buttons: 0, maxStep: 2.0, stepDelayUs: 9_000, abortEpoch: epoch)
        if isAborted(since: epoch) { return nil }
        let seqAfterMinus = currentFrameSeqAndJpeg().seq
        let backData = waitFreshFrame(afterSeq: seqAfterMinus, timeoutMs: 260, settleMs: 75, abortEpoch: epoch) ?? currentFrameSeqAndJpeg().jpeg

        let w = 240
        let h = 522
        guard let afterJpeg = afterData,
              let beforeRgba = Self.downsampleRGBA(beforeData, width: w, height: h),
              let afterRgba = Self.downsampleRGBA(afterJpeg, width: w, height: h) else {
            return nil
        }
        let backRgba = backData.flatMap { Self.downsampleRGBA($0, width: w, height: h) }

        // 2-tier threshold on the SAME 3 captured frames:
        // Tier 1: >28 (crisp standard contrast)
        // Tier 2: >14 / backTol <=18 (catches light-grey ~225 AssistiveTouch dot on pure white 255 card!)
        for (thresh, bTol) in [(28, 28), (14, 18)] {
            if let hit = Self.locateBack(
                before: beforeRgba,
                after: afterRgba,
                back: backRgba,
                w: w,
                h: h,
                nearX: nearX,
                nearY: nearY,
                shiftX: shiftX,
                shiftY: shiftY,
                reachX: reachX,
                reachY: reachY,
                threshold: thresh,
                backTol: bTol
            ) {
                return hit
            }
            if allowFullscreenFallback && (reachX < 0.49 || reachY < 0.49) {
                if let hit = Self.locateBack(
                    before: beforeRgba,
                    after: afterRgba,
                    back: backRgba,
                    w: w,
                    h: h,
                    nearX: 0.5,
                    nearY: 0.5,
                    shiftX: shiftX,
                    shiftY: shiftY,
                    reachX: 0.5,
                    reachY: 0.5,
                    threshold: thresh,
                    backTol: bTol
                ) {
                    return hit
                }
            }
        }
        return nil
    }

    private func sendPacedDelta(dx: Double, dy: Double, buttons: UInt8, maxStep: Double, stepDelayUs: useconds_t, abortEpoch epoch: Int?) {
        let dist = hypot(dx, dy)
        if dist < 1.0 { return }
        let steps = max(1, Int(ceil(dist / maxStep)))
        var prevIx = 0
        var prevIy = 0
        for i in 1...steps {
            if let ep = epoch, isAborted(since: ep) {
                if buttons != 0 {
                    _ = sendMouseRaw(buttons: 0x00, dx: 0, dy: 0)
                }
                return
            }
            // Exact integer carry (esp32-iphone-agent pace.c) -> zero cumulative rounding drift
            let curIx = Int((dx * Double(i) / Double(steps)).rounded())
            let curIy = Int((dy * Double(i) / Double(steps)).rounded())
            let sx = curIx - prevIx
            let sy = curIy - prevIy
            prevIx = curIx
            prevIy = curIy
            let clampedX = Int8(max(-127, min(127, sx)))
            let clampedY = Int8(max(-127, min(127, sy)))
            if clampedX != 0 || clampedY != 0 {
                _ = sendMouseRaw(buttons: buttons, dx: clampedX, dy: clampedY)
                usleep(stepDelayUs)
            }
        }
    }

    /// Canonical Constant-Velocity Decoupled Coarse Move (#361):
    /// Locks ALL coarse moves (`calibratePointer`, `moveXY`, `moveToNormalized`) to `maxStep = 5.0 @ 6.5 ms`
    /// with a `22 ms` pause between finishing X and starting Y so iOS `IOHIDPointing`'s velocity IIR filter
    /// decays cleanly to `0` before Y begins!
    private func moveXY(dx: Int, dy: Int, buttons: UInt8 = 0, yFirst: Bool = false, abortEpoch epoch: Int? = nil) {
        if dx == 0 && dy == 0 { return }
        if buttons == 0 {
            if yFirst {
                sendPacedDelta(dx: 0, dy: Double(dy), buttons: 0, maxStep: 5.0, stepDelayUs: 6_500, abortEpoch: epoch)
                if let ep = epoch, isAborted(since: ep) { return }
                if dx != 0 && dy != 0 {
                    _ = sleepAbortableMs(22, abortEpoch: epoch)
                }
                sendPacedDelta(dx: Double(dx), dy: 0, buttons: 0, maxStep: 5.0, stepDelayUs: 6_500, abortEpoch: epoch)
            } else {
                sendPacedDelta(dx: Double(dx), dy: 0, buttons: 0, maxStep: 5.0, stepDelayUs: 6_500, abortEpoch: epoch)
                if let ep = epoch, isAborted(since: ep) { return }
                if dx != 0 && dy != 0 {
                    _ = sleepAbortableMs(22, abortEpoch: epoch)
                }
                sendPacedDelta(dx: 0, dy: Double(dy), buttons: 0, maxStep: 5.0, stepDelayUs: 6_500, abortEpoch: epoch)
            }
        } else {
            sendPacedDelta(dx: Double(dx), dy: Double(dy), buttons: buttons, maxStep: 7.0, stepDelayUs: 6_500, abortEpoch: epoch)
        }
    }

    /// 3-Tier Constant-Velocity Decoupled Corrective Move (#361 + #362):
    /// - `isolatedPulse == true` (micro-trim `<= 10 pt`): isolated `±1` HID counts separated by `20 ms` (outside iOS velocity window -> ~0.6-1.0pt quantum!)
    /// - Fine (`<= 35` units): `maxStep = 1.0 @ 8.5 ms` (`<= 14u`) or `2.0 @ 8.5 ms` (`15..35u`)
    /// - Coarse (`> 35` units): canonical `maxStep = 5.0 @ 6.5 ms`
    /// Always inserts a `20 ms` X->Y velocity-decay pause when moving both axes!
    private func moveCorrectiveXY(dx: Int, dy: Int, isolatedPulseX: Bool = false, isolatedPulseY: Bool = false, abortEpoch epoch: Int? = nil) {
        if dx != 0 {
            let ax = abs(dx)
            let stepX: Double
            let delayX: useconds_t
            if isolatedPulseX {
                stepX = 1.0
                delayX = 38_000
            } else if ax <= 14 {
                stepX = 1.0
                delayX = 8_500
            } else if ax <= 35 {
                stepX = 2.0
                delayX = 8_500
            } else {
                stepX = 5.0
                delayX = 6_500
            }
            sendPacedDelta(dx: Double(dx), dy: 0, buttons: 0, maxStep: stepX, stepDelayUs: delayX, abortEpoch: epoch)
            if let ep = epoch, isAborted(since: ep) { return }
            if dy != 0 {
                _ = sleepAbortableMs(20, abortEpoch: epoch)
            }
        }
        if dy != 0 {
            let ay = abs(dy)
            let stepY: Double
            let delayY: useconds_t
            if isolatedPulseY {
                stepY = 1.0
                delayY = 38_000
            } else if ay <= 14 {
                stepY = 1.0
                delayY = 8_500
            } else if ay <= 35 {
                stepY = 2.0
                delayY = 8_500
            } else {
                stepY = 5.0
                delayY = 6_500
            }
            sendPacedDelta(dx: 0, dy: Double(dy), buttons: 0, maxStep: stepY, stepDelayUs: delayY, abortEpoch: epoch)
        }
    }

    /// Rolling linear regression inverse (esp32-iphone-agent `pointer.go:580-608`, last 12 samples).
    private func fixAxis(_ t: Double, samples: [[Double]]) -> Double {
        guard samples.count >= 2 else { return t }
        let n = Double(samples.count)
        var sx = 0.0
        var sy = 0.0
        var sxx = 0.0
        var sxy = 0.0
        for s in samples {
            guard s.count == 2 else { continue }
            let a = s[0]
            let l = s[1]
            sx += a
            sy += l
            sxx += a * a
            sxy += a * l
        }
        let denom = n * sxx - sx * sx
        if abs(denom) < 1e-6 { return t }
        let m = (n * sxy - sx * sy) / denom
        let b = (sy - m * sx) / n
        if m < 0.85 || m > 1.15 || abs(b) > 0.1 {
            return t
        }
        return (t - b) / m
    }

    private func recordSeenSample(aimedX: Double, landedX: Double, aimedY: Double, landedY: Double) {
        calLock.lock()
        cal.seenX.append([aimedX, landedX])
        if cal.seenX.count > 12 {
            cal.seenX.removeFirst(cal.seenX.count - 12)
        }
        cal.seenY.append([aimedY, landedY])
        if cal.seenY.count > 12 {
            cal.seenY.removeFirst(cal.seenY.count - 12)
        }
        calLock.unlock()
        saveCalibration()
    }

    private func targetUnitsFor(normX: Double, normY: Double) -> (tx: Int, ty: Int, fixedX: Double, fixedY: Double) {
        calLock.lock()
        let c = cal
        calLock.unlock()
        let fx = max(0.0, min(1.0, fixAxis(normX, samples: c.seenX)))
        let fy = max(0.0, min(1.0, fixAxis(normY, samples: c.seenY)))
        let tx = Int(((fx - c.originX) * Double(c.spanW)).rounded())
        let ty = Int(((fy - c.originY) * Double(c.spanH)).rounded())
        return (tx, ty, fx, fy)
    }

    /// 2-Stop Flat-Bezel Interior Auto-Calibration (#339):
    /// Anchors via `flatBezelHome()` at `(posX=0, posY=50)` on the flat left bezel (`x ≈ 0.027`) and flat top bezel (`y ≈ 0.012`),
    /// then measures 2 flat-interior stops (`stopsX=[45, 130]`, `stopsY=[100, 260]`) completely clear of iPhone's ~60pt rounded corners!
    func calibratePointer(abortEpoch epoch: Int) -> (ok: Bool, statusCode: Int, message: String, info: [String: Any]) {
        guard intrChannel != nil else {
            return (false, 409, "Bluetooth HID is not connected", [:])
        }
        // If ReplayKit broadcast peer is connected on a static screen right after bridge boot (`latestJpeg == nil`),
        // send a tiny (+1, -1) micro-jiggle and wait up to 450ms for the first video frame!
        if !hasLiveScreen() {
            state.lock.lock()
            let peerAlive = state.hasBroadcastPeer || state.iosBroadcastStreaming
            state.lock.unlock()
            if peerAlive {
                _ = sendMouseRaw(buttons: 0, dx: 1, dy: 0)
                usleep(12_000)
                _ = sendMouseRaw(buttons: 0, dx: -1, dy: 0)
                let deadline = Date().timeIntervalSince1970 + 0.45
                while Date().timeIntervalSince1970 < deadline && !hasLiveScreen() {
                    if isAborted(since: epoch) { return (false, 409, "aborted by user", [:]) }
                    usleep(15_000)
                }
            }
        }
        guard hasLiveScreen() else {
            return (false, 409, "ReplayKit screen stream is required for auto-calibration", [:])
        }

        var stopsX = [36, 96]
        var stopsY = [100, 220]

        for attempt in 1...5 {
            if stopsX[0] < 14 || stopsY[0] < 65 { break }
            if isAborted(since: epoch) {
                return (false, 409, "aborted by user", [:])
            }
            flatBezelHome(abortEpoch: epoch)
            if isAborted(since: epoch) {
                return (false, 409, "aborted by user", [:])
            }

            var pts: [(ux: Int, uy: Int, rawX: Double, rawY: Double)] = []
            // flatBezelHome leaves pointer at (posX=0, posY=50)
            var prevX = 0
            var prevY = 50
            var halveX = false
            var halveY = false
            var missed = false

            for idx in 0..<2 {
                let sx = stopsX[idx]
                let sy = stopsY[idx]
                let stepX = sx - prevX
                let stepY = sy - prevY
                moveXY(dx: stepX, dy: stepY, buttons: 0, abortEpoch: epoch)
                posUnits = (sx, sy)
                if isAborted(since: epoch) {
                    return (false, 409, "aborted by user", [:])
                }
                // Capture seq strictly AFTER moveXY finishes so 60Hz ReplayKit frames emitted mid-flight
                // never short-circuit waitFreshFrame before BT L2CAP + iOS Compositor settle (#344)!
                let seqAfterMove = currentFrameSeqAndJpeg().seq
                if waitFreshFrame(afterSeq: seqAfterMove, timeoutMs: 220, settleMs: 110, abortEpoch: epoch) == nil {
                    _ = sleepAbortableMs(140, abortEpoch: epoch)
                }

                let p = locateCursorPrecision(
                    expectedX: 0.5,
                    expectedY: 0.5,
                    allowFullscreenFallback: true,
                    abortEpoch: epoch
                )
                guard let hit = p else {
                    fputs("[hid-calibrate] attempt=\(attempt) stop=(\(sx),\(sy)) tri-frame=miss\n", stderr)
                    missed = true
                    break
                }
                fputs(String(format: "[hid-calibrate] attempt=%d stop=(%d,%d) detected=(%.4f,%.4f) blobPx=%d method=%@\n", attempt, sx, sy, hit.x, hit.y, hit.blobPx, hit.method), stderr)
                if hit.x > 0.84 {
                    fputs("[hid-calibrate] attempt=\(attempt) stopX=\(sx) near right edge (>0.84); halving stopsX\n", stderr)
                    halveX = true
                }
                if hit.y > 0.86 {
                    fputs("[hid-calibrate] attempt=\(attempt) stopY=\(sy) near bottom edge (>0.86); halving stopsY\n", stderr)
                    halveY = true
                }
                if halveX || halveY { break }
                pts.append((ux: sx, uy: sy, rawX: hit.x, rawY: hit.y))
                prevX = sx
                prevY = sy
            }

            if !missed && !halveX && !halveY && pts.count == 2 {
                let a = pts[0]
                let b = pts[1]
                let dxNorm = b.rawX - a.rawX
                let dyNorm = b.rawY - a.rawY
                if dxNorm > 0.05 && dyNorm > 0.05 {
                    let spanW = Int((Double(b.ux - a.ux) / dxNorm).rounded())
                    let spanH = Int((Double(b.uy - a.uy) / dyNorm).rounded())
                    let aspect = Double(spanH) / Double(max(1, spanW))
                    if spanW >= 80 && spanW <= 5000 && spanH >= 100 && spanH <= 5000 && aspect >= 1.35 && aspect <= 2.95 {
                        // Ghost-free tri-frame already returns exact resting center (zero shift/2 subtraction!)
                        let ax = a.rawX
                        let bx = b.rawX
                        let ox = ax - Double(a.ux) / Double(spanW)
                        let oy = a.rawY - Double(a.uy) / Double(spanH)

                        // Flat left bezel is always in [-0.02, 0.08] and flat top bezel in [-0.05, 0.06]; reject anomalies!
                        if ox < -0.02 || ox > 0.08 || oy < -0.05 || oy > 0.06 {
                            fputs(String(format: "[hid-calibrate] attempt=%d suspicious flat-bezel origin=(%.4f,%.4f) (span=%dx%d); retrying\n", attempt, ox, oy, spanW, spanH), stderr)
                            if ox < -0.02 || ox > 0.08 {
                                stopsX = [max(16, stopsX[0] * 3 / 4), max(45, stopsX[1] * 3 / 4)]
                            }
                            if oy < -0.05 || oy > 0.06 {
                                stopsY = [max(75, 50 + (stopsY[0] - 50) * 3 / 4), max(130, 50 + (stopsY[1] - 50) * 3 / 4)]
                            }
                            continue
                        }
                        let cleanOy = oy

                        // Dual Coarse + Fine Gain Probe (#361):
                        // At Stop 2 (bx, by), send +10 fine 1-unit X ticks @ 8.5ms + 20ms pause + +12 fine 1-unit Y ticks @ 8.5ms
                        // and locate directly to measure true fineSpanW / fineSpanH!
                        var measuredFineW: Int? = nil
                        var measuredFineH: Int? = nil
                        var finalStopX = bx
                        var finalStopY = b.rawY
                        if !isAborted(since: epoch) {
                            let probeDx = bx > 0.72 ? -10 : 10
                            let probeDy = b.rawY > 0.75 ? -12 : 12
                            moveCorrectiveXY(dx: probeDx, dy: probeDy, isolatedPulseX: false, isolatedPulseY: false, abortEpoch: epoch)
                            let seqFine = currentFrameSeqAndJpeg().seq
                            if waitFreshFrame(afterSeq: seqFine, timeoutMs: 220, settleMs: 100, abortEpoch: epoch) == nil {
                                _ = sleepAbortableMs(120, abortEpoch: epoch)
                            }
                            if let fineHit = locateCursorPrecision(
                                expectedX: bx + Double(probeDx) / Double(spanW),
                                expectedY: b.rawY + Double(probeDy) / Double(spanH),
                                allowFullscreenFallback: true,
                                abortEpoch: epoch
                            ) {
                                finalStopX = fineHit.x
                                finalStopY = fineHit.y
                                let obsDx = (fineHit.x - bx) * (probeDx > 0 ? 1.0 : -1.0)
                                let obsDy = (fineHit.y - b.rawY) * (probeDy > 0 ? 1.0 : -1.0)
                                if obsDx >= 0.015 {
                                    let fw = Int((Double(abs(probeDx)) / obsDx).rounded())
                                    if fw >= 50 && fw <= 2000 { measuredFineW = fw }
                                }
                                if obsDy >= 0.010 {
                                    let fh = Int((Double(abs(probeDy)) / obsDy).rounded())
                                    if fh >= 80 && fh <= 3000 { measuredFineH = fh }
                                }
                                fputs(String(format: "[hid-calibrate] fine probe obs=(%.4f,%.4f) -> fineSpan=%@x%@\n", obsDx, obsDy, measuredFineW.map(String.init) ?? "nil", measuredFineH.map(String.init) ?? "nil"), stderr)
                            }
                        }

                        let defaultFineW = max(60, Int((Double(spanW) * 0.68).rounded()))
                        let defaultFineH = max(100, Int((Double(spanH) * 0.68).rounded()))
                        let fineW = measuredFineW ?? defaultFineW
                        let fineH = measuredFineH ?? defaultFineH

                        calLock.lock()
                        cal.spanW = spanW
                        cal.spanH = spanH
                        cal.fineSpanW = fineW
                        cal.fineSpanH = fineH
                        cal.pulseSpanW = max(80, Int((Double(fineW) * 1.25).rounded()))
                        cal.pulseSpanH = max(140, Int((Double(fineH) * 1.25).rounded()))
                        cal.originX = ox
                        cal.originY = cleanOy
                        cal.seenX = [[ax, ax], [bx, bx]]
                        cal.seenY = [[a.rawY, a.rawY], [b.rawY, b.rawY]]
                        cal.calibrated = true
                        calLock.unlock()
                        farMissCount = 0
                        lastVerifiedNorm = (finalStopX, finalStopY)
                        lastVerifiedTime = CFAbsoluteTimeGetCurrent()
                        let anchorU = targetUnitsFor(normX: finalStopX, normY: finalStopY)
                        posUnits = (anchorU.tx, anchorU.ty)
                        saveCalibration()

                        let msg = String(format: "calibrated flat-bezel span=%dx%d fineSpan=%dx%d origin=(%.4f,%.4f) stopsX=%@ stopsY=%@", spanW, spanH, fineW, fineH, ox, cleanOy, "\(stopsX)", "\(stopsY)")
                        fputs("[hid-calibrate] \(msg)\n", stderr)
                        let info: [String: Any] = [
                            "calibrated": true,
                            "spanW": spanW,
                            "spanH": spanH,
                            "fineSpanW": fineW,
                            "fineSpanH": fineH,
                            "originX": (ox * 10000.0).rounded() / 10000.0,
                            "originY": (cleanOy * 10000.0).rounded() / 10000.0,
                            "stopsX": stopsX,
                            "stopsY": stopsY,
                        ]
                        return (true, 200, msg, info)
                    }
                }
            }

            if missed {
                stopsX = [max(16, stopsX[0] * 3 / 4), max(45, stopsX[1] * 3 / 4)]
                stopsY = [max(68, stopsY[0] * 3 / 4), max(130, stopsY[1] * 3 / 4)]
            } else {
                if halveX {
                    stopsX = [max(16, stopsX[0] / 2), max(45, stopsX[1] / 2)]
                }
                if halveY {
                    stopsY = [max(68, 50 + (stopsY[0] - 50) / 2), max(130, 50 + (stopsY[1] - 50) / 2)]
                }
                if !halveX && !halveY {
                    stopsX = [max(16, stopsX[0] * 3 / 4), max(45, stopsX[1] * 3 / 4)]
                    stopsY = [max(68, 50 + (stopsY[0] - 50) * 3 / 4), max(130, 50 + (stopsY[1] - 50) * 3 / 4)]
                }
            }
        }

        return (false, 500, "Auto-calibration failed: pointer not detected reliably at any stop", [:])
    }

    func executeCalibrate() -> (ok: Bool, statusCode: Int, message: String, info: [String: Any]) {
        let epoch = currentAbortEpoch()
        return hidQueue.sync {
            if isAborted(since: epoch) {
                return (false, 409, "aborted by user", [:])
            }
            markHidActivity()
            return calibratePointer(abortEpoch: epoch)
        }
    }

    /// Automated ~1.5s live hardware diagnostic for Composite 16-bit Absolute HID (`Report ID 3`, `0..32767`) + Relative Click (`Report ID 2`):
    /// 1) Teleports `ID3` to `(0.25, 0.30)` and `(0.75, 0.70)`, measures actual landed `(x, y)` via wiggle/frame-diff,
    ///    computes affine accuracy & optional linear trim, and verifies `(0.50, 0.50)`.
    /// 2) Tests click/press strategies (`pure_abs`, `hybrid`, `hybrid_nudge`) using either caller-specified `(tapX, tapY)`
    ///    or a non-destructive 12%-height drag test `(0.50, 0.62) -> (0.50, 0.48)` and auto-selects the winning `pointerMode`!
    func executeProbeAbs(_ payload: [String: Any] = [:]) -> (ok: Bool, statusCode: Int, info: [String: Any]) {
        let epoch = currentAbortEpoch()
        return hidQueue.sync {
            if isAborted(since: epoch) {
                return (false, 409, ["ok": false, "message": "aborted by user"])
            }
            guard intrChannel != nil else {
                return (false, 409, ["ok": false, "message": "Bluetooth HID is not connected"])
            }
            markHidActivity()

            // Wake static screen if broadcast peer is alive with no frame yet
            if !hasLiveScreen() {
                state.lock.lock()
                let peerAlive = state.hasBroadcastPeer || state.iosBroadcastStreaming
                state.lock.unlock()
                if peerAlive {
                    _ = sendMouseRaw(buttons: 0, dx: 1, dy: 0)
                    usleep(12_000)
                    _ = sendMouseRaw(buttons: 0, dx: -1, dy: 0)
                    let deadline = Date().timeIntervalSince1970 + 0.45
                    while Date().timeIntervalSince1970 < deadline && !hasLiveScreen() {
                        usleep(15_000)
                    }
                }
            }
            guard hasLiveScreen() else {
                return (false, 409, ["ok": false, "message": "ReplayKit screen stream is required for probe-abs"])
            }

            state.lock.lock()
            let lw = Double(max(1, state.logicalWidth))
            let lh = Double(max(1, state.logicalHeight))
            state.lock.unlock()

            // Reset affine to raw identity (1, 1, 0, 0) while probing raw hardware mapping
            calLock.lock()
            absScaleX = 1.0
            absScaleY = 1.0
            absOffsetX = 0.0
            absOffsetY = 0.0
            calLock.unlock()

            func locateAtAbsTarget(tx: Double, ty: Double) -> (x: Double, y: Double, errPt: Double, source: String)? {
                let beforeSnap = currentFrameSeqAndJpeg()
                _ = sendAbsoluteMove(normX: tx, normY: ty, buttons: 0)
                let seqAfter = currentFrameSeqAndJpeg().seq
                let afterJpg = waitFreshFrame(afterSeq: seqAfter, timeoutMs: 240, settleMs: 110, abortEpoch: epoch) ?? currentFrameSeqAndJpeg().jpeg

                // Primary: 3-frame micro-wiggle using ID3 (+/- 2% absolute shift) so we don't depend on ID2 calibration!
                let shift = 0.024
                let dir = tx >= 0.70 ? -1.0 : 1.0
                if let bData = afterJpg {
                    _ = sendAbsoluteMove(normX: tx + dir * shift, normY: ty, buttons: 0)
                    let s1 = currentFrameSeqAndJpeg().seq
                    let aData = waitFreshFrame(afterSeq: s1, timeoutMs: 220, settleMs: 75, abortEpoch: epoch) ?? currentFrameSeqAndJpeg().jpeg
                    _ = sendAbsoluteMove(normX: tx, normY: ty, buttons: 0)
                    let s2 = currentFrameSeqAndJpeg().seq
                    let bkData = waitFreshFrame(afterSeq: s2, timeoutMs: 220, settleMs: 75, abortEpoch: epoch) ?? currentFrameSeqAndJpeg().jpeg
                    let w = 240
                    let h = 522
                    if let aJpg = aData,
                       let bRgba = Self.downsampleRGBA(bData, width: w, height: h),
                       let aRgba = Self.downsampleRGBA(aJpg, width: w, height: h) {
                        let bkRgba = bkData.flatMap { Self.downsampleRGBA($0, width: w, height: h) }
                        for (thresh, bTol) in [(28, 28), (14, 18)] {
                            if let hit = Self.locateBack(
                                before: bRgba, after: aRgba, back: bkRgba, w: w, h: h,
                                nearX: 0.5, nearY: 0.5, shiftX: dir * shift, shiftY: 0.0,
                                reachX: 0.5, reachY: 0.5, threshold: thresh, backTol: bTol
                            ) {
                                let errPt = hypot((tx - hit.x) * lw, (ty - hit.y) * lh)
                                return (hit.x, hit.y, errPt, "abs-wiggle")
                            }
                        }
                    }
                }

                // Fallback: relative 6-unit wiggleLocate (finds pointer even if ID3 didn't move on wiggle)
                if let hit = wiggleLocate(
                    nearX: 0.5, nearY: 0.5, reachX: 0.5, reachY: 0.5,
                    nudgeX: 6, nudgeY: 0, shiftX: 6.0 / Double(max(120, cal.spanW)), shiftY: 0.0,
                    allowFullscreenFallback: false, abortEpoch: epoch
                ) {
                    let errPt = hypot((tx - hit.x) * lw, (ty - hit.y) * lh)
                    return (hit.x, hit.y, errPt, "rel-wiggle")
                }

                // Last resort: 2-frame jump diff between beforeSnap and afterJpg
                if let bData = beforeSnap.jpeg, let aData = afterJpg,
                   let bRgba = Self.downsampleRGBA(bData, width: 240, height: 522),
                   let aRgba = Self.downsampleRGBA(aData, width: 240, height: 522),
                   let hit = Self.locateBack(
                    before: bRgba, after: aRgba, back: nil, w: 240, h: 522,
                    nearX: tx, nearY: ty, shiftX: 0.0, shiftY: 0.0,
                    reachX: 0.35, reachY: 0.35, threshold: 20, backTol: 28
                   ) {
                    let errPt = hypot((tx - hit.x) * lw, (ty - hit.y) * lh)
                    return (hit.x, hit.y, errPt, "jump-diff")
                }
                return nil
            }

            // 1. Teleport to p1 = (0.25, 0.30) and p2 = (0.75, 0.70)
            let p1 = locateAtAbsTarget(tx: 0.25, ty: 0.30)
            let p2 = locateAtAbsTarget(tx: 0.75, ty: 0.70)

            var absMoved = false
            if let a = p1, let b = p2 {
                let dxObs = b.x - a.x
                let dyObs = b.y - a.y
                if dxObs >= 0.20 && dyObs >= 0.15 {
                    absMoved = true
                    let sx = 0.50 / dxObs
                    let sy = 0.40 / dyObs
                    let ox = 0.25 - a.x * sx
                    let oy = 0.30 - a.y * sy
                    // Apply affine trim only if clean & well-behaved (within 0.85..1.15 scale, |offset| <= 0.12)
                    // and meaningfully better than raw identity (> 0.008 error)
                    if sx >= 0.85 && sx <= 1.15 && sy >= 0.85 && sy <= 1.15 && abs(ox) <= 0.12 && abs(oy) <= 0.12 {
                        let rawErr = max(a.errPt, b.errPt)
                        if rawErr > 4.0 {
                            calLock.lock()
                            absScaleX = sx
                            absScaleY = sy
                            absOffsetX = ox
                            absOffsetY = oy
                            calLock.unlock()
                        }
                    }
                }
            }

            let p3 = absMoved ? locateAtAbsTarget(tx: 0.50, ty: 0.50) : nil

            // 2. Optional Click / Press Strategy Probe (`pure_abs`, `hybrid`, `hybrid_nudge`)
            let testClicks = (payload["testClicks"] as? Bool) ?? true
            let tapXOpt = (payload["tapX"] as? NSNumber)?.doubleValue
            let tapYOpt = (payload["tapY"] as? NSNumber)?.doubleValue
            var clickResults: [String: Any] = [:]
            var winningMode: PointerMode = absMoved ? .hybrid : .relative

            if absMoved && testClicks {
                let strategies: [PointerMode] = [.pureAbs, .hybrid, .hybridNudge]
                var foundWinner: PointerMode? = nil
                for strat in strategies {
                    if isAborted(since: epoch) { break }
                    let snapBefore = currentFrameSeqAndJpeg()
                    let b64 = snapBefore.jpeg.flatMap { Self.downsampleLuma($0, width: 64, height: 64) }
                    if let tx = tapXOpt, let ty = tapYOpt {
                        _ = sendAbsoluteClick(mode: strat, normX: tx, normY: ty, holdUs: 45_000)
                    } else {
                        // Safe non-destructive gentle drag probe (0.50, 0.62) -> (0.50, 0.48)
                        _ = sendHybridPress(mode: strat, normX: 0.50, normY: 0.62)
                        usleep(20_000)
                        if strat == .pureAbs {
                            for step in 1...10 {
                                let ny = 0.62 - 0.14 * Double(step) / 10.0
                                _ = sendAbsoluteMove(normX: 0.50, normY: ny, buttons: 0x01)
                                usleep(10_000)
                            }
                        } else {
                            let dyUnits = Int((-0.14 * Double(max(120, cal.spanH))).rounded())
                            sendFastLinearDiagonal(dx: 0, dy: dyUnits, buttons: 0x01, maxStep: 6.0, stepDelayUs: 7_000, abortEpoch: epoch)
                        }
                        usleep(120_000)
                        _ = sendHybridRelease(mode: strat, normX: 0.50, normY: 0.48)
                        _ = sendMouseRaw(buttons: 0x00, dx: 0, dy: 0)
                    }
                    var changed = false
                    if let b = b64 {
                        for _ in 0..<22 {
                            let cur = currentFrameSeqAndJpeg()
                            if cur.seq > snapBefore.seq, let jpg = cur.jpeg,
                               let a = Self.downsampleLuma(jpg, width: 64, height: 64),
                               Self.hasScreenChanged(before64: b, after64: a, minRatio: 0.03) {
                                changed = true
                                break
                            }
                            usleep(10_000)
                        }
                    }
                    clickResults[strat.rawValue] = changed
                    fputs("[hid-probe-abs] strategy=\(strat.rawValue) changed=\(changed)\n", stderr)
                    if changed && foundWinner == nil {
                        foundWinner = strat
                        // If caller supplied a specific tap target, stop after first confirmed click so we don't double-tap!
                        if tapXOpt != nil && tapYOpt != nil {
                            break
                        }
                    }
                }
                if let w = foundWinner {
                    winningMode = w
                }
            }

            calLock.lock()
            let curSx = absScaleX
            let curSy = absScaleY
            let curOx = absOffsetX
            let curOy = absOffsetY
            pointerMode = winningMode
            calLock.unlock()

            state.lock.lock()
            state.pointerMode = winningMode.rawValue
            state.absSupported = absMoved
            state.lock.unlock()

            func fmtPt(_ r: (x: Double, y: Double, errPt: Double, source: String)?, tx: Double, ty: Double) -> [String: Any] {
                guard let r else { return ["target": [tx, ty], "detected": false] }
                return [
                    "target": [tx, ty],
                    "detected": true,
                    "actual": [(r.x * 10000.0).rounded() / 10000.0, (r.y * 10000.0).rounded() / 10000.0],
                    "errPt": (r.errPt * 10.0).rounded() / 10.0,
                    "source": r.source,
                ]
            }

            let info: [String: Any] = [
                "ok": true,
                "absMoved": absMoved,
                "p1": fmtPt(p1, tx: 0.25, ty: 0.30),
                "p2": fmtPt(p2, tx: 0.75, ty: 0.70),
                "p3": fmtPt(p3, tx: 0.50, ty: 0.50),
                "affine": [
                    "scaleX": (curSx * 10000.0).rounded() / 10000.0,
                    "scaleY": (curSy * 10000.0).rounded() / 10000.0,
                    "offsetX": (curOx * 10000.0).rounded() / 10000.0,
                    "offsetY": (curOy * 10000.0).rounded() / 10000.0,
                ],
                "clickProbe": clickResults,
                "selectedMode": winningMode.rawValue,
                "pointerMode": winningMode.rawValue,
            ]
            fputs("[hid-probe-abs] done absMoved=\(absMoved) selectedMode=\(winningMode.rawValue) p1=\(p1?.errPt ?? -1)pt p2=\(p2?.errPt ?? -1)pt p3=\(p3?.errPt ?? -1)pt\n", stderr)
            return (true, 200, info)
        }
    }

    /// Move cursor to normalized `(normX, normY)` using calibrated `(origin, span)` (no wiggle closed-loop).
    private func moveToNormalized(normX: Double, normY: Double, buttons: UInt8 = 0, allowRehome: Bool = true, abortEpoch epoch: Int? = nil) {
        if allowRehome && buttons == 0 && (posUnits == nil || movesSinceHome >= 10) {
            homeCursorToTopLeft(abortEpoch: epoch)
        }
        if let ep = epoch, isAborted(since: ep) { return }
        let cur = posUnits ?? (0, 0)
        let tgt = targetUnitsFor(normX: normX, normY: normY)
        let dx = tgt.tx - cur.x
        let dy = tgt.ty - cur.y
        if dx == 0 && dy == 0 { return }
        // When departing from top-left home (0,0) toward a target left of rounded bezel origin (dx < 0),
        // move Y down first so the pointer clears the rounded corner before sliding left.
        let yFirst = (cur.x == 0 && cur.y == 0 && dx < 0 && dy > 0)
        moveXY(dx: dx, dy: dy, buttons: buttons, yFirst: yFirst, abortEpoch: epoch)
        posUnits = (tgt.tx, tgt.ty)
        movesSinceHome += 1
    }

    /// 4-Pillar Precision Relative Solver (#361 + #362):
    /// 1) Verified-Anchor Relative Chaining (`lastVerifiedNorm` within 8.0s -> zero re-home, shorter deltas!)
    /// 2) Constant-Velocity Decoupled Kinematics (`5.0u @ 6.5ms` + `22ms` X->Y pause; isolated `±1 @ 20ms` micro-trim)
    /// 3) Full-Res `720×1564` ROI Ghost-Free Tri-Frame Localization (`M = min(|F_final - F_+|, |F_final - F_-|)`)
    /// 4) Dual Coarse + Fine + Isolated-Pulse Gain Solver (`<= 1.2 pt` target, up to 4 passes + online EWMA!)
    private func moveAndAimClosedLoop(
        normX: Double,
        normY: Double,
        lw: Double,
        lh: Double,
        abortEpoch epoch: Int
    ) -> AimResult {
        var didRehome = false
        if !cal.calibrated && hasLiveScreen() {
            didRehome = true
            _ = calibratePointer(abortEpoch: epoch)
            if isAborted(since: epoch) {
                return AimResult(foundX: nil, foundY: nil, errPt: nil, passes: 0, rehomed: didRehome, wiggleMethod: nil)
            }
        }

        let nowT = CFAbsoluteTimeGetCurrent()
        let tgt = targetUnitsFor(normX: normX, normY: normY)
        let anchorFresh: (x: Double, y: Double)? = {
            guard let a = lastVerifiedNorm, (nowT - lastVerifiedTime) <= 8.0, cal.calibrated else { return nil }
            return a
        }()

        if let anchor = anchorFresh {
            // Verified-Anchor Relative Chaining: compute delta directly from verified screen coordinate!
            let dNormX = normX - anchor.x
            let dNormY = normY - anchor.y
            let dPtX = abs(dNormX * lw)
            let dPtY = abs(dNormY * lh)
            calLock.lock()
            let cw = cal.spanW
            let ch = cal.spanH
            let fw = cal.fineSpanW ?? max(60, Int((Double(cw) * 0.68).rounded()))
            let fh = cal.fineSpanH ?? max(100, Int((Double(ch) * 0.68).rounded()))
            let pw = cal.pulseSpanW ?? max(80, Int((Double(fw) * 1.25).rounded()))
            let ph = cal.pulseSpanH ?? max(140, Int((Double(fh) * 1.25).rounded()))
            calLock.unlock()

            if dPtX <= 35.0 && dPtY <= 35.0 {
                let isoX = dPtX <= 10.0
                let isoY = dPtY <= 10.0
                let dx = Int((dNormX * Double(isoX ? pw : fw)).rounded())
                let dy = Int((dNormY * Double(isoY ? ph : fh)).rounded())
                moveCorrectiveXY(dx: dx, dy: dy, isolatedPulseX: isoX, isolatedPulseY: isoY, abortEpoch: epoch)
            } else {
                let dx = Int((dNormX * Double(cw)).rounded())
                let dy = Int((dNormY * Double(ch)).rounded())
                moveXY(dx: dx, dy: dy, buttons: 0, yFirst: false, abortEpoch: epoch)
            }
            posUnits = (tgt.tx, tgt.ty)
            movesSinceHome += 1
        } else {
            if posUnits == nil || movesSinceHome >= 10 {
                didRehome = true
                flatBezelHome(abortEpoch: epoch)
            }
            if isAborted(since: epoch) {
                return AimResult(foundX: nil, foundY: nil, errPt: nil, passes: 0, rehomed: didRehome, wiggleMethod: nil)
            }
            let cur = posUnits ?? (0, 50)
            let dxInit = tgt.tx - cur.x
            let dyInit = tgt.ty - cur.y
            let yFirst = (cur.x == 0 && cur.y == 0 && dxInit < 0 && dyInit > 0)
            moveXY(dx: dxInit, dy: dyInit, buttons: 0, yFirst: yFirst, abortEpoch: epoch)
            posUnits = (tgt.tx, tgt.ty)
            movesSinceHome += 1
        }

        if isAborted(since: epoch) {
            return AimResult(foundX: nil, foundY: nil, errPt: nil, passes: 0, rehomed: didRehome, wiggleMethod: nil)
        }
        guard hasLiveScreen() else {
            return AimResult(foundX: nil, foundY: nil, errPt: nil, passes: 0, rehomed: didRehome, wiggleMethod: nil)
        }

        let seqAfterMove = currentFrameSeqAndJpeg().seq
        if waitFreshFrame(afterSeq: seqAfterMove, timeoutMs: 220, settleMs: 95, abortEpoch: epoch) == nil {
            _ = sleepAbortableMs(115, abortEpoch: epoch)
        }

        var lastFoundX: Double? = nil
        var lastFoundY: Double? = nil
        var lastErrPt: Double? = nil
        var lastMethod: String? = nil
        var prevActualX: Double? = nil
        var prevActualY: Double? = nil
        var prevCorrX: Int = 0
        var prevCorrY: Int = 0
        var prevIsoX = false
        var prevIsoY = false
        var recalibratedInCall = false
        var passesRun = 0
        var appliedLastCorr = false

        let lockThresholdPt = 1.5
        let maxPasses = 4

        for pass in 1...maxPasses {
            if isAborted(since: epoch) {
                return AimResult(foundX: lastFoundX, foundY: lastFoundY, errPt: lastErrPt, passes: passesRun, rehomed: didRehome, wiggleMethod: lastMethod)
            }
            passesRun = pass
            appliedLastCorr = false

            let hit = locateCursorPrecision(
                expectedX: normX,
                expectedY: normY,
                allowFullscreenFallback: true,
                abortEpoch: epoch
            )
            guard let found = hit else {
                fputs(String(format: "[hid-closedloop] pass=%d target=(%.3f,%.3f) actual=(na,na) reason=wiggle_miss\n", pass, normX, normY), stderr)
                lastVerifiedNorm = nil
                break
            }

            lastFoundX = found.x
            lastFoundY = found.y
            lastMethod = found.method
            lastVerifiedNorm = (found.x, found.y)
            lastVerifiedTime = CFAbsoluteTimeGetCurrent()

            let errX = normX - found.x
            let errY = normY - found.y
            let errPtX = abs(errX * lw)
            let errPtY = abs(errY * lh)
            let errPt = hypot(errPtX, errPtY)
            lastErrPt = errPt

            // Online EWMA fine/pulse gain learning from previous corrective pass (#361/#362)
            if pass >= 2 {
                var updatedGain = false
                if let pax = prevActualX, prevCorrX != 0, abs(prevCorrX) <= 35 {
                    let obsDx = found.x - pax
                    if (obsDx * Double(prevCorrX)) > 0, abs(obsDx) >= 0.003 {
                        let instSpan = Double(prevCorrX) / obsDx
                        if instSpan >= 50 && instSpan <= 2500 {
                            calLock.lock()
                            if prevIsoX {
                                let old = Double(cal.pulseSpanW ?? max(80, Int(Double(cal.spanW) * 0.9)))
                                cal.pulseSpanW = Int((0.68 * old + 0.32 * instSpan).rounded())
                            } else {
                                let old = Double(cal.fineSpanW ?? max(60, Int(Double(cal.spanW) * 0.68)))
                                cal.fineSpanW = Int((0.70 * old + 0.30 * instSpan).rounded())
                            }
                            calLock.unlock()
                            updatedGain = true
                        }
                    }
                }
                if let pay = prevActualY, prevCorrY != 0, abs(prevCorrY) <= 35 {
                    let obsDy = found.y - pay
                    if (obsDy * Double(prevCorrY)) > 0, abs(obsDy) >= 0.002 {
                        let instSpan = Double(prevCorrY) / obsDy
                        if instSpan >= 80 && instSpan <= 3500 {
                            calLock.lock()
                            if prevIsoY {
                                let old = Double(cal.pulseSpanH ?? max(140, Int(Double(cal.spanH) * 0.9)))
                                cal.pulseSpanH = Int((0.68 * old + 0.32 * instSpan).rounded())
                            } else {
                                let old = Double(cal.fineSpanH ?? max(100, Int(Double(cal.spanH) * 0.68)))
                                cal.fineSpanH = Int((0.70 * old + 0.30 * instSpan).rounded())
                            }
                            calLock.unlock()
                            updatedGain = true
                        }
                    }
                }
                if updatedGain {
                    saveCalibration()
                }
            }

            if pass == 1 {
                if errPt <= 50.0 {
                    farMissCount = 0
                    if !recalibratedInCall && anchorFresh == nil {
                        recordSeenSample(aimedX: tgt.fixedX, landedX: found.x, aimedY: tgt.fixedY, landedY: found.y)
                    }
                } else {
                    farMissCount += 1
                    lastVerifiedNorm = nil
                    fputs(String(format: "[hid-closedloop] far miss #\(farMissCount) errPt=%.1f target=(%.3f,%.3f) actual=(%.3f,%.3f)\n", errPt, normX, normY, found.x, found.y), stderr)
                    if farMissCount >= 2 && !recalibratedInCall {
                        recalibratedInCall = true
                        didRehome = true
                        cal.calibrated = false
                        farMissCount = 0
                        let rec = calibratePointer(abortEpoch: epoch)
                        if rec.ok && !isAborted(since: epoch) {
                            prevActualX = nil
                            prevActualY = nil
                            prevCorrX = 0
                            prevCorrY = 0
                            moveToNormalized(normX: normX, normY: normY, buttons: 0, allowRehome: true, abortEpoch: epoch)
                            let seqAfterRec = currentFrameSeqAndJpeg().seq
                            if waitFreshFrame(afterSeq: seqAfterRec, timeoutMs: 220, settleMs: 95, abortEpoch: epoch) == nil {
                                _ = sleepAbortableMs(115, abortEpoch: epoch)
                            }
                            continue
                        }
                    }
                }
            }

            let effectiveLockPt = (pass >= 3) ? 2.0 : lockThresholdPt
            if errPt <= effectiveLockPt {
                let actualU = targetUnitsFor(normX: found.x, normY: found.y)
                posUnits = (actualU.tx, actualU.ty)
                fputs(String(format: "[hid-closedloop] pass=%d target=(%.3f,%.3f) actual=(%.3f,%.3f) errPt=%.1f blobPx=%d method=%@ corrected=locked\n", pass, normX, normY, found.x, found.y, errPt, found.blobPx, found.method), stderr)
                return AimResult(foundX: found.x, foundY: found.y, errPt: errPt, passes: passesRun, rehomed: didRehome, wiggleMethod: found.method)
            }

            calLock.lock()
            let cw = cal.spanW
            let ch = cal.spanH
            let fw = cal.fineSpanW ?? max(60, Int((Double(cw) * 0.68).rounded()))
            let fh = cal.fineSpanH ?? max(100, Int((Double(ch) * 0.68).rounded()))
            let pw = cal.pulseSpanW ?? max(80, Int((Double(fw) * 1.25).rounded()))
            let ph = cal.pulseSpanH ?? max(140, Int((Double(fh) * 1.25).rounded()))
            calLock.unlock()

            func computeAxisCorr(
                errNorm: Double,
                axisPts: Double,
                coarseSpan: Int,
                fineSpan: Int,
                pulseSpan: Int,
                actual: Double,
                prevActual: Double?,
                prevCorr: Int,
                passNum: Int
            ) -> (units: Int, isolated: Bool) {
                let absPt = abs(errNorm * axisPts)
                if absPt <= 0.75 {
                    return (0, false)
                }
                let useIsolated = absPt <= 10.0
                let useCoarse = abs(errNorm * Double(coarseSpan)) > 35.0
                let activeSpan = useCoarse ? coarseSpan : (useIsolated ? pulseSpan : fineSpan)
                let gainSchedule: Double = (passNum == 1) ? 0.88 : (passNum == 2 ? 0.95 : 1.00)

                if passNum >= 2, let pa = prevActual, prevCorr != 0 {
                    let obsDelta = actual - pa
                    if abs(obsDelta) >= 0.003 {
                        let obsPerUnit = obsDelta / Double(prevCorr)
                        let minSlope = 0.25 / Double(max(60, activeSpan))
                        let maxSlope = 4.5 / Double(max(60, activeSpan))
                        if obsPerUnit >= minSlope && obsPerUnit <= maxSlope {
                            let secant = (errNorm / obsPerUnit) * (passNum >= 3 ? 0.96 : 0.90)
                            let cap = max(1.0, abs(errNorm * Double(activeSpan)) * 1.35)
                            let clamped = max(-cap, min(cap, secant))
                            var out = Int(clamped.rounded())
                            if out == 0 && absPt > 0.95 {
                                out = errNorm > 0 ? 1 : -1
                            }
                            return (out, useIsolated && abs(out) <= 12)
                        }
                    }
                }

                let rawUnits = errNorm * Double(activeSpan) * gainSchedule
                var out = Int(rawUnits.rounded())
                if out == 0 && absPt > 0.95 {
                    out = errNorm > 0 ? 1 : -1
                }
                return (out, useIsolated && abs(out) <= 12)
            }

            let cx = computeAxisCorr(
                errNorm: errX, axisPts: lw, coarseSpan: cw, fineSpan: fw, pulseSpan: pw,
                actual: found.x, prevActual: prevActualX, prevCorr: prevCorrX, passNum: pass
            )
            let cy = computeAxisCorr(
                errNorm: errY, axisPts: lh, coarseSpan: ch, fineSpan: fh, pulseSpan: ph,
                actual: found.y, prevActual: prevActualY, prevCorr: prevCorrY, passNum: pass
            )
            let mx = cx.units
            let my = cy.units
            fputs(String(format: "[hid-closedloop] pass=%d target=(%.3f,%.3f) actual=(%.3f,%.3f) errPt=%.1f blobPx=%d method=%@ corr=(%d,%d) iso=(%@,%@)\n", pass, normX, normY, found.x, found.y, errPt, found.blobPx, found.method, mx, my, cx.isolated ? "1" : "0", cy.isolated ? "1" : "0"), stderr)

            if mx == 0 && my == 0 {
                let actualU = targetUnitsFor(normX: found.x, normY: found.y)
                posUnits = (actualU.tx, actualU.ty)
                return AimResult(foundX: found.x, foundY: found.y, errPt: errPt, passes: passesRun, rehomed: didRehome, wiggleMethod: found.method)
            }

            prevActualX = found.x
            prevActualY = found.y
            prevCorrX = mx
            prevCorrY = my
            prevIsoX = cx.isolated
            prevIsoY = cy.isolated
            appliedLastCorr = true

            moveCorrectiveXY(dx: mx, dy: my, isolatedPulseX: cx.isolated, isolatedPulseY: cy.isolated, abortEpoch: epoch)
            if let curPos = posUnits {
                posUnits = (curPos.x + mx, curPos.y + my)
            }
            let seqAfterCorr = currentFrameSeqAndJpeg().seq
            if waitFreshFrame(afterSeq: seqAfterCorr, timeoutMs: 200, settleMs: 85, abortEpoch: epoch) == nil {
                _ = sleepAbortableMs(105, abortEpoch: epoch)
            }
        }

        // Verify final resting position if the last pass applied a correction
        if appliedLastCorr, !isAborted(since: epoch), hasLiveScreen() {
            if let finalHit = locateCursorPrecision(
                expectedX: normX,
                expectedY: normY,
                allowFullscreenFallback: false,
                abortEpoch: epoch
            ) {
                let finalErrPt = hypot((normX - finalHit.x) * lw, (normY - finalHit.y) * lh)
                let actualU = targetUnitsFor(normX: finalHit.x, normY: finalHit.y)
                posUnits = (actualU.tx, actualU.ty)
                lastVerifiedNorm = (finalHit.x, finalHit.y)
                lastVerifiedTime = CFAbsoluteTimeGetCurrent()
                fputs(String(format: "[hid-closedloop] verify target=(%.3f,%.3f) actual=(%.3f,%.3f) errPt=%.1f method=%@\n", normX, normY, finalHit.x, finalHit.y, finalErrPt, finalHit.method), stderr)
                return AimResult(foundX: finalHit.x, foundY: finalHit.y, errPt: finalErrPt, passes: passesRun, rehomed: didRehome, wiggleMethod: finalHit.method)
            }
        }

        if let fx = lastFoundX, let fy = lastFoundY {
            let actualU = targetUnitsFor(normX: fx, normY: fy)
            posUnits = (actualU.tx, actualU.ty)
        }
        return AimResult(foundX: lastFoundX, foundY: lastFoundY, errPt: lastErrPt, passes: passesRun, rehomed: didRehome, wiggleMethod: lastMethod)
    }

    /// Fast cropped top-left nav-bar detector (`x ∈ [0.0, 0.34], y ∈ [0.04, 0.14]`, `< 45ms`):
    /// Detects explicit back/close text (`<`, `‹`, `←`, `×`, `✕`, `返回`, `取消`, `关闭`, `完成`, `Back`, `Cancel`, `Close`)
    /// via fast Vision OCR, or falls back to a distinct left-most nav-bar icon centroid (`x ∈ [0.02..0.14], y ∈ [0.05..0.12]`).
    private func detectTopLeftBackButton(jpegData: Data) -> (x: Double, y: Double, label: String)? {
        guard let cg = Self.decodeCGImage(from: jpegData) else { return nil }
        let fullW = Double(cg.width)
        let fullH = Double(cg.height)
        guard fullW >= 64, fullH >= 64 else { return nil }

        let cropX = 0.0
        let cropY = 0.04
        let cropW = 0.34
        let cropH = 0.10 // y in [0.04, 0.14]
        let rect = CGRect(
            x: floor(cropX * fullW),
            y: floor(cropY * fullH),
            width: ceil(cropW * fullW),
            height: ceil(cropH * fullH)
        ).intersection(CGRect(x: 0, y: 0, width: fullW, height: fullH))
        guard rect.width >= 16, rect.height >= 16, let cropped = cg.cropping(to: rect) else { return nil }

        let keywords = ["<", "‹", "←", "×", "✕", "✖", "返回", "取消", "关闭", "完成", "back", "cancel", "close", "done"]
        let req = VNRecognizeTextRequest()
        req.recognitionLevel = .fast
        req.usesLanguageCorrection = false
        req.recognitionLanguages = ["zh-Hans", "en-US"]
        let handler = VNImageRequestHandler(cgImage: cropped, options: [:])
        if (try? handler.perform([req])) != nil, let obs = req.results {
            var best: (x: Double, y: Double, label: String, score: Int)? = nil
            for item in obs {
                guard let cand = item.topCandidates(1).first else { continue }
                let raw = cand.string.trimmingCharacters(in: .whitespacesAndNewlines)
                let lower = raw.lowercased()
                guard !lower.isEmpty else { continue }
                let matched = keywords.contains { lower == $0 || lower.hasPrefix($0) || lower.contains($0) }
                let box = item.boundingBox
                // Vision boundingBox is bottom-left origin within `cropped`
                let cx = cropX + (Double(box.midX) * cropW)
                let cy = cropY + ((1.0 - Double(box.midY)) * cropH)
                if matched && cx >= 0.01 && cx <= 0.32 && cy >= 0.045 && cy <= 0.135 {
                    let score = (lower == "<" || lower == "‹" || lower == "←" || lower == "返回" || lower == "back" || lower == "×" || lower == "✕") ? 10 : 6
                    if best == nil || score > best!.score || (score == best!.score && cx < best!.x) {
                        best = (cx, cy, raw, score)
                    }
                }
            }
            if let hit = best {
                return (hit.x, hit.y, hit.label)
            }
        }

        // Icon fallback: inspect left-most nav slot x ∈ [0.02..0.14], y ∈ [0.05..0.12] for a high-contrast chevron/X glyph
        guard let rgba = Self.downsampleRGBA(jpegData, width: 200, height: 435) else { return nil }
        let x0 = Int(0.02 * 200.0)
        let x1 = Int(0.14 * 200.0)
        let y0 = Int(0.052 * 435.0)
        let y1 = Int(0.118 * 435.0)
        // Estimate local background luma from the border pixels of the nav slot
        var bgSum = 0
        var bgCnt = 0
        for x in x0..<x1 {
            for y in [y0, y1 - 1] {
                let idx = (y * 200 + x) * 4
                bgSum += (Int(rgba[idx]) + Int(rgba[idx + 1]) + Int(rgba[idx + 2])) / 3
                bgCnt += 1
            }
        }
        let bgLuma = bgCnt > 0 ? bgSum / bgCnt : 255
        var fgCnt = 0
        var sumX = 0.0
        var sumY = 0.0
        for y in y0..<y1 {
            for x in x0..<x1 {
                let idx = (y * 200 + x) * 4
                let luma = (Int(rgba[idx]) + Int(rgba[idx + 1]) + Int(rgba[idx + 2])) / 3
                if abs(luma - bgLuma) >= 36 {
                    fgCnt += 1
                    sumX += Double(x)
                    sumY += Double(y)
                }
            }
        }
        // Distinct nav icon (neither blank nor solid filled block)
        let slotArea = max(1, (x1 - x0) * (y1 - y0))
        if fgCnt >= 10 && fgCnt <= slotArea / 2 {
            let cx = (sumX / Double(fgCnt)) / 200.0
            let cy = (sumY / Double(fgCnt)) / 435.0
            return (cx, cy, "nav-icon")
        }
        return nil
    }

    /// 3-Stage Smart `back` (#338):
    /// 1) Tuned 22-step 60Hz iOS Left-Edge Pan (`~175 ms`) preserving `posUnits` (no `posUnits = nil` wipe!)
    /// 2) Cropped top-left nav-bar OCR/icon tap fallback (`< 45 ms`) if screen unchanged
    /// 3) Keyboard `Escape` (`0x29`) -> `⌘[` (`0x08, 0x2F`) fallback if still unchanged
    private func executeSmartBack(abortEpoch epoch: Int) -> (ok: Bool, statusCode: Int, message: String, method: String, changed: Bool) {
        func waitScreenChange(afterSeq: Int, before64: [UInt8]?, waitMs: Int) -> Bool {
            guard let b64 = before64 else { return true }
            let loops = max(1, waitMs / 10)
            var lastJpg: Data? = nil
            for _ in 0..<loops {
                if isAborted(since: epoch) { return false }
                let snap = currentFrameSeqAndJpeg()
                if snap.seq > afterSeq, let jpg = snap.jpeg {
                    lastJpg = jpg
                    if let a64 = Self.downsampleLuma(jpg, width: 64, height: 64),
                       Self.hasScreenChanged(before64: b64, after64: a64, minRatio: 0.035) {
                        return true
                    }
                }
                usleep(10_000)
            }
            if let jpg = lastJpg, let a64 = Self.downsampleLuma(jpg, width: 64, height: 64) {
                return Self.hasScreenChanged(before64: b64, after64: a64, minRatio: 0.035)
            }
            return false
        }

        let snapStart = currentFrameSeqAndJpeg()
        let before64 = snapStart.jpeg.flatMap { Self.downsampleLuma($0, width: 64, height: 64) }

        let activeMode = currentPointerMode()
        lastVerifiedNorm = nil
        lastVerifiedTime = 0

        // --- Stage 1: Tuned 60Hz iOS Left-Edge Pan (~175 ms) ---
        if activeMode != .relative {
            _ = sendAbsoluteMove(normX: 0.0, normY: 0.50, buttons: 0)
            usleep(6_000)
        } else {
            if posUnits == nil {
                flatBezelHome(abortEpoch: epoch)
            }
            if isAborted(since: epoch) { return (false, 409, "aborted by user", "no_change", false) }

            // Move to (x = 0, y = 0.50) and pin firmly to flat left bezel
            let edgeStart = targetUnitsFor(normX: 0.0, normY: 0.50)
            if let cur = posUnits {
                sendFastLinearDiagonal(dx: edgeStart.tx - cur.x, dy: edgeStart.ty - cur.y, buttons: 0, maxStep: 7.0, stepDelayUs: 3_500, abortEpoch: epoch)
            }
            for _ in 0..<5 {
                if isAborted(since: epoch) { return (false, 409, "aborted by user", "no_change", false) }
                _ = sendMouseRaw(buttons: 0, dx: -127, dy: 0)
                usleep(2_500)
            }
            usleep(6_000)
        }
        if isAborted(since: epoch) { return (false, 409, "aborted by user", "no_change", false) }

        // Press & dwell 28ms at left bezel so UIScreenEdgePanGestureRecognizer latches cleanly
        let downOk: Bool
        if activeMode == .pureAbs {
            downOk = sendAbsoluteMove(normX: 0.0, normY: 0.50, buttons: 0x01)
        } else if activeMode == .hybridNudge {
            _ = sendMouseRaw(buttons: 0x00, dx: 1, dy: 0)
            usleep(4_000)
            downOk = sendMouseRaw(buttons: 0x01, dx: -1, dy: 0)
        } else {
            downOk = sendMouseRaw(buttons: 0x01, dx: 0, dy: 0)
        }
        guard downOk else {
            return (false, 502, "HID back down failed rc=0x\(String(format: "%08X", UInt32(bitPattern: lastWriteRc)))", "no_change", false)
        }
        usleep(28_000)

        // 22-step 60Hz horizontal pan across 0.72 width (~132ms):
        // 6 gentle latch steps (~25% distance) + 16 brisk commit steps (~75% distance) -> crisp >500pt/s release velocity!
        let upOk: Bool
        if activeMode == .pureAbs {
            for i in 1...6 {
                if isAborted(since: epoch) {
                    _ = sendAbsoluteMove(normX: 0.0, normY: 0.50, buttons: 0)
                    return (false, 409, "aborted by user", "no_change", false)
                }
                _ = sendAbsoluteMove(normX: 0.18 * Double(i) / 6.0, normY: 0.50, buttons: 0x01)
                usleep(6_000)
            }
            for i in 1...16 {
                if isAborted(since: epoch) {
                    _ = sendAbsoluteMove(normX: 0.72, normY: 0.50, buttons: 0)
                    return (false, 409, "aborted by user", "no_change", false)
                }
                _ = sendAbsoluteMove(normX: 0.18 + 0.54 * Double(i) / 16.0, normY: 0.50, buttons: 0x01)
                usleep(6_000)
            }
            upOk = sendAbsoluteMove(normX: 0.72, normY: 0.50, buttons: 0x00)
        } else {
            calLock.lock()
            let spanWNow = Double(max(120, cal.spanW))
            calLock.unlock()
            let totalCounts = 0.72 * spanWNow
            let phaseACounts = totalCounts * 0.25
            let phaseBCounts = totalCounts - phaseACounts

            var prevA = 0
            for i in 1...6 {
                if isAborted(since: epoch) {
                    _ = sendMouseRaw(buttons: 0, dx: 0, dy: 0)
                    return (false, 409, "aborted by user", "no_change", false)
                }
                let curA = Int((phaseACounts * Double(i) / 6.0).rounded())
                let step = max(-127, min(127, curA - prevA))
                prevA = curA
                if step != 0 {
                    _ = sendMouseRaw(buttons: 0x01, dx: Int8(step), dy: 0)
                }
                usleep(6_000)
            }

            var prevB = 0
            for i in 1...16 {
                if isAborted(since: epoch) {
                    _ = sendMouseRaw(buttons: 0, dx: 0, dy: 0)
                    return (false, 409, "aborted by user", "no_change", false)
                }
                let curB = Int((phaseBCounts * Double(i) / 16.0).rounded())
                let step = max(-127, min(127, curB - prevB))
                prevB = curB
                if step != 0 {
                    _ = sendMouseRaw(buttons: 0x01, dx: Int8(step), dy: 0)
                }
                usleep(6_000)
            }

            // Immediate release (0ms hold) so iOS commits interactive pop!
            upOk = sendMouseRaw(buttons: 0x00, dx: 0, dy: 0)
        }
        // Keep posUnits tracked cleanly at end of pan (NEVER wipe posUnits = nil!)
        let endU = targetUnitsFor(normX: 0.72, normY: 0.50)
        posUnits = (endU.tx, endU.ty)
        movesSinceHome = 1
        if !upOk {
            return (false, 502, "HID back up failed rc=0x\(String(format: "%08X", UInt32(bitPattern: lastWriteRc)))", "no_change", false)
        }

        if before64 == nil || waitScreenChange(afterSeq: snapStart.seq, before64: before64, waitMs: 180) {
            return (true, 200, "back ok (edge_swipe)", "edge_swipe", true)
        }

        // --- Stage 2: Cropped Top-Left Nav-Bar OCR / Icon Fallback (< 45ms detection) ---
        if let latestJpg = currentFrameSeqAndJpeg().jpeg,
           let navBtn = detectTopLeftBackButton(jpegData: latestJpg) {
            let snapNav = currentFrameSeqAndJpeg()
            let navBefore64 = snapNav.jpeg.flatMap { Self.downsampleLuma($0, width: 64, height: 64) } ?? before64
            if activeMode != .relative {
                _ = sendAbsoluteClick(mode: activeMode, normX: navBtn.x, normY: navBtn.y, holdUs: 35_000)
            } else {
                let navTgt = targetUnitsFor(normX: navBtn.x, normY: navBtn.y)
                if let cur = posUnits {
                    sendFastLinearDiagonal(dx: navTgt.tx - cur.x, dy: navTgt.ty - cur.y, buttons: 0, maxStep: 7.0, stepDelayUs: 3_500, abortEpoch: epoch)
                }
                posUnits = (navTgt.tx, navTgt.ty)
                usleep(10_000)
                _ = sendMouseRaw(buttons: 0x01, dx: 0, dy: 0)
                usleep(35_000)
                _ = sendMouseRaw(buttons: 0x00, dx: 0, dy: 0)
            }
            fputs(String(format: "[hid-back] stage2 nav_button tap '%@' at (%.3f,%.3f)\n", navBtn.label, navBtn.x, navBtn.y), stderr)
            if waitScreenChange(afterSeq: snapNav.seq, before64: navBefore64, waitMs: 180) {
                return (true, 200, "back ok (nav_button: \(navBtn.label))", "nav_button", true)
            }
        }

        // --- Stage 3: Keyboard Dismiss / Back Fallback (`Escape` then `⌘[`) ---
        let snapEsc = currentFrameSeqAndJpeg()
        let escBefore64 = snapEsc.jpeg.flatMap { Self.downsampleLuma($0, width: 64, height: 64) } ?? before64
        _ = tapKey(modifiers: 0x00, keycode: 0x29, fast: true) // Escape
        if waitScreenChange(afterSeq: snapEsc.seq, before64: escBefore64, waitMs: 120) {
            return (true, 200, "back ok (keyboard_back: Escape)", "keyboard_back", true)
        }

        let snapCmd = currentFrameSeqAndJpeg()
        let cmdBefore64 = snapCmd.jpeg.flatMap { Self.downsampleLuma($0, width: 64, height: 64) } ?? before64
        _ = tapKey(modifiers: 0x08, keycode: 0x2F, fast: true) // Cmd+[
        if waitScreenChange(afterSeq: snapCmd.seq, before64: cmdBefore64, waitMs: 140) {
            return (true, 200, "back ok (keyboard_back: Cmd+[)", "keyboard_back", true)
        }

        return (true, 200, "back no_change", "no_change", false)
    }

    func executeInput(_ payload: [String: Any]) -> (ok: Bool, statusCode: Int, message: String, screenChanged: Bool?, method: String?, telemetry: [String: Any]?) {
        let tStart = CFAbsoluteTimeGetCurrent()
        let action = (payload["action"] as? String ?? "").lowercased()
        let actor = (payload["actor"] as? String ?? "").lowercased()
        let isFastHuman = (payload["fast"] as? Bool ?? false) || (actor == "human")

        if action == "clipboard" {
            let text = payload["text"] as? String ?? ""
            guard !text.isEmpty else { return (false, 400, "Missing text for clipboard", nil, nil, nil) }
            let delivered = onSendClipboardToIos?(text) ?? 0
            return (true, 200, "clipboard pushed to \(delivered) connected Disbot iOS peer(s)", nil, nil, nil)
        }
        if action == "calibrate" {
            let res = executeCalibrate()
            return (res.ok, res.statusCode, res.message, nil, nil, res.info.isEmpty ? nil : res.info)
        }
        if action == "reset_cursor" {
            let runCal = (payload["calibrate"] as? Bool) ?? false
            let epoch = currentAbortEpoch()
            return hidQueue.sync {
                if intrChannel != nil {
                    if runCal && hasLiveScreen() {
                        let res = calibratePointer(abortEpoch: epoch)
                        return (res.ok, res.statusCode, res.message, nil, nil, res.info.isEmpty ? nil : res.info)
                    }
                    flatBezelHome(abortEpoch: epoch)
                    return (true, 200, "Cursor homed to flat bezel (0, 50)", nil, nil, nil)
                } else {
                    posUnits = nil
                    movesSinceHome = 0
                    lastVerifiedNorm = nil
                    lastVerifiedTime = 0
                    return (true, 200, "Cursor state cleared (HID not yet connected)", nil, nil, nil)
                }
            }
        }

        let epoch = currentAbortEpoch()

        return hidQueue.sync {
            if isAborted(since: epoch) {
                return (false, 409, "aborted by user", nil, nil, nil)
            }
            guard intrChannel != nil else {
                return (false, 409, "Bluetooth HID is not connected to iPhone yet. Pair Mac in iPhone Settings -> Bluetooth first.", nil, nil, nil)
            }

            markHidActivity()

            func releaseAllIfAborted() -> (ok: Bool, statusCode: Int, message: String, screenChanged: Bool?, method: String?, telemetry: [String: Any]?)? {
                guard isAborted(since: epoch) else { return nil }
                _ = sendMouseRaw(buttons: 0x00, dx: 0, dy: 0)
                _ = sendKeyboardRaw(modifiers: 0x00, keycode: 0x00)
                return (false, 409, "aborted by user", nil, nil, nil)
            }

            func makeAimTelemetry(nx: Double, ny: Double, aim: AimResult) -> [String: Any] {
                let elapsedMs = Int(((CFAbsoluteTimeGetCurrent() - tStart) * 1000.0).rounded())
                var t: [String: Any] = [
                    "targetX": (nx * 10000.0).rounded() / 10000.0,
                    "targetY": (ny * 10000.0).rounded() / 10000.0,
                    "passes": aim.passes,
                    "elapsedMs": elapsedMs,
                    "rehomed": aim.rehomed,
                ]
                if let fx = aim.foundX { t["actualX"] = (fx * 10000.0).rounded() / 10000.0 }
                if let fy = aim.foundY { t["actualY"] = (fy * 10000.0).rounded() / 10000.0 }
                if let ep = aim.errPt { t["errPt"] = (ep * 10.0).rounded() / 10.0 }
                if let wm = aim.wiggleMethod { t["wiggleMethod"] = wm }
                return t
            }

            state.lock.lock()
            let lw = Double(max(1, state.logicalWidth))
            let lh = Double(max(1, state.logicalHeight))
            let streamLive = (state.hasBroadcastPeer || state.iosBroadcastStreaming) && state.latestJpeg != nil
            let seqPreAction = state.frameCount
            let jpegPreAction = streamLive ? state.latestJpeg : nil
            state.lock.unlock()

            let needScreenCheck = !isFastHuman && (
                action == "tap" || action == "double_tap" || action == "long_press" || action == "swipe" || action == "home" || action == "key"
            )
            let before64: [UInt8]? = {
                guard streamLive, needScreenCheck, let jpg = jpegPreAction else {
                    return nil
                }
                return Self.downsampleLuma(jpg, width: 64, height: 64)
            }()

            func checkScreenChangedAfterAction() -> Bool? {
                guard let b64 = before64 else { return nil }
                var afterJpeg: Data? = nil
                for _ in 0..<24 {
                    if isAborted(since: epoch) { return nil }
                    state.lock.lock()
                    let curSeq = state.frameCount
                    let curJpg = state.latestJpeg
                    state.lock.unlock()
                    if curSeq > seqPreAction, let jpg = curJpg {
                        afterJpeg = jpg
                        if let a64 = Self.downsampleLuma(jpg, width: 64, height: 64),
                           Self.hasScreenChanged(before64: b64, after64: a64) {
                            return true
                        }
                    }
                    usleep(10_000)
                }
                if let jpg = afterJpeg, let a64 = Self.downsampleLuma(jpg, width: 64, height: 64) {
                    return Self.hasScreenChanged(before64: b64, after64: a64)
                }
                return false
            }

            func resolveNorm(_ raw: Any?, limit: Double) -> Double {
                guard let num = (raw as? NSNumber)?.doubleValue else { return 0.5 }
                if num >= 0.0 && num <= 1.0 {
                    return num
                }
                return max(0.0, min(1.0, num / max(1.0, limit)))
            }

            func moveFastHuman(normX: Double, normY: Double) {
                lastVerifiedNorm = nil
                lastVerifiedTime = 0
                if posUnits == nil {
                    flatBezelHome(abortEpoch: epoch)
                }
                if isAborted(since: epoch) { return }
                let tgt = targetUnitsFor(normX: normX, normY: normY)
                let cur = posUnits ?? (0, 50)
                sendFastLinearDiagonal(dx: tgt.tx - cur.x, dy: tgt.ty - cur.y, buttons: 0, maxStep: 5.0, stepDelayUs: 6_500, abortEpoch: epoch)
                posUnits = (tgt.tx, tgt.ty)
                movesSinceHome += 1
            }

            let activeMode = currentPointerMode()

            switch action {
            case "move":
                let nx = resolveNorm(payload["x"], limit: lw)
                let ny = resolveNorm(payload["y"], limit: lh)
                if activeMode != .relative {
                    let ok = sendAbsoluteMove(normX: nx, normY: ny, buttons: 0)
                    if let aborted = releaseAllIfAborted() { return aborted }
                    return (ok, ok ? 200 : 502, String(format: "move ok (abs:%@) target=(%.3f,%.3f)", activeMode.rawValue, nx, ny), nil, activeMode.rawValue, nil)
                }
                if isFastHuman {
                    moveFastHuman(normX: nx, normY: ny)
                    if let aborted = releaseAllIfAborted() { return aborted }
                    return (true, 200, String(format: "move ok (fast-human) target=(%.3f,%.3f)", nx, ny), nil, nil, nil)
                }
                let aim = moveAndAimClosedLoop(normX: nx, normY: ny, lw: lw, lh: lh, abortEpoch: epoch)
                if let aborted = releaseAllIfAborted() { return aborted }
                let tel = makeAimTelemetry(nx: nx, ny: ny, aim: aim)
                if let fx = aim.foundX, let fy = aim.foundY, let ep = aim.errPt {
                    return (true, 200, String(format: "move ok target=(%.3f,%.3f) actual=(%.3f,%.3f) errPt=%.1f", nx, ny, fx, fy, ep), nil, nil, tel)
                }
                return (true, 200, String(format: "move ok target=(%.3f,%.3f) (open-loop)", nx, ny), nil, nil, tel)

            case "tap":
                let nx = resolveNorm(payload["x"], limit: lw)
                let ny = resolveNorm(payload["y"], limit: lh)
                if activeMode != .relative {
                    let ok = sendAbsoluteClick(mode: activeMode, normX: nx, normY: ny, holdUs: isFastHuman ? 35_000 : 45_000)
                    if let aborted = releaseAllIfAborted() { return aborted }
                    if !ok {
                        return (false, 502, "HID abs tap writeSync failed rc=0x\(String(format: "%08X", UInt32(bitPattern: lastWriteRc)))", nil, activeMode.rawValue, nil)
                    }
                    return (true, 200, "tap ok (abs:\(activeMode.rawValue))", isFastHuman ? nil : checkScreenChangedAfterAction(), activeMode.rawValue, nil)
                }
                if isFastHuman {
                    moveFastHuman(normX: nx, normY: ny)
                    if let aborted = releaseAllIfAborted() { return aborted }
                    let downOk = sendMouseRaw(buttons: 0x01, dx: 0, dy: 0)
                    usleep(35_000)
                    let upOk = sendMouseRaw(buttons: 0x00, dx: 0, dy: 0)
                    if !downOk || !upOk {
                        return (false, 502, "HID tap writeSync failed rc=0x\(String(format: "%08X", UInt32(bitPattern: lastWriteRc)))", nil, nil, nil)
                    }
                    return (true, 200, "tap ok (fast-human)", nil, nil, nil)
                }
                let aim = moveAndAimClosedLoop(normX: nx, normY: ny, lw: lw, lh: lh, abortEpoch: epoch)
                if let aborted = releaseAllIfAborted() { return aborted }
                usleep(10_000)
                if let aborted = releaseAllIfAborted() { return aborted }
                let downOk = sendMouseRaw(buttons: 0x01, dx: 0, dy: 0)
                usleep(55_000)
                let upOk = sendMouseRaw(buttons: 0x00, dx: 0, dy: 0)
                if !downOk || !upOk {
                    return (false, 502, "HID tap writeSync failed rc=0x\(String(format: "%08X", UInt32(bitPattern: lastWriteRc)))", nil, nil, nil)
                }
                let aimNote = aim.errPt.map { String(format: " (errPt=%.1f)", $0) } ?? ""
                let tel = makeAimTelemetry(nx: nx, ny: ny, aim: aim)
                return (true, 200, "tap ok\(aimNote)", checkScreenChangedAfterAction(), nil, tel)

            case "double_tap":
                let nx = resolveNorm(payload["x"], limit: lw)
                let ny = resolveNorm(payload["y"], limit: lh)
                if activeMode != .relative {
                    var allOk = true
                    for idx in 0..<2 {
                        if let aborted = releaseAllIfAborted() { return aborted }
                        if !sendAbsoluteClick(mode: activeMode, normX: nx, normY: ny, holdUs: 40_000) { allOk = false }
                        if idx == 0 { usleep(75_000) }
                    }
                    if !allOk {
                        return (false, 502, "HID abs double_tap writeSync failed rc=0x\(String(format: "%08X", UInt32(bitPattern: lastWriteRc)))", nil, activeMode.rawValue, nil)
                    }
                    return (true, 200, "double_tap ok (abs:\(activeMode.rawValue))", checkScreenChangedAfterAction(), activeMode.rawValue, nil)
                }
                if isFastHuman {
                    moveFastHuman(normX: nx, normY: ny)
                } else {
                    _ = moveAndAimClosedLoop(normX: nx, normY: ny, lw: lw, lh: lh, abortEpoch: epoch)
                }
                if let aborted = releaseAllIfAborted() { return aborted }
                usleep(10_000)
                var allOk = true
                for idx in 0..<2 {
                    if let aborted = releaseAllIfAborted() { return aborted }
                    if !sendMouseRaw(buttons: 0x01, dx: 0, dy: 0) { allOk = false }
                    usleep(45_000)
                    if !sendMouseRaw(buttons: 0x00, dx: 0, dy: 0) { allOk = false }
                    if idx == 0 { usleep(75_000) }
                }
                if !allOk {
                    return (false, 502, "HID double_tap writeSync failed rc=0x\(String(format: "%08X", UInt32(bitPattern: lastWriteRc)))", nil, nil, nil)
                }
                return (true, 200, "double_tap ok", checkScreenChangedAfterAction(), nil, nil)

            case "long_press":
                let nx = resolveNorm(payload["x"], limit: lw)
                let ny = resolveNorm(payload["y"], limit: lh)
                let rawDurMs = (payload["durationMs"] as? NSNumber)?.intValue ?? 650
                let durationMs = max(200, min(4000, rawDurMs))
                if activeMode != .relative {
                    guard sendHybridPress(mode: activeMode, normX: nx, normY: ny) else {
                        return (false, 502, "HID abs long_press down failed rc=0x\(String(format: "%08X", UInt32(bitPattern: lastWriteRc)))", nil, activeMode.rawValue, nil)
                    }
                    let slices = max(1, durationMs / 25)
                    for _ in 0..<slices {
                        if let aborted = releaseAllIfAborted() { return aborted }
                        usleep(25_000)
                    }
                    let upOk = sendHybridRelease(mode: activeMode, normX: nx, normY: ny)
                    if !upOk {
                        return (false, 502, "HID abs long_press up failed rc=0x\(String(format: "%08X", UInt32(bitPattern: lastWriteRc)))", nil, activeMode.rawValue, nil)
                    }
                    return (true, 200, "long_press ok (abs:\(activeMode.rawValue), \(durationMs)ms)", checkScreenChangedAfterAction(), activeMode.rawValue, nil)
                }
                if isFastHuman {
                    moveFastHuman(normX: nx, normY: ny)
                } else {
                    _ = moveAndAimClosedLoop(normX: nx, normY: ny, lw: lw, lh: lh, abortEpoch: epoch)
                }
                if let aborted = releaseAllIfAborted() { return aborted }
                usleep(10_000)
                guard sendMouseRaw(buttons: 0x01, dx: 0, dy: 0) else {
                    return (false, 502, "HID long_press down writeSync failed rc=0x\(String(format: "%08X", UInt32(bitPattern: lastWriteRc)))", nil, nil, nil)
                }
                let slices = max(1, durationMs / 25)
                for _ in 0..<slices {
                    if let aborted = releaseAllIfAborted() { return aborted }
                    usleep(25_000)
                }
                let upOk = sendMouseRaw(buttons: 0x00, dx: 0, dy: 0)
                if !upOk {
                    return (false, 502, "HID long_press up writeSync failed rc=0x\(String(format: "%08X", UInt32(bitPattern: lastWriteRc)))", nil, nil, nil)
                }
                return (true, 200, "long_press ok (\(durationMs)ms)", checkScreenChangedAfterAction(), nil, nil)

            case "swipe":
                lastVerifiedNorm = nil
                lastVerifiedTime = 0
                let nx1 = resolveNorm(payload["x"], limit: lw)
                let ny1 = resolveNorm(payload["y"], limit: lh)
                let nx2 = resolveNorm(payload["x2"], limit: lw)
                let ny2 = resolveNorm(payload["y2"], limit: lh)
                let isFlick = (payload["flick"] as? Bool) ?? false
                if activeMode != .relative {
                    let downOk = sendHybridPress(mode: activeMode, normX: nx1, normY: ny1)
                    usleep(20_000)
                    if activeMode == .pureAbs {
                        let steps = 20
                        for i in 1...steps {
                            if let aborted = releaseAllIfAborted() { return aborted }
                            let t = Double(i) / Double(steps)
                            _ = sendAbsoluteMove(normX: nx1 + (nx2 - nx1) * t, normY: ny1 + (ny2 - ny1) * t, buttons: 0x01)
                            usleep(8_000)
                        }
                    } else {
                        let u1 = targetUnitsFor(normX: nx1, normY: ny1)
                        let u2 = targetUnitsFor(normX: nx2, normY: ny2)
                        sendFastLinearDiagonal(dx: u2.tx - u1.tx, dy: u2.ty - u1.ty, buttons: 0x01, maxStep: 8.0, stepDelayUs: 7_000, abortEpoch: epoch)
                        posUnits = (u2.tx, u2.ty)
                    }
                    if let aborted = releaseAllIfAborted() { return aborted }
                    if !isFlick {
                        for _ in 0..<10 {
                            if let aborted = releaseAllIfAborted() { return aborted }
                            usleep(25_000)
                        }
                    }
                    let upOk = sendHybridRelease(mode: activeMode, normX: nx2, normY: ny2)
                    if !downOk || !upOk {
                        return (false, 502, "HID abs swipe failed rc=0x\(String(format: "%08X", UInt32(bitPattern: lastWriteRc)))", nil, activeMode.rawValue, nil)
                    }
                    return (true, 200, "swipe ok (abs:\(activeMode.rawValue))", checkScreenChangedAfterAction(), activeMode.rawValue, nil)
                }
                if !isFastHuman && !cal.calibrated && hasLiveScreen() {
                    _ = calibratePointer(abortEpoch: epoch)
                    if let aborted = releaseAllIfAborted() { return aborted }
                }
                if isFastHuman {
                    moveFastHuman(normX: nx1, normY: ny1)
                } else {
                    moveToNormalized(normX: nx1, normY: ny1, buttons: 0, allowRehome: true, abortEpoch: epoch)
                }
                if let aborted = releaseAllIfAborted() { return aborted }
                usleep(14_000)
                if let aborted = releaseAllIfAborted() { return aborted }
                let downOk = sendMouseRaw(buttons: 0x01, dx: 0, dy: 0)
                usleep(24_000)
                moveToNormalized(normX: nx2, normY: ny2, buttons: 0x01, allowRehome: false, abortEpoch: epoch)
                if let aborted = releaseAllIfAborted() { return aborted }
                if !isFlick {
                    for _ in 0..<10 {
                        if let aborted = releaseAllIfAborted() { return aborted }
                        usleep(25_000)
                    }
                }
                let upOk = sendMouseRaw(buttons: 0x00, dx: 0, dy: 0)
                if !downOk || !upOk {
                    return (false, 502, "HID swipe writeSync failed rc=0x\(String(format: "%08X", UInt32(bitPattern: lastWriteRc)))", nil, nil, nil)
                }
                return (true, 200, "swipe ok", checkScreenChangedAfterAction(), nil, nil)

            case "scroll", "wheel":
                let dy = (payload["dy"] as? NSNumber)?.doubleValue ?? -120.0
                if !isFastHuman, let _ = payload["x"], let _ = payload["y"] {
                    let nx = resolveNorm(payload["x"], limit: lw)
                    let ny = resolveNorm(payload["y"], limit: lh)
                    moveToNormalized(normX: nx, normY: ny, buttons: 0, allowRehome: false, abortEpoch: epoch)
                }
                if let aborted = releaseAllIfAborted() { return aborted }
                let wheelStep: Int8 = dy >= 0 ? 3 : -3
                let ticks = max(1, min(8, Int(abs(dy) / 50.0)))
                var allOk = true
                for _ in 0..<ticks {
                    if let aborted = releaseAllIfAborted() { return aborted }
                    if !sendMouseRaw(buttons: 0, dx: 0, dy: 0, wheel: wheelStep) { allOk = false }
                    usleep(12_000)
                }
                if !allOk {
                    return (false, 502, "HID scroll writeSync failed rc=0x\(String(format: "%08X", UInt32(bitPattern: lastWriteRc)))", nil, nil, nil)
                }
                return (true, 200, "scroll ok", nil, nil, nil)

            case "home":
                guard tapKey(modifiers: 0x08, keycode: 0x0B) else {
                    return (false, 502, "HID home writeSync failed rc=0x\(String(format: "%08X", UInt32(bitPattern: lastWriteRc)))", nil, nil, nil)
                }
                return (true, 200, "home ok", checkScreenChangedAfterAction(), nil, nil)

            case "spotlight":
                guard tapKey(modifiers: 0x08, keycode: 0x2C) else {
                    return (false, 502, "HID spotlight writeSync failed rc=0x\(String(format: "%08X", UInt32(bitPattern: lastWriteRc)))", nil, nil, nil)
                }
                return (true, 200, "spotlight ok", nil, nil, nil)

            case "back":
                let res = executeSmartBack(abortEpoch: epoch)
                return (res.ok, res.statusCode, res.message, res.changed, res.method, nil)

            case "type":
                let text = payload["text"] as? String ?? ""
                guard !text.isEmpty else { return (true, 200, "type empty", nil, nil, nil) }
                let hasNonAscii = text.unicodeScalars.contains { !$0.isASCII }
                if hasNonAscii {
                    let deliveredPeers = onSendClipboardToIos?(text) ?? 0
                    if deliveredPeers > 0 {
                        usleep(120_000)
                        if let aborted = releaseAllIfAborted() { return aborted }
                        _ = tapKey(modifiers: 0x08, keycode: 0x19) // Cmd+V
                        return (true, 200, "type unicode via clipboard+Cmd+V ok (peers=\(deliveredPeers))", nil, nil, nil)
                    }
                    let pinyin = Self.transliterateToAsciiPinyin(text)
                    fputs("[hid] No Disbot iOS app peer for Unicode clipboard; typing Pinyin fallback '\(pinyin)' for '\(text)'\n", stderr)
                    for ch in pinyin {
                        if let aborted = releaseAllIfAborted() { return aborted }
                        if let (mod, code) = Self.asciiToHidKey(ch) {
                            _ = tapKey(modifiers: mod, keycode: code, fast: true)
                        }
                    }
                    return (true, 200, "type unicode via pinyin fallback ok (\(pinyin))", nil, nil, nil)
                }
                for ch in text {
                    if let aborted = releaseAllIfAborted() { return aborted }
                    if ch == " " {
                        usleep(6_000)
                        _ = tapKey(modifiers: 0x00, keycode: 0x2C, fast: true)
                        usleep(8_000)
                    } else if let (mod, code) = Self.asciiToHidKey(ch) {
                        _ = tapKey(modifiers: mod, keycode: code, fast: true)
                    }
                }
                return (true, 200, "type ascii ok", nil, nil, nil)

            case "key":
                let rawKey = (payload["key"] as? String ?? "")
                let modArray = (payload["modifiers"] as? [String]) ?? []
                var extraMods: UInt8 = 0
                for m in modArray {
                    switch m.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
                    case "ctrl", "control": extraMods |= 0x01
                    case "shift": extraMods |= 0x02
                    case "alt", "opt", "option": extraMods |= 0x04
                    case "cmd", "command", "gui", "meta", "super": extraMods |= 0x08
                    default: break
                    }
                }
                if let (mod, code) = Self.parseKeyCombo(rawKey) {
                    guard tapKey(modifiers: mod | extraMods, keycode: code, fast: true) else {
                        return (false, 502, "HID key writeSync failed rc=0x\(String(format: "%08X", UInt32(bitPattern: lastWriteRc)))", nil, nil, nil)
                    }
                    return (true, 200, "key ok", checkScreenChangedAfterAction(), nil, nil)
                }
                return (false, 400, "Unsupported key: \(rawKey)", nil, nil, nil)

            default:
                return (false, 400, "Unsupported action: \(action)", nil, nil, nil)
            }
        }
    }

    func currentAbortEpochPublic() -> Int {
        return currentAbortEpoch()
    }

    func isAbortedPublic(since epoch: Int) -> Bool {
        return isAborted(since: epoch)
    }

    func isHidConnected() -> Bool {
        return hidQueue.sync { intrChannel != nil }
    }

    /// Parse any upstream `esp32-iphone-agent` key combo (e.g. `cmd+down`, `alt+backspace`, `ctrl+space`, `alt+shift+c`, `1`, `space`, `+`).
    private static func parseKeyCombo(_ rawCombo: String) -> (UInt8, UInt8)? {
        if rawCombo == " " {
            return (0x00, 0x2C)
        }
        let trimmed = rawCombo.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if trimmed == "+" {
            return asciiToHidKey("+")
        }
        // Single-character uppercase letter preserves Shift modifier cleanly!
        if trimmed.count == 1, let ch = trimmed.first {
            return asciiToHidKey(ch)
        }
        let lower = trimmed.lowercased()
        if let direct = namedKeyToHid(lower) {
            return direct
        }
        let parts = lower.split(separator: "+").map(String.init)
        guard !parts.isEmpty else { return nil }
        var mods: UInt8 = 0
        let keyToken = parts.last!
        if parts.count > 1 {
            for modTok in parts.dropLast() {
                switch modTok {
                case "ctrl", "control": mods |= 0x01
                case "shift": mods |= 0x02
                case "alt", "opt", "option": mods |= 0x04
                case "cmd", "command", "gui", "meta", "super": mods |= 0x08
                default: break
                }
            }
        }
        // Single-char key with explicit modifiers (preserve base keycode + OR modifiers)
        let base: (UInt8, UInt8)?
        switch keyToken {
        case "enter", "return": base = (0x00, 0x28)
        case "escape", "esc": base = (0x00, 0x29)
        case "backspace", "delete": base = (0x00, 0x2A)
        case "tab": base = (0x00, 0x2B)
        case "space": base = (0x00, 0x2C)
        case "right", "arrowright": base = (0x00, 0x4F)
        case "left", "arrowleft": base = (0x00, 0x50)
        case "down", "arrowdown": base = (0x00, 0x51)
        case "up", "arrowup": base = (0x00, 0x52)
        case "home": base = (0x08, 0x0B)
        default:
            if keyToken.count == 1, let ch = keyToken.first {
                base = asciiToHidKey(ch)
            } else {
                base = nil
            }
        }
        guard let (baseMod, code) = base else { return nil }
        return (mods | baseMod, code)
    }

    func sendKeyComboSync(_ combo: String, abortEpoch epoch: Int) throws {
        try hidQueue.sync {
            if isAborted(since: epoch) {
                _ = sendKeyboardRaw(modifiers: 0, keycode: 0)
                throw DeviceError(message: "aborted by user")
            }
            guard intrChannel != nil else {
                throw DeviceError(message: "Bluetooth HID not connected")
            }
            markHidActivity()
            guard let (mod, code) = Self.parseKeyCombo(combo) else {
                throw DeviceError(message: "Unsupported key combo: \(combo)")
            }
            guard tapKey(modifiers: mod, keycode: code) else {
                throw DeviceError(message: "HID key(\(combo)) writeSync failed rc=0x\(String(format: "%08X", UInt32(bitPattern: lastWriteRc)))")
            }
        }
    }

    func sendAsciiSync(_ text: String, abortEpoch epoch: Int) throws {
        try hidQueue.sync {
            if isAborted(since: epoch) {
                _ = sendKeyboardRaw(modifiers: 0, keycode: 0)
                throw DeviceError(message: "aborted by user")
            }
            guard intrChannel != nil else {
                throw DeviceError(message: "Bluetooth HID not connected")
            }
            markHidActivity()
            for ch in text {
                if isAborted(since: epoch) {
                    _ = sendKeyboardRaw(modifiers: 0, keycode: 0)
                    throw DeviceError(message: "aborted by user")
                }
                if ch == " " {
                    usleep(6_000)
                    guard tapKey(modifiers: 0x00, keycode: 0x2C, fast: true) else {
                        throw DeviceError(message: "HID space writeSync failed")
                    }
                    usleep(8_000)
                } else if let (mod, code) = Self.asciiToHidKey(ch) {
                    guard tapKey(modifiers: mod, keycode: code, fast: true) else {
                        throw DeviceError(message: "HID char writeSync failed")
                    }
                }
            }
        }
    }

    func tapNormalizedSync(x nx: Double, y ny: Double, abortEpoch epoch: Int) throws {
        try hidQueue.sync {
            if isAborted(since: epoch) {
                _ = sendMouseRaw(buttons: 0x00, dx: 0, dy: 0)
                throw DeviceError(message: "aborted by user")
            }
            guard intrChannel != nil else {
                throw DeviceError(message: "Bluetooth HID not connected")
            }
            markHidActivity()
            state.lock.lock()
            let lw = Double(max(1, state.logicalWidth))
            let lh = Double(max(1, state.logicalHeight))
            state.lock.unlock()

            _ = moveAndAimClosedLoop(normX: nx, normY: ny, lw: lw, lh: lh, abortEpoch: epoch)
            if isAborted(since: epoch) {
                _ = sendMouseRaw(buttons: 0x00, dx: 0, dy: 0)
                throw DeviceError(message: "aborted by user")
            }
            usleep(10_000)
            let downOk = sendMouseRaw(buttons: 0x01, dx: 0, dy: 0)
            usleep(55_000)
            let upOk = sendMouseRaw(buttons: 0x00, dx: 0, dy: 0)
            if !downOk || !upOk {
                throw DeviceError(message: "HID tap writeSync failed rc=0x\(String(format: "%08X", UInt32(bitPattern: lastWriteRc)))")
            }
        }
    }

    private static func namedKeyToHid(_ name: String) -> (UInt8, UInt8)? {
        switch name {
        case "enter", "return": return (0x00, 0x28)
        case "escape", "esc": return (0x00, 0x29)
        case "backspace", "delete": return (0x00, 0x2A)
        case "tab": return (0x00, 0x2B)
        case "space": return (0x00, 0x2C)
        case "right", "arrowright": return (0x00, 0x4F)
        case "left", "arrowleft": return (0x00, 0x50)
        case "down", "arrowdown": return (0x00, 0x51)
        case "up", "arrowup": return (0x00, 0x52)
        case "home", "cmd+h": return (0x08, 0x0B)
        case "spotlight", "cmd+space": return (0x08, 0x2C)
        case "cmd+c": return (0x08, 0x06)
        case "cmd+v": return (0x08, 0x19)
        case "cmd+a": return (0x08, 0x04)
        case "cmd+x": return (0x08, 0x1B)
        case "cmd+z": return (0x08, 0x1D)
        default:
            if name.count == 1, let ch = name.first {
                return asciiToHidKey(ch)
            }
            return nil
        }
    }

    private static func asciiToHidKey(_ ch: Character) -> (UInt8, UInt8)? {
        guard let scalar = ch.unicodeScalars.first, scalar.isASCII else { return nil }
        let v = scalar.value
        if v >= 97 && v <= 122 { // a-z
            return (0x00, UInt8(0x04 + (v - 97)))
        }
        if v >= 65 && v <= 90 { // A-Z
            return (0x02, UInt8(0x04 + (v - 65)))
        }
        if v >= 49 && v <= 57 { // 1-9
            return (0x00, UInt8(0x1E + (v - 49)))
        }
        switch ch {
        case "0": return (0x00, 0x27)
        case "\n", "\r": return (0x00, 0x28)
        case "\t": return (0x00, 0x2B)
        case " ": return (0x00, 0x2C)
        case "-": return (0x00, 0x2D)
        case "_": return (0x02, 0x2D)
        case "=": return (0x00, 0x2E)
        case "+": return (0x02, 0x2E)
        case "[": return (0x00, 0x2F)
        case "{": return (0x02, 0x2F)
        case "]": return (0x00, 0x30)
        case "}": return (0x02, 0x30)
        case "\\": return (0x00, 0x31)
        case "|": return (0x02, 0x31)
        case ";": return (0x00, 0x33)
        case ":": return (0x02, 0x33)
        case "'": return (0x00, 0x34)
        case "\"": return (0x02, 0x34)
        case "`": return (0x00, 0x35)
        case "~": return (0x02, 0x35)
        case ",": return (0x00, 0x36)
        case "<": return (0x02, 0x36)
        case ".": return (0x00, 0x37)
        case ">": return (0x02, 0x37)
        case "/": return (0x00, 0x38)
        case "?": return (0x02, 0x38)
        case "!": return (0x02, 0x1E)
        case "@": return (0x02, 0x1F)
        case "#": return (0x02, 0x20)
        case "$": return (0x02, 0x21)
        case "%": return (0x02, 0x22)
        case "^": return (0x02, 0x23)
        case "&": return (0x02, 0x24)
        case "*": return (0x02, 0x25)
        case "(": return (0x02, 0x26)
        case ")": return (0x02, 0x27)
        default: return nil
        }
    }
}

// MARK: - Local MJPEG + Latest JPEG Loopback Server (`127.0.0.1:19200`)

final class LocalMjpegServer {
    private let state: BridgeState
    private let queue = DispatchQueue(label: "com.disbot.consumer.mjpeg", qos: .userInteractive)
    private var listener: NWListener?

    private final class Subscriber {
        let id = UUID()
        let conn: NWConnection
        var inFlight = false
        var closed = false
        init(conn: NWConnection) { self.conn = conn }
    }

    private var subscribers: [UUID: Subscriber] = [:]
    private var lastBroadcastAt: TimeInterval = 0
    private var keepaliveTimer: DispatchSourceTimer?

    init(state: BridgeState) {
        self.state = state
    }

    private func makeFrameChunk(_ jpeg: Data) -> Data {
        // Trailing `--frame\r\n` flushes Chromium's MultipartImageResourceParser immediately
        // so <img> onLoad fires in <50ms even when the iPhone screen is completely static!
        let header = "Content-Type: image/jpeg\r\nContent-Length: \(jpeg.count)\r\n\r\n"
        var chunk = Data(header.utf8)
        chunk.append(jpeg)
        chunk.append(Data("\r\n--frame\r\n".utf8))
        return chunk
    }

    private func sendChunkToIdleSubscribers(_ chunk: Data) {
        lastBroadcastAt = Date().timeIntervalSince1970
        for sub in self.subscribers.values {
            if sub.closed || sub.inFlight { continue }
            sub.inFlight = true
            sub.conn.send(content: chunk, completion: .contentProcessed { [weak self, weak sub] err in
                guard let self, let sub else { return }
                sub.inFlight = false
                if err != nil {
                    sub.closed = true
                    sub.conn.cancel()
                    self.subscribers.removeValue(forKey: sub.id)
                }
            })
        }
    }

    func start() {
        let tcp = NWProtocolTCP.Options()
        tcp.noDelay = true
        tcp.enableKeepalive = true
        tcp.keepaliveIdle = 5
        tcp.keepaliveInterval = 2
        tcp.keepaliveCount = 3
        let params = NWParameters(tls: nil, tcp: tcp)
        params.allowLocalEndpointReuse = true
        params.requiredLocalEndpoint = NWEndpoint.hostPort(host: .ipv4(.loopback), port: NWEndpoint.Port(rawValue: MJPEG_PORT)!)

        do {
            let l = try NWListener(using: params)
            l.newConnectionHandler = { [weak self] conn in
                self?.handleClient(conn)
            }
            l.stateUpdateHandler = { st in
                if case .failed(let err) = st {
                    fputs("[mjpeg] listener failed: \(err)\n", stderr)
                }
            }
            l.start(queue: queue)
            listener = l

            // 1.0s idle keepalive: if iPhone screen is static (ReplayKit sends 0 frames),
            // re-emit cached JPEG once per second so late/reconnecting clients paint immediately.
            let timer = DispatchSource.makeTimerSource(queue: queue)
            timer.schedule(deadline: .now() + 1.0, repeating: 1.0)
            timer.setEventHandler { [weak self] in
                guard let self, !self.subscribers.isEmpty else { return }
                let now = Date().timeIntervalSince1970
                guard now - self.lastBroadcastAt >= 1.0 else { return }
                self.state.lock.lock()
                let cached = self.state.latestJpeg
                let streaming = self.state.hasBroadcastPeer || self.state.iosBroadcastStreaming
                self.state.lock.unlock()
                if streaming, let jpg = cached {
                    self.sendChunkToIdleSubscribers(self.makeFrameChunk(jpg))
                }
            }
            timer.resume()
            keepaliveTimer = timer
        } catch {
            fputs("[mjpeg] failed to bind 127.0.0.1:\(MJPEG_PORT): \(error)\n", stderr)
        }
    }

    func stop() {
        queue.sync {
            keepaliveTimer?.cancel()
            keepaliveTimer = nil
            for sub in subscribers.values {
                sub.closed = true
                sub.conn.cancel()
            }
            subscribers.removeAll()
            listener?.cancel()
            listener = nil
        }
    }

    func broadcastFrame(_ jpeg: Data) {
        queue.async { [weak self] in
            guard let self else { return }
            self.sendChunkToIdleSubscribers(self.makeFrameChunk(jpeg))
        }
    }

    private func handleClient(_ conn: NWConnection) {
        conn.start(queue: queue)
        conn.receive(minimumIncompleteLength: 1, maximumLength: 4096) { [weak self] data, _, _, err in
            guard let self else { return }
            if err != nil || data == nil {
                conn.cancel()
                return
            }
            let reqText = String(data: data!, encoding: .utf8) ?? ""
            let firstLine = reqText.split(separator: "\r\n", maxSplits: 1).first.map(String.init) ?? ""
            let parts = firstLine.split(separator: " ")
            let rawPath = parts.count >= 2 ? String(parts[1]) : "/"
            let path = rawPath.split(separator: "?", maxSplits: 1).first.map(String.init) ?? rawPath

            if path == "/mjpeg" {
                // End HTTP headers with opening `--frame\r\n` so every frame payload ends with trailing `--frame\r\n`
                let hdr = "HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=frame\r\nCache-Control: no-store, no-cache, must-revalidate\r\nPragma: no-cache\r\nConnection: close\r\n\r\n--frame\r\n"
                let sub = Subscriber(conn: conn)
                self.subscribers[sub.id] = sub
                conn.stateUpdateHandler = { [weak self, weak sub] st in
                    if case .cancelled = st {
                        if let id = sub?.id { self?.subscribers.removeValue(forKey: id) }
                    } else if case .failed = st {
                        if let id = sub?.id { self?.subscribers.removeValue(forKey: id) }
                    }
                }
                sub.inFlight = true
                conn.send(content: Data(hdr.utf8), completion: .contentProcessed { [weak self, weak sub] sendErr in
                    guard let self, let sub else { return }
                    sub.inFlight = false
                    if sendErr != nil {
                        sub.closed = true
                        conn.cancel()
                        self.subscribers.removeValue(forKey: sub.id)
                        return
                    }
                    // Immediately paint latest cached frame with trailing `--frame\r\n` so <img> onLoad fires in <50ms
                    self.state.lock.lock()
                    let cached = self.state.latestJpeg
                    self.state.lock.unlock()
                    if let jpg = cached {
                        let frameData = self.makeFrameChunk(jpg)
                        sub.inFlight = true
                        conn.send(content: frameData, completion: .contentProcessed { [weak self, weak sub] frameErr in
                            guard let self, let sub else { return }
                            sub.inFlight = false
                            if frameErr != nil {
                                sub.closed = true
                                conn.cancel()
                                self.subscribers.removeValue(forKey: sub.id)
                            }
                        })
                    }
                })
            } else if path == "/latest.jpg" {
                self.state.lock.lock()
                let cached = self.state.latestJpeg
                self.state.lock.unlock()
                if let jpg = cached {
                    let hdr = "HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\nContent-Length: \(jpg.count)\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
                    var out = Data(hdr.utf8)
                    out.append(jpg)
                    conn.send(content: out, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in
                        self.queue.asyncAfter(deadline: .now() + 0.05) { conn.cancel() }
                    })
                } else {
                    let body = "{\"ok\":false,\"error\":\"No consumer broadcast frame available yet\"}"
                    let resp = "HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/json\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)"
                    conn.send(content: Data(resp.utf8), contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in
                        self.queue.asyncAfter(deadline: .now() + 0.05) { conn.cancel() }
                    })
                }
            } else {
                let snap = self.state.snapshot()
                let jsonData = (try? JSONSerialization.data(withJSONObject: snap)) ?? Data("{\"ok\":true}".utf8)
                let hdr = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: \(jsonData.count)\r\nConnection: close\r\n\r\n"
                var out = Data(hdr.utf8)
                out.append(jsonData)
                conn.send(content: out, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in
                    self.queue.asyncAfter(deadline: .now() + 0.05) { conn.cancel() }
                })
            }
        }
    }
}

// MARK: - AWDL / Bonjour P2P Peer Server (`_disbot._tcp`, 9-byte "DSBT" Framing)

final class AWDLPeerHub {
    private let state: BridgeState
    private let hid: PhoneHIDBackend
    private let mjpeg: LocalMjpegServer
    var onStartInAppPair: ((String?, Bool?) -> [String: Any])? = nil
    private let queue = DispatchQueue(label: "com.disbot.consumer.awdl", qos: .userInteractive)

    private var listener: NWListener?
    private var probeTimer: DispatchSourceTimer?

    private final class PeerConn {
        let id = UUID()
        let conn: NWConnection
        var role: String = "unknown" // "app" | "broadcast"
        var deviceName: String = ""
        var rxBuffer = Data()
        var lastRxAt: TimeInterval = ProcessInfo.processInfo.systemUptime
        init(conn: NWConnection) { self.conn = conn }
    }

    private var peers: [UUID: PeerConn] = [:]

    init(state: BridgeState, hid: PhoneHIDBackend, mjpeg: LocalMjpegServer) {
        self.state = state
        self.hid = hid
        self.mjpeg = mjpeg
    }

    private func detectPrimaryLanIPv4() -> String? {
        var ifaddr: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&ifaddr) == 0, let first = ifaddr else { return nil }
        defer { freeifaddrs(ifaddr) }

        var preferred: [String: String] = [:]
        var fallback: String? = nil
        var ptr: UnsafeMutablePointer<ifaddrs>? = first
        while let cur = ptr {
            defer { ptr = cur.pointee.ifa_next }
            guard let addr = cur.pointee.ifa_addr, addr.pointee.sa_family == UInt8(AF_INET) else { continue }
            let flags = Int32(cur.pointee.ifa_flags)
            guard (flags & IFF_UP) != 0, (flags & IFF_LOOPBACK) == 0 else { continue }
            let name = String(cString: cur.pointee.ifa_name)
            if name.hasPrefix("bridge") || name.hasPrefix("utun") || name.hasPrefix("lo") || name.hasPrefix("awdl") || name.hasPrefix("llw") {
                continue
            }
            var hostBuf = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            if getnameinfo(addr, socklen_t(addr.pointee.sa_len), &hostBuf, socklen_t(hostBuf.count), nil, 0, NI_NUMERICHOST) == 0 {
                let ip = String(cString: hostBuf)
                if !ip.hasPrefix("169.254.") && !ip.hasPrefix("127.") {
                    preferred[name] = ip
                    if fallback == nil { fallback = ip }
                }
            }
        }
        return preferred["en0"] ?? preferred["en1"] ?? preferred["en15"] ?? fallback
    }

    private func buildTXTRecord() -> NWTXTRecord {
        let snap = state.snapshot()
        var txt = NWTXTRecord()
        txt["v"] = "1"
        txt["mac"] = snap["macName"] as? String ?? state.macName
        txt["btName"] = snap["btName"] as? String ?? state.macName
        txt["btAddr"] = snap["btAddress"] as? String ?? ""
        txt["httpPort"] = String(DAEMON_HTTP_PORT)
        let activePort = (snap["awdlTcpPort"] as? Int ?? 0)
        txt["tcpPort"] = String(activePort > 0 ? activePort : Int(DSBT_TCP_PORT))
        if let lanIp = detectPrimaryLanIPv4() {
            txt["lanIp"] = lanIp
        }
        txt["hidReady"] = (snap["hidPublished"] as? Bool ?? false) ? "1" : "0"
        txt["btConnected"] = (snap["btHidConnected"] as? Bool ?? false) ? "1" : "0"
        return txt
    }

    func start() {
        let tcp = NWProtocolTCP.Options()
        tcp.noDelay = true
        tcp.enableKeepalive = true
        tcp.keepaliveIdle = 5
        tcp.keepaliveInterval = 2
        tcp.keepaliveCount = 3
        let params = NWParameters(tls: nil, tcp: tcp)
        params.includePeerToPeer = false
        params.allowLocalEndpointReuse = true

        do {
            let l: NWListener
            if let fixedPort = NWEndpoint.Port(rawValue: DSBT_TCP_PORT) {
                do {
                    l = try NWListener(using: params, on: fixedPort)
                } catch {
                    fputs("[lan] Fixed port \(DSBT_TCP_PORT) unavailable (\(error)); falling back to ephemeral port\n", stderr)
                    l = try NWListener(using: params)
                }
            } else {
                l = try NWListener(using: params)
            }
            let svcName = state.macName
            l.service = NWListener.Service(name: svcName, type: "_disbot._tcp", domain: "local.", txtRecord: buildTXTRecord())
            l.newConnectionHandler = { [weak self] conn in
                self?.acceptPeer(conn)
            }
            l.stateUpdateHandler = { [weak self] st in
                guard let self else { return }
                switch st {
                case .ready:
                    let boundPort = l.port?.rawValue ?? 0
                    self.state.lock.lock()
                    self.state.awdlAdvertising = true
                    self.state.awdlServiceName = svcName
                    self.state.awdlTcpPort = boundPort
                    self.state.lock.unlock()
                    l.service = NWListener.Service(name: svcName, type: "_disbot._tcp", domain: "local.", txtRecord: self.buildTXTRecord())
                    fputs("[lan] Advertising _disbot._tcp (name=\(svcName), port=\(boundPort), lanIp=\(self.detectPrimaryLanIPv4() ?? ""), includePeerToPeer=false)\n", stderr)
                case .failed(let err):
                    self.state.lock.lock()
                    self.state.awdlAdvertising = false
                    self.state.lock.unlock()
                    fputs("[awdl] Listener failed: \(err)\n", stderr)
                case .cancelled:
                    self.state.lock.lock()
                    self.state.awdlAdvertising = false
                    self.state.lock.unlock()
                default:
                    break
                }
            }
            l.start(queue: queue)
            listener = l
            startPeerProbeTimer()
        } catch {
            fputs("[awdl] Failed to create NWListener: \(error)\n", stderr)
        }
    }

    private func startPeerProbeTimer() {
        probeTimer?.cancel()
        let t = DispatchSource.makeTimerSource(queue: queue)
        t.schedule(deadline: .now() + 5.0, repeating: 5.0)
        t.setEventHandler { [weak self] in
            self?.probePeersOnQueue()
        }
        t.resume()
        probeTimer = t
    }

    private func probePeersOnQueue() {
        guard !peers.isEmpty else { return }
        let nowUptime = ProcessInfo.processInfo.systemUptime
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000.0)
        var anyBroadcastActive = false
        var anyBroadcastStalled = false
        var deadIds: [UUID] = []

        for peer in peers.values {
            let idleSec = nowUptime - peer.lastRxAt
            if peer.role == "broadcast" {
                if idleSec > 30.0 {
                    fputs("[lan] Pruning dead half-open broadcast peer \(peer.id.uuidString.prefix(8)) (idle \(String(format: "%.1f", idleSec))s)\n", stderr)
                    deadIds.append(peer.id)
                    continue
                } else if idleSec > 15.0 {
                    anyBroadcastStalled = true
                } else {
                    anyBroadcastActive = true
                }
            } else if idleSec > 45.0 {
                fputs("[lan] Pruning stale app peer \(peer.id.uuidString.prefix(8)) (idle \(String(format: "%.1f", idleSec))s)\n", stderr)
                deadIds.append(peer.id)
                continue
            }
            // Send lightweight DSBT ping; any write error immediately tears down a half-open dead socket!
            sendJsonPacket(["type": "ping", "ts": nowMs], to: peer.conn, peerId: peer.id)
        }

        for id in deadIds {
            removePeer(id)
        }

        if peers.values.contains(where: { $0.role == "broadcast" }) {
            let stalledNow = !anyBroadcastActive && anyBroadcastStalled
            var changed = false
            state.lock.lock()
            if state.broadcastStalled != stalledNow {
                state.broadcastStalled = stalledNow
                changed = true
            }
            state.lock.unlock()
            if changed {
                fputs("[lan] Broadcast screenState changed: stalled=\(stalledNow)\n", stderr)
                refreshAdvertisementAndNotifyPeers()
            }
        }
    }

    func stop() {
        queue.sync {
            probeTimer?.cancel()
            probeTimer = nil
            for p in peers.values {
                p.conn.cancel()
            }
            peers.removeAll()
            listener?.cancel()
            listener = nil
        }
    }

    func refreshAdvertisementAndNotifyPeers() {
        queue.async { [weak self] in
            guard let self else { return }
            if let l = self.listener {
                let svcName = self.state.macName
                l.service = NWListener.Service(name: svcName, type: "_disbot._tcp", domain: "local.", txtRecord: self.buildTXTRecord())
            }
            let packet = self.state.peerStatePacket()
            for peer in self.peers.values where peer.role == "app" || peer.role == "broadcast" {
                self.sendJsonPacket(packet, to: peer.conn, peerId: peer.id)
            }
        }
    }

    func sendClipboardToAppPeers(_ text: String) -> Int {
        return queue.sync {
            let packet: [String: Any] = ["type": "clipboard", "text": text]
            var delivered = 0
            for peer in self.peers.values where peer.role == "app" {
                self.sendJsonPacket(packet, to: peer.conn)
                delivered += 1
            }
            return delivered
        }
    }

    private func acceptPeer(_ conn: NWConnection) {
        let peer = PeerConn(conn: conn)
        peers[peer.id] = peer
        conn.stateUpdateHandler = { [weak self, weak peer] st in
            guard let self, let peer else { return }
            switch st {
            case .failed, .cancelled:
                self.removePeer(peer.id)
            default:
                break
            }
        }
        conn.start(queue: queue)
        receiveLoop(peer)
    }

    private func removePeer(_ id: UUID) {
        guard let removed = peers.removeValue(forKey: id) else { return }
        removed.conn.cancel()
        recomputePeerPresence()
    }

    private func recomputePeerPresence() {
        let hasApp = peers.values.contains { $0.role == "app" }
        let hasBroadcast = peers.values.contains { $0.role == "broadcast" }
        let devName = peers.values.first(where: { !$0.deviceName.isEmpty })?.deviceName

        state.lock.lock()
        state.iosAppConnected = hasApp
        state.hasBroadcastPeer = hasBroadcast
        if !hasBroadcast {
            state.broadcastStalled = false
        }
        state.iosBroadcastStreaming = hasBroadcast
        if let dn = devName {
            state.peerDeviceName = dn
            if dn.lowercased() != "iphone" || state.lastKnownDeviceName == nil {
                state.lastKnownDeviceName = dn
            }
        } else if !hasApp && !hasBroadcast {
            state.peerDeviceName = nil
        }
        state.lock.unlock()
        if !hasBroadcast {
            hid.onBroadcastStreamingStateChanged(streaming: false)
        }
        refreshAdvertisementAndNotifyPeers()
    }

    private func receiveLoop(_ peer: PeerConn) {
        peer.conn.receive(minimumIncompleteLength: 1, maximumLength: 262_144) { [weak self, weak peer] data, _, isComplete, err in
            guard let self, let peer else { return }
            if let data, !data.isEmpty {
                peer.lastRxAt = ProcessInfo.processInfo.systemUptime
                if peer.role == "broadcast" {
                    state.lock.lock()
                    state.lastPeerRxAtMs = Int64(Date().timeIntervalSince1970 * 1000.0)
                    state.broadcastStalled = false
                    state.lock.unlock()
                }
                peer.rxBuffer.append(data)
                self.drainFrames(peer)
            }
            if isComplete || err != nil {
                self.removePeer(peer.id)
                return
            }
            self.receiveLoop(peer)
        }
    }

    private func drainFrames(_ peer: PeerConn) {
        while peer.rxBuffer.count >= 9 {
            // Sync to "DSBT" magic
            let b0 = peer.rxBuffer[peer.rxBuffer.startIndex]
            let b1 = peer.rxBuffer[peer.rxBuffer.startIndex + 1]
            let b2 = peer.rxBuffer[peer.rxBuffer.startIndex + 2]
            let b3 = peer.rxBuffer[peer.rxBuffer.startIndex + 3]
            if b0 != DSBT_MAGIC[0] || b1 != DSBT_MAGIC[1] || b2 != DSBT_MAGIC[2] || b3 != DSBT_MAGIC[3] {
                if let range = peer.rxBuffer.range(of: Data(DSBT_MAGIC)) {
                    peer.rxBuffer.removeSubrange(peer.rxBuffer.startIndex..<range.lowerBound)
                } else {
                    if peer.rxBuffer.count > 3 {
                        peer.rxBuffer.removeSubrange(peer.rxBuffer.startIndex..<(peer.rxBuffer.endIndex - 3))
                    }
                    return
                }
                if peer.rxBuffer.count < 9 { return }
            }

            let base = peer.rxBuffer.startIndex
            let pktType = peer.rxBuffer[base + 4]
            let len: UInt32 =
                (UInt32(peer.rxBuffer[base + 5]) << 24) |
                (UInt32(peer.rxBuffer[base + 6]) << 16) |
                (UInt32(peer.rxBuffer[base + 7]) << 8) |
                UInt32(peer.rxBuffer[base + 8])

            if Int(len) > MAX_DSBT_PAYLOAD {
                peer.rxBuffer.removeAll(keepingCapacity: false)
                return
            }
            let totalLen = 9 + Int(len)
            if peer.rxBuffer.count < totalLen {
                return
            }

            let payload = Data(peer.rxBuffer[(base + 9)..<(base + totalLen)])
            peer.rxBuffer.removeSubrange(base..<(base + totalLen))

            if pktType == DSBT_TYPE_JSON {
                handleControlJson(payload, from: peer)
            } else if pktType == DSBT_TYPE_JPEG {
                if peer.role == "unknown" {
                    peer.role = "broadcast"
                }
                if payload.count >= 4 && payload[0] == 0xFF && payload[1] == 0xD8 {
                    let wasStreaming: Bool
                    state.lock.lock()
                    wasStreaming = state.iosBroadcastStreaming
                    state.hasBroadcastPeer = true
                    state.lock.unlock()
                    state.recordFrame(payload)
                    mjpeg.broadcastFrame(payload)
                    if !wasStreaming {
                        hid.onBroadcastStreamingStateChanged(streaming: true)
                        refreshAdvertisementAndNotifyPeers()
                    }
                }
            }
        }
    }

    private func handleControlJson(_ payload: Data, from peer: PeerConn) {
        guard let obj = (try? JSONSerialization.jsonObject(with: payload)) as? [String: Any],
              let msgType = obj["type"] as? String else {
            return
        }

        switch msgType {
        case "hello":
            let role = (obj["role"] as? String ?? "app").lowercased()
            peer.role = (role == "broadcast") ? "broadcast" : "app"
            if let dev = obj["deviceName"] as? String, !dev.isEmpty {
                peer.deviceName = dev
            }
            state.lock.lock()
            if peer.role == "app" {
                state.iosAppConnected = true
            } else {
                state.hasBroadcastPeer = true
                state.iosBroadcastStreaming = true
            }
            if !peer.deviceName.isEmpty {
                state.peerDeviceName = peer.deviceName
            }
            if let w = (obj["logicalWidth"] as? NSNumber)?.intValue, w > 100 {
                state.logicalWidth = w
            }
            if let h = (obj["logicalHeight"] as? NSNumber)?.intValue, h > 100 {
                state.logicalHeight = h
            }
            if let s = (obj["scale"] as? NSNumber)?.intValue, s >= 1 && s <= 4 {
                state.scale = s
            }
            state.lock.unlock()
            // iOS 27 UIAccessibility.isAssistiveTouchRunning has a false-negative bug:
            // ONLY trust `true` from iOS telemetry; ignore `false` completely!
            if (obj["assistiveTouchRunning"] as? Bool) == true {
                hid.markAssistiveTouchVerifiedFromIos()
            }
            if peer.role == "broadcast" {
                hid.onBroadcastStreamingStateChanged(streaming: true)
            }
            sendJsonPacket(state.peerStatePacket(), to: peer.conn)
            refreshAdvertisementAndNotifyPeers()
            // Proactively auto-reconnect paired iPhone Bluetooth HID when Disbot iOS connects over Wi-Fi
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.hid.attemptOutboundHIDConnect(targetQuery: peer.deviceName, reason: "wifi-hello")
            }

        case "prepare_bt":
            let cleanStale = (obj["cleanStale"] as? Bool) ?? false
            let devName = peer.deviceName.isEmpty ? nil : peer.deviceName
            DispatchQueue.main.async { [weak self] in
                self?.hid.prepare(enableDiscoverable: true, cleanStale: cleanStale, targetDeviceName: devName)
            }

        case "start_in_app_pair":
            let devName = (obj["deviceName"] as? String) ?? (peer.deviceName.isEmpty ? nil : peer.deviceName)
            let atRunning = obj["assistiveTouchRunning"] as? Bool
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                _ = self.onStartInAppPair?(devName, atRunning)
                self.sendJsonPacket(self.state.peerStatePacket(), to: peer.conn)
            }

        case "takeover":
            let action = (obj["action"] as? String ?? "takeover").lowercased()
            state.lock.lock()
            if action == "takeover" {
                state.controlOwner = "human"
                state.agentPausedByHuman = true
                state.activeActionLabel = nil
            } else if action == "handback" {
                state.agentPausedByHuman = false
                state.controlOwner = (state.agentOwner != nil) ? "agent" : "human"
            } else if action == "release" {
                state.agentOwner = nil
                state.agentPausedByHuman = false
                state.controlOwner = "human"
                state.activeActionLabel = nil
            }
            state.lock.unlock()
            if action == "takeover" || action == "release" {
                _ = self.hid.abortCurrentInput()
                self.hid.releaseToStandby()
            }
            refreshAdvertisementAndNotifyPeers()

        case "release_control":
            fputs("[lan] Received release_control from \(peer.role) peer \(peer.id.uuidString.prefix(8)) -> aborting & releasing BLE HID\n", stderr)
            _ = self.hid.abortCurrentInput()
            state.lock.lock()
            state.agentOwner = nil
            state.agentPausedByHuman = false
            state.controlOwner = "human"
            state.activeActionLabel = nil
            state.lock.unlock()
            self.hid.releaseToStandby()
            refreshAdvertisementAndNotifyPeers()

        case "ping", "heartbeat", "status":
            // iOS 27 false-negative guard: ONLY trust `true`, NEVER let iOS `false` overwrite state!
            if (obj["assistiveTouchRunning"] as? Bool) == true {
                hid.markAssistiveTouchVerifiedFromIos()
            }
            if msgType == "ping" {
                let ts = Int64(Date().timeIntervalSince1970 * 1000.0)
                sendJsonPacket(["type": "pong", "ts": ts], to: peer.conn)
            }
            sendJsonPacket(state.peerStatePacket(), to: peer.conn)

        case "pop_assistive_touch":
            let openSettings = (obj["openSettings"] as? Bool) ?? false
            let epoch = self.hid.currentAbortEpochPublic()
            Task { @MainActor [weak self] in
                guard let self else { return }
                let res = await UpstreamEngine.popAssistiveTouchInSpotlight(
                    openSettings: openSettings,
                    hid: self.hid,
                    state: self.state,
                    abortEpoch: epoch
                )
                fputs("[awdl] pop_assistive_touch -> ok=\(res.ok) msg=\(res.message)\n", stderr)
            }

        default:
            break
        }
    }

    private func sendJsonPacket(_ dict: [String: Any], to conn: NWConnection, peerId: UUID? = nil) {
        guard let body = try? JSONSerialization.data(withJSONObject: dict) else { return }
        var lenBE = UInt32(body.count).bigEndian
        var frame = Data(DSBT_MAGIC)
        frame.append(DSBT_TYPE_JSON)
        withUnsafeBytes(of: &lenBE) { frame.append(contentsOf: $0) }
        frame.append(body)
        conn.send(content: frame, completion: .contentProcessed { [weak self] err in
            if let err, let peerId {
                fputs("[lan] Peer \(peerId.uuidString.prefix(8)) probe/send failed (\(err)); tearing down dead socket\n", stderr)
                self?.removePeer(peerId)
            }
        })
    }
}

// MARK: - Native Apple Vision ScreenElementExtractor (Set-of-Marks)

final class ScreenElementExtractor {
    private let state: BridgeState
    private let queue = DispatchQueue(label: "com.disbot.consumer.vision", qos: .userInitiated)

    struct RawElement {
        var kind: String // "text" | "icon"
        var label: String
        var region: String?
        var minX: Double
        var minY: Double
        var maxX: Double
        var maxY: Double
        var confidence: Double

        var width: Double { max(0.001, maxX - minX) }
        var height: Double { max(0.001, maxY - minY) }
        var centerX: Double { (minX + maxX) * 0.5 }
        var centerY: Double { (minY + maxY) * 0.5 }
    }

    init(state: BridgeState) {
        self.state = state
    }

    func extractAsync(annotate: Bool, completion: @escaping ([String: Any]) -> Void) {
        Task.detached(priority: .userInitiated) { [weak self] in
            guard let self else {
                completion(["ok": false, "error": "Extractor unavailable"])
                return
            }
            let result = await UpstreamEngine.extractUITreeElements(
                state: self.state,
                annotate: annotate,
                renderSoM: { cg, els in self.renderSetOfMarks(cgImage: cg, elements: els) }
            )
            completion(result)
        }
    }

    private func extractSync(annotate: Bool) -> [String: Any] {
        let t0 = CFAbsoluteTimeGetCurrent()
        state.lock.lock()
        let jpegData = state.latestJpeg
        let frameCount = state.frameCount
        let lw = Double(max(1, state.logicalWidth))
        let lh = Double(max(1, state.logicalHeight))
        state.lock.unlock()

        guard let jpeg = jpegData,
              let src = CGImageSourceCreateWithData(jpeg as CFData, nil),
              let cgImage = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
            return [
                "ok": false,
                "error": "No live iPhone broadcast frame available yet",
                "elapsedMs": 0,
                "count": 0,
                "elements": [],
            ]
        }

        let imgW = Double(max(1, cgImage.width))
        let imgH = Double(max(1, cgImage.height))

        let textReq = VNRecognizeTextRequest()
        textReq.recognitionLevel = .accurate
        textReq.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
        textReq.usesLanguageCorrection = false
        textReq.minimumTextHeight = 0.011

        let contourReq = VNDetectContoursRequest()
        contourReq.contrastAdjustment = 1.8
        contourReq.detectsDarkOnLight = true
        contourReq.maximumImageDimension = 512

        let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
        do {
            try handler.perform([textReq, contourReq])
        } catch {
            do {
                try handler.perform([textReq])
            } catch let err2 {
                return [
                    "ok": false,
                    "error": "Vision extraction failed: \(err2.localizedDescription)",
                    "elapsedMs": Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000.0).rounded()),
                    "count": 0,
                    "elements": [],
                ]
            }
        }

        // 1. Collect text observations (filter status bar y < 0.042)
        var textItems: [RawElement] = []
        if let obsList = textReq.results {
            for obs in obsList {
                guard let top = obs.topCandidates(1).first else { continue }
                let label = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
                if label.isEmpty { continue }
                let b = obs.boundingBox
                let minX = max(0.0, min(1.0, Double(b.minX)))
                let maxX = max(0.0, min(1.0, Double(b.maxX)))
                let minY = max(0.0, min(1.0, Double(1.0 - b.maxY)))
                let maxY = max(0.0, min(1.0, Double(1.0 - b.minY)))
                let cy = (minY + maxY) * 0.5
                if cy < 0.042 { continue }
                textItems.append(RawElement(
                    kind: "text",
                    label: label,
                    region: nil,
                    minX: minX,
                    minY: minY,
                    maxX: maxX,
                    maxY: maxY,
                    confidence: Double(top.confidence)
                ))
            }
        }

        // 2. Merge horizontally-adjacent text fragments on the same pill/button
        textItems.sort { a, b in
            let rowA = Int(floor(a.centerY / 0.024))
            let rowB = Int(floor(b.centerY / 0.024))
            if rowA != rowB { return rowA < rowB }
            return a.minX < b.minX
        }
        var mergedTexts: [RawElement] = []
        for item in textItems {
            if var prev = mergedTexts.last {
                let yDiff = abs(item.centerY - prev.centerY)
                let hRatio = max(item.height, prev.height) / max(0.001, min(item.height, prev.height))
                let gapX = item.minX - prev.maxX
                if yDiff < 0.015 && hRatio < 1.8 && gapX >= -0.01 && gapX <= 0.018 {
                    let prevLastAscii = prev.label.unicodeScalars.last?.isASCII ?? false
                    let nextFirstAscii = item.label.unicodeScalars.first?.isASCII ?? false
                    let joiner = (prevLastAscii && nextFirstAscii) ? " " : ""
                    prev.label = prev.label + joiner + item.label
                    prev.minX = min(prev.minX, item.minX)
                    prev.minY = min(prev.minY, item.minY)
                    prev.maxX = max(prev.maxX, item.maxX)
                    prev.maxY = max(prev.maxY, item.maxY)
                    prev.confidence = min(prev.confidence, item.confidence)
                    mergedTexts[mergedTexts.count - 1] = prev
                    continue
                }
            }
            mergedTexts.append(item)
        }

        // 3. Detect unlabeled compact UI icons in nav bars, bottom bars, and dialog corners
        var iconItems: [RawElement] = []
        if let contourObs = contourReq.results?.first {
            var candidates: [CGRect] = []
            for topContour in contourObs.topLevelContours {
                candidates.append(topContour.normalizedPath.boundingBox)
                for child in topContour.childContours {
                    candidates.append(child.normalizedPath.boundingBox)
                }
            }

            func overlapsExisting(_ r: RawElement, list: [RawElement], pad: Double) -> Bool {
                for other in list {
                    let ix1 = max(r.minX - pad, other.minX - pad)
                    let iy1 = max(r.minY - pad, other.minY - pad)
                    let ix2 = min(r.maxX + pad, other.maxX + pad)
                    let iy2 = min(r.maxY + pad, other.maxY + pad)
                    if ix2 > ix1 && iy2 > iy1 {
                        return true
                    }
                }
                return false
            }

            for cbox in candidates {
                let minX = max(0.0, min(1.0, Double(cbox.minX)))
                let maxX = max(0.0, min(1.0, Double(cbox.maxX)))
                let minY = max(0.0, min(1.0, Double(1.0 - cbox.maxY)))
                let maxY = max(0.0, min(1.0, Double(1.0 - cbox.minY)))
                let w = maxX - minX
                let h = maxY - minY
                let cx = (minX + maxX) * 0.5
                let cy = (minY + maxY) * 0.5
                if cy < 0.045 { continue }

                guard w >= 0.025 && w <= 0.145 && h >= 0.013 && h <= 0.072 else { continue }
                let pxW = w * imgW
                let pxH = h * imgH
                let aspect = pxW / max(1.0, pxH)
                guard aspect >= 0.45 && aspect <= 2.4 else { continue }

                let inNavBar = (cy >= 0.045 && cy <= 0.14)
                let inBottomBar = (cy >= 0.88 && cy <= 0.975)
                let inDialogCorner = (cy > 0.14 && cy < 0.88) && (cx <= 0.16 || cx >= 0.84) && (w <= 0.10 && h <= 0.05)
                guard inNavBar || inBottomBar || inDialogCorner else { continue }

                let regionHint: String
                if inNavBar {
                    if cx <= 0.28 { regionHint = "左上角" }
                    else if cx >= 0.72 { regionHint = "右上角" }
                    else { regionHint = "顶部栏" }
                } else if inBottomBar {
                    regionHint = "底部栏"
                } else {
                    regionHint = cx <= 0.5 ? "左侧图标" : "右侧图标"
                }

                let cand = RawElement(
                    kind: "icon",
                    label: "[图标按钮]",
                    region: regionHint,
                    minX: minX,
                    minY: minY,
                    maxX: maxX,
                    maxY: maxY,
                    confidence: 0.75
                )
                if overlapsExisting(cand, list: mergedTexts, pad: 0.012) { continue }
                if overlapsExisting(cand, list: iconItems, pad: 0.018) { continue }
                iconItems.append(cand)
                if iconItems.count >= 24 { break }
            }
        }

        // 4. Combine, sort top-to-bottom (row bucket 0.028) then left-to-right, cap at 90
        var combined = mergedTexts + iconItems
        combined.sort { a, b in
            let rowA = Int(floor(a.centerY / 0.028))
            let rowB = Int(floor(b.centerY / 0.028))
            if rowA != rowB { return rowA < rowB }
            return a.centerX < b.centerX
        }
        if combined.count > 90 {
            combined = Array(combined.prefix(90))
        }

        var serialized: [[String: Any]] = []
        serialized.reserveCapacity(combined.count)
        for (idx, el) in combined.enumerated() {
            let id = idx + 1
            let cx = (el.centerX * 1000.0).rounded() / 1000.0
            let cy = (el.centerY * 1000.0).rounded() / 1000.0
            let ptX = (el.centerX * lw * 10.0).rounded() / 10.0
            let ptY = (el.centerY * lh * 10.0).rounded() / 10.0
            var obj: [String: Any] = [
                "id": id,
                "kind": el.kind,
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
                "confidence": (el.confidence * 100.0).rounded() / 100.0,
            ]
            if let reg = el.region {
                obj["region"] = reg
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
            "elapsedMs": Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000.0).rounded()),
            "frameCount": frameCount,
            "logicalWidth": Int(lw),
            "logicalHeight": Int(lh),
            "count": serialized.count,
            "elements": serialized,
        ]

        if annotate, let annotatedJpeg = renderSetOfMarks(cgImage: cgImage, elements: combined) {
            response["annotatedJpegBase64"] = annotatedJpeg.base64EncodedString()
            response["elapsedMs"] = Int(((CFAbsoluteTimeGetCurrent() - t0) * 1000.0).rounded())
        }
        return response
    }

    private func renderSetOfMarks(cgImage: CGImage, elements: [RawElement]) -> Data? {
        let width = cgImage.width
        let height = cgImage.height
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            return nil
        }

        ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))

        ctx.saveGState()
        ctx.translateBy(x: 0, y: CGFloat(height))
        ctx.scaleBy(x: 1, y: -1)

        let nsCtx = NSGraphicsContext(cgContext: ctx, flipped: true)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = nsCtx

        let wF = CGFloat(width)
        let hF = CGFloat(height)
        let fontSize = max(12.0, min(20.0, wF * 0.022))
        let font = NSFont.boldSystemFont(ofSize: fontSize)
        let textAttrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: NSColor.white,
        ]

        for (idx, el) in elements.enumerated() {
            let rx = CGFloat(el.minX) * wF
            let ry = CGFloat(el.minY) * hF
            let rw = max(8.0, CGFloat(el.width) * wF)
            let rh = max(8.0, CGFloat(el.height) * hF)

            let strokeColor = (el.kind == "icon")
                ? NSColor(calibratedRed: 0.96, green: 0.62, blue: 0.04, alpha: 0.92)
                : NSColor(calibratedRed: 0.06, green: 0.72, blue: 0.50, alpha: 0.88)
            strokeColor.setStroke()
            let boxPath = NSBezierPath(roundedRect: NSRect(x: rx, y: ry, width: rw, height: rh), xRadius: 4, yRadius: 4)
            boxPath.lineWidth = max(1.5, wF * 0.0022)
            boxPath.stroke()

            let tag = "\(idx + 1)" as NSString
            let textSize = tag.size(withAttributes: textAttrs)
            let pillW = textSize.width + 8.0
            let pillH = textSize.height + 2.0
            let pillX = max(2.0, min(wF - pillW - 2.0, rx))
            let pillY = max(2.0, min(hF - pillH - 2.0, ry - pillH * 0.35))

            let pillBg = (el.kind == "icon")
                ? NSColor(calibratedRed: 0.78, green: 0.43, blue: 0.02, alpha: 0.94)
                : NSColor(calibratedRed: 0.06, green: 0.09, blue: 0.12, alpha: 0.90)
            pillBg.setFill()
            NSBezierPath(roundedRect: NSRect(x: pillX, y: pillY, width: pillW, height: pillH), xRadius: 4, yRadius: 4).fill()
            tag.draw(at: NSPoint(x: pillX + 4.0, y: pillY + 1.0), withAttributes: textAttrs)
        }

        NSGraphicsContext.restoreGraphicsState()
        ctx.restoreGState()

        guard let outImage = ctx.makeImage() else { return nil }
        let outData = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(outData, "public.jpeg" as CFString, 1, nil) else {
            return nil
        }
        let opts: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: 0.78]
        CGImageDestinationAddImage(dest, outImage, opts as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return outData as Data
    }
}

// MARK: - Local Control & Native AirDrop HTTP Server (`127.0.0.1:19201`)

final class LocalControlServer {
    private let state: BridgeState
    private let hid: PhoneHIDBackend
    private let awdl: AWDLPeerHub
    private let vision: ScreenElementExtractor
    private let blePairer: BlePairingPeripheral?
    private let queue = DispatchQueue(label: "com.disbot.consumer.ctrl", qos: .userInitiated)
    private var listener: NWListener?

    init(state: BridgeState, hid: PhoneHIDBackend, awdl: AWDLPeerHub, vision: ScreenElementExtractor, blePairer: BlePairingPeripheral?) {
        self.state = state
        self.hid = hid
        self.awdl = awdl
        self.vision = vision
        self.blePairer = blePairer
    }

    func start() {
        let tcp = NWProtocolTCP.Options()
        tcp.noDelay = true
        tcp.enableKeepalive = true
        tcp.keepaliveIdle = 5
        tcp.keepaliveInterval = 2
        tcp.keepaliveCount = 3
        let params = NWParameters(tls: nil, tcp: tcp)
        params.allowLocalEndpointReuse = true
        params.requiredLocalEndpoint = NWEndpoint.hostPort(host: .ipv4(.loopback), port: NWEndpoint.Port(rawValue: CTRL_PORT)!)

        do {
            let l = try NWListener(using: params)
            l.newConnectionHandler = { [weak self] conn in
                self?.handleClient(conn)
            }
            l.stateUpdateHandler = { st in
                if case .ready = st {
                    fputs("[ctrl] Listening on http://127.0.0.1:\(CTRL_PORT)\n", stderr)
                } else if case .failed(let err) = st {
                    fputs("[ctrl] Listener failed: \(err)\n", stderr)
                }
            }
            l.start(queue: queue)
            listener = l
        } catch {
            fputs("[ctrl] Failed to bind 127.0.0.1:\(CTRL_PORT): \(error)\n", stderr)
        }
    }

    func stop() {
        listener?.cancel()
        listener = nil
    }

    private func handleClient(_ conn: NWConnection) {
        conn.start(queue: queue)
        readFullRequest(conn, acc: Data())
    }

    private func readFullRequest(_ conn: NWConnection, acc: Data) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, err in
            guard let self else { return }
            var buf = acc
            if let data { buf.append(data) }

            let sep = Data("\r\n\r\n".utf8)
            if let range = buf.range(of: sep) {
                let hdrData = buf[buf.startIndex..<range.lowerBound]
                let hdrStr = String(data: hdrData, encoding: .utf8) ?? ""
                let bodyStart = range.upperBound
                var contentLength = 0
                for line in hdrStr.split(separator: "\r\n") {
                    if line.lowercased().hasPrefix("content-length:") {
                        contentLength = Int(line.dropFirst("content-length:".count).trimmingCharacters(in: .whitespaces)) ?? 0
                    }
                }
                let bodyAvail = buf.distance(from: bodyStart, to: buf.endIndex)
                if bodyAvail >= contentLength || isComplete {
                    let bodyEnd = buf.index(bodyStart, offsetBy: min(bodyAvail, contentLength))
                    let bodyData = Data(buf[bodyStart..<bodyEnd])
                    let remainder = bodyEnd < buf.endIndex ? Data(buf[bodyEnd..<buf.endIndex]) : Data()
                    self.dispatchHttp(headerStr: hdrStr, body: bodyData, remainder: remainder, conn: conn)
                    return
                }
            }

            if isComplete || err != nil {
                conn.cancel()
                return
            }
            self.readFullRequest(conn, acc: buf)
        }
    }

    private func sendJson(
        _ conn: NWConnection,
        status: Int,
        obj: [String: Any],
        keepAlive: Bool = false,
        remainder: Data = Data()
    ) {
        let statusText: String
        switch status {
        case 200: statusText = "OK"
        case 400: statusText = "Bad Request"
        case 404: statusText = "Not Found"
        case 409: statusText = "Conflict"
        default: statusText = "Error"
        }
        let data = (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{\"ok\":false}".utf8)
        let connHdr = keepAlive ? "keep-alive\r\nKeep-Alive: timeout=30" : "close"
        let hdr = "HTTP/1.1 \(status) \(statusText)\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: \(data.count)\r\nConnection: \(connHdr)\r\n\r\n"
        var out = Data(hdr.utf8)
        out.append(data)
        if keepAlive {
            conn.send(content: out, completion: .contentProcessed { [weak self] err in
                guard let self else { return }
                if err != nil {
                    conn.cancel()
                    return
                }
                self.readFullRequest(conn, acc: remainder)
            })
        } else {
            conn.send(content: out, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in
                self.queue.asyncAfter(deadline: .now() + 0.05) { conn.cancel() }
            })
        }
    }

    private func dispatchHttp(headerStr: String, body: Data, remainder: Data, conn: NWConnection) {
        let firstLine = headerStr.split(separator: "\r\n", maxSplits: 1).first.map(String.init) ?? ""
        let parts = firstLine.split(separator: " ")
        let method = parts.count >= 1 ? String(parts[0]).uppercased() : "GET"
        let rawPath = parts.count >= 2 ? String(parts[1]) : "/"
        let path = rawPath.split(separator: "?", maxSplits: 1).first.map(String.init) ?? rawPath
        let jsonBody = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
        let wantsKeepAlive = headerStr.lowercased().contains("connection: keep-alive")

        switch (method, path) {
        case ("POST", "/hid/pointer"):
            hid.handleHumanPointerAsync(jsonBody) { [weak self] status, resp in
                guard let self else { return }
                self.queue.async {
                    self.sendJson(conn, status: status, obj: resp, keepAlive: wantsKeepAlive, remainder: remainder)
                }
            }
            return

        case ("GET", "/status"), ("GET", "/health"):
            sendJson(conn, status: 200, obj: state.snapshot())

        case ("GET", "/vision/elements"):
            let queryStr = rawPath.split(separator: "?", maxSplits: 1).count > 1
                ? String(rawPath.split(separator: "?", maxSplits: 1)[1])
                : ""
            let annotate = queryStr.contains("annotate=1") || queryStr.contains("annotate=true")
            vision.extractAsync(annotate: annotate) { [weak self] result in
                guard let self else { return }
                let status = (result["ok"] as? Bool ?? false) ? 200 : 503
                self.sendJson(conn, status: status, obj: result)
            }

        case ("POST", "/bt/prepare"):
            let enableDisc = (jsonBody["enableDiscoverable"] as? Bool) ?? true
            let cleanStale = (jsonBody["cleanStaleMacPairing"] as? Bool) ?? false
            let targetName = (jsonBody["targetDeviceName"] as? String) ?? state.peerDeviceName
            DispatchQueue.main.sync {
                self.hid.prepare(enableDiscoverable: enableDisc, cleanStale: cleanStale, targetDeviceName: targetName)
            }
            sendJson(conn, status: 200, obj: state.snapshot())

        case ("POST", "/bt/connect"):
            let targetName = (jsonBody["targetDeviceName"] as? String) ?? (jsonBody["address"] as? String) ?? state.peerDeviceName
            DispatchQueue.main.async {
                self.hid.attemptOutboundHIDConnect(targetQuery: targetName, reason: "http-connect", force: true)
            }
            sendJson(conn, status: 200, obj: state.snapshot())

        case ("POST", "/bt/stop-discoverable"):
            DispatchQueue.main.sync {
                self.hid.stopDiscoverable()
            }
            sendJson(conn, status: 200, obj: state.snapshot())

        case ("POST", "/bt/clean-stale"):
            let targetName = (jsonBody["targetDeviceName"] as? String) ?? (jsonBody["deviceName"] as? String)
            var removed: [String] = []
            DispatchQueue.main.sync {
                removed = self.hid.cleanStalePairing(targetDeviceName: targetName, forceSavedAndDisconnectedPhones: true)
            }
            var snap = state.snapshot()
            snap["removed"] = removed
            sendJson(conn, status: 200, obj: snap)

        case ("POST", "/bt/forget"):
            var resp: [String: Any] = [:]
            DispatchQueue.main.sync {
                resp = self.hid.forgetPairedPhone()
            }
            sendJson(conn, status: 200, obj: resp)

        case ("POST", "/bt/mac-control"):
            let enabled = (jsonBody["enabled"] as? Bool) ?? false
            DispatchQueue.global(qos: .userInteractive).async { [weak self] in
                guard let self else { return }
                let resp = self.hid.setMacControl(enabled: enabled)
                self.queue.async {
                    self.sendJson(conn, status: 200, obj: resp)
                }
            }

        case ("POST", "/bt/start-in-app-pair"):
            let devName = (jsonBody["deviceName"] as? String) ?? (jsonBody["targetDeviceName"] as? String)
            let atRunning = jsonBody["assistiveTouchRunning"] as? Bool
            var resp: [String: Any] = [:]
            DispatchQueue.main.sync {
                if let bp = self.blePairer {
                    resp = bp.startInAppPair(deviceName: devName, assistiveTouchRunning: atRunning)
                } else {
                    resp = self.hid.startInAppPair(deviceName: devName, assistiveTouchRunning: atRunning)
                }
            }
            sendJson(conn, status: 200, obj: resp)

        case ("POST", "/airdrop"):
            guard let cardPath = jsonBody["cardPath"] as? String, !cardPath.isEmpty else {
                sendJson(conn, status: 400, obj: ["ok": false, "error": "Missing cardPath"])
                return
            }
            let fileURL = URL(fileURLWithPath: cardPath)
            guard FileManager.default.fileExists(atPath: fileURL.path) else {
                sendJson(conn, status: 400, obj: ["ok": false, "error": "cardPath does not exist: \(cardPath)"])
                return
            }
            var airDropLaunched = false
            DispatchQueue.main.sync {
                if let svc = NSSharingService(named: .sendViaAirDrop) {
                    NSApp.activate(ignoringOtherApps: true)
                    svc.perform(withItems: [fileURL])
                    airDropLaunched = true
                }
            }
            sendJson(conn, status: airDropLaunched ? 200 : 500, obj: [
                "ok": airDropLaunched,
                "cardPath": cardPath,
                "error": airDropLaunched ? NSNull() : "NSSharingService(.sendViaAirDrop) unavailable",
            ])

        case ("POST", "/hid/input"):
            let actionLower = (jsonBody["action"] as? String ?? "").lowercased()
            if actionLower == "pointer_enter" || actionLower == "pointer_move" || actionLower == "pointer_delta" || actionLower == "pointer_down" || actionLower == "pointer_up" || actionLower == "pointer_cancel" || actionLower == "wheel" {
                hid.handleHumanPointerAsync(jsonBody) { [weak self] status, resp in
                    guard let self else { return }
                    self.queue.async {
                        self.sendJson(conn, status: status, obj: resp)
                    }
                }
                return
            }
            if actionLower == "type" || actionLower == "clear_field" || actionLower == "open_app" {
                // Supersede any stale in-flight typing/clearing/open_app so two HanTyper runs can NEVER interleave keystrokes!
                let epoch = self.hid.abortCurrentInput()
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    if actionLower == "clear_field" {
                        let res = await UpstreamEngine.clearField(hid: self.hid, state: self.state, abortEpoch: epoch)
                        self.queue.async {
                            self.sendJson(conn, status: res.statusCode, obj: [
                                "ok": res.ok,
                                "message": res.message,
                                "btHidConnected": self.state.btHidConnected,
                            ])
                        }
                    } else if actionLower == "open_app" {
                        let appName = (jsonBody["app"] as? String ?? jsonBody["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                        let res = await UpstreamEngine.openApp(appName: appName, hid: self.hid, state: self.state, abortEpoch: epoch)
                        self.queue.async {
                            self.sendJson(conn, status: res.statusCode, obj: [
                                "ok": res.ok,
                                "message": res.message,
                                "result": res.result,
                                "app": appName,
                                "btHidConnected": self.state.btHidConnected,
                            ])
                        }
                    } else {
                        let text = jsonBody["text"] as? String ?? ""
                        let clear = (jsonBody["clear"] as? Bool) ?? (jsonBody["clear_before"] as? Bool) ?? false
                        let submit = (jsonBody["submit"] as? Bool) ?? (jsonBody["press_enter"] as? Bool) ?? (jsonBody["pressEnter"] as? Bool) ?? false
                        let commitIme = (jsonBody["commit_ime"] as? Bool) ?? (jsonBody["commitIme"] as? Bool) ?? false
                        let pick = (jsonBody["pick"] as? NSNumber)?.intValue
                        let mode = (jsonBody["mode"] as? String)?.lowercased()
                        let res = await UpstreamEngine.typeText(
                            text: text,
                            clear: clear,
                            pick: pick,
                            mode: mode,
                            submit: submit,
                            commitIme: commitIme,
                            hid: self.hid,
                            state: self.state,
                            abortEpoch: epoch
                        )
                        self.queue.async {
                            self.sendJson(conn, status: res.statusCode, obj: [
                                "ok": res.ok,
                                "message": res.message,
                                "btHidConnected": self.state.btHidConnected,
                            ])
                        }
                    }
                }
                return
            }
            // Run synchronous HID gestures off LocalControlServer's serial queue so POST /hid/abort executes in <1ms mid-gesture!
            DispatchQueue.global(qos: .userInteractive).async { [weak self] in
                guard let self else { return }
                let res = self.hid.executeInput(jsonBody)
                self.queue.async {
                    var resp: [String: Any] = [
                        "ok": res.ok,
                        "message": res.message,
                        "btHidConnected": self.state.btHidConnected,
                    ]
                    if let changed = res.screenChanged {
                        resp["screenChanged"] = changed
                        resp["changed"] = changed
                    }
                    if let method = res.method {
                        resp["method"] = method
                    }
                    if let tel = res.telemetry {
                        for (k, v) in tel {
                            resp[k] = v
                        }
                    }
                    self.sendJson(conn, status: res.statusCode, obj: resp)
                }
            }

        case ("POST", "/hid/open-app"):
            let appName = (jsonBody["app"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !appName.isEmpty else {
                sendJson(conn, status: 400, obj: ["ok": false, "error": "Missing app name"])
                return
            }
            let epoch = self.hid.currentAbortEpochPublic()
            Task { @MainActor [weak self] in
                guard let self else { return }
                let res = await UpstreamEngine.openApp(appName: appName, hid: self.hid, state: self.state, abortEpoch: epoch)
                self.queue.async {
                    self.sendJson(conn, status: res.statusCode, obj: [
                        "ok": res.ok,
                        "message": res.message,
                        "result": res.result,
                        "app": appName,
                        "btHidConnected": self.state.btHidConnected,
                    ])
                }
            }

        case ("POST", "/hid/clear-field"):
            let epoch = self.hid.currentAbortEpochPublic()
            Task { @MainActor [weak self] in
                guard let self else { return }
                let res = await UpstreamEngine.clearField(hid: self.hid, state: self.state, abortEpoch: epoch)
                self.queue.async {
                    self.sendJson(conn, status: res.statusCode, obj: [
                        "ok": res.ok,
                        "message": res.message,
                        "btHidConnected": self.state.btHidConnected,
                    ])
                }
            }

        case ("POST", "/hid/pop-assistive-touch"):
            let openSettings = (jsonBody["openSettings"] as? Bool) ?? false
            let epoch = self.hid.currentAbortEpochPublic()
            Task { @MainActor [weak self] in
                guard let self else { return }
                let res = await UpstreamEngine.popAssistiveTouchInSpotlight(
                    openSettings: openSettings,
                    hid: self.hid,
                    state: self.state,
                    abortEpoch: epoch
                )
                self.queue.async {
                    self.sendJson(conn, status: res.statusCode, obj: [
                        "ok": res.ok,
                        "message": res.message,
                        "btHidConnected": self.state.btHidConnected,
                    ])
                }
            }

        case ("POST", "/telemetry"):
            let atTrue = (jsonBody["assistiveTouchRunning"] as? Bool) == true
            state.lock.lock()
            if let devName = jsonBody["deviceName"] as? String {
                let clean = devName.trimmingCharacters(in: .whitespacesAndNewlines)
                if !clean.isEmpty {
                    state.peerDeviceName = clean
                }
            }
            state.lock.unlock()
            // iOS 27 false-negative guard: only accept positive `true`; ignore `false` and `NSNull`!
            if atTrue {
                hid.markAssistiveTouchVerifiedFromIos()
            }
            awdl.refreshAdvertisementAndNotifyPeers()
            sendJson(conn, status: 200, obj: state.snapshot())

        case ("POST", "/hid/abort"):
            let epoch = hid.abortCurrentInput()
            sendJson(conn, status: 200, obj: [
                "ok": true,
                "aborted": true,
                "epoch": epoch,
            ])

        case ("POST", "/hid/reset-cursor"):
            DispatchQueue.global(qos: .userInteractive).async { [weak self] in
                guard let self else { return }
                var reqPayload: [String: Any] = ["action": "reset_cursor"]
                if let calFlag = jsonBody["calibrate"] as? Bool {
                    reqPayload["calibrate"] = calFlag
                }
                let res = self.hid.executeInput(reqPayload)
                self.queue.async {
                    self.sendJson(conn, status: res.statusCode, obj: ["ok": res.ok, "message": res.message])
                }
            }

        case ("POST", "/hid/calibrate"):
            DispatchQueue.global(qos: .userInteractive).async { [weak self] in
                guard let self else { return }
                let res = self.hid.executeCalibrate()
                self.queue.async {
                    var resp: [String: Any] = [
                        "ok": res.ok,
                        "message": res.message,
                        "btHidConnected": self.state.btHidConnected,
                    ]
                    for (k, v) in res.info {
                        resp[k] = v
                    }
                    self.sendJson(conn, status: res.statusCode, obj: resp)
                }
            }

        case ("POST", "/hid/pointer-mode"):
            let requested = (jsonBody["mode"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let res = hid.setPointerMode(requested)
            var snap = state.snapshot()
            snap["ok"] = res.ok
            snap["pointerMode"] = res.mode
            if !res.ok {
                snap["error"] = "Invalid mode '\(requested)' (expected hybrid | pure_abs | hybrid_nudge | relative)"
            }
            sendJson(conn, status: res.ok ? 200 : 400, obj: snap)

        case ("POST", "/hid/probe-abs"):
            DispatchQueue.global(qos: .userInteractive).async { [weak self] in
                guard let self else { return }
                let res = self.hid.executeProbeAbs(jsonBody)
                self.queue.async {
                    self.sendJson(conn, status: res.statusCode, obj: res.info)
                }
            }

        case ("POST", "/takeover"):
            let action = (jsonBody["action"] as? String ?? "takeover").lowercased()
            let ownerArg = (jsonBody["owner"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            if action == "mac_takeover" {
                state.lock.lock()
                state.controlOwner = "human"
                state.agentPausedByHuman = true
                state.lock.unlock()
                DispatchQueue.global(qos: .userInteractive).async { [weak self] in
                    guard let self else { return }
                    let resp = self.hid.setMacControl(enabled: true)
                    self.awdl.refreshAdvertisementAndNotifyPeers()
                    self.queue.async {
                        self.sendJson(conn, status: 200, obj: resp)
                    }
                }
                return
            }
            state.lock.lock()
            if action == "takeover" {
                state.controlOwner = "human"
                state.agentPausedByHuman = true
                state.activeActionLabel = nil
            } else if action == "handback" {
                if let o = ownerArg, !o.isEmpty {
                    state.agentOwner = o
                }
                state.agentPausedByHuman = false
                state.controlOwner = (state.agentOwner != nil) ? "agent" : "human"
                hid.markHidActivity()
            } else if action == "claim" {
                let tag = (ownerArg?.isEmpty == false) ? ownerArg! : "disbot-agent"
                state.agentOwner = tag
                if !state.agentPausedByHuman {
                    state.controlOwner = "agent"
                    hid.markHidActivity()
                }
            } else {
                // release
                state.agentOwner = nil
                state.agentPausedByHuman = false
                state.controlOwner = "human"
                state.activeActionLabel = nil
            }
            state.lock.unlock()
            // Explicit Human vs. Agent boundary: releasing or stopping Agent IMMEDIATELY frees BLE HID back to standby
            // (0.6 ms!) so the user immediately gets their physical iPhone soft keyboard & 120Hz touch back!
            if action == "release" || action == "takeover" {
                hid.releaseToStandby()
            }
            awdl.refreshAdvertisementAndNotifyPeers()
            sendJson(conn, status: 200, obj: state.snapshot())

        case ("POST", "/shutdown"):
            sendJson(conn, status: 200, obj: ["ok": true, "shuttingDown": true])
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) {
                kill(getpid(), SIGTERM)
            }

        default:
            sendJson(conn, status: 404, obj: ["ok": false, "error": "Not found: \(method) \(path)"])
        }
    }
}

// MARK: - Main Entrypoint

func runDisbotConsumerBridgeMain() {
    signal(SIGPIPE, SIG_IGN)
    signal(SIGINT, SIG_IGN)
    signal(SIGTERM, SIG_IGN)

    UpstreamEngine.warmUp()

    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)

    let sharedState = BridgeState()
    var awdlHubRef: AWDLPeerHub?

    let useClassicFallback = (ProcessInfo.processInfo.environment["DISBOT_HID_TRANSPORT"]?.lowercased() == "classic")
    let hidBackend: PhoneHIDBackend
    var classicHidRef: ClassicBluetoothHIDPeripheral? = nil
    var blePairerRef: BlePairingPeripheral? = nil

    if useClassicFallback {
        sharedState.transportMode = "classic-hid"
        sharedState.pointerMode = "relative"
        let classic = ClassicBluetoothHIDPeripheral(state: sharedState) {
            awdlHubRef?.refreshAdvertisementAndNotifyPeers()
        }
        classicHidRef = classic
        hidBackend = classic
        blePairerRef = BlePairingPeripheral(state: sharedState, hid: classic) {
            awdlHubRef?.refreshAdvertisementAndNotifyPeers()
        }
    } else {
        // Path A (Default): Vendored MIT `YueChen-C/iPhone-use` Dual-Service BLE HOGP (00001812-...)
        // Legacy Classic IOBluetooth SDP 0x1124 & BlePairingPeripheral are NOT started to prevent any Classic/BLE collision!
        sharedState.transportMode = "ble-hogp"
        sharedState.pointerMode = "absolute"
        hidBackend = IPhoneUseAdapter(state: sharedState) {
            awdlHubRef?.refreshAdvertisementAndNotifyPeers()
        }
    }

    let mjpegServer = LocalMjpegServer(state: sharedState)
    let awdlHub = AWDLPeerHub(state: sharedState, hid: hidBackend, mjpeg: mjpegServer)
    awdlHubRef = awdlHub
    hidBackend.onSendClipboardToIos = { [weak awdlHub] text in
        awdlHub?.sendClipboardToAppPeers(text) ?? 0
    }
    let visionExtractor = ScreenElementExtractor(state: sharedState)
    awdlHub.onStartInAppPair = { [weak blePairerRef, weak hidBackend] devName, atRunning in
        if let bp = blePairerRef {
            return bp.startInAppPair(deviceName: devName, assistiveTouchRunning: atRunning)
        }
        return hidBackend?.startInAppPair(deviceName: devName, assistiveTouchRunning: atRunning) ?? sharedState.snapshot()
    }
    let ctrlServer = LocalControlServer(state: sharedState, hid: hidBackend, awdl: awdlHub, vision: visionExtractor, blePairer: blePairerRef)

    hidBackend.start()
    blePairerRef?.start()
    mjpegServer.start()
    awdlHub.start()
    ctrlServer.start()

    // Automatically reconnect an already-paired iPhone on startup (non-blocking background queue)
    if ProcessInfo.processInfo.environment["DISBOT_CONSUMER_NO_AUTOCONNECT"] != "1" {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) {
            hidBackend.attemptOutboundHIDConnect(targetQuery: nil, reason: "startup", force: false)
        }
    }

    let shutdownHandler: () -> Void = {
        fputs("[disbot-consumer-bridge] Shutting down cleanly (transport=\(sharedState.transportMode))...\n", stderr)
        blePairerRef?.stop()
        hidBackend.shutdown()
        _ = classicHidRef
        awdlHub.stop()
        mjpegServer.stop()
        ctrlServer.stop()
        exit(0)
    }

    let sigInt = DispatchSource.makeSignalSource(signal: SIGINT, queue: DispatchQueue.main)
    sigInt.setEventHandler(handler: shutdownHandler)
    sigInt.resume()

    let sigTerm = DispatchSource.makeSignalSource(signal: SIGTERM, queue: DispatchQueue.main)
    sigTerm.setEventHandler(handler: shutdownHandler)
    sigTerm.resume()

    print("DISBOT_CONSUMER_BRIDGE_READY mjpeg=127.0.0.1:\(MJPEG_PORT) ctrl=127.0.0.1:\(CTRL_PORT)")
    fflush(stdout)

    app.run()
}
