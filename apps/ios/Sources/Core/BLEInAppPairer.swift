import CoreBluetooth
import Foundation
import UIKit

/// App-Store-compliant BLE HOGP (`0x1812`) In-App Pairing helper (`#381` Path A).
///
/// Connects directly to Mac's vendored `YueChen-C/iPhone-use` Dual-Service BLE HOGP peripheral
/// (`00001812-0000-1000-8000-00805F9B34FB` — Keyboard + Relative Mouse + Consumer + isolated
/// 16-bit Absolute Pointer):
/// 1. Scans for BLE HID Service `1812` (preferring `preferredMacName` / `"Disbot"`).
/// 2. Connects via `CBCentralManager`, discovers HID service (`1812`), and reads encrypted Report Map
///    `2A4B` / Report `2A4D` so iOS pops Apple's native `"“<Mac>”想与您的 iPhone 配对 [取消] [配对]"` modal
///    right inside `Disbot.app` and mounts the system BLE HID Mouse + Keyboard directly in 1 tap!
/// 3. Note: On iOS, the system HOGP host driver automatically claims `1812` upon connection and may
///    filter `1812` from app-level `peripheral.services`. We therefore keep the peripheral connection
///    alive while polling Mac's `/api/phone/consumer/status` for `btHidConnected == true` (up to 12s)
///    so the user has plenty of time to tap `[配对]` and mount HID cleanly.
@MainActor
public final class BLEInAppPairer: NSObject, ObservableObject {
    public static let shared = BLEInAppPairer()

    // Standard Bluetooth SIG HOGP UUIDs (128-bit expanded & 16-bit short)
    public static let hidServiceUUID = CBUUID(string: "1812")
    public static let hidServiceUUID128 = CBUUID(string: "00001812-0000-1000-8000-00805F9B34FB")
    public static let reportMapCharUUID = CBUUID(string: "2A4B")
    public static let reportCharUUID = CBUUID(string: "2A4D")
    public static let hidInfoCharUUID = CBUUID(string: "2A4A")
    public static let batteryServiceUUID = CBUUID(string: "180F")
    public static let deviceInfoServiceUUID = CBUUID(string: "180A")

    public enum PairPhase: Equatable {
        case idle
        case advertising
        case scanning
        case connecting(String)
        case pairingPrompt(String)
        case verifyingHID
        case paired(String)
        case bleAuthenticated(String)
        case fallbackNeeded(String)
        case failed(String)
    }

    @Published public var phase: PairPhase = .idle
    @Published public var statusText: String? = nil

    public var isBusy: Bool {
        switch phase {
        case .advertising, .scanning, .connecting, .pairingPrompt, .verifyingHID:
            return true
        default:
            return false
        }
    }

    private var central: CBCentralManager?
    private var activePeripheral: CBPeripheral?
    private var pendingCentralScanWhenPoweredOn = false
    private var scanTimeoutTask: Task<Void, Never>?
    private var deferredConnectTask: Task<Void, Never>?
    private var verifyTask: Task<Void, Never>?
    private var fallbackCandidate: (peripheral: CBPeripheral, name: String)?
    private var preferredMacName: String?
    private var daemonHostPort: String?
    private var resolvedMacName: String = "Disbot"
    private var didAttemptEncryptedRead = false

    private override init() {
        super.init()
    }

    public func startInAppPairing(preferredMacName: String? = nil, daemonHostPort: String? = nil) {
        cancelInternal()

        let cleanedPreferred = preferredMacName?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.preferredMacName = (cleanedPreferred?.isEmpty == false ? cleanedPreferred : nil)
        self.daemonHostPort = daemonHostPort
        self.resolvedMacName = self.preferredMacName ?? "Disbot"
        self.didAttemptEncryptedRead = false

        self.phase = .scanning
        self.statusText = "正在搜索电脑 BLE 键鼠信号…"

        // Also ask Mac to make sure BLE HOGP advertising is active
        AWDLConsumerClient.shared.prepareMacBluetooth(cleanStale: false)

        if let existing = central {
            handleCentralState(existing.state, startIfReady: true)
        } else {
            pendingCentralScanWhenPoweredOn = true
            central = CBCentralManager(delegate: self, queue: nil)
        }
    }

    public func cancel() {
        cancelInternal()
        phase = .idle
        statusText = nil
    }

    private func cancelInternal() {
        pendingCentralScanWhenPoweredOn = false
        scanTimeoutTask?.cancel()
        scanTimeoutTask = nil
        deferredConnectTask?.cancel()
        deferredConnectTask = nil
        verifyTask?.cancel()
        verifyTask = nil
        fallbackCandidate = nil

        central?.stopScan()
        if let p = activePeripheral {
            central?.cancelPeripheralConnection(p)
        }
        activePeripheral = nil
    }

    private func handleCentralState(_ state: CBManagerState, startIfReady: Bool) {
        switch state {
        case .poweredOn:
            if startIfReady || pendingCentralScanWhenPoweredOn {
                pendingCentralScanWhenPoweredOn = false
                beginHOGPScan()
            }
        case .poweredOff:
            cancelInternal()
            phase = .failed("请先打开 iPhone 蓝牙开关后再重试")
            statusText = "iPhone 蓝牙当前已关闭"
        case .unauthorized:
            cancelInternal()
            phase = .failed("未获得蓝牙权限，请在 iPhone「设置 → Disbot」开启蓝牙权限")
            statusText = "需要蓝牙权限以在 App 内弹窗配对"
        case .unsupported:
            cancelInternal()
            phase = .failed("当前设备不支持 BLE 蓝牙配对")
            statusText = "设备不支持 BLE"
        default:
            break
        }
    }

    private func isPreferredNameMatch(_ candidateName: String) -> Bool {
        let lower = candidateName.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !lower.isEmpty else { return false }
        if lower.contains("disbot") || lower.contains("iphone use") {
            return true
        }
        if let wanted = preferredMacName?.lowercased(), !wanted.isEmpty {
            if lower.contains(wanted) || wanted.contains(lower) {
                return true
            }
        }
        return false
    }

    private func beginHOGPScan() {
        guard let central else { return }

        // Check if iOS already has a matching connected BLE HID (0x1812) peripheral
        let connected = central.retrieveConnectedPeripherals(withServices: [Self.hidServiceUUID])
        if let already = connected.first(where: { isPreferredNameMatch($0.name ?? "") }) {
            connectHIDPeripheral(already, name: already.name ?? resolvedMacName)
            return
        }

        phase = .scanning
        statusText = "正在搜索附近的「\(resolvedMacName)」BLE 键鼠…"

        central.scanForPeripherals(
            withServices: [Self.hidServiceUUID],
            options: [CBCentralManagerScanOptionAllowDuplicatesKey: false]
        )

        scanTimeoutTask?.cancel()
        scanTimeoutTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 10_000_000_000)
            guard let self, case .scanning = self.phase else { return }
            self.central?.stopScan()
            if let cand = self.fallbackCandidate {
                self.connectHIDPeripheral(cand.peripheral, name: cand.name)
                return
            }
            self.phase = .fallbackNeeded(self.resolvedMacName)
            self.statusText = "未搜索到电脑 BLE 键鼠广播，请在「设置 → 蓝牙」点一下「\(self.resolvedMacName)」"
        }
    }

    private func connectHIDPeripheral(_ peripheral: CBPeripheral, name: String) {
        scanTimeoutTask?.cancel()
        scanTimeoutTask = nil
        deferredConnectTask?.cancel()
        deferredConnectTask = nil
        fallbackCandidate = nil

        central?.stopScan()
        activePeripheral = peripheral
        peripheral.delegate = self
        if !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            resolvedMacName = name
        }

        phase = .connecting(resolvedMacName)
        statusText = "已发现「\(resolvedMacName)」，正在建立 BLE 键鼠配对…"
        central?.connect(peripheral, options: nil)
    }

    private func startHIDMountPoll(timeoutSeconds: Double) {
        guard verifyTask == nil else { return }
        let ticks = max(4, Int((timeoutSeconds / 0.5).rounded()))
        let hostPort = daemonHostPort

        verifyTask = Task { @MainActor [weak self] in
            guard let self else { return }
            for _ in 0..<ticks {
                if Task.isCancelled { return }
                if let hostPort, !hostPort.isEmpty {
                    await AWDLConsumerClient.shared.refreshStatusViaHTTP(hostPort: hostPort)
                }
                if AWDLConsumerClient.shared.bridgeState.btConnected {
                    let finalName = AWDLConsumerClient.shared.bridgeState.btName.isEmpty
                        ? self.resolvedMacName
                        : AWDLConsumerClient.shared.bridgeState.btName
                    // System HOGP driver now owns the BLE HID link permanently; release our app-level handle cleanly.
                    if let p = self.activePeripheral {
                        self.central?.cancelPeripheralConnection(p)
                        self.activePeripheral = nil
                    }
                    AWDLConsumerClient.shared.markBluetoothPaired()
                    self.phase = .paired(finalName)
                    self.statusText = "✓ 蓝牙键鼠配对并连接成功"
                    DisbotHaptics.success()
                    self.verifyTask = nil
                    return
                }
                try? await Task.sleep(nanoseconds: 500_000_000)
            }

            if let p = self.activePeripheral {
                self.central?.cancelPeripheralConnection(p)
                self.activePeripheral = nil
            }
            self.verifyTask = nil

            let finalName = AWDLConsumerClient.shared.bridgeState.btName.isEmpty
                ? self.resolvedMacName
                : AWDLConsumerClient.shared.bridgeState.btName

            if AWDLConsumerClient.shared.bridgeState.btConnected {
                AWDLConsumerClient.shared.markBluetoothPaired()
                self.phase = .paired(finalName)
                self.statusText = "✓ 蓝牙键鼠配对并连接成功"
                DisbotHaptics.success()
            } else {
                self.phase = .fallbackNeeded(finalName)
                self.statusText = "若系统未弹出配对窗口，请在「设置 → 蓝牙」点一下「\(finalName)」完成连接"
            }
        }
    }
}

// MARK: - CBCentralManagerDelegate

extension BLEInAppPairer: CBCentralManagerDelegate {
    nonisolated public func centralManagerDidUpdateState(_ central: CBCentralManager) {
        let st = central.state
        Task { @MainActor [weak self] in
            self?.handleCentralState(st, startIfReady: false)
        }
    }

    nonisolated public func centralManager(
        _ central: CBCentralManager,
        didDiscover peripheral: CBPeripheral,
        advertisementData: [String: Any],
        rssi RSSI: NSNumber
    ) {
        let advName = (advertisementData[CBAdvertisementDataLocalNameKey] as? String)
            ?? peripheral.name
            ?? ""
        Task { @MainActor [weak self] in
            guard let self, case .scanning = self.phase else { return }

            if self.isPreferredNameMatch(advName) {
                self.connectHIDPeripheral(peripheral, name: advName)
                return
            }

            // Wait briefly (1.2s) in case another nearby 0x1812 BLE keyboard answered first
            if self.fallbackCandidate == nil {
                let candidateName = advName.isEmpty ? self.resolvedMacName : advName
                self.fallbackCandidate = (peripheral, candidateName)
                self.deferredConnectTask?.cancel()
                self.deferredConnectTask = Task { @MainActor [weak self] in
                    try? await Task.sleep(nanoseconds: 1_200_000_000)
                    guard let self, case .scanning = self.phase, let cand = self.fallbackCandidate else { return }
                    self.connectHIDPeripheral(cand.peripheral, name: cand.name)
                }
            }
        }
    }

    nonisolated public func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        Task { @MainActor [weak self] in
            guard let self, self.activePeripheral?.identifier == peripheral.identifier else { return }
            self.phase = .pairingPrompt(self.resolvedMacName)
            self.statusText = "请在弹出的系统提示中点一下「配对」…"
            // Discover HID (1812) plus Battery/DeviceInfo; iOS HOGP host also auto-claims 1812 upon connect
            peripheral.discoverServices([Self.hidServiceUUID, Self.batteryServiceUUID, Self.deviceInfoServiceUUID])
            // Start polling Mac for `btHidConnected == true` (12s window so user has time to tap [配对])
            self.startHIDMountPoll(timeoutSeconds: 12.0)
        }
    }

    nonisolated public func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        let msg = error?.localizedDescription ?? "连接失败"
        Task { @MainActor [weak self] in
            guard let self, self.activePeripheral?.identifier == peripheral.identifier else { return }
            self.activePeripheral = nil
            self.verifyTask?.cancel()
            self.verifyTask = nil
            self.phase = .fallbackNeeded(self.resolvedMacName)
            self.statusText = "BLE 连接未完成（\(msg)），可在「设置 → 蓝牙」点选「\(self.resolvedMacName)」"
        }
    }

    nonisolated public func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        Task { @MainActor [weak self] in
            guard let self, self.activePeripheral?.identifier == peripheral.identifier else { return }
            self.activePeripheral = nil
            // Do not fail immediately if verifyTask is still checking whether system HOGP took over
            if self.verifyTask == nil, case .connecting = self.phase {
                self.phase = .fallbackNeeded(self.resolvedMacName)
                self.statusText = "连接已中断，可重试或在「设置 → 蓝牙」点选「\(self.resolvedMacName)」"
            }
        }
    }
}

// MARK: - CBPeripheralDelegate

extension BLEInAppPairer: CBPeripheralDelegate {
    nonisolated public func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        Task { @MainActor [weak self] in
            guard let self, self.activePeripheral?.identifier == peripheral.identifier else { return }
            let services = peripheral.services ?? []
            let hidServices = services.filter { $0.uuid == Self.hidServiceUUID || $0.uuid == Self.hidServiceUUID128 }
            if !hidServices.isEmpty {
                for svc in hidServices {
                    peripheral.discoverCharacteristics([Self.reportMapCharUUID, Self.reportCharUUID], for: svc)
                }
            }
            // Note: If iOS's system HOGP driver already hid `1812` from app-level discovery,
            // keep the connection alive while `startHIDMountPoll` waits for `btHidConnected == true`!
        }
    }

    nonisolated public func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        Task { @MainActor [weak self] in
            guard let self, self.activePeripheral?.identifier == peripheral.identifier else { return }
            guard !self.didAttemptEncryptedRead else { return }
            let chars = service.characteristics ?? []
            // Prefer encrypted Report Map (2A4B), fallback to encrypted Report (2A4D)
            if let target = chars.first(where: { $0.uuid == Self.reportMapCharUUID })
                ?? chars.first(where: { $0.uuid == Self.reportCharUUID }) {
                self.didAttemptEncryptedRead = true
                self.phase = .pairingPrompt(self.resolvedMacName)
                self.statusText = "请在弹出的系统窗口中点一下「配对」…"
                peripheral.readValue(for: target)
            }
        }
    }

    nonisolated public func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        Task { @MainActor [weak self] in
            guard let self, self.activePeripheral?.identifier == peripheral.identifier else { return }
            if error == nil {
                // Encrypted 2A4B/2A4D read succeeded -> iOS SMP bond completed!
                self.phase = .verifyingHID
                self.statusText = "配对确认成功，正在激活蓝牙键鼠通道…"
            }
            // Keep `startHIDMountPoll` running to observe Mac's `btHidConnected == true`
        }
    }
}
