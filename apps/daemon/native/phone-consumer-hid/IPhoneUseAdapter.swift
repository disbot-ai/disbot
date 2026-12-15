import AppKit
import CoreBluetooth
import CoreGraphics
import Foundation
import ImageIO

// MARK: - Vendored MIT `YueChen-C/iPhone-use` Dual-Service BLE HOGP Adapter (Path A)

/// Integrates `YueChen-C/iPhone-use`'s pure-macOS Dual-Service BLE HOGP stack
/// (`HIDPeripheral` + `HIDConnectionState` + `HIDReports` + `DeviceInput` +
/// `KeyboardMap` + `RelativePointerCalibration` + `AutomaticPointerCalibration`)
/// behind Disbot's `PhoneHIDBackend` HTTP & AWDL contract.
final class IPhoneUseAdapter: PhoneHIDBackend {
    var onSendClipboardToIos: ((String) -> Int)?

    private let state: BridgeState
    private let onStateChanged: () -> Void
    private let hid = HIDPeripheral.shared

    private let lock = NSLock()
    private var abortEpoch: Int = 0
    private var activeHost: UUID? = nil
    private var activeSession: UUID? = nil
    private var activeInput: DeviceInput? = nil
    private var savedCalibration: RelativePointerCalibration? = nil
    private var pointerModeOverride: String? = nil // "absolute" | "relative-calibrated" | "relative"

    // Saved paired iPhone identity (`~/.pilot/consumer-paired-phone.json`) + bonded host pinning
    private struct PairedPhoneRecord: Codable {
        var primaryHostId: String
        var deviceName: String?
        var pairedAt: Int64
        var assistiveTouchVerified: Bool?
    }
    private enum HidDemandMode: String {
        case standby = "standby"
        case agent = "agent"
        case macHuman = "mac_human"
        case pairing = "pairing"
    }

    private var primaryHostId: UUID? = nil
    private var lastKnownDeviceName: String? = nil
    private var pairedAtMs: Int64 = 0
    private var assistiveTouchVerified: Bool? = nil
    private var pointerVerifyInFlight: Bool = false
    private var pointerVerifiedThisSession: Bool = false
    private var primaryHostSuspended: Bool = false
    private var inAppPairRebindUntil: TimeInterval = 0
    private var demandMode: HidDemandMode = .standby
    private var lastAcquireFailedOutOfRange: Bool = false
    private var lastMacInputAt: TimeInterval = 0
    private let macIdleAutoReleaseSec: TimeInterval = 15.0
    private var knownHosts: Set<UUID> = []
    /// Optional user-configured non-target BLE host UUIDs loaded from `~/.pilot/consumer-ignored-ble-hosts.json`
    /// so nearby secondary Apple devices never hijack `primaryHostId` during a 90s re-pair/reconnect window.
    private var excludedSecondaryHosts: Set<UUID> = []
    private var reconnectTimer: DispatchSourceTimer?

    // Human relative delta accumulator + 250ms Dead-Man Watchdog
    private let syncQueue = DispatchQueue(label: "com.disbot.iphoneuse.sync", qos: .userInitiated)
    private let humanQueue = DispatchQueue(label: "com.disbot.iphoneuse.human", qos: .userInteractive)
    private let verifyQueue = DispatchQueue(label: "com.disbot.iphoneuse.atverify", qos: .utility)
    private var humanButtons: UInt8 = 0
    private var humanRemX: Double = 0.0
    private var humanRemY: Double = 0.0
    private var lastHumanNormX: Double? = nil
    private var lastHumanNormY: Double? = nil
    private var lastHumanHttpAt: TimeInterval = 0
    private let deadManWatchdogSec: TimeInterval = 0.25

    private var sleepObserver: NSObjectProtocol?
    private var wakeObserver: NSObjectProtocol?
    private var screenSleepObserver: NSObjectProtocol?
    private var screenWakeObserver: NSObjectProtocol?

    private static var pilotDir: URL {
        let dir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".pilot", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private static var pairedPhoneFile: URL {
        pilotDir.appendingPathComponent("consumer-paired-phone.json")
    }

    private static var ignoredBleHostsFile: URL {
        pilotDir.appendingPathComponent("consumer-ignored-ble-hosts.json")
    }

    private static var storageDir: URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Disbot/iphone-use", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private static var knownHostsFile: URL {
        storageDir.appendingPathComponent("known-hosts.json")
    }

    private static var calibrationFile: URL {
        storageDir.appendingPathComponent("relative-calibration.json")
    }

    init(state: BridgeState, onStateChanged: @escaping () -> Void) {
        self.state = state
        self.onStateChanged = onStateChanged
        loadPersistedState()
    }

    // MARK: - Lifecycle

    func start() {
        let (hasPaired, savedName, atVerified) = lock.withLock { () -> (Bool, String?, Bool) in
            let paired = (primaryHostId != nil)
            demandMode = paired ? .standby : .pairing
            lastAcquireFailedOutOfRange = false
            return (paired, lastKnownDeviceName, assistiveTouchVerified == true)
        }
        state.lock.lock()
        state.transportMode = "ble-hogp"
        state.btName = hid.localName
        state.hasPairedDevice = hasPaired
        state.lastKnownDeviceName = savedName
        state.iosAssistiveTouchRunning = atVerified ? true : nil
        state.hidDemandMode = hasPaired ? "standby" : "pairing"
        state.macControlActive = false
        state.btState = hasPaired ? "standby" : "never_paired"
        state.pointerMode = savedCalibration != nil ? "relative-calibrated" : "absolute"
        state.absSupported = savedCalibration == nil ? true : false
        state.lock.unlock()

        hid.onHostsChanged = { [weak self] in
            // IMPORTANT: `onHostsChanged` fires synchronously on `HIDPeripheral`'s internal
            // `iphone-use.bluetooth` queue — ALWAYS hop off it asynchronously before calling
            // `hid.state` / `hid.connectedHosts` (which use `queue.sync`)!
            self?.syncQueue.async {
                self?.syncHostsFromPeripheral()
            }
        }
        hid.onControlPointWrite = { [weak self] hostId, value in
            // 0x2A4C HID Control Point: 0x00 = Suspend (iOS locked/asleep), 0x01 = Exit Suspend
            self?.syncQueue.async {
                self?.handleControlPointWriteOnSyncQueue(host: hostId, value: value)
            }
        }

        // Explicit Human vs. Agent boundary:
        // - Already paired (`hasPaired == true`): boot into `.standby` (`setResidentQuietDemand(false)`) so
        //   CoreBluetooth stays unregistered and the user's physical iPhone keeps its native soft keyboard & 120Hz touch!
        // - Never paired (`hasPaired == false`): start advertising immediately (`.pairing`) so 1-tap QR pairing works.
        hid.setResidentQuietDemand(!hasPaired)
        hid.start(initialDisplayState: HIDPeripheral.onlineDisplayState())

        // Observe macOS sleep/wake so BLE HOGP tears down cleanly on sleep and resumes on wake
        let nc = NSWorkspace.shared.notificationCenter
        sleepObserver = nc.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { [weak self] _ in
            self?.hid.systemWillSleep()
        }
        wakeObserver = nc.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            self?.hid.systemDidWake(displayState: HIDPeripheral.onlineDisplayState())
        }
        screenSleepObserver = nc.addObserver(forName: NSWorkspace.screensDidSleepNotification, object: nil, queue: .main) { [weak self] _ in
            self?.hid.screensDidSleep()
        }
        screenWakeObserver = nc.addObserver(forName: NSWorkspace.screensDidWakeNotification, object: nil, queue: .main) { [weak self] _ in
            self?.hid.screensDidWake()
        }

        // Sync initial publication state when advertising in `.pairing` mode
        if !hasPaired {
            for delay in [0.4, 1.2, 2.5] {
                syncQueue.asyncAfter(deadline: .now() + delay) { [weak self] in
                    self?.syncHostsFromPeripheral()
                }
            }
        } else {
            fputs("[iphone-use-adapter] Booted directly into STANDBY (paired primary=\(primaryHostId?.uuidString.prefix(8) ?? "none"); BLE HID released so iPhone native keyboard & 120Hz touch stay untouched)\n", stderr)
        }

        // 3s housekeeping timer:
        // 1) Auto-releases `.macHuman` back to `.standby` after 15s of Mac mouse/keyboard inactivity
        // 2) Returns `.pairing` window back to `.standby` once 90s rebind window expires
        let timer = DispatchSource.makeTimerSource(queue: syncQueue)
        timer.schedule(deadline: .now() + 3.0, repeating: 3.0)
        timer.setEventHandler { [weak self] in
            self?.housekeepingTickOnSyncQueue()
        }
        timer.resume()
        reconnectTimer = timer
    }

    private func housekeepingTickOnSyncQueue() {
        let nowUptime = ProcessInfo.processInfo.systemUptime
        let (mode, lastMac, hasPaired, rebindUntil, connected) = lock.withLock {
            (demandMode, lastMacInputAt, primaryHostId != nil, inAppPairRebindUntil, activeHost != nil)
        }
        if mode == .macHuman && lastMac > 0 && (nowUptime - lastMac) >= macIdleAutoReleaseSec {
            fputs("[iphone-use-adapter] Mac desk control idle for \(Int(macIdleAutoReleaseSec))s -> auto-releasing BLE HID to standby\n", stderr)
            releaseToStandby()
            return
        }
        if mode == .pairing && hasPaired && rebindUntil > 0 && nowUptime >= rebindUntil && !connected {
            fputs("[iphone-use-adapter] Pairing window elapsed with paired device idle -> returning to standby\n", stderr)
            releaseToStandby()
            return
        }
    }

    func shutdown() {
        reconnectTimer?.cancel()
        reconnectTimer = nil
        let nc = NSWorkspace.shared.notificationCenter
        if let o = sleepObserver { nc.removeObserver(o) }
        if let o = wakeObserver { nc.removeObserver(o) }
        if let o = screenSleepObserver { nc.removeObserver(o) }
        if let o = screenWakeObserver { nc.removeObserver(o) }
        sleepObserver = nil
        wakeObserver = nil
        screenSleepObserver = nil
        screenWakeObserver = nil

        if let input = lock.withLock({ activeInput }) {
            _ = input.releaseForBackendSwitch()
        }
        hid.onHostsChanged = nil
        hid.onControlPointWrite = nil
        hid.stop()
    }

    // MARK: - Persistence

    private func loadPersistedState() {
        if let data = try? Data(contentsOf: Self.knownHostsFile),
           let arr = try? JSONDecoder().decode([String].self, from: data)
        {
            knownHosts = Set(arr.compactMap(UUID.init(uuidString:)))
        }
        if let data = try? Data(contentsOf: Self.pairedPhoneFile),
           let rec = try? JSONDecoder().decode(PairedPhoneRecord.self, from: data),
           let uuid = UUID(uuidString: rec.primaryHostId)
        {
            primaryHostId = uuid
            lastKnownDeviceName = rec.deviceName
            pairedAtMs = rec.pairedAt
            assistiveTouchVerified = rec.assistiveTouchVerified
            knownHosts.insert(uuid)
        } else if let migrated = knownHosts.sorted(by: { $0.uuidString < $1.uuidString }).first {
            // Migrate existing paired host from known-hosts.json -> ~/.pilot/consumer-paired-phone.json
            primaryHostId = migrated
            lastKnownDeviceName = "iPhone"
            pairedAtMs = Int64(Date().timeIntervalSince1970 * 1000.0)
            persistPairedPhoneRecordLocked()
        }
        if let data = try? Data(contentsOf: Self.ignoredBleHostsFile),
           let arr = try? JSONDecoder().decode([String].self, from: data)
        {
            excludedSecondaryHosts = Set(arr.compactMap(UUID.init(uuidString:)))
        }
        if let data = try? Data(contentsOf: Self.calibrationFile),
           let cal = try? JSONDecoder().decode(RelativePointerCalibration.self, from: data),
           (try? cal.validate()) != nil
        {
            savedCalibration = cal
        }
    }

    private func persistPairedPhoneRecordLocked() {
        guard let uuid = primaryHostId else {
            try? FileManager.default.removeItem(at: Self.pairedPhoneFile)
            return
        }
        let rec = PairedPhoneRecord(
            primaryHostId: uuid.uuidString,
            deviceName: lastKnownDeviceName,
            pairedAt: pairedAtMs > 0 ? pairedAtMs : Int64(Date().timeIntervalSince1970 * 1000.0),
            assistiveTouchVerified: assistiveTouchVerified
        )
        let enc = JSONEncoder()
        enc.outputFormatting = [.prettyPrinted, .sortedKeys]
        if let data = try? enc.encode(rec) {
            try? data.write(to: Self.pairedPhoneFile, options: .atomic)
        }
    }

    private func persistKnownHosts(_ hosts: Set<UUID>) {
        let arr = hosts.map(\.uuidString).sorted()
        if let data = try? JSONEncoder().encode(arr) {
            try? data.write(to: Self.knownHostsFile, options: .atomic)
        }
    }

    private func persistCalibration(_ cal: RelativePointerCalibration?) {
        if let cal, let data = try? JSONEncoder().encode(cal) {
            try? data.write(to: Self.calibrationFile, options: .atomic)
        } else {
            try? FileManager.default.removeItem(at: Self.calibrationFile)
        }
    }

    // MARK: - Host & Session Synchronization

    private func currentFramePixelSize() -> CGSize? {
        state.lock.lock()
        let jpg = state.latestJpeg
        let lw = state.logicalWidth
        let lh = state.logicalHeight
        state.lock.unlock()

        if let jpg, let img = Vision.image(jpg) {
            return CGSize(width: img.width, height: img.height)
        }
        if lw > 0, lh > 0 {
            return CGSize(width: lw, height: lh)
        }
        return nil
    }

    private func handleControlPointWriteOnSyncQueue(host: UUID, value: UInt8) {
        let isPrimary = lock.withLock { () -> Bool in
            guard let target = primaryHostId, target == host else { return false }
            let nextSuspended = (value == 0)
            if primaryHostSuspended != nextSuspended {
                primaryHostSuspended = nextSuspended
                return true
            }
            return false
        }
        guard isPrimary else { return }
        syncHostsFromPeripheral()
    }

    private func syncHostsFromPeripheral() {
        let desc = hid.state
        let isPublished = desc.contains("advertising") || desc.contains("connected")
        let hosts = hid.connectedHosts
        let reconnectingSet = hid.reconnectingHosts
        let nowUptime = ProcessInfo.processInfo.systemUptime

        // Primary host pinning: if a primary paired iPhone UUID is pinned (and we're not inside an
        // explicit in-app re-pair window), ONLY treat that primary iPhone as connected so an unrelated
        // nearby Apple device (e.g. Apple Watch / iPad) never masks the paired iPhone walking out of range!
        let (pinnedPrimary, allowRebind) = lock.withLock {
            (primaryHostId, primaryHostId == nil || nowUptime < inAppPairRebindUntil)
        }

        var pickedHost: UUID? = nil
        var pickedSession: UUID? = nil
        if let pinned = pinnedPrimary, hosts.contains(pinned) {
            pickedHost = pinned
            pickedSession = hid.connectionSession(for: pinned)
        } else if allowRebind {
            let eligibleHosts = hosts.filter { !excludedSecondaryHosts.contains($0) }
            if eligibleHosts.isEmpty && !hosts.isEmpty {
                fputs("[iphone-use-adapter] ignoring excluded secondary BLE subscriber(s) \(hosts.map { String($0.uuidString.prefix(8)) }) during 90s re-pair window\n", stderr)
            }
            for h in eligibleHosts {
                let sess = hid.connectionSession(for: h)
                let ptrReports = hid.subscribedPointerReports(for: h, session: sess)
                if !ptrReports.isEmpty {
                    pickedHost = h
                    pickedSession = sess
                    break
                }
                if pickedHost == nil {
                    pickedHost = h
                    pickedSession = sess
                }
            }
        } else if !hosts.isEmpty {
            fputs("[iphone-use-adapter] ignoring non-primary BLE subscriber(s) \(hosts.map { String($0.uuidString.prefix(8)) }) while pinned primary \(pinnedPrimary?.uuidString.prefix(8) ?? "none") is away\n", stderr)
        }

        let subscribedPtrs: Set<ReportID>
        if let h = pickedHost {
            subscribedPtrs = hid.subscribedPointerReports(for: h, session: pickedSession)
        } else {
            subscribedPtrs = []
        }

        let effectiveMode: String
        let effectiveCalibrated: Bool
        let effectiveAbsSupported: Bool?
        var rebuildNeeded = false
        var droppedPrimaryToReconnect: UUID? = nil

        let currentPeerName = state.lock.withLock { state.peerDeviceName }

        lock.lock()
        let hadActiveBefore = (activeHost != nil)

        if let h = pickedHost {
            lastAcquireFailedOutOfRange = false
            if primaryHostId != h {
                primaryHostId = h
                pairedAtMs = Int64(Date().timeIntervalSince1970 * 1000.0)
                inAppPairRebindUntil = 0
                if !knownHosts.contains(h) {
                    knownHosts.insert(h)
                    persistKnownHosts(knownHosts)
                }
                if let pn = currentPeerName, !pn.isEmpty {
                    lastKnownDeviceName = pn
                } else if lastKnownDeviceName == nil {
                    lastKnownDeviceName = "iPhone"
                }
                persistPairedPhoneRecordLocked()
            } else if let pn = currentPeerName, !pn.isEmpty, pn.lowercased() != "iphone", pn != lastKnownDeviceName {
                lastKnownDeviceName = pn
                persistPairedPhoneRecordLocked()
            }
            // Whenever either the pinned primary or a newly re-paired iPhone connects during a
            // 90s pairing/reconnect grace window, promote cleanly to .macHuman (with 15s idle release).
            if demandMode == .pairing {
                demandMode = .macHuman
                inAppPairRebindUntil = 0
                lastMacInputAt = nowUptime
            }
            if !hadActiveBefore {
                primaryHostSuspended = false
            }
        } else if hadActiveBefore, let primary = primaryHostId, demandMode == .agent || demandMode == .macHuman {
            // Active session dropped mid-use (phone walked out of range) -> re-arm BLE reconnect immediately!
            primaryHostSuspended = false
            droppedPrimaryToReconnect = primary
        }

        if pickedHost != activeHost || pickedSession != activeSession {
            activeHost = pickedHost
            activeSession = pickedSession
            rebuildNeeded = true
            if pickedHost == nil {
                pointerVerifiedThisSession = false
            }
        }

        let cal = savedCalibration
        let modeOvr = pointerModeOverride
        let hasPaired = (primaryHostId != nil)
        let savedName = lastKnownDeviceName
        let curDemand = demandMode
        let acquireFailed = lastAcquireFailedOutOfRange
        let suspendedNow = (pickedHost != nil) && primaryHostSuspended
        let isReconnectingNow = (pickedHost == nil) && (curDemand == .agent || curDemand == .macHuman) && (primaryHostId.map { reconnectingSet.contains($0) } ?? false)

        if let ovr = modeOvr {
            effectiveMode = ovr
            effectiveCalibrated = (ovr == "absolute") || (ovr == "relative-calibrated" && cal != nil)
            effectiveAbsSupported = (ovr == "absolute") ? true : (subscribedPtrs.contains(.absolutePointer) ? true : false)
        } else if let cal, cal.matches(currentFramePixelSize() ?? CGSize(width: cal.screenWidth, height: cal.screenHeight)) {
            effectiveMode = "relative-calibrated"
            effectiveCalibrated = true
            effectiveAbsSupported = subscribedPtrs.contains(.absolutePointer)
        } else if subscribedPtrs.contains(.absolutePointer) {
            effectiveMode = "absolute"
            effectiveCalibrated = true
            effectiveAbsSupported = true
        } else if subscribedPtrs.contains(.relativeMouse) {
            effectiveMode = "relative"
            effectiveCalibrated = false
            effectiveAbsSupported = false
        } else {
            effectiveMode = "absolute"
            effectiveCalibrated = false
            effectiveAbsSupported = nil
        }

        if rebuildNeeded {
            rebuildDeviceInputLocked(host: pickedHost, session: pickedSession, mode: effectiveMode)
        }
        lock.unlock()

        if let target = droppedPrimaryToReconnect {
            fputs("[iphone-use-adapter] primary host \(target.uuidString.prefix(8)) disconnected -> re-arming BLE reconnectKnownHosts\n", stderr)
            hid.reconnectKnownHosts([target], resetHosts: [target])
        }

        let effectiveBtState: String
        if pickedHost != nil {
            effectiveBtState = suspendedNow ? "suspended" : "connected"
        } else if !hasPaired {
            effectiveBtState = "never_paired"
        } else if curDemand == .standby {
            effectiveBtState = acquireFailed ? "out_of_range" : "standby"
        } else if curDemand == .pairing {
            effectiveBtState = acquireFailed ? "out_of_range" : "reconnecting"
        } else if isReconnectingNow || droppedPrimaryToReconnect != nil {
            effectiveBtState = "reconnecting"
        } else {
            effectiveBtState = "out_of_range"
        }

        state.lock.lock()
        state.transportMode = "ble-hogp"
        state.btName = hid.localName
        state.hidPublished = isPublished || hasPaired
        state.blePairingAdvertising = isPublished
        state.bleCentralReady = isPublished || hasPaired
        state.btDiscoverable = isPublished
        state.hasPairedDevice = hasPaired
        state.hidDemandMode = curDemand.rawValue
        state.macControlActive = (curDemand == .macHuman) && (pickedHost != nil)
        if let sn = savedName, !sn.isEmpty {
            state.lastKnownDeviceName = sn
        }
        state.btState = effectiveBtState
        state.btHidConnected = (pickedHost != nil)
        state.btHidSuspended = suspendedNow
        if let h = pickedHost {
            state.btConnectedDeviceName = state.peerDeviceName ?? savedName ?? "iPhone (\(h.uuidString.prefix(8)))"
        } else {
            state.btConnectedDeviceName = nil
        }
        state.pointerMode = effectiveMode
        state.pointerCalibrated = effectiveCalibrated
        state.absSupported = effectiveAbsSupported
        state.lock.unlock()

        fputs("[iphone-use-adapter] sync: state=\"\(desc)\" demand=\(curDemand.rawValue) host=\(pickedHost?.uuidString.prefix(8) ?? "none") btState=\(effectiveBtState) suspended=\(suspendedNow) ptrs=\(subscribedPtrs.map { "\($0)" }) mode=\(effectiveMode)\n", stderr)
        onStateChanged()

        if pickedHost != nil && !suspendedNow {
            schedulePointerVisibilityCheckIfNeeded(trigger: "ble-connected")
        }
    }

    private func rebuildDeviceInputLocked(host: UUID?, session: UUID?, mode: String) {
        guard let host, let session else {
            activeInput = nil
            return
        }
        let useCal: RelativePointerCalibration?
        let requireCal: Bool
        if mode == "relative-calibrated", let cal = savedCalibration {
            // Re-bind calibration host UUID to current BLE session host
            useCal = RelativePointerCalibration(
                host: host,
                screenWidth: cal.screenWidth,
                screenHeight: cal.screenHeight,
                reportInterval: cal.reportInterval,
                distances: cal.distances,
                screenID: cal.screenID,
                vectorModel: cal.vectorModel
            )
            requireCal = true
        } else if mode == "relative" {
            useCal = nil
            requireCal = true
        } else {
            // "absolute"
            useCal = nil
            requireCal = false
        }

        activeInput = DeviceInput(
            host: host,
            session: session,
            calibration: useCal,
            calibrationRequired: requireCal,
            calibrationFilePresent: savedCalibration != nil,
            screenSize: { [weak self] in self?.currentFramePixelSize() },
            inputIsAllowed: { true }
        )
    }

    private func currentInputAndHost() -> (input: DeviceInput, host: UUID, session: UUID?, mode: String)? {
        lock.lock()
        defer { lock.unlock() }
        guard let input = activeInput, let host = activeHost else { return nil }
        let mode = state.pointerMode
        return (input, host, activeSession, mode)
    }

    // MARK: - Connection & Pairing Controls

    func isHidConnected() -> Bool {
        lock.withLock { activeHost != nil }
    }

    func markHidActivity() {
        lock.withLock {
            primaryHostSuspended = false
            activeInput?.recordInputActivity()
        }
    }

    private func disconnectedChineseMessage() -> String {
        let (hasPaired, btState, streaming, btLabel) = state.lock.withLock {
            (state.hasPairedDevice, state.btState, state.iosBroadcastStreaming, state.btName.isEmpty ? "Disbot" : state.btName)
        }
        if !hasPaired || btState == "never_paired" {
            return "尚未配对手机蓝牙键鼠；请打开 iPhone 端 Disbot 扫码或点选蓝牙设备「\(btLabel)」完成配对。"
        }
        if btState == "standby" {
            return "当前已归还手机原生键盘与触控；点击「用电脑键鼠接管」即可在 1 秒内连接蓝牙键鼠。"
        }
        if streaming {
            return "手机超出蓝牙范围或蓝牙已关闭，当前仅可观看画面；请将手机靠近电脑后重试。"
        }
        return "手机超出蓝牙范围或蓝牙已关闭，请将手机靠近电脑后重试。"
    }

    // MARK: - On-Demand BLE HID Session Acquire & 0.6ms Standby Release (#410)

    /// Acquires the BLE HID link on demand (`~1.03s`, zero taps on iPhone!) for either an AI turn (`"agent"`)
    /// or explicit Mac desk control (`"mac_human"`). If the phone is genuinely out of range after `timeoutMs`,
    /// marks `btState = "out_of_range"` and releases CoreBluetooth demand cleanly.
    func ensureBleConnectedForSession(reason: String, timeoutMs: Int = 4200) -> Bool {
        let nextMode: HidDemandMode = (reason == "mac_human") ? .macHuman : .agent
        let nowUptime = ProcessInfo.processInfo.systemUptime

        let (alreadyConnected, targetHost) = lock.withLock { () -> (Bool, UUID?) in
            guard let target = primaryHostId else { return (false, nil) }
            demandMode = nextMode
            lastAcquireFailedOutOfRange = false
            if nextMode == .macHuman {
                lastMacInputAt = nowUptime
            }
            if activeHost == target, let sess = activeSession {
                let kbd = hid.isReady(report: .keyboard, host: target, session: sess)
                let ptr = !hid.subscribedPointerReports(for: target, session: sess).isEmpty
                if kbd && ptr {
                    return (true, target)
                }
            }
            return (false, target)
        }

        guard let target = targetHost else { return false }
        if alreadyConnected {
            state.lock.lock()
            state.hidDemandMode = nextMode.rawValue
            state.macControlActive = (nextMode == .macHuman)
            state.btState = primaryHostSuspended ? "suspended" : "connected"
            state.lock.unlock()
            return true
        }

        let t0 = ProcessInfo.processInfo.systemUptime
        fputs("[iphone-use-adapter] ensureBleConnectedForSession reason=\(reason) target=\(target.uuidString.prefix(8)) timeoutMs=\(timeoutMs)\n", stderr)

        state.lock.lock()
        state.hidDemandMode = nextMode.rawValue
        state.btState = "reconnecting"
        state.lock.unlock()
        onStateChanged()

        hid.setResidentQuietDemand(true)
        hid.reconnectKnownHosts([target], resetHosts: [target])

        let deadline = t0 + Double(max(500, timeoutMs)) / 1000.0
        var lastNudgeAt = t0
        while ProcessInfo.processInfo.systemUptime < deadline {
            let hosts = hid.connectedHosts
            if hosts.contains(target) {
                let sess = hid.connectionSession(for: target)
                let kbd = hid.isReady(report: .keyboard, host: target, session: sess)
                let ptrs = hid.subscribedPointerReports(for: target, session: sess)
                if kbd && !ptrs.isEmpty {
                    // Sync immediately on syncQueue so activeInput & BridgeState are guaranteed populated before returning
                    syncQueue.sync {
                        self.syncHostsFromPeripheral()
                    }
                    let elapsedMs = Int(((ProcessInfo.processInfo.systemUptime - t0) * 1000.0).rounded())
                    fputs("[iphone-use-adapter] on-demand BLE HID acquired in \(elapsedMs) ms (reason=\(reason) ptrs=\(ptrs.map { "\($0)" }))\n", stderr)
                    return true
                }
            }
            // Re-nudge once after CoreBluetooth finishes initial service registration (~250ms)
            let now = ProcessInfo.processInfo.systemUptime
            if now - lastNudgeAt >= 0.45 {
                lastNudgeAt = now
                hid.reconnectKnownHosts([target])
            }
            Thread.sleep(forTimeInterval: 0.04)
        }

        // Timed out -> DO NOT slam BLE advertising shut at 4.2s! Keep "Disbot" actively advertising
        // for a 90s discoverable/re-pair grace window so the user immediately sees "Disbot" in Disbot.app
        // & iPhone Settings -> Bluetooth and can reconnect or re-pair (auto-adopting a new iPhone UUID,
        // while still ignoring any user-excluded secondary hosts).
        let graceUntil = ProcessInfo.processInfo.systemUptime + 90.0
        fputs("[iphone-use-adapter] on-demand BLE HID acquire TIMED OUT after \(timeoutMs) ms -> keeping \"Disbot\" BLE advertising open for 90s reconnect/re-pair window\n", stderr)
        lock.withLock {
            lastAcquireFailedOutOfRange = true
            demandMode = .pairing
            inAppPairRebindUntil = graceUntil
            activeHost = nil
            activeSession = nil
            activeInput = nil
        }
        hid.setResidentQuietDemand(true)
        state.lock.lock()
        state.hidDemandMode = "pairing"
        state.macControlActive = false
        state.btHidConnected = false
        state.btHidSuspended = false
        state.blePairingAdvertising = true
        state.btDiscoverable = true
        state.btState = "out_of_range"
        state.lock.unlock()
        onStateChanged()
        return false
    }

    func setMacControl(enabled: Bool) -> [String: Any] {
        if !enabled {
            releaseToStandby()
            return state.snapshot()
        }
        let ok = ensureBleConnectedForSession(reason: "mac_human", timeoutMs: 4200)
        var snap = state.snapshot()
        snap["ok"] = ok
        if !ok {
            snap["error"] = disconnectedChineseMessage()
        }
        return snap
    }

    /// Explicitly flushes all-zero HID release reports (`buttons = 0`, all keys up) and drains
    /// before unregistering CoreBluetooth BLE HID so iOS `AppleUserHIDDrivers` never keeps a stale
    /// button/contact state, immediately restoring native soft keyboard & 120Hz touch while keeping pairing intact.
    func releaseToStandby() {
        let (hasPaired, oldInput, prevHost, prevSession) = lock.withLock { () -> (Bool, DeviceInput?, UUID?, UUID?) in
            let paired = (primaryHostId != nil)
            demandMode = paired ? .standby : .pairing
            lastAcquireFailedOutOfRange = false
            primaryHostSuspended = false
            lastMacInputAt = 0
            let prev = activeInput
            let host = activeHost
            let session = activeSession
            activeHost = nil
            activeSession = nil
            activeInput = nil
            return (paired, prev, host, session)
        }

        oldInput?.cancelPointer()
        humanQueue.async { [weak self] in
            self?.humanButtons = 0
            self?.humanRemX = 0
            self?.humanRemY = 0
            self?.lastHumanNormX = nil
            self?.lastHumanNormY = nil
        }

        if let host = prevHost {
            // Synchronously send explicit all-released reports on every HID channel and drain
            // BEFORE tearing down CoreBluetooth so iOS AppleUserHIDDrivers sees buttons=0 & keys=0,
            // while preserving iOS's valid 5-service HOGP GATT cache for <1.5s zero-tap reconnect!
            hid.send(.absolutePointer, [0, 0, 0, 0, 0], to: host, session: prevSession, absoluteRelease: true)
            hid.send(.relativeMouse, [0, 0, 0, 0], to: host, session: prevSession)
            hid.send(.keyboard, [UInt8](repeating: 0, count: 8), to: host, session: prevSession)
            hid.send(.consumer, [0, 0], to: host, session: prevSession)
            let drained = hid.waitForInputDrain(host: host, session: prevSession, timeout: 0.15)
            fputs("[iphone-use-adapter] Flushed all-zero HID release reports before standby (host=\(host.uuidString.prefix(8)) drained=\(drained))\n", stderr)
        }

        if hasPaired {
            hid.setResidentQuietDemand(false)
            state.lock.lock()
            state.hidDemandMode = "standby"
            state.macControlActive = false
            state.btHidConnected = false
            state.btHidSuspended = false
            state.btConnectedDeviceName = nil
            state.activeActionLabel = nil
            state.btState = "standby"
            state.lock.unlock()
            fputs("[iphone-use-adapter] Released BLE HID to STANDBY (iPhone native keyboard & 120Hz touch restored)\n", stderr)
            onStateChanged()
        }
    }

    func setActiveActionLabel(_ label: String?) {
        var changed = false
        state.lock.lock()
        if state.activeActionLabel != label {
            state.activeActionLabel = label
            changed = true
        }
        state.lock.unlock()
        if changed {
            onStateChanged()
        }
    }

    func currentAbortEpochPublic() -> Int {
        lock.withLock { abortEpoch }
    }

    func isAbortedPublic(since epoch: Int) -> Bool {
        lock.withLock { abortEpoch != epoch }
    }

    func abortCurrentInput() -> Int {
        let nextEpoch: Int = lock.withLock {
            abortEpoch &+= 1
            return abortEpoch
        }
        if let input = lock.withLock({ activeInput }) {
            input.cancelPointer()
        }
        humanQueue.async { [weak self] in
            guard let self else { return }
            self.humanRemX = 0
            self.humanRemY = 0
            if self.humanButtons != 0 {
                self.humanButtons = 0
                self.sendRawRelativeLocked(buttons: 0, dx: 0, dy: 0, wheel: 0)
            }
        }
        return nextEpoch
    }

    func prepare(enableDiscoverable: Bool, cleanStale: Bool, targetDeviceName: String?) {
        if let name = targetDeviceName?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
            state.lock.lock()
            state.peerDeviceName = name
            state.lock.unlock()
        }
        enum PrepareAction {
            case stayStandby
            case pairNew
            case retryOutOfRange(UUID)
        }
        let action: PrepareAction = lock.withLock {
            guard let target = primaryHostId else {
                demandMode = .pairing
                return .pairNew
            }
            // If paired phone is already in healthy `.standby`, NEVER hijack BLE HID on PhoneStage mount / prepare!
            // Only explicit `setMacControl(true)`, AI `ensureBleConnectedForSession`, `startInAppPair`, or retrying
            // an actual `out_of_range` failure should acquire BLE HID.
            if demandMode == .standby && !lastAcquireFailedOutOfRange {
                return .stayStandby
            }
            if lastAcquireFailedOutOfRange {
                demandMode = .pairing
                inAppPairRebindUntil = ProcessInfo.processInfo.systemUptime + 90.0
                return .retryOutOfRange(target)
            }
            return .stayStandby
        }
        switch action {
        case .stayStandby:
            fputs("[iphone-use-adapter] prepare() kept paired phone in STANDBY (no unsolicited BLE HID grab)\n", stderr)
            syncHostsFromPeripheral()
        case .pairNew:
            hid.setResidentQuietDemand(true)
            hid.start(initialDisplayState: HIDPeripheral.onlineDisplayState())
            syncHostsFromPeripheral()
        case .retryOutOfRange(let target):
            hid.setResidentQuietDemand(true)
            hid.start(initialDisplayState: HIDPeripheral.onlineDisplayState())
            hid.reconnectKnownHosts([target], resetHosts: [target])
            syncHostsFromPeripheral()
        }
    }

    func stopDiscoverable() {
        // BLE HOGP remains quietly advertised for seamless reconnection
    }

    func attemptOutboundHIDConnect(targetQuery: String?, reason: String, force: Bool) {
        // Never auto-grab BLE HID on startup or passive Wi-Fi hello if already paired — stay cleanly in standby until AI or Mac requests it!
        if (reason == "startup" || reason == "wifi-hello") && !force {
            fputs("[iphone-use-adapter] \(reason) auto-connect skipped (paired phone stays in standby until AI or Mac requests control)\n", stderr)
            return
        }
        let target = lock.withLock { primaryHostId }
        fputs("[iphone-use-adapter] attemptOutboundHIDConnect reason=\(reason) primary=\(target?.uuidString.prefix(8) ?? "none")\n", stderr)
        if let target {
            lock.withLock {
                demandMode = .pairing
                lastAcquireFailedOutOfRange = false
                inAppPairRebindUntil = ProcessInfo.processInfo.systemUptime + 90.0
            }
            hid.setResidentQuietDemand(true)
            hid.start(initialDisplayState: HIDPeripheral.onlineDisplayState())
            hid.reconnectKnownHosts([target], resetHosts: force ? [target] : [])
            syncHostsFromPeripheral()
        }
    }

    func cleanStalePairing(targetDeviceName: String?, forceSavedAndDisconnectedPhones: Bool) -> [String] {
        // Re-arm reconnect without wiping paired identity; use forgetPairedPhone() for explicit unbind
        if let target = lock.withLock({ primaryHostId }), !isHidConnected() {
            hid.reconnectKnownHosts([target], resetHosts: [target])
        }
        return []
    }

    func forgetPairedPhone() -> [String: Any] {
        fputs("[iphone-use-adapter] forgetPairedPhone invoked — clearing pinned primary host\n", stderr)
        lock.lock()
        let oldInput = activeInput
        primaryHostId = nil
        lastKnownDeviceName = nil
        pairedAtMs = 0
        assistiveTouchVerified = nil
        pointerVerifiedThisSession = false
        pointerVerifyInFlight = false
        primaryHostSuspended = false
        inAppPairRebindUntil = 0
        knownHosts.removeAll()
        activeHost = nil
        activeSession = nil
        activeInput = nil
        savedCalibration = nil
        pointerModeOverride = nil
        persistKnownHosts([])
        persistPairedPhoneRecordLocked()
        persistCalibration(nil)
        lock.unlock()

        _ = oldInput?.releaseForBackendSwitch()
        hid.reconnectKnownHosts([])

        state.lock.lock()
        state.hasPairedDevice = false
        state.lastKnownDeviceName = nil
        state.btConnectedDeviceName = nil
        state.btHidConnected = false
        state.btHidSuspended = false
        state.btState = "never_paired"
        state.iosAssistiveTouchRunning = nil
        state.pointerCalibrated = false
        state.lock.unlock()

        onStateChanged()
        return state.snapshot()
    }

    func startInAppPair(deviceName: String?, assistiveTouchRunning: Bool?) -> [String: Any] {
        // iOS 27 false-negative guard: only accept positive `true`; ignore `false`!
        if assistiveTouchRunning == true {
            markAssistiveTouchVerifiedFromIos()
        }
        state.lock.lock()
        if let n = deviceName?.trimmingCharacters(in: .whitespacesAndNewlines), !n.isEmpty, n.lowercased() != "iphone" {
            state.peerDeviceName = n
            state.lastKnownDeviceName = n
        }
        state.lock.unlock()

        // Allow a 90s re-binding window so pairing a replacement phone succeeds cleanly
        lock.withLock {
            demandMode = .pairing
            lastAcquireFailedOutOfRange = false
            inAppPairRebindUntil = ProcessInfo.processInfo.systemUptime + 90.0
            if let n = deviceName?.trimmingCharacters(in: .whitespacesAndNewlines), !n.isEmpty, n.lowercased() != "iphone" {
                lastKnownDeviceName = n
            }
        }

        hid.setResidentQuietDemand(true)
        hid.start(initialDisplayState: HIDPeripheral.onlineDisplayState())
        if let target = lock.withLock({ primaryHostId }), !isHidConnected() {
            hid.reconnectKnownHosts([target], resetHosts: [target])
        }
        syncHostsFromPeripheral()

        var snap = state.snapshot()
        snap["ok"] = true
        snap["mode"] = "ble-hogp"
        snap["serviceUUID"] = "1812"
        snap["serviceUUID128"] = "00001812-0000-1000-8000-00805F9B34FB"
        snap["btName"] = hid.localName
        return snap
    }

    // MARK: - Ground-Truth AssistiveTouch Verification (iOS 27 False-Negative Immunity)

    func markAssistiveTouchVerifiedFromIos() {
        let changed = lock.withLock { () -> Bool in
            let prev = assistiveTouchVerified
            assistiveTouchVerified = true
            pointerVerifiedThisSession = true
            if primaryHostId != nil, prev != true {
                persistPairedPhoneRecordLocked()
            }
            return prev != true
        }
        let stateChanged = state.lock.withLock { () -> Bool in
            let prev = state.iosAssistiveTouchRunning
            state.iosAssistiveTouchRunning = true
            return prev != true
        }
        if changed || stateChanged {
            fputs("[iphone-use-adapter] AssistiveTouch VERIFIED ON via positive iOS proof (persisted)\n", stderr)
            onStateChanged()
        }
    }

    func onBroadcastStreamingStateChanged(streaming: Bool) {
        if streaming {
            schedulePointerVisibilityCheckIfNeeded(trigger: "broadcast-started")
            return
        }
        // Broadcast stream stopped: reset session check & never leave an unverified offline `false`
        let persistedTrue = lock.withLock { () -> Bool in
            pointerVerifiedThisSession = false
            return assistiveTouchVerified == true
        }
        let clearedFalse = state.lock.withLock { () -> Bool in
            if persistedTrue {
                state.iosAssistiveTouchRunning = true
                return false
            }
            if state.iosAssistiveTouchRunning == false {
                state.iosAssistiveTouchRunning = nil
                return true
            }
            return false
        }
        if clearedFalse {
            onStateChanged()
        }
    }

    private func schedulePointerVisibilityCheckIfNeeded(trigger: String) {
        let shouldLaunch = lock.withLock { () -> Bool in
            guard activeHost != nil, !primaryHostSuspended, demandMode != .standby else { return false }
            guard assistiveTouchVerified != true else { return false }
            guard !pointerVerifyInFlight, !pointerVerifiedThisSession else { return false }
            let streaming = state.lock.withLock {
                state.iosBroadcastStreaming && state.hasBroadcastPeer && !state.broadcastStalled
            }
            guard streaming else { return false }
            pointerVerifyInFlight = true
            return true
        }
        guard shouldLaunch else { return }

        verifyQueue.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            self?.runPointerVisibilityCheck(trigger: trigger)
        }
    }

    private enum PointerProbeOutcome {
        case cursorDetected(Int)
        case noDiff(Int)
        case invalidFrame
    }

    private func runPointerVisibilityCheck(trigger: String) {
        defer {
            lock.withLock { pointerVerifyInFlight = false }
        }

        func canContinue() -> (input: DeviceInput, host: UUID, session: UUID?, mode: String)? {
            let (alreadyVerified, suspended, modeNow) = lock.withLock {
                (assistiveTouchVerified == true, primaryHostSuspended, demandMode)
            }
            if alreadyVerified || suspended || modeNow == .standby { return nil }
            let streaming = state.lock.withLock {
                state.iosBroadcastStreaming && state.hasBroadcastPeer && !state.broadcastStalled
            }
            if !streaming { return nil }
            return currentInputAndHost()
        }

        // Wait up to 500ms for at least one live broadcast frame before probing
        let waitDeadline = ProcessInfo.processInfo.systemUptime + 0.5
        while ProcessInfo.processInfo.systemUptime < waitDeadline {
            if canContinue() == nil { return }
            let hasFrame = state.lock.withLock { state.latestJpeg != nil && state.frameCount > 0 }
            if hasFrame { break }
            Thread.sleep(forTimeInterval: 0.03)
        }

        guard let ctx1 = canContinue() else { return }
        let res1 = probePointerAt(y: 0.42, ctx: ctx1)
        switch res1 {
        case .cursorDetected(let diffPx):
            markAssistiveTouchVerifiedFromScreenDiff(y: 0.42, diffPx: diffPx, trigger: trigger)
            return
        case .invalidFrame:
            fputs("[iphone-use-adapter] AssistiveTouch screen-diff skipped (frame black/invalid at y=0.42, trigger=\(trigger))\n", stderr)
            return
        case .noDiff(let diffPx1):
            guard let ctx2 = canContinue() else { return }
            let res2 = probePointerAt(y: 0.58, ctx: ctx2)
            switch res2 {
            case .cursorDetected(let diffPx2):
                markAssistiveTouchVerifiedFromScreenDiff(y: 0.58, diffPx: diffPx2, trigger: trigger)
                return
            case .invalidFrame:
                fputs("[iphone-use-adapter] AssistiveTouch screen-diff skipped (frame black/invalid at y=0.58, trigger=\(trigger))\n", stderr)
                return
            case .noDiff(let diffPx2):
                // ONLY set `false` when BOTH live non-black heights show zero cursor diff while actively connected & streaming!
                guard canContinue() != nil else { return }
                let stillUnverified = lock.withLock { () -> Bool in
                    if assistiveTouchVerified == true { return false }
                    pointerVerifiedThisSession = true
                    return true
                }
                guard stillUnverified else { return }
                state.lock.withLock {
                    state.iosAssistiveTouchRunning = false
                }
                fputs("[iphone-use-adapter] AssistiveTouch empirically VERIFIED OFF via 2-height screen-diff (y=0.42 diffPx=\(diffPx1), y=0.58 diffPx=\(diffPx2), trigger=\(trigger))\n", stderr)
                onStateChanged()
            }
        }
    }

    private func markAssistiveTouchVerifiedFromScreenDiff(y: Double, diffPx: Int, trigger: String) {
        lock.withLock {
            assistiveTouchVerified = true
            pointerVerifiedThisSession = true
            if primaryHostId != nil {
                persistPairedPhoneRecordLocked()
            }
        }
        state.lock.withLock {
            state.iosAssistiveTouchRunning = true
        }
        fputs("[iphone-use-adapter] AssistiveTouch VERIFIED ON via screen-diff (y=\(String(format: "%.2f", y)), diffPx=\(diffPx), trigger=\(trigger); persisted)\n", stderr)
        onStateChanged()
    }

    private func probePointerAt(
        y: Double,
        ctx: (input: DeviceInput, host: UUID, session: UUID?, mode: String)
    ) -> PointerProbeOutcome {
        // Only run absolute/calibrated screen-diff probe when pointer positioning is active
        guard ctx.mode == "absolute" || ctx.mode == "relative-calibrated" else {
            return .invalidFrame
        }
        // Never interfere with an active human drag/click
        let buttonsDown = humanQueue.sync { self.humanButtons != 0 }
        if buttonsDown { return .invalidFrame }

        // Gently place pointer at (0.48, y) and capture frameA
        ctx.input.positionPointer(x: 0.48, y: y)
        Thread.sleep(forTimeInterval: 0.055)

        let (frameA, countA): (Data?, Int) = state.lock.withLock {
            (state.latestJpeg, state.frameCount)
        }
        guard let jpgA = frameA, let imgA = Vision.image(jpgA), imgA.width > 0, imgA.height > 0 else {
            return .invalidFrame
        }

        // Gently nudge pointer horizontally to (0.54, y) and wait for fresh frameB (~90ms)
        ctx.input.positionPointer(x: 0.54, y: y)
        let deadline = ProcessInfo.processInfo.systemUptime + 0.13
        var frameB: Data? = nil
        while ProcessInfo.processInfo.systemUptime < deadline {
            let (curJpg, curCount) = state.lock.withLock { (state.latestJpeg, state.frameCount) }
            if curCount > countA, let curJpg {
                frameB = curJpg
                break
            }
            Thread.sleep(forTimeInterval: 0.015)
        }
        if frameB == nil {
            frameB = state.lock.withLock { state.latestJpeg }
        }
        guard let jpgB = frameB, let imgB = Vision.image(jpgB), imgB.width > 0, imgB.height > 0 else {
            return .invalidFrame
        }

        let targetW = 360
        let targetH = max(1, Int((Double(imgA.height) * Double(targetW) / Double(imgA.width)).rounded()))
        let grayA = Vision.gray(imgA, targetW, targetH)
        let grayB = Vision.gray(imgB, targetW, targetH)

        // Guard against black/blank transition or lock screens so we never emit a false negative
        func meanLuma(_ g: Vision.Gray) -> Double {
            var sum = 0
            var samples = 0
            let yStart = max(0, g.h / 5)
            let yEnd = min(g.h, (g.h * 4) / 5)
            let xStart = max(0, g.w / 5)
            let xEnd = min(g.w, (g.w * 4) / 5)
            var py = yStart
            while py < yEnd {
                var px = xStart
                let rowOff = py * g.w
                while px < xEnd {
                    sum += Int(g.px[rowOff + px])
                    samples += 1
                    px += 4
                }
                py += 4
            }
            return samples > 0 ? Double(sum) / Double(samples) : 0.0
        }

        if meanLuma(grayA) < 8.0 || meanLuma(grayB) < 8.0 {
            return .invalidFrame
        }

        // Measure pixel diff in central horizontal strip ROI around (0.48..0.54, y)
        let rx0 = max(0, Int(floor(0.40 * Double(targetW))))
        let rx1 = min(targetW - 1, Int(ceil(0.62 * Double(targetW))))
        let ry0 = max(0, Int(floor((y - 0.06) * Double(targetH))))
        let ry1 = min(targetH - 1, Int(ceil((y + 0.06) * Double(targetH))))

        var changedPixels = 0
        if rx1 >= rx0 && ry1 >= ry0 {
            for py in ry0...ry1 {
                let rowOff = py * targetW
                for px in rx0...rx1 {
                    let idx = rowOff + px
                    if abs(Int(grayA.px[idx]) - Int(grayB.px[idx])) > 16 {
                        changedPixels += 1
                    }
                }
            }
        }

        return changedPixels > 20 ? .cursorDetected(changedPixels) : .noDiff(changedPixels)
    }

    // MARK: - Human Direct Pointer (`POST /hid/pointer` — <1ms Non-Blocking + 250ms Dead-Man Watchdog)

    private func sendRawRelativeLocked(buttons: UInt8, dx: Int, dy: Int, wheel: Int) {
        guard let ctx = currentInputAndHost() else { return }
        let payload = HIDReportPayload.relativeMouse(buttons: buttons, dx: dx, dy: dy, wheel: wheel)
        hid.send(.relativeMouse, payload, to: ctx.host, session: ctx.session)
    }

    func handleHumanPointerAsync(_ payload: [String: Any], completion: @escaping (Int, [String: Any]) -> Void) {
        let action = (payload["action"] as? String ?? "").lowercased()
        let xNum = (payload["x"] as? NSNumber)?.doubleValue
        let yNum = (payload["y"] as? NSNumber)?.doubleValue
        let dxNum = (payload["dx"] as? NSNumber)?.doubleValue
        let dyNum = (payload["dy"] as? NSNumber)?.doubleValue
        let btnMask = UInt8(max(0, min(7, (payload["buttons"] as? NSNumber)?.intValue ?? 1)))

        guard let ctx = currentInputAndHost() else {
            let msg = disconnectedChineseMessage()
            completion(409, ["ok": false, "btHidConnected": false, "error": msg, "message": msg])
            return
        }

        // Refresh 90s Mac idle auto-release timer on any live human pointer activity
        let nowSec = ProcessInfo.processInfo.systemUptime
        lock.withLock {
            if demandMode == .macHuman {
                lastMacInputAt = nowSec
            }
        }
        // Stamp 250ms Dead-Man Watchdog ONLY from live human HTTP input
        humanQueue.async { [weak self] in
            guard let self else { return }
            self.lastHumanHttpAt = nowSec

            // Dead-Man Watchdog check before emitting any queued motion
            func watchdogAlive() -> Bool {
                return (ProcessInfo.processInfo.systemUptime - self.lastHumanHttpAt) <= self.deadManWatchdogSec
            }

            switch action {
            case "pointer_delta":
                guard watchdogAlive() else {
                    self.humanRemX = 0
                    self.humanRemY = 0
                    completion(200, ["ok": true, "mode": "pointer_delta", "watchdog": "expired"])
                    return
                }
                self.humanRemX += (dxNum ?? 0.0)
                self.humanRemY += (dyNum ?? 0.0)
                let wholeX = Int(self.humanRemX.rounded(.towardZero))
                let wholeY = Int(self.humanRemY.rounded(.towardZero))
                self.humanRemX -= Double(wholeX)
                self.humanRemY -= Double(wholeY)
                if wholeX != 0 || wholeY != 0 {
                    var remX = wholeX
                    var remY = wholeY
                    while remX != 0 || remY != 0 {
                        let sx = max(-127, min(127, remX))
                        let sy = max(-127, min(127, remY))
                        self.sendRawRelativeLocked(buttons: self.humanButtons, dx: sx, dy: sy, wheel: 0)
                        remX -= sx
                        remY -= sy
                    }
                }
                completion(200, ["ok": true, "mode": "pointer_delta", "sentDx": wholeX, "sentDy": wholeY])

            case "pointer_enter", "pointer_move":
                guard let x = xNum, let y = yNum else {
                    completion(400, ["ok": false, "error": "Missing x/y"])
                    return
                }
                let cx = max(0.0, min(1.0, x))
                let cy = max(0.0, min(1.0, y))
                if ctx.mode == "absolute" || ctx.mode == "relative-calibrated" {
                    if self.humanButtons != 0 {
                        ctx.input.drag(x: cx, y: cy)
                    } else {
                        ctx.input.positionPointer(x: cx, y: cy)
                    }
                } else {
                    // Fallback uncalibrated relative delta proportional to logical screen size
                    if let prevX = self.lastHumanNormX, let prevY = self.lastHumanNormY, watchdogAlive() {
                        let dpx = (cx - prevX) * Double(self.state.logicalWidth) * 0.55
                        let dpy = (cy - prevY) * Double(self.state.logicalHeight) * 0.55
                        self.humanRemX += dpx
                        self.humanRemY += dpy
                        let sx = max(-127, min(127, Int(self.humanRemX.rounded(.towardZero))))
                        let sy = max(-127, min(127, Int(self.humanRemY.rounded(.towardZero))))
                        self.humanRemX -= Double(sx)
                        self.humanRemY -= Double(sy)
                        if sx != 0 || sy != 0 {
                            self.sendRawRelativeLocked(buttons: self.humanButtons, dx: sx, dy: sy, wheel: 0)
                        }
                    }
                    self.lastHumanNormX = cx
                    self.lastHumanNormY = cy
                }
                completion(200, ["ok": true, "mode": ctx.mode, "x": cx, "y": cy])

            case "pointer_down":
                self.humanButtons = btnMask
                if let x = xNum, let y = yNum, (ctx.mode == "absolute" || ctx.mode == "relative-calibrated") {
                    ctx.input.press(x: max(0.0, min(1.0, x)), y: max(0.0, min(1.0, y)))
                } else {
                    self.sendRawRelativeLocked(buttons: btnMask, dx: 0, dy: 0, wheel: 0)
                }
                completion(200, ["ok": true, "mode": ctx.mode, "buttons": Int(btnMask)])

            case "pointer_up":
                self.humanButtons = 0
                if let x = xNum, let y = yNum, (ctx.mode == "absolute" || ctx.mode == "relative-calibrated") {
                    ctx.input.release(x: max(0.0, min(1.0, x)), y: max(0.0, min(1.0, y)))
                } else {
                    self.sendRawRelativeLocked(buttons: 0, dx: 0, dy: 0, wheel: 0)
                }
                completion(200, ["ok": true, "mode": ctx.mode, "buttons": 0])

            case "pointer_cancel":
                self.humanButtons = 0
                self.humanRemX = 0
                self.humanRemY = 0
                self.lastHumanNormX = nil
                self.lastHumanNormY = nil
                ctx.input.cancelPointer()
                self.sendRawRelativeLocked(buttons: 0, dx: 0, dy: 0, wheel: 0)
                completion(200, ["ok": true, "cancelled": true])

            case "wheel":
                let rawWheel = (dyNum ?? (payload["delta"] as? NSNumber)?.doubleValue ?? 0.0)
                let ticks = max(-20, min(20, Int(rawWheel.rounded())))
                if ticks != 0 {
                    self.sendRawRelativeLocked(buttons: self.humanButtons, dx: 0, dy: 0, wheel: ticks)
                }
                completion(200, ["ok": true, "wheel": ticks])

            case "tap":
                guard let x = xNum, let y = yNum else {
                    completion(400, ["ok": false, "error": "Missing x/y"])
                    return
                }
                let cx = max(0.0, min(1.0, x))
                let cy = max(0.0, min(1.0, y))
                DispatchQueue.global(qos: .userInteractive).async {
                    do {
                        try ctx.input.tap(x: cx, y: cy)
                        completion(200, ["ok": true, "mode": ctx.mode, "x": cx, "y": cy])
                    } catch {
                        completion(502, ["ok": false, "error": "\(error)"])
                    }
                }

            default:
                completion(400, ["ok": false, "error": "Unsupported pointer action: \(action)"])
            }
        }
    }

    // MARK: - Structured AI & API Input Execution (`POST /hid/input`)

    func executeInput(_ payload: [String: Any]) -> (ok: Bool, statusCode: Int, message: String, screenChanged: Bool?, method: String?, telemetry: [String: Any]?) {
        let action = (payload["action"] as? String ?? "").lowercased()
        let actor = (payload["actor"] as? String ?? "agent").lowercased()
        let epoch = currentAbortEpochPublic()
        if !isHidConnected() {
            let reason = (actor == "human") ? "mac_human" : "agent"
            if !ensureBleConnectedForSession(reason: reason, timeoutMs: 4200) {
                return (false, 409, disconnectedChineseMessage(), nil, nil, nil)
            }
        } else if actor == "human" {
            lock.withLock {
                if demandMode == .macHuman {
                    lastMacInputAt = ProcessInfo.processInfo.systemUptime
                }
            }
        }
        guard let ctx = currentInputAndHost() else {
            return (false, 409, disconnectedChineseMessage(), nil, nil, nil)
        }
        if actor == "agent" {
            let label: String?
            switch action {
            case "tap", "double_tap", "long_press": label = "正在点击屏幕"
            case "swipe", "scroll": label = "正在滑动屏幕"
            case "home": label = "正在返回主屏幕"
            case "back": label = "正在返回上一页"
            case "spotlight": label = "正在打开聚焦搜索"
            case "key": label = "正在按下快捷键"
            case "move": label = "正在移动指针"
            default: label = nil
            }
            if let label { setActiveActionLabel(label) }
        }
        let input = ctx.input
        let beforeJpeg = state.lock.withLock { state.latestJpeg }

        func measureChanged(waitMs: Int = 220) -> Bool? {
            guard let beforeJpeg else { return nil }
            Thread.sleep(forTimeInterval: Double(waitMs) / 1000.0)
            let afterJpeg = state.lock.withLock { state.latestJpeg }
            guard let afterJpeg else { return nil }
            return Vision.changed(beforeJpeg, afterJpeg)
        }

        do {
            switch action {
            case "tap":
                guard let x = (payload["x"] as? NSNumber)?.doubleValue,
                      let y = (payload["y"] as? NSNumber)?.doubleValue
                else { return (false, 400, "Missing x/y", nil, nil, nil) }
                let cx = max(0.0, min(1.0, x))
                let cy = max(0.0, min(1.0, y))
                try input.tap(x: cx, y: cy)
                let changed = measureChanged()
                return (true, 200, "tap ok (\(ctx.mode))", changed, ctx.mode, ["pointerMode": ctx.mode, "transportMode": "ble-hogp"])

            case "double_tap":
                guard let x = (payload["x"] as? NSNumber)?.doubleValue,
                      let y = (payload["y"] as? NSNumber)?.doubleValue
                else { return (false, 400, "Missing x/y", nil, nil, nil) }
                try input.doubleTap(x: max(0.0, min(1.0, x)), y: max(0.0, min(1.0, y)))
                return (true, 200, "double_tap ok (\(ctx.mode))", measureChanged(), ctx.mode, nil)

            case "long_press":
                guard let x = (payload["x"] as? NSNumber)?.doubleValue,
                      let y = (payload["y"] as? NSNumber)?.doubleValue
                else { return (false, 400, "Missing x/y", nil, nil, nil) }
                let durationSec = max(0.1, min(10.0, ((payload["durationMs"] as? NSNumber)?.doubleValue ?? 800.0) / 1000.0))
                try input.hold(x: max(0.0, min(1.0, x)), y: max(0.0, min(1.0, y)), duration: durationSec)
                return (true, 200, "long_press ok (\(ctx.mode))", measureChanged(), ctx.mode, nil)

            case "move":
                guard let x = (payload["x"] as? NSNumber)?.doubleValue,
                      let y = (payload["y"] as? NSNumber)?.doubleValue
                else { return (false, 400, "Missing x/y", nil, nil, nil) }
                try input.move(x: max(0.0, min(1.0, x)), y: max(0.0, min(1.0, y)))
                return (true, 200, "move ok (\(ctx.mode))", nil, ctx.mode, nil)

            case "swipe":
                let durationSec = max(0.08, min(10.0, ((payload["durationMs"] as? NSNumber)?.doubleValue ?? 320.0) / 1000.0))
                if let rawPts = payload["points"] as? [[String: Any]], rawPts.count >= 2 {
                    var pts: [(Double, Double)] = []
                    for pt in rawPts {
                        if let px = (pt["x"] as? NSNumber)?.doubleValue, let py = (pt["y"] as? NSNumber)?.doubleValue {
                            pts.append((max(0.0, min(1.0, px)), max(0.0, min(1.0, py))))
                        }
                    }
                    guard pts.count >= 2 else { return (false, 400, "Invalid swipe points", nil, nil, nil) }
                    try input.swipe(points: pts, duration: durationSec)
                } else {
                    guard let x1 = (payload["x"] as? NSNumber)?.doubleValue,
                          let y1 = (payload["y"] as? NSNumber)?.doubleValue,
                          let x2 = (payload["x2"] as? NSNumber)?.doubleValue,
                          let y2 = (payload["y2"] as? NSNumber)?.doubleValue
                    else { return (false, 400, "Missing x/y/x2/y2", nil, nil, nil) }
                    try input.swipe(
                        points: [
                            (max(0.0, min(1.0, x1)), max(0.0, min(1.0, y1))),
                            (max(0.0, min(1.0, x2)), max(0.0, min(1.0, y2))),
                        ],
                        duration: durationSec
                    )
                }
                return (true, 200, "swipe ok (\(ctx.mode))", measureChanged(), ctx.mode, nil)

            case "scroll":
                let dirRaw = (payload["direction"] as? String ?? "down").lowercased()
                let direction = DeviceInput.ScrollDirection(rawValue: dirRaw) ?? .down
                let ticks = max(1, min(100, (payload["ticks"] as? NSNumber)?.intValue ?? 5))
                let sx = max(0.0, min(1.0, (payload["x"] as? NSNumber)?.doubleValue ?? 0.5))
                let sy = max(0.0, min(1.0, (payload["y"] as? NSNumber)?.doubleValue ?? 0.5))
                try input.scroll(direction: direction, ticks: ticks, at: (sx, sy))
                return (true, 200, "scroll \(direction.rawValue) ok", measureChanged(), ctx.mode, nil)

            case "home":
                // Native hardware BLE HID Consumer AC Home (0x0223) — instant, zero bottom-bar swipe!
                if hid.isReady(report: .consumer, host: ctx.host, session: ctx.session) {
                    input.consumer(0x0223)
                    return (true, 200, "home ok (BLE Consumer AC Home 0x0223)", measureChanged(waitMs: 320), "consumer_ac_home", nil)
                } else {
                    try input.key("h", modifiers: ["cmd"])
                    return (true, 200, "home ok (cmd+h fallback)", measureChanged(waitMs: 320), "cmd_h", nil)
                }

            case "back":
                // Stage 1: Fast left-edge swipe back via DeviceInput
                if input.isPointerReady {
                    try input.swipe(points: [(0.02, 0.50), (0.62, 0.50)], duration: 0.24)
                    return (true, 200, "back ok (edge swipe)", measureChanged(waitMs: 280), "edge_swipe", nil)
                }
                try input.key("[", modifiers: ["cmd"])
                return (true, 200, "back ok (cmd+[)", measureChanged(waitMs: 260), "cmd_bracket", nil)

            case "spotlight":
                try input.key("space", modifiers: ["cmd"])
                return (true, 200, "spotlight ok (cmd+space)", measureChanged(waitMs: 300), "cmd_space", nil)

            case "app_switcher":
                if input.isPointerReady {
                    try input.swipe(points: [(0.50, 0.99), (0.50, 0.55)], duration: 0.45)
                    return (true, 200, "app_switcher ok", measureChanged(waitMs: 300), "homebar_hold", nil)
                }
                try input.key("tab", modifiers: ["cmd"])
                return (true, 200, "app_switcher ok (cmd+tab)", measureChanged(waitMs: 300), "cmd_tab", nil)

            case "key":
                let rawKey = (payload["key"] as? String ?? payload["name"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let mods = (payload["modifiers"] as? [String]) ?? []
                guard !rawKey.isEmpty else { return (false, 400, "Missing key", nil, nil, nil) }
                if mods.isEmpty && rawKey.contains("+") {
                    try sendKeyComboSync(rawKey, abortEpoch: epoch)
                } else {
                    let normalized: String
                    switch rawKey.lowercased() {
                    case "enter", "ret": normalized = "return"
                    case "backspace", "del": normalized = "delete"
                    case "esc": normalized = "escape"
                    case "left_arrow": normalized = "left"
                    case "right_arrow": normalized = "right"
                    case "up_arrow": normalized = "up"
                    case "down_arrow": normalized = "down"
                    default: normalized = rawKey.lowercased()
                    }
                    try input.key(normalized, modifiers: mods)
                }
                return (true, 200, "key '\(rawKey)' ok", nil, "ble_keyboard", nil)

            case "reset_cursor":
                input.invalidatePointerEstimate()
                input.cancelPointer()
                if (payload["calibrate"] as? Bool) == true {
                    let calRes = executeCalibrate()
                    return (calRes.ok, calRes.statusCode, calRes.message, nil, "calibrate", calRes.info)
                }
                return (true, 200, "cursor estimate reset", nil, ctx.mode, nil)

            case "calibrate":
                let calRes = executeCalibrate()
                return (calRes.ok, calRes.statusCode, calRes.message, nil, "calibrate", calRes.info)

            default:
                return (false, 400, "Unsupported action: \(action)", nil, nil, nil)
            }
        } catch {
            return (false, 502, "\(error)", nil, ctx.mode, nil)
        }
    }

    // MARK: - Pointer Mode Control, Absolute Verification & 32-Level Auto-Calibration

    func setPointerMode(_ requested: String) -> (ok: Bool, mode: String) {
        let lower = requested.lowercased()
        let mapped: String
        switch lower {
        case "absolute", "pure_abs":
            mapped = "absolute"
        case "relative-calibrated", "hybrid", "hybrid_nudge":
            mapped = "relative-calibrated"
        case "relative":
            mapped = "relative"
        case "auto":
            lock.withLock { pointerModeOverride = nil }
            syncHostsFromPeripheral()
            return (true, state.lock.withLock { state.pointerMode })
        default:
            return (false, state.lock.withLock { state.pointerMode })
        }

        lock.lock()
        pointerModeOverride = mapped
        rebuildDeviceInputLocked(host: activeHost, session: activeSession, mode: mapped)
        lock.unlock()

        state.lock.lock()
        state.pointerMode = mapped
        state.pointerCalibrated = (mapped == "absolute") || (mapped == "relative-calibrated" && savedCalibration != nil)
        state.lock.unlock()
        onStateChanged()
        return (true, mapped)
    }

    /// Runs `YueChen-C/iPhone-use`'s exact 3-point `DeviceInput.verifyAbsolutePointer` round-trip check
    /// using live ReplayKit `:19202` frames resized to `PointerScreenMatcher.width × height` (`90×195`).
    func executeProbeAbs(_ payload: [String: Any]) -> (ok: Bool, statusCode: Int, info: [String: Any]) {
        guard let ctx = currentInputAndHost() else {
            return (false, 409, ["ok": false, "error": "BLE HID not connected"])
        }
        guard hid.isReady(report: .absolutePointer, host: ctx.host, session: ctx.session) else {
            return (false, 409, ["ok": false, "absSupported": false, "error": "iOS has not subscribed to BLE AbsolutePointer service"])
        }

        let probeInput = DeviceInput(
            host: ctx.host,
            session: ctx.session,
            calibration: nil,
            calibrationRequired: false,
            screenSize: { [weak self] in self?.currentFramePixelSize() },
            inputIsAllowed: { true }
        )
        let activity = probeInput.inputActivitySequence
        do {
            let ok = try probeInput.verifyAbsolutePointer(
                activity: activity,
                isReady: { [weak self] in
                    guard let self else { return false }
                    return self.hid.isReady(report: .absolutePointer, host: ctx.host, session: ctx.session)
                },
                capture: { [weak self] in
                    self?.captureGrayBytes(width: PointerScreenMatcher.width, height: PointerScreenMatcher.height)
                }
            )
            state.lock.lock()
            state.absSupported = ok
            if ok {
                state.pointerMode = "absolute"
                state.pointerCalibrated = true
            }
            state.lock.unlock()
            if ok {
                lock.withLock {
                    pointerModeOverride = "absolute"
                    rebuildDeviceInputLocked(host: ctx.host, session: ctx.session, mode: "absolute")
                }
            }
            onStateChanged()
            return (true, 200, [
                "ok": true,
                "absSupported": ok,
                "pointerMode": state.lock.withLock { state.pointerMode },
                "transportMode": "ble-hogp",
            ])
        } catch {
            return (false, 502, ["ok": false, "absSupported": false, "error": "\(error)"])
        }
    }

    /// Runs `YueChen-C/iPhone-use`'s exact 32-level `AutomaticPointerCalibration` curve measurement
    /// (`distances[1...32]` + `radialQuantized` diagonal model) using live ReplayKit `:19202` frames!
    func executeCalibrate() -> (ok: Bool, statusCode: Int, message: String, info: [String: Any]) {
        guard let ctx = currentInputAndHost() else {
            return (false, 409, "BLE HID not connected", [:])
        }
        guard let size = currentFramePixelSize() else {
            return (false, 503, "No live screen frame available for calibration", [:])
        }
        let w = Int(size.width)
        let h = Int(size.height)
        let screenID = "000000000000000000000000" // 24-hex canonical synthetic ID when purely over Wi-Fi

        do {
            let resolution = try ctx.input.measureRelativePointer(
                screenID: screenID,
                size: CGSize(width: w, height: h),
                reuseExisting: false,
                isReady: { [weak self] in
                    guard let self else { return false }
                    return self.hid.isReady(report: .relativeMouse, host: ctx.host, session: ctx.session)
                },
                capture: { [weak self] in
                    self?.captureGrayBytes(width: w, height: h)
                }
            )
            let profile = resolution.profile
            lock.lock()
            savedCalibration = profile
            pointerModeOverride = "relative-calibrated"
            persistCalibration(profile)
            rebuildDeviceInputLocked(host: ctx.host, session: ctx.session, mode: "relative-calibrated")
            lock.unlock()

            state.lock.lock()
            state.pointerCalibrated = true
            state.pointerMode = "relative-calibrated"
            state.lock.unlock()
            onStateChanged()

            return (true, 200, "iPhone-use 32-level relative calibration verified & saved", [
                "pointerMode": "relative-calibrated",
                "vectorModel": profile.vectorModel?.rawValue ?? "single-axis",
                "screenWidth": profile.screenWidth,
                "screenHeight": profile.screenHeight,
                "levels": profile.distances.count - 1,
            ])
        } catch {
            return (false, 502, "Calibration failed: \(error)", ["error": "\(error)"])
        }
    }

    private func captureGrayBytes(width: Int, height: Int) -> [UInt8]? {
        guard let jpg = state.lock.withLock({ state.latestJpeg }),
              let img = Vision.image(jpg)
        else { return nil }
        return Vision.gray(img, width, height).px
    }

    // MARK: - Keyboard Helpers for Vendored `esp32-iphone-agent` (`HanTyper`, `FieldClearer`, `AppOpener`)

    func sendKeyComboSync(_ combo: String, abortEpoch epoch: Int) throws {
        if isAbortedPublic(since: epoch) {
            throw DeviceError("aborted by user")
        }
        guard let ctx = currentInputAndHost() else {
            throw DeviceError(disconnectedChineseMessage())
        }
        let parts = combo.split(separator: "+").map { String($0).trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
        guard !parts.isEmpty else { return }

        var mods: [String] = []
        var keyName = ""
        for p in parts {
            if KeyboardMap.modifierBit(for: p) != nil {
                mods.append(p)
            } else {
                keyName = p
            }
        }
        if keyName.isEmpty, let first = parts.last {
            keyName = first
        }
        // Normalize aliases used by esp32-iphone-agent
        switch keyName {
        case "ret": keyName = "return"
        case "del": keyName = "delete"
        case "left_arrow": keyName = "left"
        case "right_arrow": keyName = "right"
        case "up_arrow": keyName = "up"
        case "down_arrow": keyName = "down"
        default: break
        }
        try ctx.input.key(keyName, modifiers: mods)
        // Drain BLE HOGP keyboard notification queue so commit keys (space/1-9/return/ctrl+space)
        // never race ahead of or collide with the preceding Pinyin syllable over BLE!
        _ = hid.waitForInputDrain(host: ctx.host, session: ctx.session, timeout: 0.35)
    }

    func sendAsciiSync(_ text: String, abortEpoch epoch: Int) throws {
        if isAbortedPublic(since: epoch) {
            throw DeviceError("aborted by user")
        }
        guard let ctx = currentInputAndHost() else {
            throw DeviceError(disconnectedChineseMessage())
        }
        // Filter to typeable strokes and batch into 12-char chunks so BLE queue.sync isn't acquired per single char
        // while still draining BLE notifications & checking abortEpoch cleanly!
        var chunk = ""
        chunk.reserveCapacity(12)
        for ch in text {
            guard KeyboardMap.stroke(for: ch) != nil else { continue }
            chunk.append(ch)
            if chunk.count >= 12 {
                if isAbortedPublic(since: epoch) {
                    throw DeviceError("aborted by user")
                }
                try ctx.input.type(chunk)
                _ = hid.waitForInputDrain(host: ctx.host, session: ctx.session, timeout: 0.5)
                chunk.removeAll(keepingCapacity: true)
            }
        }
        if !chunk.isEmpty {
            if isAbortedPublic(since: epoch) {
                throw DeviceError("aborted by user")
            }
            try ctx.input.type(chunk)
            _ = hid.waitForInputDrain(host: ctx.host, session: ctx.session, timeout: 0.5)
        }
    }

    func tapNormalizedSync(x: Double, y: Double, abortEpoch epoch: Int) throws {
        if isAbortedPublic(since: epoch) {
            throw DeviceError("aborted by user")
        }
        guard let ctx = currentInputAndHost() else {
            throw DeviceError(disconnectedChineseMessage())
        }
        try ctx.input.tap(x: max(0.0, min(1.0, x)), y: max(0.0, min(1.0, y)))
    }
}
