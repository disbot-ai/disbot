import Darwin
import Foundation
import Network
import UIKit
import XCTest

private func getDeviceWifiLanIp() -> String? {
  var ifaddr: UnsafeMutablePointer<ifaddrs>?
  guard getifaddrs(&ifaddr) == 0, let first = ifaddr else { return nil }
  defer { freeifaddrs(ifaddr) }
  var fallback: String?
  var cur: UnsafeMutablePointer<ifaddrs>? = first
  while let p = cur {
    let iface = p.pointee
    if let addr = iface.ifa_addr, addr.pointee.sa_family == UInt8(AF_INET) {
      let name = String(cString: iface.ifa_name)
      var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
      if getnameinfo(addr, socklen_t(addr.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 {
        let ip = String(cString: host)
        if !ip.hasPrefix("127.") && !ip.hasPrefix("169.254.") {
          if name == "en0" { return ip }
          if fallback == nil { fallback = ip }
        }
      }
    }
    cur = iface.ifa_next
  }
  return fallback
}

private final class RunnerState {
  let lock = NSLock()
  var holdUntil: Date = .distantPast
  var activeBundleId: String = "com.apple.springboard"
  var activeStreamCount: Int = 0
}

private let gState = RunnerState()

private func jsonResponse(status: Int, statusText: String = "OK", body: [String: Any]) -> Data {
  let payload = (try? JSONSerialization.data(withJSONObject: body, options: [])) ?? Data("{}".utf8)
  let header =
    "HTTP/1.1 \(status) \(statusText)\r\n" +
    "Content-Type: application/json; charset=utf-8\r\n" +
    "Content-Length: \(payload.count)\r\n" +
    "Cache-Control: no-store\r\n" +
    "Connection: close\r\n\r\n"
  var out = Data(header.utf8)
  out.append(payload)
  return out
}

private func binaryResponse(status: Int, mime: String, data: Data, extraHeaders: String = "") -> Data {
  let header =
    "HTTP/1.1 \(status) OK\r\n" +
    "Content-Type: \(mime)\r\n" +
    "Content-Length: \(data.count)\r\n" +
    "Cache-Control: no-store\r\n" +
    extraHeaders +
    "Connection: close\r\n\r\n"
  var out = Data(header.utf8)
  out.append(data)
  return out
}

private func parseQuery(_ target: String) -> (path: String, query: [String: String]) {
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

private func captureJpeg(maxSide: CGFloat, quality: CGFloat) -> Data? {
  var result: Data?
  let work = {
    let shot = XCUIScreen.main.screenshot()
    let img = shot.image
    let size = img.size
    let maxDim = max(size.width, size.height)
    let scaleRatio = maxDim > maxSide ? (maxSide / maxDim) : 1.0
    let targetSize = CGSize(
      width: max(64, floor(size.width * scaleRatio)),
      height: max(64, floor(size.height * scaleRatio))
    )
    let fmt = UIGraphicsImageRendererFormat()
    fmt.scale = 1.0
    fmt.opaque = true
    let renderer = UIGraphicsImageRenderer(size: targetSize, format: fmt)
    let resized = renderer.image { _ in
      img.draw(in: CGRect(origin: .zero, size: targetSize))
    }
    result = resized.jpegData(compressionQuality: quality)
  }
  if Thread.isMainThread {
    work()
  } else {
    DispatchQueue.main.sync(execute: work)
  }
  return result
}

private func elementTypeName(_ t: XCUIElement.ElementType) -> String {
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

private func snapshotElements() -> [String: Any] {
  var payload: [String: Any] = ["ok": true, "elements": []]
  let work = {
    let bounds = UIScreen.main.bounds
    let sw = max(1.0, bounds.width)
    let sh = max(1.0, bounds.height)
    gState.lock.lock()
    let bundle = gState.activeBundleId
    gState.lock.unlock()

    let app = XCUIApplication(bundleIdentifier: bundle)
    let rootSnap = (try? app.snapshot()) ?? (try? XCUIApplication(bundleIdentifier: "com.apple.springboard").snapshot())
    var rows: [[String: Any]] = []
    if let root = rootSnap {
      var stack: [(XCUIElementSnapshot, Int)] = [(root, 0)]
      while let (node, depth) = stack.popLast() {
        if rows.count >= 240 { break }
        let frame = node.frame
        let label = node.label.trimmingCharacters(in: .whitespacesAndNewlines)
        let title = node.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let valStr = (node.value as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let ident = node.identifier.trimmingCharacters(in: .whitespacesAndNewlines)
        let interesting =
          !label.isEmpty ||
          !title.isEmpty ||
          !valStr.isEmpty ||
          node.elementType == .button ||
          node.elementType == .textField ||
          node.elementType == .secureTextField ||
          node.elementType == .searchField ||
          node.elementType == .switch ||
          node.elementType == .textView

        if interesting && frame.width > 1 && frame.height > 1 && frame.maxX > 0 && frame.maxY > 0 && frame.minX < sw && frame.minY < sh {
          let cx = max(0, min(1, frame.midX / sw))
          let cy = max(0, min(1, frame.midY / sh))
          var item: [String: Any] = [
            "type": elementTypeName(node.elementType),
            "depth": depth,
            "enabled": node.isEnabled,
            "selected": node.isSelected,
            "nx": Double(round(cx * 10000) / 10000),
            "ny": Double(round(cy * 10000) / 10000),
            "rect": [
              "x": Int(frame.origin.x),
              "y": Int(frame.origin.y),
              "w": Int(frame.size.width),
              "h": Int(frame.size.height),
            ],
          ]
          if !label.isEmpty { item["label"] = String(label.prefix(160)) }
          if !title.isEmpty && title != label { item["title"] = String(title.prefix(160)) }
          if !valStr.isEmpty { item["value"] = String(valStr.prefix(160)) }
          if !ident.isEmpty { item["identifier"] = String(ident.prefix(80)) }
          rows.append(item)
        }
        if depth < 14 {
          for child in node.children.reversed() {
            stack.append((child, depth + 1))
          }
        }
      }
    }
    payload = [
      "ok": true,
      "screenWidth": Int(sw),
      "screenHeight": Int(sh),
      "count": rows.count,
      "elements": rows,
    ]
  }
  if Thread.isMainThread {
    work()
  } else {
    DispatchQueue.main.sync(execute: work)
  }
  return payload
}

private func executeInput(_ body: [String: Any]) -> [String: Any] {
  var result: [String: Any] = ["ok": true]
  let work = {
    let type = (body["type"] as? String ?? "").lowercased()
    let sb = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    switch type {
    case "tap":
      let x = max(0.0, min(1.0, (body["x"] as? NSNumber)?.doubleValue ?? 0.5))
      let y = max(0.0, min(1.0, (body["y"] as? NSNumber)?.doubleValue ?? 0.5))
      sb.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y)).tap()

    case "double_tap":
      let x = max(0.0, min(1.0, (body["x"] as? NSNumber)?.doubleValue ?? 0.5))
      let y = max(0.0, min(1.0, (body["y"] as? NSNumber)?.doubleValue ?? 0.5))
      sb.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y)).doubleTap()

    case "long_press":
      let x = max(0.0, min(1.0, (body["x"] as? NSNumber)?.doubleValue ?? 0.5))
      let y = max(0.0, min(1.0, (body["y"] as? NSNumber)?.doubleValue ?? 0.5))
      let dur = max(0.2, min(5.0, (body["duration"] as? NSNumber)?.doubleValue ?? 0.8))
      sb.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y)).press(forDuration: dur)

    case "swipe":
      let x1 = max(0.0, min(1.0, (body["x1"] as? NSNumber)?.doubleValue ?? 0.5))
      let y1 = max(0.0, min(1.0, (body["y1"] as? NSNumber)?.doubleValue ?? 0.7))
      let x2 = max(0.0, min(1.0, (body["x2"] as? NSNumber)?.doubleValue ?? 0.5))
      let y2 = max(0.0, min(1.0, (body["y2"] as? NSNumber)?.doubleValue ?? 0.3))
      let c1 = sb.coordinate(withNormalizedOffset: CGVector(dx: x1, dy: y1))
      let c2 = sb.coordinate(withNormalizedOffset: CGVector(dx: x2, dy: y2))
      c1.press(forDuration: 0.04, thenDragTo: c2)

    case "scroll":
      let x = max(0.05, min(0.95, (body["x"] as? NSNumber)?.doubleValue ?? 0.5))
      let y = max(0.1, min(0.9, (body["y"] as? NSNumber)?.doubleValue ?? 0.5))
      let dist = max(0.08, min(0.6, (body["distance"] as? NSNumber)?.doubleValue ?? 0.25))
      let dir = (body["direction"] as? String ?? "up").lowercased()
      var dx = 0.0
      var dy = 0.0
      if dir == "up" { dy = -dist }
      else if dir == "down" { dy = dist }
      else if dir == "left" { dx = -dist }
      else if dir == "right" { dx = dist }
      let c1 = sb.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y))
      let c2 = sb.coordinate(
        withNormalizedOffset: CGVector(dx: max(0.02, min(0.98, x + dx)), dy: max(0.02, min(0.98, y + dy)))
      )
      c1.press(forDuration: 0.03, thenDragTo: c2)

    case "back":
      let c1 = sb.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.5))
      let c2 = sb.coordinate(withNormalizedOffset: CGVector(dx: 0.65, dy: 0.5))
      c1.press(forDuration: 0.03, thenDragTo: c2)

    case "shortcut":
      let name = (body["name"] as? String ?? "").lowercased()
      if name == "home" {
        XCUIDevice.shared.press(.home)
        gState.lock.lock()
        gState.activeBundleId = "com.apple.springboard"
        gState.lock.unlock()
      } else if name == "spotlight" {
        let c1 = sb.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
        let c2 = sb.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.72))
        c1.press(forDuration: 0.03, thenDragTo: c2)
      } else if name == "volume_up" {
        XCUIDevice.shared.press(.volumeUp)
      } else if name == "volume_down" {
        XCUIDevice.shared.press(.volumeDown)
      }

    case "keyboard":
      let app = XCUIApplication()
      if app.keyboards.buttons["Hide keyboard"].exists {
        app.keyboards.buttons["Hide keyboard"].tap()
      } else if app.keyboards.buttons["Done"].exists {
        app.keyboards.buttons["Done"].tap()
      } else if app.keyboards.buttons["完成"].exists {
        app.keyboards.buttons["完成"].tap()
      } else {
        sb.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)).tap()
      }

    case "text":
      if let text = body["text"] as? String, !text.isEmpty {
        gState.lock.lock()
        let bundle = gState.activeBundleId
        gState.lock.unlock()
        let app = XCUIApplication(bundleIdentifier: bundle)
        app.typeText(text)
      }

    case "key":
      let name = (body["name"] as? String ?? "").lowercased()
      gState.lock.lock()
      let bundle = gState.activeBundleId
      gState.lock.unlock()
      let app = XCUIApplication(bundleIdentifier: bundle)
      if name == "return" || name == "enter" {
        app.typeText("\n")
      } else if name == "delete" || name == "backspace" {
        app.typeText(XCUIKeyboardKey.delete.rawValue)
      }

    case "launch_app":
      if let bundle = body["bundle"] as? String, !bundle.isEmpty {
        let app = XCUIApplication(bundleIdentifier: bundle)
        app.activate()
        gState.lock.lock()
        gState.activeBundleId = bundle
        gState.lock.unlock()
      } else {
        result = ["ok": false, "error": "Missing bundle ID"]
      }

    default:
      result = ["ok": false, "error": "Unsupported input type: \(type)"]
    }
  }
  if Thread.isMainThread {
    work()
  } else {
    DispatchQueue.main.sync(execute: work)
  }
  return result
}

private final class DisbotHttpServer {
  private let port: UInt16
  private let token: String
  private let isMjpeg: Bool
  private let queue = DispatchQueue(label: "com.disbot.runner.net", attributes: .concurrent)
  private var listener: NWListener?

  init(port: UInt16, token: String, isMjpeg: Bool) {
    self.port = port
    self.token = token
    self.isMjpeg = isMjpeg
  }

  func start() throws {
    let params = NWParameters.tcp
    params.allowLocalEndpointReuse = true
    let nwPort = NWEndpoint.Port(rawValue: port)!
    let l = try NWListener(using: params, on: nwPort)
    l.newConnectionHandler = { [weak self] conn in
      self?.handleConnection(conn)
    }
    l.start(queue: queue)
    self.listener = l
  }

  private func isAuthorized(_ headers: [String: String], query: [String: String]) -> Bool {
    if token.isEmpty { return true }
    if let auth = headers["authorization"], auth == "Bearer \(token)" { return true }
    if let qTok = query["token"], qTok == token { return true }
    return false
  }

  private func handleConnection(_ conn: NWConnection) {
    conn.start(queue: queue)
    readRequest(conn: conn, buffer: Data())
  }

  private func readRequest(conn: NWConnection, buffer: Data) {
    conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] chunk, _, isComplete, error in
      guard let self = self else { return }
      if error != nil {
        conn.cancel()
        return
      }
      var buf = buffer
      if let chunk = chunk { buf.append(chunk) }
      let sep = Data("\r\n\r\n".utf8)
      if let range = buf.range(of: sep) {
        let headData = buf[..<range.lowerBound]
        let headStr = String(data: headData, encoding: .utf8) ?? ""
        let lines = headStr.components(separatedBy: "\r\n")
        let reqLine = lines.first?.split(separator: " ") ?? []
        let method = reqLine.count > 0 ? String(reqLine[0]) : "GET"
        let rawTarget = reqLine.count > 1 ? String(reqLine[1]) : "/"
        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
          if let colon = line.firstIndex(of: ":") {
            let k = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
            let v = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            headers[k] = v
          }
        }
        let contentLength = Int(headers["content-length"] ?? "0") ?? 0
        let bodyStart = range.upperBound
        let availableBody = buf.count - bodyStart
        if availableBody < contentLength && !isComplete {
          self.readRequest(conn: conn, buffer: buf)
          return
        }
        let bodyData = buf.subdata(in: bodyStart..<min(buf.count, bodyStart + contentLength))
        self.dispatch(conn: conn, method: method, rawTarget: rawTarget, headers: headers, bodyData: bodyData)
      } else if !isComplete && buf.count < 131072 {
        self.readRequest(conn: conn, buffer: buf)
      } else {
        conn.cancel()
      }
    }
  }

  private func sendAndClose(_ conn: NWConnection, data: Data) {
    conn.send(content: data, completion: .contentProcessed { _ in
      conn.cancel()
    })
  }

  private func dispatch(conn: NWConnection, method: String, rawTarget: String, headers: [String: String], bodyData: Data) {
    let parsed = parseQuery(rawTarget)
    if !isAuthorized(headers, query: parsed.query) {
      sendAndClose(conn, data: jsonResponse(status: 401, statusText: "Unauthorized", body: ["ok": false, "error": "unauthorized"]))
      return
    }

    if isMjpeg || parsed.path == "/mjpeg" || parsed.path == "/agent/mjpeg" {
      streamMjpeg(conn: conn, mode: parsed.query["mode"] ?? "balanced")
      return
    }

    gState.lock.lock()
    let privateRemaining = max(0, Int(gState.holdUntil.timeIntervalSinceNow.rounded(.up)))
    gState.lock.unlock()

    if method == "GET" && (parsed.path == "/status" || parsed.path == "/agent/status") {
      var sw = 390
      var sh = 844
      DispatchQueue.main.sync {
        let b = UIScreen.main.bounds
        sw = Int(b.width)
        sh = Int(b.height)
      }
      var body: [String: Any] = [
        "ok": true,
        "ready": true,
        "drivable": true,
        "mode": "agent",
        "engine": "disbot-runner",
        "version": "1.1.0",
        "screenWidth": sw,
        "screenHeight": sh,
        "screen_private_secs": privateRemaining,
        "capture_redacted": privateRemaining > 0,
      ]
      if let lanIp = getDeviceWifiLanIp() {
        body["lanIp"] = lanIp
      }
      sendAndClose(conn, data: jsonResponse(status: 200, body: body))
      return
    }

    if method == "POST" && (parsed.path == "/hold" || parsed.path == "/agent/hold") {
      let obj = (try? JSONSerialization.jsonObject(with: bodyData)) as? [String: Any] ?? [:]
      let secs = max(0, min(900, (obj["secs"] as? NSNumber)?.doubleValue ?? 0))
      gState.lock.lock()
      gState.holdUntil = secs > 0 ? Date().addingTimeInterval(secs) : .distantPast
      gState.lock.unlock()
      sendAndClose(conn, data: jsonResponse(status: 200, body: ["ok": true, "secs": secs]))
      return
    }

    if privateRemaining > 0 && (parsed.path.contains("screenshot") || parsed.path.contains("elements")) {
      sendAndClose(conn, data: jsonResponse(status: 423, statusText: "Locked", body: ["ok": false, "error": "screen_private"]))
      return
    }

    if method == "GET" && (parsed.path == "/screenshot" || parsed.path == "/agent/screenshot") {
      let maxSide = CGFloat(Double(parsed.query["max_side"] ?? "1080") ?? 1080)
      let quality = CGFloat(Double(parsed.query["quality"] ?? "0.75") ?? 0.75)
      if let jpeg = captureJpeg(maxSide: max(320, min(1600, maxSide)), quality: max(0.3, min(0.95, quality))) {
        sendAndClose(conn, data: binaryResponse(status: 200, mime: "image/jpeg", data: jpeg))
      } else {
        sendAndClose(conn, data: jsonResponse(status: 500, statusText: "Error", body: ["ok": false, "error": "capture_failed"]))
      }
      return
    }

    if method == "GET" && (parsed.path == "/elements" || parsed.path == "/agent/elements") {
      sendAndClose(conn, data: jsonResponse(status: 200, body: snapshotElements()))
      return
    }

    if method == "POST" && (parsed.path == "/input" || parsed.path == "/agent/input") {
      let obj = (try? JSONSerialization.jsonObject(with: bodyData)) as? [String: Any] ?? [:]
      let res = executeInput(obj)
      sendAndClose(conn, data: jsonResponse(status: (res["ok"] as? Bool == true) ? 200 : 400, body: res))
      return
    }

    if method == "POST" && (parsed.path == "/actions" || parsed.path == "/agent/actions") {
      let obj = (try? JSONSerialization.jsonObject(with: bodyData)) as? [String: Any] ?? [:]
      let steps = obj["steps"] as? [[String: Any]] ?? []
      var results: [[String: Any]] = []
      for step in steps.prefix(24) {
        if let pauseMs = (step["pause"] as? NSNumber)?.intValue, pauseMs > 0 {
          Thread.sleep(forTimeInterval: min(5.0, Double(pauseMs) / 1000.0))
          results.append(["ok": true, "paused_ms": pauseMs])
        } else if let act = step["action"] as? [String: Any] {
          results.append(executeInput(act))
        } else {
          results.append(executeInput(step))
        }
      }
      sendAndClose(conn, data: jsonResponse(status: 200, body: ["ok": true, "results": results]))
      return
    }

    sendAndClose(conn, data: jsonResponse(status: 404, statusText: "Not Found", body: ["ok": false, "error": "not_found"]))
  }

  private func streamMjpeg(conn: NWConnection, mode: String) {
    let head =
      "HTTP/1.1 200 OK\r\n" +
      "Content-Type: multipart/x-mixed-replace; boundary=frame\r\n" +
      "Cache-Control: no-store, no-cache\r\n" +
      "Connection: close\r\n\r\n--frame\r\n"
    let maxSide: CGFloat = mode == "low" ? 520 : 760
    let quality: CGFloat = mode == "low" ? 0.58 : 0.70
    let interval: TimeInterval = mode == "low" ? 0.16 : 0.10

    var alive = true
    conn.stateUpdateHandler = { st in
      if case .cancelled = st { alive = false }
      if case .failed = st { alive = false }
    }

    conn.send(content: Data(head.utf8), completion: .contentProcessed { err in
      if err != nil {
        conn.cancel()
        return
      }
      DispatchQueue.global(qos: .userInitiated).async {
        gState.lock.lock()
        gState.activeStreamCount += 1
        gState.lock.unlock()
        defer {
          gState.lock.lock()
          gState.activeStreamCount = max(0, gState.activeStreamCount - 1)
          gState.lock.unlock()
          conn.cancel()
        }

        while alive {
          gState.lock.lock()
          let isPrivate = gState.holdUntil > Date()
          gState.lock.unlock()
          if isPrivate {
            Thread.sleep(forTimeInterval: 0.4)
            continue
          }
          if let jpeg = captureJpeg(maxSide: maxSide, quality: quality) {
            var frame = Data("Content-Type: image/jpeg\r\nContent-Length: \(jpeg.count)\r\n\r\n".utf8)
            frame.append(jpeg)
            frame.append(Data("\r\n--frame\r\n".utf8))
            let sem = DispatchSemaphore(value: 0)
            var sendFailed = false
            conn.send(content: frame, completion: .contentProcessed { sendErr in
              if sendErr != nil { sendFailed = true }
              sem.signal()
            })
            _ = sem.wait(timeout: .now() + 2.0)
            if sendFailed { break }
          }
          Thread.sleep(forTimeInterval: interval)
        }
      }
    })
  }
}

@objc(DisbotRunnerTests)
final class DisbotRunnerTests: XCTestCase {
  override func setUp() {
    super.setUp()
    continueAfterFailure = true
  }

  @objc func testServe() {
    let env = ProcessInfo.processInfo.environment
    let token = env["DISBOT_RUNNER_TOKEN"] ?? ""
    let httpPort = UInt16(env["DISBOT_RUNNER_PORT"] ?? "8100") ?? 8100
    let mjpegPort = UInt16(env["DISBOT_RUNNER_MJPEG_PORT"] ?? "9100") ?? 9100

    let apiServer = DisbotHttpServer(port: httpPort, token: token, isMjpeg: false)
    let mjpegServer = DisbotHttpServer(port: mjpegPort, token: token, isMjpeg: true)

    do {
      try apiServer.start()
      try mjpegServer.start()
      NSLog("DISBOT_RUNNER_READY port=%u mjpeg=%u", httpPort, mjpegPort)
      print("DISBOT_RUNNER_READY port=\(httpPort) mjpeg=\(mjpegPort)")
      fflush(stdout)
    } catch {
      XCTFail("DisbotPhoneRunner failed to bind ports: \(error)")
      return
    }

    // Keep runner alive until explicitly stopped by Disbot host
    while true {
      RunLoop.current.run(mode: .default, before: Date(timeIntervalSinceNow: 1.0))
    }
  }
}
