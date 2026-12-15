#if DISBOT_EMBED_RUNNER
import Darwin
import UIKit
#endif
import Foundation
import SwiftUI

// MARK: - SwiftUI App (Normal User Launch)

struct DisbotIOSApp: App {
    @StateObject private var store = DisbotStore.shared

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(store)
                .onOpenURL { url in
                    Task { @MainActor in
                        await store.handleIncomingURL(url)
                    }
                }
        }
    }
}

#if DISBOT_EMBED_RUNNER
// MARK: - Embedded XCUITest Runner AppDelegate (testmanagerd Launch — Direct-Install Builds Only)

/// Minimal UIApplicationDelegate matching Apple's `XCTRunner` startup sequence:
/// completes SpringBoard launch cleanly, then dynamically loads `XCTest.framework`
/// and dispatches into `_XCTestMain(nil)` on the main run loop so
/// `PlugIns/DisbotRunnerUITests.xctest` executes without hard-linking XCTest.
@objc(DisbotXCTestRunnerAppDelegate)
final class DisbotXCTestRunnerAppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        let win = UIWindow(frame: UIScreen.main.bounds)
        let vc = UIViewController()
        vc.view.backgroundColor = UIColor(red: 0.05, green: 0.055, blue: 0.067, alpha: 1.0)
        win.rootViewController = vc
        win.makeKeyAndVisible()
        self.window = win

        CFRunLoopPerformBlock(CFRunLoopGetMain(), CFRunLoopMode.commonModes.rawValue) {
            invokeDynamicXCTestMain()
        }
        CFRunLoopWakeUp(CFRunLoopGetMain())
        return true
    }
}

private func invokeDynamicXCTestMain() {
    var candidatePaths: [String] = [
        "@rpath/XCTest.framework/XCTest",
        "/Developer/Library/Frameworks/XCTest.framework/XCTest",
        "@rpath/XCTestCore.framework/XCTestCore",
    ]
    if let frameworksDir = Bundle.main.privateFrameworksPath {
        candidatePaths.insert("\(frameworksDir)/XCTest.framework/XCTest", at: 0)
        candidatePaths.append("\(frameworksDir)/XCTestCore.framework/XCTestCore")
    }

    typealias XCTestMainFunc = @convention(c) (AnyObject?) -> Void

    var loadedHandle: UnsafeMutableRawPointer?
    for path in candidatePaths {
        if let handle = dlopen(path, RTLD_NOW | RTLD_GLOBAL) {
            if let sym = dlsym(handle, "_XCTestMain") {
                NSLog("[DisbotRunner] Loaded _XCTestMain from %@", path)
                let fn = unsafeBitCast(sym, to: XCTestMainFunc.self)
                fn(nil)
                return
            }
            loadedHandle = handle
        }
    }

    // Fallback: search all already-loaded images via RTLD_DEFAULT
    let rtldDefault = UnsafeMutableRawPointer(bitPattern: -2)
    if let sym = dlsym(rtldDefault, "_XCTestMain") {
        NSLog("[DisbotRunner] Resolved _XCTestMain via RTLD_DEFAULT")
        let fn = unsafeBitCast(sym, to: XCTestMainFunc.self)
        fn(nil)
        return
    }

    let errText = dlerror().map { String(cString: $0) } ?? "unknown dlopen error"
    NSLog("[DisbotRunner] ERROR: Failed to resolve _XCTestMain (handle=%@): %@", String(describing: loadedHandle), errText)
}

// MARK: - Dual-Entry Main Dispatch (Direct-Install All-in-One Build)

let launchEnv = ProcessInfo.processInfo.environment
if launchEnv["XCTestConfigurationFilePath"] != nil || launchEnv["XCTestSessionIdentifier"] != nil {
    NSLog("[Disbot] Launched by testmanagerd — entering embedded XCUITest Runner mode")
    UIApplicationMain(
        CommandLine.argc,
        CommandLine.unsafeArgv,
        nil,
        NSStringFromClass(DisbotXCTestRunnerAppDelegate.self)
    )
} else {
    DisbotIOSApp.main()
}
#else
// MARK: - Pure App Store Entry Point (Zero XCTest References)

DisbotIOSApp.main()
#endif
