import Darwin
import Foundation
import UIKit
import UniformTypeIdentifiers
import XCTest

// MARK: - Embedded All-in-One Disbot Runner XCTestCase Plugin (Drop-In Replacement for devicekit)

@objc(DisbotRunnerPlugin)
final class DisbotRunnerPlugin: XCTestCase {
    override func setUp() {
        super.setUp()
        continueAfterFailure = true
    }

    @objc func testRunDisbotServer() {
        runEmbeddedServer()
    }

    @objc func testServe() {
        runEmbeddedServer()
    }

    private func runEmbeddedServer() {
        // Prevent SIGPIPE from terminating the runner when an MJPEG client disconnects abruptly
        signal(SIGPIPE, SIG_IGN)

        let env = ProcessInfo.processInfo.environment
        let portStr = env["DEVICEKIT_LISTEN_PORT"] ?? env["DISBOT_RUNNER_PORT"] ?? "12004"
        let port = UInt16(portStr) ?? 12004

        let server = DisbotDualStackRunnerServer(port: port)
        do {
            try server.start()
            NSLog("DISBOT_RUNNER_READY port=%u", port)
            NSLog("Server is ready (HTTP: POST http://[::]:%u/rpc, MJPEG: http://[::]:%u/mjpeg)", port, port)
            print("DISBOT_RUNNER_READY port=\(port)")
            fflush(stdout)
        } catch {
            XCTFail("DisbotRunnerPlugin failed to start on port \(port): \(error)")
            return
        }

        while !server.isShutdownRequested {
            RunLoop.current.run(mode: .default, before: Date(timeIntervalSinceNow: 0.5))
        }
        server.stop()
    }
}

// MARK: - Dual-Stack IPv6 (::, IPV6_V6ONLY = 0) HTTP + MJPEG + JSON-RPC 2.0 Server

private final class DisbotDualStackRunnerServer: @unchecked Sendable {
    private let port: UInt16
    private let acceptQueue = DispatchQueue(label: "com.disbot.runner.accept", qos: .userInitiated)
    private let clientQueue = DispatchQueue(label: "com.disbot.runner.clients", qos: .userInitiated, attributes: .concurrent)
    private let stateLock = NSLock()
    private var listenFd: Int32 = -1
    private var shutdownFlag = false

    var isShutdownRequested: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return shutdownFlag
    }

    init(port: UInt16) {
        self.port = port
    }

    func start() throws {
        let fd = try createDualStackSocket(port: port)
        stateLock.lock()
        self.listenFd = fd
        self.shutdownFlag = false
        stateLock.unlock()

        acceptQueue.async { [weak self] in
            self?.acceptLoop(listenFd: fd)
        }
    }

    func stop() {
        stateLock.lock()
        shutdownFlag = true
        let fd = listenFd
        listenFd = -1
        stateLock.unlock()
        if fd >= 0 {
            Darwin.close(fd)
        }
    }

    private func createDualStackSocket(port: UInt16) throws -> Int32 {
        // Primary: IPv6 wildcard `::` with IPV6_V6ONLY = 0 accepts BOTH IPv6 (CoreDevice tunnel) & IPv4!
        let fd6 = Darwin.socket(AF_INET6, SOCK_STREAM, 0)
        if fd6 >= 0 {
            var yes: Int32 = 1
            var no: Int32 = 0
            setsockopt(fd6, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
            setsockopt(fd6, SOL_SOCKET, SO_REUSEPORT, &yes, socklen_t(MemoryLayout<Int32>.size))
            setsockopt(fd6, IPPROTO_IPV6, IPV6_V6ONLY, &no, socklen_t(MemoryLayout<Int32>.size))

            var addr6 = sockaddr_in6()
            addr6.sin6_len = UInt8(MemoryLayout<sockaddr_in6>.size)
            addr6.sin6_family = sa_family_t(AF_INET6)
            addr6.sin6_port = port.bigEndian
            addr6.sin6_addr = in6addr_any

            let bindRes = withUnsafePointer(to: &addr6) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                    Darwin.bind(fd6, saPtr, socklen_t(MemoryLayout<sockaddr_in6>.size))
                }
            }
            if bindRes == 0 && Darwin.listen(fd6, 32) == 0 {
                return fd6
            }
            Darwin.close(fd6)
        }

        // Fallback: IPv4 wildcard 0.0.0.0
        let fd4 = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard fd4 >= 0 else {
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
        }
        var yes: Int32 = 1
        setsockopt(fd4, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
        setsockopt(fd4, SOL_SOCKET, SO_REUSEPORT, &yes, socklen_t(MemoryLayout<Int32>.size))

        var addr4 = sockaddr_in()
        addr4.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr4.sin_family = sa_family_t(AF_INET)
        addr4.sin_port = port.bigEndian
        addr4.sin_addr = in_addr(s_addr: INADDR_ANY)

        let bindRes = withUnsafePointer(to: &addr4) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                Darwin.bind(fd4, saPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard bindRes == 0, Darwin.listen(fd4, 32) == 0 else {
            let err = Int(errno)
            Darwin.close(fd4)
            throw NSError(domain: NSPOSIXErrorDomain, code: err)
        }
        return fd4
    }

    private func acceptLoop(listenFd: Int32) {
        while !isShutdownRequested {
            var storage = sockaddr_storage()
            var len = socklen_t(MemoryLayout<sockaddr_storage>.size)
            let clientFd = withUnsafeMutablePointer(to: &storage) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                    Darwin.accept(listenFd, saPtr, &len)
                }
            }
            if clientFd < 0 {
                if errno == EINTR { continue }
                if isShutdownRequested { break }
                usleep(20_000)
                continue
            }

            var noSigPipe: Int32 = 1
            setsockopt(clientFd, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))
            var noDelay: Int32 = 1
            setsockopt(clientFd, IPPROTO_TCP, TCP_NODELAY, &noDelay, socklen_t(MemoryLayout<Int32>.size))

            clientQueue.async { [weak self] in
                self?.handleClient(fd: clientFd)
            }
        }
    }

    // MARK: - HTTP Request Parsing & Dispatch

    private func handleClient(fd: Int32) {
        guard let req = readHTTPRequest(fd: fd) else {
            Darwin.close(fd)
            return
        }

        let (path, query) = parseTarget(req.target)

        if req.method == "GET" && path == "/health" {
            sendHTTPResponse(fd: fd, status: 200, statusText: "OK", contentType: "text/plain; charset=utf-8", body: Data("OK".utf8))
            Darwin.close(fd)
            return
        }

        if req.method == "POST" && path == "/shutdown" {
            sendHTTPResponse(fd: fd, status: 200, statusText: "OK", contentType: "text/plain; charset=utf-8", body: Data("OK".utf8))
            Darwin.close(fd)
            stateLock.lock()
            shutdownFlag = true
            stateLock.unlock()
            return
        }

        if req.method == "GET" && (path == "/mjpeg" || path == "/agent/mjpeg") {
            streamMJPEG(fd: fd, query: query)
            Darwin.close(fd)
            return
        }

        if req.method == "POST" && path == "/rpc" {
            let replyData = handleJSONRPC(body: req.body)
            sendHTTPResponse(fd: fd, status: 200, statusText: "OK", contentType: "application/json; charset=utf-8", body: replyData)
            Darwin.close(fd)
            return
        }

        // Compatibility: GET /status
        if req.method == "GET" && path == "/status" {
            let info = DisbotRunnerBridge.deviceInfo()
            let payload = (try? JSONSerialization.data(withJSONObject: [
                "ok": true,
                "ready": true,
                "engine": "disbot-runner",
                "screenSize": info["screenSize"] ?? [:],
                "scale": info["scale"] ?? 3,
            ])) ?? Data("{}".utf8)
            sendHTTPResponse(fd: fd, status: 200, statusText: "OK", contentType: "application/json; charset=utf-8", body: payload)
            Darwin.close(fd)
            return
        }

        let notFound = Data("{\"error\":\"not_found\"}".utf8)
        sendHTTPResponse(fd: fd, status: 404, statusText: "Not Found", contentType: "application/json; charset=utf-8", body: notFound)
        Darwin.close(fd)
    }

    private struct HTTPRequest {
        let method: String
        let target: String
        let headers: [String: String]
        let body: Data
    }

    private func readHTTPRequest(fd: Int32) -> HTTPRequest? {
        var tv = timeval(tv_sec: 10, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))

        var buffer = Data()
        var chunk = [UInt8](repeating: 0, count: 16384)
        let separator = Data("\r\n\r\n".utf8)
        var headerEnd: Data.Index? = nil
        var contentLength = 0

        while buffer.count < 4 * 1024 * 1024 {
            let n = Darwin.recv(fd, &chunk, chunk.count, 0)
            if n <= 0 { break }
            buffer.append(contentsOf: chunk[0..<n])

            if headerEnd == nil, let range = buffer.range(of: separator) {
                headerEnd = range.upperBound
                let headStr = String(data: buffer[..<range.lowerBound], encoding: .utf8) ?? ""
                for line in headStr.components(separatedBy: "\r\n").dropFirst() {
                    if let colon = line.firstIndex(of: ":") {
                        let k = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
                        if k == "content-length" {
                            let v = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
                            contentLength = Int(v) ?? 0
                        }
                    }
                }
            }

            if let bodyStart = headerEnd, (buffer.count - bodyStart) >= contentLength {
                break
            }
        }

        guard let range = buffer.range(of: separator) else { return nil }
        let headStr = String(data: buffer[..<range.lowerBound], encoding: .utf8) ?? ""
        let lines = headStr.components(separatedBy: "\r\n")
        let reqParts = (lines.first ?? "").split(separator: " ")
        guard reqParts.count >= 2 else { return nil }

        let method = String(reqParts[0]).uppercased()
        let target = String(reqParts[1])

        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            if let colon = line.firstIndex(of: ":") {
                let k = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
                let v = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
                headers[k] = v
            }
        }

        let bodyStart = range.upperBound
        let bodyEnd = min(buffer.count, bodyStart + contentLength)
        let body = bodyEnd > bodyStart ? Data(buffer[bodyStart..<bodyEnd]) : Data()
        return HTTPRequest(method: method, target: target, headers: headers, body: body)
    }

    private func parseTarget(_ target: String) -> (String, [String: String]) {
        guard let qIdx = target.firstIndex(of: "?") else {
            return (target, [:])
        }
        let path = String(target[..<qIdx])
        let rawQ = String(target[target.index(after: qIdx)...])
        var map: [String: String] = [:]
        for pair in rawQ.split(separator: "&") {
            let kv = pair.split(separator: "=", maxSplits: 1)
            if kv.count == 2 {
                let k = String(kv[0]).removingPercentEncoding ?? String(kv[0])
                let v = String(kv[1]).removingPercentEncoding ?? String(kv[1])
                map[k] = v
            }
        }
        return (path, map)
    }

    @discardableResult
    private func writeAll(fd: Int32, data: Data) -> Bool {
        return data.withUnsafeBytes { rawBuf -> Bool in
            guard let base = rawBuf.baseAddress else { return true }
            var totalSent = 0
            let totalLen = rawBuf.count
            while totalSent < totalLen {
                let sent = Darwin.send(fd, base.advanced(by: totalSent), totalLen - totalSent, 0)
                if sent <= 0 {
                    if errno == EINTR { continue }
                    return false
                }
                totalSent += sent
            }
            return true
        }
    }

    private func sendHTTPResponse(fd: Int32, status: Int, statusText: String, contentType: String, body: Data) {
        let head =
            "HTTP/1.1 \(status) \(statusText)\r\n" +
            "Content-Type: \(contentType)\r\n" +
            "Content-Length: \(body.count)\r\n" +
            "Cache-Control: no-store\r\n" +
            "Connection: close\r\n\r\n"
        var packet = Data(head.utf8)
        packet.append(body)
        _ = writeAll(fd: fd, data: packet)
    }

    // MARK: - Hardware-Accelerated MJPEG Stream (/mjpeg)

    private func streamMJPEG(fd: Int32, query: [String: String]) {
        var sendTimeout = timeval(tv_sec: 4, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &sendTimeout, socklen_t(MemoryLayout<timeval>.size))

        let fps = max(1.0, min(60.0, Double(query["fps"] ?? "24") ?? 24.0))
        let qualityInt = max(5, min(100, Int(query["quality"] ?? "16") ?? 16))
        let scalePct = max(10, min(100, Int(query["scale"] ?? "100") ?? 100))
        let compressionQuality = Double(qualityInt) / 100.0
        let frameInterval = 1.0 / fps

        let head =
            "HTTP/1.1 200 OK\r\n" +
            "Content-Type: multipart/x-mixed-replace; boundary=frame\r\n" +
            "Cache-Control: no-store, no-cache\r\n" +
            "Pragma: no-cache\r\n" +
            "Connection: close\r\n\r\n--frame\r\n"
        guard writeAll(fd: fd, data: Data(head.utf8)) else { return }

        while !isShutdownRequested {
            let t0 = CFAbsoluteTimeGetCurrent()
            guard let jpeg = DisbotRunnerBridge.captureFastJPEG(quality: compressionQuality, scalePercent: scalePct) else {
                usleep(80_000)
                continue
            }

            // Emit headers + JPEG + closing boundary in a SINGLE write so downstream paints immediately
            var packet = Data(capacity: jpeg.count + 96)
            packet.append(Data("Content-Type: image/jpeg\r\nContent-Length: \(jpeg.count)\r\n\r\n".utf8))
            packet.append(jpeg)
            packet.append(Data("\r\n--frame\r\n".utf8))

            if !writeAll(fd: fd, data: packet) {
                break
            }

            let elapsed = CFAbsoluteTimeGetCurrent() - t0
            let remaining = frameInterval - elapsed
            if remaining > 0.002 {
                usleep(useconds_t(remaining * 1_000_000))
            }
        }
    }

    // MARK: - JSON-RPC 2.0 Dispatcher (/rpc)

    private func handleJSONRPC(body: Data) -> Data {
        guard let reqObj = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any],
              let method = reqObj["method"] as? String else {
            return rpcError(id: NSNull(), code: -32600, message: "Invalid JSON-RPC request")
        }

        let rpcId: Any = reqObj["id"] ?? NSNull()
        let params = (reqObj["params"] as? [String: Any]) ?? [:]

        do {
            let result = try dispatchRPCMethod(method: method, params: params)
            let response: [String: Any] = [
                "jsonrpc": "2.0",
                "id": rpcId,
                "result": result,
            ]
            return (try? JSONSerialization.data(withJSONObject: response, options: [])) ?? Data("{}".utf8)
        } catch {
            return rpcError(id: rpcId, code: -32000, message: error.localizedDescription)
        }
    }

    private func rpcError(id: Any, code: Int, message: String) -> Data {
        let obj: [String: Any] = [
            "jsonrpc": "2.0",
            "id": id,
            "error": [
                "code": code,
                "message": message,
            ],
        ]
        return (try? JSONSerialization.data(withJSONObject: obj, options: [])) ?? Data("{}".utf8)
    }

    private func dispatchRPCMethod(method: String, params: [String: Any]) throws -> Any {
        switch method {
        case "device.info":
            return DisbotRunnerBridge.deviceInfo()

        case "device.screenshot":
            let format = ((params["format"] as? String) ?? "jpeg").lowercased()
            let quality = max(5, min(100, (params["quality"] as? NSNumber)?.intValue ?? 50))
            return try DisbotRunnerBridge.screenshot(format: format, quality: quality)

        case "device.dump.ui":
            return DisbotRunnerBridge.dumpUI()

        case "device.io.tap":
            let x = (params["x"] as? NSNumber)?.doubleValue ?? 0
            let y = (params["y"] as? NSNumber)?.doubleValue ?? 0
            try DisbotRunnerBridge.tap(x: x, y: y)
            return ["success": true]

        case "device.io.longpress":
            let x = (params["x"] as? NSNumber)?.doubleValue ?? 0
            let y = (params["y"] as? NSNumber)?.doubleValue ?? 0
            let duration = max(0.1, min(10.0, (params["duration"] as? NSNumber)?.doubleValue ?? 0.8))
            try DisbotRunnerBridge.longPress(x: x, y: y, duration: duration)
            return ["success": true]

        case "device.io.swipe":
            let x1 = (params["x1"] as? NSNumber)?.doubleValue ?? 0
            let y1 = (params["y1"] as? NSNumber)?.doubleValue ?? 0
            let x2 = (params["x2"] as? NSNumber)?.doubleValue ?? 0
            let y2 = (params["y2"] as? NSNumber)?.doubleValue ?? 0
            let duration = max(0.02, min(10.0, (params["duration"] as? NSNumber)?.doubleValue ?? 0.15))
            try DisbotRunnerBridge.swipe(x1: x1, y1: y1, x2: x2, y2: y2, duration: duration)
            return ["success": true]

        case "device.io.button":
            let button = (params["button"] as? String) ?? "home"
            try DisbotRunnerBridge.pressButton(button)
            return ["success": true]

        case "device.io.text":
            let text = (params["text"] as? String) ?? ""
            try DisbotRunnerBridge.inputText(text)
            return ["success": true]

        case "device.io.keys":
            let keys = (params["keys"] as? [[String: Any]]) ?? []
            try DisbotRunnerBridge.inputKeys(keys)
            return ["success": true]

        case "device.clipboard.get":
            let text = DisbotRunnerBridge.clipboardGet()
            return ["text": text]

        case "device.clipboard.set":
            let text = (params["text"] as? String) ?? ""
            DisbotRunnerBridge.clipboardSet(text)
            return ["success": true]

        case "device.apps.list":
            let apps = DisbotRunnerBridge.listInstalledApps()
            return ["apps": apps]

        case "device.apps.foreground":
            let fields = params["fields"] as? [String]
            return DisbotRunnerBridge.foregroundApp(fields: fields)

        case "device.apps.launch":
            guard let bundleId = params["bundleId"] as? String, !bundleId.isEmpty else {
                throw NSError(domain: "DisbotRunner", code: 1, userInfo: [NSLocalizedDescriptionKey: "Missing bundleId"])
            }
            DisbotRunnerBridge.launchApp(bundleId: bundleId)
            return ["success": true]

        case "device.apps.terminate":
            guard let bundleId = params["bundleId"] as? String, !bundleId.isEmpty else {
                throw NSError(domain: "DisbotRunner", code: 1, userInfo: [NSLocalizedDescriptionKey: "Missing bundleId"])
            }
            DisbotRunnerBridge.terminateApp(bundleId: bundleId)
            return ["success": true]

        case "device.url":
            guard let urlStr = params["url"] as? String, let url = URL(string: urlStr) else {
                throw NSError(domain: "DisbotRunner", code: 1, userInfo: [NSLocalizedDescriptionKey: "Invalid url"])
            }
            try DisbotRunnerBridge.openURL(url)
            return ["success": true]

        default:
            throw NSError(domain: "DisbotRunner", code: -32601, userInfo: [NSLocalizedDescriptionKey: "Method not found: \(method)"])
        }
    }
}

// MARK: - XCTest & Private Runtime Bridge (Zero ObjC Bridging Headers Needed)

private enum DisbotRunnerBridge {
    private static let clipboardLock = NSLock()
    private static var lastKnownBundleId: String = "com.apple.springboard"

    private static func onMain<T>(_ work: () throws -> T) rethrows -> T {
        if Thread.isMainThread {
            return try work()
        }
        return try DispatchQueue.main.sync(execute: work)
    }

    // MARK: - Device Info

    static func deviceInfo() -> [String: Any] {
        onMain {
            let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
            let sbSize = springboard.frame.size
            let bounds = UIScreen.main.bounds.size
            let size = (sbSize.width > 100 && sbSize.height > 100) ? sbSize : bounds
            let scale = Double(UIScreen.main.scale)
            return [
                "screenSize": [
                    "width": Double(Int(size.width)),
                    "height": Double(Int(size.height)),
                ],
                "scale": scale,
            ]
        }
    }

    // MARK: - Fast Hardware JPEG Capture (testmanagerd single-pass)

    static func captureFastJPEG(quality: Double, scalePercent: Int) -> Data? {
        // Fast path: direct hardware JPEG via XCTRunnerDaemonSession._XCT_requestScreenshot:withReply:
        if let hwJpeg = requestHardwareJPEG(quality: quality, timeout: 2.0), !hwJpeg.isEmpty {
            if scalePercent >= 100 {
                return hwJpeg
            }
            if let img = UIImage(data: hwJpeg), let scaled = rescaleJPEG(img, scalePercent: scalePercent, quality: quality) {
                return scaled
            }
            return hwJpeg
        }

        // Fallback: XCUIScreen.main.screenshot()
        return onMain {
            let img = uprightImage(XCUIScreen.main.screenshot().image)
            if scalePercent < 100, let scaled = rescaleJPEG(img, scalePercent: scalePercent, quality: quality) {
                return scaled
            }
            return img.jpegData(compressionQuality: quality)
        }
    }

    static func screenshot(format: String, quality: Int) throws -> [String: Any] {
        let clampedQ = Double(max(5, min(100, quality))) / 100.0
        if format == "jpg" || format == "jpeg" {
            if let jpeg = captureFastJPEG(quality: clampedQ, scalePercent: 100) {
                return [
                    "format": format,
                    "data": "data:image/\(format);base64,\(jpeg.base64EncodedString())",
                ]
            }
        }

        let data: Data? = onMain {
            let shot = XCUIScreen.main.screenshot()
            let upright = uprightImage(shot.image)
            if format == "png" {
                return upright.pngData() ?? shot.pngRepresentation
            }
            return upright.jpegData(compressionQuality: clampedQ)
        }

        guard let encoded = data else {
            throw NSError(domain: "DisbotRunner", code: 2, userInfo: [NSLocalizedDescriptionKey: "Failed to capture screenshot"])
        }
        return [
            "format": format,
            "data": "data:image/\(format);base64,\(encoded.base64EncodedString())",
        ]
    }

    private static func requestHardwareJPEG(quality: Double, timeout: TimeInterval) -> Data? {
        guard let proxy = daemonProxy(),
              let encodingCls = NSClassFromString("XCTImageEncoding"),
              let requestCls = NSClassFromString("XCTScreenshotRequest") else {
            return nil
        }

        let allocSel = NSSelectorFromString("alloc")
        let encodingInitSel = NSSelectorFromString("initWithUniformTypeIdentifier:compressionQuality:")
        let requestInitSel = NSSelectorFromString("initWithScreenID:rect:encoding:")
        let requestShotSel = NSSelectorFromString("_XCT_requestScreenshot:withReply:")

        guard encodingCls.instancesRespond(to: encodingInitSel),
              requestCls.instancesRespond(to: requestInitSel),
              proxy.responds(to: requestShotSel) else {
            return nil
        }

        let displayID: Int64 = onMain {
            let mainScreen = XCUIScreen.main
            let dispSel = NSSelectorFromString("displayID")
            if mainScreen.responds(to: dispSel) {
                let imp = mainScreen.method(for: dispSel)
                typealias DispFn = @convention(c) (AnyObject, Selector) -> Int64
                return unsafeBitCast(imp, to: DispFn.self)(mainScreen, dispSel)
            }
            return 0
        }

        typealias AllocFn = @convention(c) (AnyClass, Selector) -> Unmanaged<AnyObject>
        let allocEncodingImp = encodingCls.method(for: allocSel)
        let rawEncoding = unsafeBitCast(allocEncodingImp, to: AllocFn.self)(encodingCls, allocSel)

        typealias EncodingInitFn = @convention(c) (UnsafeMutableRawPointer, Selector, NSString, Double) -> Unmanaged<NSObject>?
        guard let encInitImp = class_getMethodImplementation(encodingCls, encodingInitSel),
              let encodingObj = unsafeBitCast(encInitImp, to: EncodingInitFn.self)(
                rawEncoding.toOpaque(),
                encodingInitSel,
                UTType.jpeg.identifier as NSString,
                quality
              )?.takeRetainedValue() else {
            return nil
        }

        let allocReqImp = requestCls.method(for: allocSel)
        let rawReq = unsafeBitCast(allocReqImp, to: AllocFn.self)(requestCls, allocSel)

        typealias ReqInitFn = @convention(c) (UnsafeMutableRawPointer, Selector, Int64, CGRect, NSObject) -> Unmanaged<NSObject>?
        guard let reqInitImp = class_getMethodImplementation(requestCls, requestInitSel),
              let requestObj = unsafeBitCast(reqInitImp, to: ReqInitFn.self)(
                rawReq.toOpaque(),
                requestInitSel,
                displayID,
                CGRect.null,
                encodingObj
              )?.takeRetainedValue() else {
            return nil
        }

        let sem = DispatchSemaphore(value: 0)
        var capturedData: Data?

        typealias RequestShotFn = @convention(c) (NSObject, Selector, NSObject, @escaping @convention(block) (NSObject?, NSError?) -> Void) -> Void
        let shotImp = proxy.method(for: requestShotSel)
        let shotFn = unsafeBitCast(shotImp, to: RequestShotFn.self)

        shotFn(proxy, requestShotSel, requestObj) { imageObj, _ in
            if let imageObj, imageObj.responds(to: NSSelectorFromString("data")) {
                capturedData = imageObj.value(forKey: "data") as? Data
            }
            sem.signal()
        }

        if sem.wait(timeout: .now() + timeout) != .success {
            return nil
        }
        return capturedData
    }

    private static func uprightImage(_ image: UIImage) -> UIImage {
        guard image.imageOrientation != .up else { return image }
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = image.scale
        fmt.opaque = true
        return UIGraphicsImageRenderer(size: image.size, format: fmt).image { _ in
            image.draw(in: CGRect(origin: .zero, size: image.size))
        }
    }

    private static func rescaleJPEG(_ image: UIImage, scalePercent: Int, quality: Double) -> Data? {
        let factor = CGFloat(scalePercent) / 100.0
        let targetSize = CGSize(
            width: max(64, floor(image.size.width * image.scale * factor)),
            height: max(64, floor(image.size.height * image.scale * factor))
        )
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1.0
        fmt.opaque = true
        let resized = UIGraphicsImageRenderer(size: targetSize, format: fmt).image { _ in
            image.draw(in: CGRect(origin: .zero, size: targetSize))
        }
        return resized.jpegData(compressionQuality: quality)
    }

    // MARK: - Foreground App & Installed Apps

    static func foregroundApp(fields: [String]?) -> [String: Any] {
        onMain {
            let wantsName = fields?.contains("name") ?? true
            let activeInfos = activeApplicationsInfo()

            // Identify foreground app (or empty if screen is asleep / lock screen)
            var matchedBundle = ""
            var matchedPid = 0
            var matchedName = ""

            for info in activeInfos {
                let bid = (info["bundleId"] as? String) ?? ""
                let pid = (info["pid"] as? NSNumber)?.intValue ?? 0
                if !bid.isEmpty {
                    let app = XCUIApplication(bundleIdentifier: bid)
                    if activeInfos.count == 1 || app.state == .runningForeground {
                        matchedBundle = bid
                        matchedPid = pid
                        if wantsName {
                            matchedName = (info["name"] as? String) ?? app.label
                        }
                        break
                    }
                }
            }

            if !matchedBundle.isEmpty {
                lastKnownBundleId = matchedBundle
            }

            var out: [String: Any] = [
                "bundleId": matchedBundle,
                "pid": matchedPid,
            ]
            if wantsName {
                out["name"] = matchedName
            }
            return out
        }
    }

    static func listInstalledApps() -> [[String: Any]] {
        onMain {
            var rows: [[String: Any]] = []
            if let wsClass = NSClassFromString("LSApplicationWorkspace") as? NSObject.Type {
                let defaultSel = NSSelectorFromString("defaultWorkspace")
                if wsClass.responds(to: defaultSel),
                   let ws = wsClass.perform(defaultSel)?.takeUnretainedValue() as? NSObject {
                    let allSel = NSSelectorFromString("allInstalledApplications")
                    if ws.responds(to: allSel),
                       let apps = ws.perform(allSel)?.takeUnretainedValue() as? [NSObject] {
                        for appProxy in apps {
                            let bid = (appProxy.value(forKey: "applicationIdentifier") as? String)
                                ?? (appProxy.value(forKey: "bundleIdentifier") as? String)
                                ?? ""
                            guard !bid.isEmpty else { continue }
                            let name = (appProxy.value(forKey: "localizedName") as? String) ?? bid
                            let appType = (appProxy.value(forKey: "applicationType") as? String) ?? ""
                            let isSystem = appType.lowercased() == "system"
                            rows.append([
                                "bundleId": bid,
                                "name": name,
                                "system": isSystem,
                            ])
                        }
                    }
                }
            }

            if rows.isEmpty {
                for info in activeApplicationsInfo() {
                    if let bid = info["bundleId"] as? String, !bid.isEmpty {
                        rows.append([
                            "bundleId": bid,
                            "name": (info["name"] as? String) ?? bid,
                            "system": bid.hasPrefix("com.apple."),
                        ])
                    }
                }
            }
            return rows
        }
    }

    static func launchApp(bundleId: String) {
        onMain {
            XCUIApplication(bundleIdentifier: bundleId).activate()
            lastKnownBundleId = bundleId
        }
    }

    static func terminateApp(bundleId: String) {
        onMain {
            XCUIApplication(bundleIdentifier: bundleId).terminate()
        }
    }

    private static func activeApplicationsInfo() -> [[String: Any]] {
        guard let axClientCls = NSClassFromString("XCAXClient_iOS") as? NSObject.Type else {
            return []
        }
        let sharedSel = NSSelectorFromString("sharedClient")
        guard axClientCls.responds(to: sharedSel),
              let client = axClientCls.perform(sharedSel)?.takeUnretainedValue() as? NSObject else {
            return []
        }
        let activeSel = NSSelectorFromString("activeApplications")
        guard client.responds(to: activeSel),
              let rawApps = client.perform(activeSel)?.takeUnretainedValue() as? [NSObject] else {
            return []
        }

        let appFromElemSel = NSSelectorFromString("applicationFromAccessibilityElement:")
        var results: [[String: Any]] = []
        for elem in rawApps {
            var pid: Int = 0
            if elem.responds(to: NSSelectorFromString("processIdentifier")) {
                pid = (elem.value(forKey: "processIdentifier") as? NSNumber)?.intValue ?? 0
            }
            var bundleId = ""
            if client.responds(to: appFromElemSel),
               let appObj = client.perform(appFromElemSel, with: elem)?.takeUnretainedValue() as? NSObject {
                bundleId = (appObj.value(forKey: "bundleID") as? String) ?? ""
            }
            if bundleId.isEmpty, pid > 0 {
                let procSel = NSSelectorFromString("bundleIdentifierForProcessIdentifier:")
                if client.responds(to: procSel) {
                    let imp = client.method(for: procSel)
                    typealias BundleFn = @convention(c) (NSObject, Selector, Int32) -> NSString?
                    bundleId = (unsafeBitCast(imp, to: BundleFn.self)(client, procSel, Int32(pid)) as String?) ?? ""
                }
            }
            if !bundleId.isEmpty || pid > 0 {
                results.append([
                    "bundleId": bundleId,
                    "pid": pid,
                ])
            }
        }
        return results
    }

    // MARK: - UI Hierarchy Dump (device.dump.ui)

    static func dumpUI() -> [String: Any] {
        onMain {
            let bounds = UIScreen.main.bounds
            let sw = max(1.0, bounds.width)
            let sh = max(1.0, bounds.height)

            let fg = foregroundApp(fields: ["bundleId"])
            let targetBundle = (fg["bundleId"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? lastKnownBundleId
            let app = XCUIApplication(bundleIdentifier: targetBundle)
            let rootSnap = (try? app.snapshot()) ?? (try? XCUIApplication(bundleIdentifier: "com.apple.springboard").snapshot())

            var flatElements: [[String: Any]] = []
            var axTree: [String: Any] = [:]

            if let root = rootSnap {
                axTree = serializeSnapshotNode(root, depth: 0, maxDepth: 14, sw: sw, sh: sh, flat: &flatElements)
            }

            return [
                "axElement": axTree,
                "depth": 14,
                "screenWidth": Int(sw),
                "screenHeight": Int(sh),
                "elements": flatElements,
            ]
        }
    }

    private static func serializeSnapshotNode(
        _ node: XCUIElementSnapshot,
        depth: Int,
        maxDepth: Int,
        sw: CGFloat,
        sh: CGFloat,
        flat: inout [[String: Any]]
    ) -> [String: Any] {
        let frame = node.frame
        let label = node.label.trimmingCharacters(in: .whitespacesAndNewlines)
        let title = node.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let valStr = (node.value as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let ident = node.identifier.trimmingCharacters(in: .whitespacesAndNewlines)
        let typeName = elementTypeName(node.elementType)

        let interesting = !label.isEmpty || !title.isEmpty || !valStr.isEmpty || [
            XCUIElement.ElementType.button, .textField, .secureTextField, .searchField, .switch, .textView, .cell,
        ].contains(node.elementType)

        if interesting && flat.count < 240 && frame.width > 1 && frame.height > 1 &&
            frame.maxX > 0 && frame.maxY > 0 && frame.minX < sw && frame.minY < sh {
            let cx = max(0, min(1, frame.midX / sw))
            let cy = max(0, min(1, frame.midY / sh))
            var row: [String: Any] = [
                "type": typeName,
                "depth": depth,
                "enabled": node.isEnabled,
                "selected": node.isSelected,
                "nx": Double((cx * 10000).rounded() / 10000),
                "ny": Double((cy * 10000).rounded() / 10000),
                "rect": [
                    "x": Int(frame.origin.x),
                    "y": Int(frame.origin.y),
                    "w": Int(frame.size.width),
                    "h": Int(frame.size.height),
                ],
            ]
            if !label.isEmpty { row["label"] = String(label.prefix(160)) }
            if !title.isEmpty && title != label { row["title"] = String(title.prefix(160)) }
            if !valStr.isEmpty { row["value"] = String(valStr.prefix(160)) }
            if !ident.isEmpty { row["identifier"] = String(ident.prefix(80)) }
            flat.append(row)
        }

        var childrenOut: [[String: Any]] = []
        if depth < maxDepth {
            for child in node.children {
                childrenOut.append(serializeSnapshotNode(child, depth: depth + 1, maxDepth: maxDepth, sw: sw, sh: sh, flat: &flat))
            }
        }

        var dict: [String: Any] = [
            "elementType": node.elementType.rawValue,
            "type": typeName,
            "label": label,
            "title": title,
            "identifier": ident,
            "enabled": node.isEnabled,
            "selected": node.isSelected,
            "frame": [
                "X": frame.origin.x,
                "Y": frame.origin.y,
                "Width": frame.size.width,
                "Height": frame.size.height,
            ],
        ]
        if !valStr.isEmpty { dict["value"] = valStr }
        if !childrenOut.isEmpty { dict["children"] = childrenOut }
        return dict
    }

    private static func elementTypeName(_ t: XCUIElement.ElementType) -> String {
        switch t {
        case .button: return "Button"
        case .staticText: return "StaticText"
        case .textField: return "TextField"
        case .secureTextField: return "SecureTextField"
        case .searchField: return "SearchField"
        case .textView: return "TextView"
        case .cell: return "Cell"
        case .switch: return "Switch"
        case .image: return "Image"
        case .icon: return "Icon"
        case .link: return "Link"
        case .navigationBar: return "NavigationBar"
        case .tabBar: return "TabBar"
        case .alert: return "Alert"
        case .sheet: return "Sheet"
        case .slider: return "Slider"
        case .key: return "Key"
        default: return "Other"
        }
    }

    // MARK: - Synthesized Touch, Swipe & Text (Fast Zero-Quiescence Private Path + Fallback)

    static func tap(x: Double, y: Double) throws {
        let pt = CGPoint(x: x, y: y)
        if synthesizeTouch(at: pt, holdDuration: 0.05) {
            return
        }
        onMain {
            let sb = XCUIApplication(bundleIdentifier: "com.apple.springboard")
            let size = maxScreenSize(springboard: sb)
            let nx = max(0, min(1, x / size.width))
            let ny = max(0, min(1, y / size.height))
            sb.coordinate(withNormalizedOffset: CGVector(dx: nx, dy: ny)).tap()
        }
    }

    static func longPress(x: Double, y: Double, duration: Double) throws {
        let pt = CGPoint(x: x, y: y)
        if synthesizeTouch(at: pt, holdDuration: duration) {
            return
        }
        onMain {
            let sb = XCUIApplication(bundleIdentifier: "com.apple.springboard")
            let size = maxScreenSize(springboard: sb)
            let nx = max(0, min(1, x / size.width))
            let ny = max(0, min(1, y / size.height))
            sb.coordinate(withNormalizedOffset: CGVector(dx: nx, dy: ny)).press(forDuration: duration)
        }
    }

    static func swipe(x1: Double, y1: Double, x2: Double, y2: Double, duration: Double) throws {
        let start = CGPoint(x: x1, y: y1)
        let end = CGPoint(x: x2, y: y2)
        if synthesizeSwipe(from: start, to: end, duration: duration) {
            return
        }
        onMain {
            let sb = XCUIApplication(bundleIdentifier: "com.apple.springboard")
            let size = maxScreenSize(springboard: sb)
            let c1 = sb.coordinate(withNormalizedOffset: CGVector(dx: max(0, min(1, x1 / size.width)), dy: max(0, min(1, y1 / size.height))))
            let c2 = sb.coordinate(withNormalizedOffset: CGVector(dx: max(0, min(1, x2 / size.width)), dy: max(0, min(1, y2 / size.height))))
            c1.press(forDuration: 0.04, thenDragTo: c2)
        }
    }

    static func pressButton(_ name: String) throws {
        onMain {
            switch name.lowercased() {
            case "home":
                XCUIDevice.shared.press(.home)
                lastKnownBundleId = "com.apple.springboard"
            case "lock":
                let lockSel = NSSelectorFromString("pressLockButton")
                if XCUIDevice.shared.responds(to: lockSel) {
                    _ = XCUIDevice.shared.perform(lockSel)
                }
            case "volumeup", "volume_up":
                #if !targetEnvironment(simulator)
                XCUIDevice.shared.press(.volumeUp)
                #endif
            case "volumedown", "volume_down":
                #if !targetEnvironment(simulator)
                XCUIDevice.shared.press(.volumeDown)
                #endif
            default:
                XCUIDevice.shared.press(.home)
            }
        }
    }

    static func inputText(_ text: String) throws {
        guard !text.isEmpty else { return }
        if synthesizeTextInput(text, typingSpeed: 30) {
            return
        }
        onMain {
            let fg = foregroundApp(fields: ["bundleId"])
            let bid = (fg["bundleId"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? lastKnownBundleId
            XCUIApplication(bundleIdentifier: bid).typeText(text)
        }
    }

    static func inputKeys(_ keyEntries: [[String: Any]]) throws {
        guard !keyEntries.isEmpty else { return }
        onMain {
            let fg = foregroundApp(fields: ["bundleId"])
            let bid = (fg["bundleId"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? lastKnownBundleId
            let app = XCUIApplication(bundleIdentifier: bid)

            for entry in keyEntries {
                let rawKey = (entry["key"] as? String ?? "").lowercased()
                let rawMods = (entry["modifiers"] as? [String] ?? []).map { $0.lowercased() }

                var flags: XCUIElement.KeyModifierFlags = []
                for mod in rawMods {
                    switch mod {
                    case "command", "cmd": flags.insert(.command)
                    case "control", "ctrl": flags.insert(.control)
                    case "option", "alt": flags.insert(.option)
                    case "shift": flags.insert(.shift)
                    case "fn", "function": flags.insert(.function)
                    default: break
                    }
                }

                if rawKey == "clear" && flags.isEmpty {
                    app.typeKey("a", modifierFlags: .command)
                    app.typeText(XCUIKeyboardKey.delete.rawValue)
                    continue
                }

                let resolvedKey = resolveKeyboardKey(rawKey)
                if flags.isEmpty, let directText = directTextControlChar(rawKey) {
                    if !synthesizeTextInput(directText, typingSpeed: 30) {
                        app.typeText(directText)
                    }
                } else {
                    app.typeKey(resolvedKey, modifierFlags: flags)
                }
            }
        }
    }

    // MARK: - Clipboard (with Runner Foreground Round-Trip)

    static func clipboardGet() -> String {
        clipboardLock.lock()
        defer { clipboardLock.unlock() }
        return onMain {
            let prevBundle = (foregroundApp(fields: ["bundleId"])["bundleId"] as? String) ?? ""
            let selfBundle = Bundle.main.bundleIdentifier ?? ""
            var switched = false
            if !selfBundle.isEmpty && prevBundle != selfBundle {
                XCUIApplication(bundleIdentifier: selfBundle).activate()
                usleep(160_000)
                switched = true
            }
            let text = UIPasteboard.general.string ?? ""
            if switched && !prevBundle.isEmpty && prevBundle != selfBundle {
                XCUIApplication(bundleIdentifier: prevBundle).activate()
            }
            return text
        }
    }

    static func clipboardSet(_ text: String) {
        clipboardLock.lock()
        defer { clipboardLock.unlock() }
        onMain {
            let prevBundle = (foregroundApp(fields: ["bundleId"])["bundleId"] as? String) ?? ""
            let selfBundle = Bundle.main.bundleIdentifier ?? ""
            var switched = false
            if !selfBundle.isEmpty && prevBundle != selfBundle {
                XCUIApplication(bundleIdentifier: selfBundle).activate()
                usleep(160_000)
                switched = true
            }
            UIPasteboard.general.string = text
            if switched && !prevBundle.isEmpty && prevBundle != selfBundle {
                XCUIApplication(bundleIdentifier: prevBundle).activate()
            }
        }
    }

    static func openURL(_ url: URL) throws {
        guard let sessionCls = NSClassFromString("XCTRunnerDaemonSession") as? NSObject.Type else {
            throw NSError(domain: "DisbotRunner", code: 3, userInfo: [NSLocalizedDescriptionKey: "XCTRunnerDaemonSession unavailable"])
        }
        let sharedSel = NSSelectorFromString("sharedSession")
        let openSel = NSSelectorFromString("openDefaultApplicationForURL:completion:")
        guard sessionCls.responds(to: sharedSel),
              let session = sessionCls.perform(sharedSel)?.takeUnretainedValue() as? NSObject,
              session.responds(to: openSel) else {
            throw NSError(domain: "DisbotRunner", code: 3, userInfo: [NSLocalizedDescriptionKey: "openDefaultApplicationForURL unavailable"])
        }

        let sem = DispatchSemaphore(value: 0)
        var outErr: Error?
        let imp = session.method(for: openSel)
        typealias OpenFn = @convention(c) (NSObject, Selector, NSURL, @escaping @convention(block) (Bool, NSError?) -> Void) -> Void
        unsafeBitCast(imp, to: OpenFn.self)(session, openSel, url as NSURL) { ok, err in
            if let err {
                outErr = err
            } else if !ok {
                outErr = NSError(domain: "DisbotRunner", code: 4, userInfo: [NSLocalizedDescriptionKey: "Failed to open URL"])
            }
            sem.signal()
        }
        _ = sem.wait(timeout: .now() + 8.0)
        if let outErr { throw outErr }
    }

    // MARK: - Private EventRecord / PointerEventPath Synthesis

    private static func daemonProxy() -> NSObject? {
        guard let sessionCls = NSClassFromString("XCTRunnerDaemonSession") as? NSObject.Type else {
            return nil
        }
        let sharedSel = NSSelectorFromString("sharedSession")
        guard sessionCls.responds(to: sharedSel),
              let session = sessionCls.perform(sharedSel)?.takeUnretainedValue() as? NSObject else {
            return nil
        }
        let proxySel = NSSelectorFromString("daemonProxy")
        guard session.responds(to: proxySel) else { return nil }
        return session.perform(proxySel)?.takeUnretainedValue() as? NSObject
    }

    private static func makeEventRecord() -> NSObject? {
        guard let recordCls = NSClassFromString("XCSynthesizedEventRecord") else { return nil }
        let allocSel = NSSelectorFromString("alloc")
        let initSel = NSSelectorFromString("initWithName:interfaceOrientation:")
        guard recordCls.instancesRespond(to: initSel) else { return nil }

        typealias AllocFn = @convention(c) (AnyClass, Selector) -> Unmanaged<AnyObject>
        let rawAlloc = unsafeBitCast(recordCls.method(for: allocSel), to: AllocFn.self)(recordCls, allocSel)

        typealias InitFn = @convention(c) (UnsafeMutableRawPointer, Selector, NSString, Int) -> Unmanaged<NSObject>?
        guard let initImp = class_getMethodImplementation(recordCls, initSel) else { return nil }
        return unsafeBitCast(initImp, to: InitFn.self)(
            rawAlloc.toOpaque(),
            initSel,
            "Disbot Touch Action" as NSString,
            UIInterfaceOrientation.portrait.rawValue
        )?.takeRetainedValue()
    }

    private static func addPointerPath(_ path: NSObject, to record: NSObject) -> Bool {
        let addSel = NSSelectorFromString("addPointerEventPath:")
        guard record.responds(to: addSel) else { return false }
        let imp = record.method(for: addSel)
        typealias AddFn = @convention(c) (NSObject, Selector, NSObject) -> Void
        unsafeBitCast(imp, to: AddFn.self)(record, addSel, path)
        return true
    }

    private static func synthesizeRecord(_ record: NSObject, timeout: TimeInterval = 12.0) -> Bool {
        guard let proxy = daemonProxy() else { return false }
        let synthSel = NSSelectorFromString("_XCT_synthesizeEvent:completion:")
        guard proxy.responds(to: synthSel) else { return false }

        let sem = DispatchSemaphore(value: 0)
        var succeeded = false
        let imp = proxy.method(for: synthSel)
        typealias SynthFn = @convention(c) (NSObject, Selector, NSObject, @escaping @convention(block) (NSError?) -> Void) -> Void
        unsafeBitCast(imp, to: SynthFn.self)(proxy, synthSel, record) { err in
            succeeded = (err == nil)
            sem.signal()
        }
        return sem.wait(timeout: .now() + timeout) == .success && succeeded
    }

    private static func synthesizeTouch(at point: CGPoint, holdDuration: TimeInterval) -> Bool {
        guard let pathCls = NSClassFromString("XCPointerEventPath"),
              let record = makeEventRecord() else {
            return false
        }
        let allocSel = NSSelectorFromString("alloc")
        let initSel = NSSelectorFromString("initForTouchAtPoint:offset:")
        let liftSel = NSSelectorFromString("liftUpAtOffset:")
        guard pathCls.instancesRespond(to: initSel), pathCls.instancesRespond(to: liftSel) else {
            return false
        }

        typealias AllocFn = @convention(c) (AnyClass, Selector) -> Unmanaged<AnyObject>
        let rawAlloc = unsafeBitCast(pathCls.method(for: allocSel), to: AllocFn.self)(pathCls, allocSel)

        typealias InitFn = @convention(c) (UnsafeMutableRawPointer, Selector, CGPoint, TimeInterval) -> Unmanaged<NSObject>?
        guard let initImp = class_getMethodImplementation(pathCls, initSel),
              let path = unsafeBitCast(initImp, to: InitFn.self)(rawAlloc.toOpaque(), initSel, point, 0.0)?.takeRetainedValue() else {
            return false
        }

        let liftImp = path.method(for: liftSel)
        typealias LiftFn = @convention(c) (NSObject, Selector, TimeInterval) -> Void
        unsafeBitCast(liftImp, to: LiftFn.self)(path, liftSel, max(0.02, holdDuration))

        guard addPointerPath(path, to: record) else { return false }
        return synthesizeRecord(record, timeout: max(5.0, holdDuration + 4.0))
    }

    private static func synthesizeSwipe(from start: CGPoint, to end: CGPoint, duration: TimeInterval) -> Bool {
        guard let pathCls = NSClassFromString("XCPointerEventPath"),
              let record = makeEventRecord() else {
            return false
        }
        let allocSel = NSSelectorFromString("alloc")
        let initSel = NSSelectorFromString("initForTouchAtPoint:offset:")
        let moveSel = NSSelectorFromString("moveToPoint:atOffset:")
        let liftSel = NSSelectorFromString("liftUpAtOffset:")
        guard pathCls.instancesRespond(to: initSel),
              pathCls.instancesRespond(to: moveSel),
              pathCls.instancesRespond(to: liftSel) else {
            return false
        }

        typealias AllocFn = @convention(c) (AnyClass, Selector) -> Unmanaged<AnyObject>
        let rawAlloc = unsafeBitCast(pathCls.method(for: allocSel), to: AllocFn.self)(pathCls, allocSel)

        typealias InitFn = @convention(c) (UnsafeMutableRawPointer, Selector, CGPoint, TimeInterval) -> Unmanaged<NSObject>?
        guard let initImp = class_getMethodImplementation(pathCls, initSel),
              let path = unsafeBitCast(initImp, to: InitFn.self)(rawAlloc.toOpaque(), initSel, start, 0.0)?.takeRetainedValue() else {
            return false
        }

        let moveImp = path.method(for: moveSel)
        typealias MoveFn = @convention(c) (NSObject, Selector, CGPoint, TimeInterval) -> Void
        let moveFn = unsafeBitCast(moveImp, to: MoveFn.self)

        let steps = max(4, min(60, Int((duration * 60.0).rounded())))
        for step in 1...steps {
            let t = Double(step) / Double(steps)
            let px = start.x + (end.x - start.x) * t
            let py = start.y + (end.y - start.y) * t
            moveFn(path, moveSel, CGPoint(x: px, y: py), duration * t)
        }

        let liftImp = path.method(for: liftSel)
        typealias LiftFn = @convention(c) (NSObject, Selector, TimeInterval) -> Void
        unsafeBitCast(liftImp, to: LiftFn.self)(path, liftSel, duration + 0.02)

        guard addPointerPath(path, to: record) else { return false }
        return synthesizeRecord(record, timeout: max(5.0, duration + 4.0))
    }

    private static func synthesizeTextInput(_ text: String, typingSpeed: UInt64) -> Bool {
        guard let pathCls = NSClassFromString("XCPointerEventPath"),
              let record = makeEventRecord() else {
            return false
        }
        let allocSel = NSSelectorFromString("alloc")
        let initSel = NSSelectorFromString("initForTextInput")
        let typeSel = NSSelectorFromString("typeText:atOffset:typingSpeed:shouldRedact:")
        guard pathCls.instancesRespond(to: initSel), pathCls.instancesRespond(to: typeSel) else {
            return false
        }

        typealias AllocFn = @convention(c) (AnyClass, Selector) -> Unmanaged<AnyObject>
        let rawAlloc = unsafeBitCast(pathCls.method(for: allocSel), to: AllocFn.self)(pathCls, allocSel)

        typealias InitFn = @convention(c) (UnsafeMutableRawPointer, Selector) -> Unmanaged<NSObject>?
        guard let initImp = class_getMethodImplementation(pathCls, initSel),
              let path = unsafeBitCast(initImp, to: InitFn.self)(rawAlloc.toOpaque(), initSel)?.takeRetainedValue() else {
            return false
        }

        let typeImp = path.method(for: typeSel)
        typealias TypeFn = @convention(c) (NSObject, Selector, NSString, TimeInterval, UInt64, Bool) -> Void
        unsafeBitCast(typeImp, to: TypeFn.self)(path, typeSel, text as NSString, 0.0, typingSpeed, false)

        guard addPointerPath(path, to: record) else { return false }
        return synthesizeRecord(record, timeout: 10.0)
    }

    private static func maxScreenSize(springboard: XCUIApplication) -> CGSize {
        let s = springboard.frame.size
        if s.width > 100 && s.height > 100 { return s }
        let b = UIScreen.main.bounds.size
        return CGSize(width: max(1, b.width), height: max(1, b.height))
    }

    private static func directTextControlChar(_ key: String) -> String? {
        switch key {
        case "return", "enter": return "\n"
        case "backspace", "delete": return "\u{0008}"
        case "tab": return "\t"
        case "space": return " "
        default: return nil
        }
    }

    private static func resolveKeyboardKey(_ key: String) -> String {
        switch key {
        case "return": return XCUIKeyboardKey.return.rawValue
        case "enter": return XCUIKeyboardKey.enter.rawValue
        case "backspace", "delete": return XCUIKeyboardKey.delete.rawValue
        case "forwarddelete": return XCUIKeyboardKey.forwardDelete.rawValue
        case "tab": return XCUIKeyboardKey.tab.rawValue
        case "space": return XCUIKeyboardKey.space.rawValue
        case "escape", "esc": return XCUIKeyboardKey.escape.rawValue
        case "up": return XCUIKeyboardKey.upArrow.rawValue
        case "down": return XCUIKeyboardKey.downArrow.rawValue
        case "left": return XCUIKeyboardKey.leftArrow.rawValue
        case "right": return XCUIKeyboardKey.rightArrow.rawValue
        case "home": return XCUIKeyboardKey.home.rawValue
        case "end": return XCUIKeyboardKey.end.rawValue
        case "pageup": return XCUIKeyboardKey.pageUp.rawValue
        case "pagedown": return XCUIKeyboardKey.pageDown.rawValue
        case "f1": return XCUIKeyboardKey.F1.rawValue
        case "f2": return XCUIKeyboardKey.F2.rawValue
        case "f3": return XCUIKeyboardKey.F3.rawValue
        case "f4": return XCUIKeyboardKey.F4.rawValue
        case "f5": return XCUIKeyboardKey.F5.rawValue
        case "f6": return XCUIKeyboardKey.F6.rawValue
        case "f7": return XCUIKeyboardKey.F7.rawValue
        case "f8": return XCUIKeyboardKey.F8.rawValue
        case "f9": return XCUIKeyboardKey.F9.rawValue
        case "f10": return XCUIKeyboardKey.F10.rawValue
        case "f11": return XCUIKeyboardKey.F11.rawValue
        case "f12": return XCUIKeyboardKey.F12.rawValue
        default: return key
        }
    }
}
