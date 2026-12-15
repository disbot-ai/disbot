import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LIVECAP_BIN = fs.existsSync(path.resolve(__dirname, "disbot-livecap"))
  ? path.resolve(__dirname, "disbot-livecap")
  : path.resolve(__dirname, "../../dist/disbot-livecap");
const FRAME_MAGIC = 0x44424652; // 'DBFR'
const MAX_CONCURRENT_PIP_SLOTS = 2;
export const MAIN_DISPLAY_STREAM_ID = 0xffffffff;

interface StreamClient {
  slot: string;
  windowId: number;
  res: ServerResponse;
}

/**
 * Single resident DockDoor-style ScreenCaptureKit live stream daemon.
 * Supports concurrent streams for Agent PiP mini-windows + 1 full-stage slot while
 * enforcing slot replacement so Chromium's 6-connection HTTP/1.1 pool can never exhaust.
 */
class LiveCapDaemon {
  private proc: ChildProcess | null = null;
  private rxBuf: Buffer = Buffer.alloc(0);
  private clientsBySlot = new Map<string, StreamClient>();
  private lastFrameByWindow = new Map<number, Buffer>();
  private cleanupRegistered = false;

  private ensureCleanup(): void {
    if (this.cleanupRegistered) return;
    this.cleanupRegistered = true;
    const stop = () => {
      if (this.proc && !this.proc.killed) {
        try {
          this.proc.kill("SIGTERM");
        } catch {
          // ignore
        }
      }
      this.proc = null;
    };
    process.once("exit", stop);
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  }

  private ensureProc(): ChildProcess | null {
    if (process.platform !== "darwin" || !fs.existsSync(LIVECAP_BIN)) return null;
    if (this.proc && !this.proc.killed && this.proc.stdin && !this.proc.stdin.destroyed) {
      return this.proc;
    }
    this.ensureCleanup();
    this.rxBuf = Buffer.alloc(0);
    const child = spawn(LIVECAP_BIN, [], { stdio: ["pipe", "pipe", "pipe"] });
    this.proc = child;

    child.stdout?.on("data", (chunk: Buffer) => {
      this.rxBuf = this.rxBuf.length === 0 ? chunk : Buffer.concat([this.rxBuf, chunk]);
      this.drainFrames();
    });

    child.on("exit", () => {
      if (this.proc === child) {
        this.proc = null;
      }
    });

    return child;
  }

  private drainFrames(): void {
    while (this.rxBuf.length >= 12) {
      const magic = this.rxBuf.readUInt32LE(0);
      if (magic !== FRAME_MAGIC) {
        const idx = this.rxBuf.indexOf(Buffer.from([0x52, 0x46, 0x42, 0x44]), 1);
        if (idx === -1) {
          this.rxBuf = Buffer.alloc(0);
          return;
        }
        this.rxBuf = this.rxBuf.subarray(idx);
        continue;
      }
      const wid = this.rxBuf.readUInt32LE(4);
      const len = this.rxBuf.readUInt32LE(8);
      if (len === 0 || len > 16 * 1024 * 1024) {
        this.rxBuf = this.rxBuf.subarray(12);
        continue;
      }
      if (this.rxBuf.length < 12 + len) return;

      const jpeg = Buffer.from(this.rxBuf.subarray(12, 12 + len));
      this.rxBuf = this.rxBuf.subarray(12 + len);

      this.lastFrameByWindow.set(wid, jpeg);
      if (this.lastFrameByWindow.size > 24) {
        const oldest = this.lastFrameByWindow.keys().next().value;
        if (oldest !== undefined) this.lastFrameByWindow.delete(oldest);
      }

      this.broadcastFrame(wid, jpeg);
    }
  }

  private writeMjpeg(res: ServerResponse, jpeg: Buffer): void {
    if (res.writableEnded || res.destroyed) return;
    try {
      res.write(`Content-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`);
      res.write(jpeg);
      res.write("\r\n--frame\r\n");
    } catch {
      // client disconnected
    }
  }

  private broadcastFrame(wid: number, jpeg: Buffer): void {
    for (const client of this.clientsBySlot.values()) {
      if (client.windowId === wid) {
        this.writeMjpeg(client.res, jpeg);
      }
    }
  }

  private sendCommand(cmd: string): void {
    const p = this.ensureProc();
    if (!p?.stdin || p.stdin.destroyed) return;
    try {
      p.stdin.write(`${cmd}\n`);
    } catch {
      // ignore
    }
  }

  private closeClient(client: StreamClient): void {
    if (this.clientsBySlot.get(client.slot) === client) {
      this.clientsBySlot.delete(client.slot);
    }
    try {
      if (!client.res.writableEnded) client.res.end();
      client.res.destroy();
    } catch {
      // ignore
    }
    // Only unwatch when no remaining slot is watching this windowId
    let stillWatched = false;
    for (const other of this.clientsBySlot.values()) {
      if (other.windowId === client.windowId) {
        stillWatched = true;
        break;
      }
    }
    if (!stillWatched) {
      this.sendCommand(`UNWATCH ${Math.round(client.windowId)}`);
    }
  }

  warmup(_windowIds?: number[]): void {
    const p = this.ensureProc();
    if (p) this.sendCommand("WARMUP");
  }

  handleStreamRequest(
    req: IncomingMessage,
    res: ServerResponse,
    windowId: number,
    scale: number,
    slot = "stage",
  ): void {
    const p = this.ensureProc();
    if (!p) {
      res.writeHead(404);
      res.end();
      return;
    }

    // Replace any existing stream on the same slot (e.g. stage or pip:<wid>)
    const prevSame = this.clientsBySlot.get(slot);
    if (prevSame) {
      this.closeClient(prevSame);
    }

    // Cap concurrent PiP streams to keep Chromium's 6-connection HTTP/1.1 pool healthy
    if (slot.startsWith("pip:")) {
      const pipClients = [...this.clientsBySlot.values()].filter((c) => c.slot.startsWith("pip:"));
      while (pipClients.length >= MAX_CONCURRENT_PIP_SLOTS) {
        const oldest = pipClients.shift();
        if (oldest) this.closeClient(oldest);
      }
    }

    res.writeHead(200, {
      "content-type": "multipart/x-mixed-replace; boundary=frame",
      "cache-control": "no-store, no-cache, must-revalidate",
      pragma: "no-cache",
      connection: "close",
    });
    res.write("--frame\r\n");

    const client: StreamClient = { slot, windowId, res };
    this.clientsBySlot.set(slot, client);

    const cached = this.lastFrameByWindow.get(windowId);
    if (cached) {
      this.writeMjpeg(res, cached);
    }

    this.sendCommand(`WATCH ${Math.round(windowId)} ${scale}`);

    const cleanup = () => {
      if (this.clientsBySlot.get(slot) === client) {
        this.closeClient(client);
      }
    };

    req.on("close", cleanup);
    res.on("close", cleanup);
    res.on("error", cleanup);
  }
}

export const livecapDaemon = new LiveCapDaemon();
