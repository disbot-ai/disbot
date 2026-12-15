import Foundation

if CommandLine.arguments.contains("--self-test") {
    let idx = CommandLine.arguments.firstIndex(of: "--self-test")!
    let samplePath = (idx + 1 < CommandLine.arguments.count) ? CommandLine.arguments[idx + 1] : nil
    let sem = DispatchSemaphore(value: 0)
    var code: Int32 = 1
    Task { @MainActor in
        code = await UpstreamEngine.runSelfTest(sampleJpegPath: samplePath)
        sem.signal()
    }
    RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05))
    while sem.wait(timeout: .now() + 0.02) == .timedOut {
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.02))
    }
    exit(code)
}

runDisbotConsumerBridgeMain()
