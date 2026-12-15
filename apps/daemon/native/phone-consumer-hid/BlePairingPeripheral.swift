import CoreBluetooth
import Foundation
import IOBluetooth

/// macOS CoreBluetooth Dual-Role In-App Pairing Engine (`#321` + `#330`):
/// 1. **Primary Role (Role-Reversed SMP Initiator — `CBCentralManager`)**:
///    When `Disbot.app` calls `start_in_app_pair` (`DSBT` or `POST /bt/start-in-app-pair`), Mac:
///    - Pauses background Classic reconnect spam (`20s`) & purges stale asymmetric bonds (`removeLinkKey` + `forceRemove` + `remove`),
///    - Enables Classic BT discoverability (`10m` safety timer),
///    - Scans `15s` via `CBCentralManager` for iOS foreground peripheral service `D15B0700-1124-4B7E-9A55-D15B07000010`,
///    - Connects & calls `setNotifyValue(true)` + `readValue` on encrypted characteristic `D15B0700-1124-4B7E-9A55-D15B07000011`,
///      causing Mac `bluetoothd` to actively initiate BLE SMP Pairing (`Bonding=1, SC=1, CT2=1`) -> iOS pops `[配对]` inside `Disbot.app`!
///    - Writes `{"ok":true,"btName":...,"btMac":...}` back to `...0011` once encrypted, then checks CTKD Classic HID at `+0.2s, +0.8s, +1.8s, +3.0s`!
/// 2. **Fallback Role (`CBPeripheralManager`)**:
///    Advertises `D15B0700-1124-4B7E-9A55-D15B07000001` / `...0002` when Wi-Fi is unavailable.
final class BlePairingPeripheral: NSObject, CBPeripheralManagerDelegate, CBCentralManagerDelegate, CBPeripheralDelegate {
    // Fallback Mac-as-Peripheral UUIDs
    static let serviceUUID = CBUUID(string: "D15B0700-1124-4B7E-9A55-D15B07000001")
    static let handshakeCharUUID = CBUUID(string: "D15B0700-1124-4B7E-9A55-D15B07000002")

    // Primary Role-Reversed iOS-as-Peripheral -> Mac-as-Central SMP Initiator UUIDs (#330)
    static let iosPairingServiceUUID = CBUUID(string: "D15B0700-1124-4B7E-9A55-D15B07000010")
    static let iosPairingCharUUID = CBUUID(string: "D15B0700-1124-4B7E-9A55-D15B07000011")

    private let state: BridgeState
    private let hid: ClassicBluetoothHIDPeripheral
    private let onStateChanged: () -> Void

    private var pm: CBPeripheralManager?
    private var cm: CBCentralManager?
    private var serviceAdded = false
    private var started = false

    private var pendingCentralScan = false
    private var centralScanTimer: DispatchSourceTimer?
    private var activePeripheral: CBPeripheral?
    private var activePairingChar: CBCharacteristic?
    private var requestedDeviceName: String?
    private var confirmedDeviceName: String?
    private var handshakeConfirmed = false
    private var ctkdScheduledForDisconnect = false

    init(state: BridgeState, hid: ClassicBluetoothHIDPeripheral, onStateChanged: @escaping () -> Void) {
        self.state = state
        self.hid = hid
        self.onStateChanged = onStateChanged
        super.init()
    }

    func start() {
        guard !started else { return }
        started = true
        pm = CBPeripheralManager(delegate: self, queue: DispatchQueue.main)
        cm = CBCentralManager(delegate: self, queue: DispatchQueue.main, options: [
            CBCentralManagerOptionShowPowerAlertKey: false,
        ])
    }

    func stop() {
        started = false
        stopCentralScanAndDisconnect()
        if let pm {
            if pm.isAdvertising {
                pm.stopAdvertising()
            }
            pm.removeAllServices()
        }
        pm = nil
        cm = nil
        serviceAdded = false
        state.lock.lock()
        state.blePairingAdvertising = false
        state.bleCentralReady = false
        state.lock.unlock()
    }

    // MARK: - Primary Role-Reversed Initiator Entrypoint (`POST /bt/start-in-app-pair` & DSBT `start_in_app_pair`)

    func startInAppPair(deviceName: String?, assistiveTouchRunning: Bool? = nil) -> [String: Any] {
        let cleanName = deviceName?.trimmingCharacters(in: .whitespacesAndNewlines)
        requestedDeviceName = (cleanName?.isEmpty == false) ? cleanName : nil
        confirmedDeviceName = nil
        handshakeConfirmed = false
        ctkdScheduledForDisconnect = false

        state.lock.lock()
        // iOS 27 UIAccessibility.isAssistiveTouchRunning can return false negatives; only trust true!
        if assistiveTouchRunning == true {
            state.iosAssistiveTouchRunning = true
        }
        if let n = requestedDeviceName, n.lowercased() != "iphone" {
            state.peerDeviceName = n
        }
        state.lock.unlock()

        // 1. Pause background Classic reconnect spam for 20s and purge stale asymmetric bonds first!
        hid.pauseOutboundReconnect(seconds: 20.0)
        let removed = hid.cleanStalePairing(
            targetDeviceName: requestedDeviceName,
            forceSavedAndDisconnectedPhones: true
        )
        // 2. Enable Classic BT discoverability (10m safety timer) without hammering dead Classic ACL
        hid.setDiscoverableOnly(true)

        // 3. Start 15s CBCentralManager scan for iOS foreground peripheral service `...0010`
        stopCentralScanAndDisconnect()
        beginCentralScan(timeoutSeconds: 15.0)

        fputs("[ble-pair] startInAppPair started (removedStale=\(removed), centralReady=\(cm?.state == .poweredOn), scanning=\(Self.iosPairingServiceUUID.uuidString))\n", stderr)
        var snap = state.snapshot()
        snap["scanning"] = true
        snap["removedStale"] = removed
        return snap
    }

    private func beginCentralScan(timeoutSeconds: Double) {
        guard let cm else {
            pendingCentralScan = true
            return
        }
        if cm.state != .poweredOn {
            pendingCentralScan = true
            fputs("[ble-pair] CBCentralManager state=\(cm.state.rawValue); deferring scan until poweredOn\n", stderr)
            return
        }
        pendingCentralScan = false
        cm.scanForPeripherals(
            withServices: [Self.iosPairingServiceUUID],
            options: [CBCentralManagerScanOptionAllowDuplicatesKey: false]
        )
        fputs("[ble-pair] CBCentralManager scanning for iOS service \(Self.iosPairingServiceUUID.uuidString) (\(Int(timeoutSeconds))s)...\n", stderr)

        centralScanTimer?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: DispatchQueue.main)
        timer.schedule(deadline: .now() + timeoutSeconds)
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            if self.activePeripheral == nil {
                fputs("[ble-pair] CBCentralManager scan timed out (\(Int(timeoutSeconds))s)\n", stderr)
                self.cm?.stopScan()
            }
            self.centralScanTimer = nil
        }
        timer.resume()
        centralScanTimer = timer
    }

    private func stopCentralScanAndDisconnect() {
        centralScanTimer?.cancel()
        centralScanTimer = nil
        pendingCentralScan = false
        if let cm, cm.isScanning {
            cm.stopScan()
        }
        if let p = activePeripheral {
            cm?.cancelPeripheralConnection(p)
        }
        activePeripheral = nil
        activePairingChar = nil
    }

    // MARK: - CBCentralManagerDelegate (Mac SMP Initiator)

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        let ready = (central.state == .poweredOn)
        state.lock.lock()
        state.bleCentralReady = ready
        state.lock.unlock()
        fputs("[ble-pair] CBCentralManager state=\(central.state.rawValue) (ready=\(ready))\n", stderr)
        onStateChanged()
        if ready && pendingCentralScan {
            beginCentralScan(timeoutSeconds: 15.0)
        }
    }

    func centralManager(
        _ central: CBCentralManager,
        didDiscover peripheral: CBPeripheral,
        advertisementData: [String: Any],
        rssi RSSI: NSNumber
    ) {
        guard activePeripheral == nil else { return }
        let advName = (advertisementData[CBAdvertisementDataLocalNameKey] as? String) ?? peripheral.name ?? "Disbot-iOS"
        fputs("[ble-pair] Discovered iOS pairing peripheral '\(advName)' id=\(peripheral.identifier.uuidString) rssi=\(RSSI); connecting...\n", stderr)
        central.stopScan()
        centralScanTimer?.cancel()
        centralScanTimer = nil
        activePeripheral = peripheral
        peripheral.delegate = self
        central.connect(peripheral, options: nil)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        fputs("[ble-pair] Connected to iOS pairing peripheral \(peripheral.identifier.uuidString); discovering service \(Self.iosPairingServiceUUID.uuidString)...\n", stderr)
        peripheral.discoverServices([Self.iosPairingServiceUUID])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        fputs("[ble-pair] Failed to connect to iOS peripheral: \(error?.localizedDescription ?? "unknown")\n", stderr)
        if activePeripheral?.identifier == peripheral.identifier {
            activePeripheral = nil
            activePairingChar = nil
        }
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        fputs("[ble-pair] Disconnected from iOS pairing peripheral (err=\(error?.localizedDescription ?? "none"), confirmed=\(handshakeConfirmed))\n", stderr)
        if activePeripheral?.identifier == peripheral.identifier {
            activePeripheral = nil
            activePairingChar = nil
        }
        // Trigger outbound Classic HID (0x0011 -> 0x0013) strictly AFTER temporary BLE pairing link disconnects
        // so macOS bluetoothd finishes committing the CTKD Classic link key first (#368)!
        if handshakeConfirmed && !ctkdScheduledForDisconnect {
            ctkdScheduledForDisconnect = true
            triggerCtkdClassicBridge(deviceName: confirmedDeviceName ?? requestedDeviceName, delays: [0.8, 3.2, 6.0])
        }
    }

    // MARK: - CBPeripheralDelegate (Encrypted Read + Notify -> Triggers iOS `[配对]` Modal!)

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        if let error {
            fputs("[ble-pair] didDiscoverServices error: \(error.localizedDescription)\n", stderr)
            return
        }
        guard let svc = peripheral.services?.first(where: { $0.uuid == Self.iosPairingServiceUUID }) else {
            fputs("[ble-pair] iOS pairing service \(Self.iosPairingServiceUUID.uuidString) not found\n", stderr)
            return
        }
        peripheral.discoverCharacteristics([Self.iosPairingCharUUID], for: svc)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        if let error {
            fputs("[ble-pair] didDiscoverCharacteristicsFor error: \(error.localizedDescription)\n", stderr)
            return
        }
        guard let ch = service.characteristics?.first(where: { $0.uuid == Self.iosPairingCharUUID }) else {
            fputs("[ble-pair] iOS pairing characteristic \(Self.iosPairingCharUUID.uuidString) not found\n", stderr)
            return
        }
        activePairingChar = ch
        fputs("[ble-pair] Found iOS encrypted char \(Self.iosPairingCharUUID.uuidString); subscribing + reading to trigger SMP Pairing...\n", stderr)
        if ch.properties.contains(.notify) {
            peripheral.setNotifyValue(true, for: ch)
        }
        peripheral.readValue(for: ch)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        if let error {
            fputs("[ble-pair] didUpdateNotificationState error: \(error.localizedDescription)\n", stderr)
        } else {
            fputs("[ble-pair] Notification state updated (isNotifying=\(characteristic.isNotifying))\n", stderr)
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        if let error {
            fputs("[ble-pair] Encrypted READ failed: \(error.localizedDescription)\n", stderr)
            return
        }
        guard !handshakeConfirmed else { return }
        handshakeConfirmed = true

        var devName = requestedDeviceName
        if let data = characteristic.value, !data.isEmpty,
           let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
            state.lock.lock()
            if let dn = obj["deviceName"] as? String {
                let clean = dn.trimmingCharacters(in: .whitespacesAndNewlines)
                if !clean.isEmpty {
                    if clean.lowercased() != "iphone" {
                        state.peerDeviceName = clean
                    }
                    devName = clean
                }
            }
            if let at = obj["assistiveTouchRunning"] as? Bool, at == true {
                state.iosAssistiveTouchRunning = true
            }
            state.lock.unlock()
            fputs("[ble-pair] Encrypted SMP handshake SUCCEEDED! iOS payload: deviceName=\(devName ?? "nil") assistiveTouch=\(String(describing: obj["assistiveTouchRunning"]))\n", stderr)
        } else {
            fputs("[ble-pair] Encrypted SMP handshake SUCCEEDED (empty read payload)\n", stderr)
        }

        // Write confirmation back to `...0011` so Disbot.app immediately knows encryption succeeded!
        state.lock.lock()
        let btName = state.btName.isEmpty ? state.macName : state.btName
        let btMac = state.btAddress
        state.lock.unlock()
        let reply: [String: Any] = [
            "ok": true,
            "btName": btName,
            "btMac": btMac,
        ]
        if let replyData = try? JSONSerialization.data(withJSONObject: reply),
           characteristic.properties.contains(.write) {
            peripheral.writeValue(replyData, for: characteristic, type: .withResponse)
        }

        confirmedDeviceName = devName
        onStateChanged()

        // Safety fallback: disconnect temporary BLE pairing session within 0.8s even if didWriteValueFor doesn't fire
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in
            guard let self else { return }
            self.stopCentralScanAndDisconnect()
            if self.handshakeConfirmed && !self.ctkdScheduledForDisconnect {
                self.ctkdScheduledForDisconnect = true
                self.triggerCtkdClassicBridge(deviceName: self.confirmedDeviceName ?? self.requestedDeviceName, delays: [0.8, 3.2, 6.0])
            }
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        if let error {
            fputs("[ble-pair] Confirmation write error: \(error.localizedDescription)\n", stderr)
        } else {
            fputs("[ble-pair] Confirmation JSON written to iOS \(Self.iosPairingCharUUID.uuidString) OK; disconnecting temporary BLE link...\n", stderr)
        }
        // Disconnect immediately once confirmation write lands so didDisconnectPeripheral triggers post-CTKD Classic HID!
        stopCentralScanAndDisconnect()
    }

    // MARK: - Fallback Role (Mac CBPeripheralManager on `...0001` / `...0002`)

    private func localAdvertisementName() -> String {
        state.lock.lock()
        let raw = state.btName.isEmpty ? state.macName : state.btName
        state.lock.unlock()
        var out = ""
        for ch in raw {
            let next = out + String(ch)
            if next.utf8.count > 24 { break }
            out = next
        }
        return out.isEmpty ? "Disbot Mac" : out
    }

    private func publishServiceAndAdvertise(_ peripheral: CBPeripheralManager) {
        if !serviceAdded {
            let service = CBMutableService(type: Self.serviceUUID, primary: true)
            let char = CBMutableCharacteristic(
                type: Self.handshakeCharUUID,
                properties: [.read, .write],
                value: nil,
                permissions: [.readEncryptionRequired, .writeEncryptionRequired]
            )
            service.characteristics = [char]
            peripheral.add(service)
        } else if !peripheral.isAdvertising {
            peripheral.startAdvertising([
                CBAdvertisementDataServiceUUIDsKey: [Self.serviceUUID],
                CBAdvertisementDataLocalNameKey: localAdvertisementName(),
            ])
        }
    }

    func peripheralManagerDidUpdateState(_ peripheral: CBPeripheralManager) {
        if peripheral.state == .poweredOn {
            publishServiceAndAdvertise(peripheral)
        } else {
            state.lock.lock()
            state.blePairingAdvertising = false
            state.lock.unlock()
            onStateChanged()
        }
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, didAdd service: CBService, error: Error?) {
        if let error {
            fputs("[ble-pair] Failed to add pairing GATT service: \(error.localizedDescription)\n", stderr)
            state.lock.lock()
            state.blePairingAdvertising = false
            state.lock.unlock()
            return
        }
        serviceAdded = true
        let advName = localAdvertisementName()
        peripheral.startAdvertising([
            CBAdvertisementDataServiceUUIDsKey: [Self.serviceUUID],
            CBAdvertisementDataLocalNameKey: advName,
        ])
    }

    func peripheralManagerDidStartAdvertising(_ peripheral: CBPeripheralManager, error: Error?) {
        if let error {
            fputs("[ble-pair] Failed to start BLE pairing advertising: \(error.localizedDescription)\n", stderr)
            state.lock.lock()
            state.blePairingAdvertising = false
            state.lock.unlock()
            return
        }
        fputs("[ble-pair] Advertising BLE pairing service \(Self.serviceUUID.uuidString) as '\(localAdvertisementName())'\n", stderr)
        state.lock.lock()
        state.blePairingAdvertising = true
        state.lock.unlock()
        onStateChanged()
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, didReceiveRead request: CBATTRequest) {
        guard request.characteristic.uuid == Self.handshakeCharUUID else {
            peripheral.respond(to: request, withResult: .attributeNotFound)
            return
        }
        state.lock.lock()
        let btName = state.btName.isEmpty ? state.macName : state.btName
        let btMac = state.btAddress
        let btHidConnected = state.btHidConnected
        state.lock.unlock()

        let obj: [String: Any] = [
            "ok": true,
            "btName": btName,
            "btMac": btMac,
            "btHidConnected": btHidConnected,
        ]
        let payload = (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{\"ok\":true}".utf8)
        if request.offset > payload.count {
            peripheral.respond(to: request, withResult: .invalidOffset)
            return
        }
        request.value = payload.subdata(in: request.offset..<payload.count)
        peripheral.respond(to: request, withResult: .success)
        fputs("[ble-pair] Fallback Peripheral READ succeeded (btHidConnected=\(btHidConnected)); triggering CTKD Classic check\n", stderr)
        triggerCtkdClassicBridge(deviceName: nil, delays: [0.2, 0.8, 1.8, 3.0])
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, didReceiveWrite requests: [CBATTRequest]) {
        var parsedName: String? = nil
        for req in requests {
            if req.characteristic.uuid == Self.handshakeCharUUID, let data = req.value, !data.isEmpty {
                if let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                    state.lock.lock()
                    if let devName = obj["deviceName"] as? String {
                        let clean = devName.trimmingCharacters(in: .whitespacesAndNewlines)
                        if !clean.isEmpty {
                            if clean.lowercased() != "iphone" {
                                state.peerDeviceName = clean
                            }
                            parsedName = clean
                        }
                    }
                    if let atRunning = obj["assistiveTouchRunning"] as? Bool, atRunning == true {
                        state.iosAssistiveTouchRunning = true
                    }
                    state.lock.unlock()
                }
            }
        }
        if let first = requests.first {
            peripheral.respond(to: first, withResult: .success)
        }
        onStateChanged()
        triggerCtkdClassicBridge(deviceName: parsedName, delays: [0.2, 0.8, 1.8, 3.0])
    }

    /// After an encrypted BLE SMP bond completes, probe `IOBluetoothDevice.pairedDevices()` at scheduled delays
    /// so if CTKD derived a Classic BR/EDR link key for the iPhone, Mac immediately opens L2CAP 0x0011 -> 0x0013 HID!
    private func triggerCtkdClassicBridge(deviceName: String?, delays: [Double]) {
        state.lock.lock()
        let query = deviceName ?? state.peerDeviceName
        state.lock.unlock()

        hid.setDiscoverableOnly(true)

        for delaySec in delays {
            DispatchQueue.main.asyncAfter(deadline: .now() + delaySec) { [weak self] in
                guard let self else { return }
                self.state.lock.lock()
                let alreadyConnected = self.state.btHidConnected
                self.state.lock.unlock()
                if alreadyConnected { return }
                self.hid.attemptOutboundHIDConnect(targetQuery: query, reason: "ble-ctkd+\(delaySec)s", force: true)
            }
        }
    }
}
