import { spawn, type ChildProcess } from "node:child_process";

export interface KeepAwakeStatus {
  active: boolean;
  activeKeys: string[];
  caffeinatePid: number | null;
}

/**
 * Reference-counted macOS idle-sleep prevention manager modeled on T3 Code's `KeepAwake`.
 *
 * While one or more Agent turns hold a lease (`activeKeys.size > 0`), spawns
 * `/usr/bin/caffeinate -i -w <process.pid>` on macOS so idle sleep cannot interrupt active turns,
 * and stops `caffeinate` immediately when all leases are released or the daemon exits.
 */
export class KeepAwakeManager {
  private readonly activeKeys = new Set<string>();
  private child: ChildProcess | null = null;
  private exitHandlerRegistered = false;

  public acquire(key: string): boolean {
    if (!key) return false;
    this.activeKeys.add(key);
    this.ensureRunning();
    return true;
  }

  public release(key: string): boolean {
    const removed = this.activeKeys.delete(key);
    if (this.activeKeys.size === 0) {
      this.stopCaffeinate();
    }
    return removed;
  }

  public releaseAll(): void {
    this.activeKeys.clear();
    this.stopCaffeinate();
  }

  public isActive(): boolean {
    return this.activeKeys.size > 0;
  }

  public getStatus(): KeepAwakeStatus {
    return {
      active: this.activeKeys.size > 0,
      activeKeys: Array.from(this.activeKeys),
      caffeinatePid: this.child?.pid ?? null,
    };
  }

  private ensureRunning(): void {
    if (process.platform !== "darwin") return;
    if (this.activeKeys.size === 0) return;
    if (this.child && !this.child.killed && this.child.exitCode === null) return;

    if (!this.exitHandlerRegistered) {
      this.exitHandlerRegistered = true;
      process.once("exit", () => {
        this.stopCaffeinate();
      });
    }

    try {
      const proc = spawn("/usr/bin/caffeinate", ["-i", "-w", String(process.pid)], {
        stdio: "ignore",
      });
      proc.unref();
      this.child = proc;

      proc.on("error", () => {
        if (this.child === proc) {
          this.child = null;
        }
      });

      proc.on("exit", () => {
        if (this.child === proc) {
          this.child = null;
        }
      });
    } catch {
      this.child = null;
    }
  }

  private stopCaffeinate(): void {
    const proc = this.child;
    this.child = null;
    if (!proc) return;
    try {
      if (proc.exitCode === null && !proc.killed) {
        proc.kill("SIGTERM");
      }
    } catch {
      // ignore if already exited
    }
  }
}
