#!/usr/bin/env python3
"""
Disbot Standalone Pure-Wi-Fi iOS Runner & Userspace CoreDevice Tunnel Engine.

Zero Xcode, zero `sudo`, zero USB cable required for daily connection on iOS 17-27+.
Architecture:
  1. Connects to lockdownd over Wi-Fi TCP (<wifi_ip>:62078) using the host's usbmuxd
     pair record (auto-enabling EnableWifiConnections via NativeRemotedTunnel once if needed).
  2. Opens `com.apple.internal.devicecompute.CoreDeviceProxy` over that Wi-Fi lockdown
     connection and starts an in-process `UserspaceRsdTunnel` (pure-Python `pmd-pytcp`).
     Why this instead of `remoted` `--native`?
       - Zero `remoted` connection eviction (#1994).
       - Completely bypasses China mainland (CH/A) iOS NECP drops on `remotepairingdeviced`
         `utun4` and `en0` LAN sockets for `.xctrunner` bundles!
  3. Verifies/auto-mounts Personalized Developer Disk Image if requested.
  4. Performs the iOS 17-27 `testmanagerd` + `coredevice.appservice` XCUITest handshake
     (matching go-ios's exact uint64=1 capabilities & launch ordering, independent of
     pymobiledevice3's `xcuitest.py` bugs).
  5. Starts in-process local TCP port forwarders (`127.0.0.1:<local_port>` ->
     `rsd.create_service_connection(<device_port>)`) directly through the userspace IPv6
     CoreDevice tunnel so Disbot daemon can stream MJPEG and send HTTP/JSON-RPC over
     `127.0.0.1` identically to USB!
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import logging
import os
import re
import signal
import socket
import struct
import subprocess
import sys
from contextlib import suppress
from pathlib import Path
from typing import Any, Optional

from packaging.version import Version
from pmd_pytcp.socket import (
    AF_INET6,
    IPPROTO_TCP,
    SO_LINGER,
    SOCK_STREAM,
    SOL_SOCKET,
    TCP_NODELAY,
)
from pmd_pytcp.socket import socket as pytcp_socket

from pymobiledevice3.dtx import NSURL, NSUUID
from pymobiledevice3.exceptions import (
    AppNotInstalledError,
    ConnectionTerminatedError,
    DeviceHasPasscodeSetError,
    InvalidServiceError,
    PasswordRequiredError,
)
from pymobiledevice3.lockdown import create_using_tcp
from pymobiledevice3.remote.core_device.app_service import AppServiceService
from pymobiledevice3.remote.core_device.open_stdio_socket import OpenStdioSocketService
from pymobiledevice3.remote.remote_service_discovery import RemoteServiceDiscoveryService
import pymobiledevice3.remote.tunnel_service as tunnel_service
from pymobiledevice3.remote.userspace_tunnel import TunnelProvider, UserspaceRsdTunnel
from pymobiledevice3.services.dvt.testmanaged.xcuitest import (
    ProxyIdeToDaemonService,
    ProxyIdeToDriverService,
    _TestManagerProvider,
)
from pymobiledevice3.services.dvt.testmanaged.xctest_types import (
    XCTCapabilities,
    XCTestConfiguration,
)
from pymobiledevice3.services.installation_proxy import InstallationProxyService
from pymobiledevice3.services.springboard import SpringBoardServicesService
from pymobiledevice3.usbmux import create_mux

logging.basicConfig(
    level=logging.WARNING,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    stream=sys.stderr,
)
for _noisy in ("pmd_pytcp", "qh3", "asyncio", "pymobiledevice3"):
    logging.getLogger(_noisy).setLevel(logging.WARNING)


def emit(line: str) -> None:
    print(line, flush=True)


def emit_error(code: str, message: str) -> None:
    clean = " ".join(str(message or "").split())
    emit(f"DISBOT_WIFI_ERROR code={code} message={clean}")


def classify_error_text(text: str) -> str:
    low = text.lower()
    if any(k in low for k in ("passcode", "locked", "device is locked", "passwordrequired", "unlock")):
        return "locked"
    if any(k in low for k in ("developer mode", "developermode")):
        return "developer_mode"
    if any(k in low for k in ("untrusted", "verify", "not been explicitly trusted", "trust the developer")):
        return "untrusted_cert"
    if any(k in low for k in ("expired", "provisioning profile", "code signature", "amfi")):
        return "signing_expired"
    if any(k in low for k in ("not installed", "appnotinstalled")):
        return "runner_not_installed"
    if any(k in low for k in ("developer disk image", "not available in rsd", "personalized", "invalidservice", "testmanagerd")):
        return "ddi_missing"
    return "launch_failed"


async def read_usbmux_pair_record(udid: str) -> dict[str, Any]:
    mux = await create_mux()
    try:
        pr = await mux.get_pair_record(udid)
        if not isinstance(pr, dict) or not pr:
            raise RuntimeError("Empty pair record")
        return pr
    finally:
        await mux.close()


async def try_enable_wifi_connections_via_native(udid: str) -> bool:
    """Best-effort one-shot: enable EnableWifiConnections via macOS native remoted tunnel."""
    try:
        from pymobiledevice3.remote.native_tunnel import NativeRemotedTunnel

        native = NativeRemotedTunnel(serial=udid)
        rsd = await asyncio.wait_for(native.aopen(), timeout=8.0)
        try:
            await rsd.set_enable_wifi_connections(True)
            emit("DISBOT_WIFI_INFO enabled EnableWifiConnections via native remoted tunnel")
            return True
        finally:
            await native.aclose()
    except Exception as exc:
        emit(f"DISBOT_WIFI_WARN enable_wifi_connections_failed={exc}")
        return False


_PIPE_CHUNK = 65536
_HOST_SOCKET_BUF = 1024 * 1024
_ABORT_LINGER = struct.pack("@ii", 1, 0)


def _tune_host_tcp_socket(sock: Optional[socket.socket], enable_keepalive: bool = False) -> None:
    """Enable TCP_NODELAY, 1 MiB buffers, and optional keepalive on host TCP sockets."""
    if sock is None:
        return
    if sock.family in (socket.AF_INET, socket.AF_INET6):
        with suppress(OSError):
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        if enable_keepalive:
            with suppress(OSError):
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
            # macOS TCP_KEEPALIVE (0x10) / Linux TCP_KEEPIDLE
            keepidle_opt = getattr(socket, "TCP_KEEPALIVE", getattr(socket, "TCP_KEEPIDLE", None))
            if keepidle_opt is not None:
                with suppress(OSError):
                    sock.setsockopt(socket.IPPROTO_TCP, keepidle_opt, 15)
            for attr, val in (("TCP_KEEPINTVL", 5), ("TCP_KEEPCNT", 3)):
                opt = getattr(socket, attr, None)
                if opt is not None:
                    with suppress(OSError):
                        sock.setsockopt(socket.IPPROTO_TCP, opt, val)
    for opt in (socket.SO_SNDBUF, socket.SO_RCVBUF):
        with suppress(OSError):
            sock.setsockopt(socket.SOL_SOCKET, opt, _HOST_SOCKET_BUF)


def _tune_writer_socket(writer: Optional[asyncio.StreamWriter], enable_keepalive: bool = False) -> None:
    if writer is None:
        return
    _tune_host_tcp_socket(writer.get_extra_info("socket"), enable_keepalive=enable_keepalive)


def _list_arp_ipv4_candidates() -> list[str]:
    """Return live IPv4 neighbors from macOS ARP table so Wi-Fi lockdownd works even when mDNS _remoted._tcp is silent."""
    try:
        out = subprocess.check_output(["/usr/sbin/arp", "-an"], text=True, timeout=2.0)
    except Exception:
        return []
    candidates: list[str] = []
    seen: set[str] = set()
    for line in out.splitlines():
        if "(incomplete)" in line or "permanent" in line:
            continue
        m = re.search(r"\((\d+\.\d+\.\d+\.\d+)\)\s+at\s+([0-9a-fA-F:]+)", line)
        if not m:
            continue
        ip, mac = m.group(1), m.group(2).lower()
        if (
            ip in seen
            or ip.startswith("127.")
            or ip.startswith("169.254.")
            or ip.startswith("224.")
            or ip.endswith(".255")
            or mac in ("ff:ff:ff:ff:ff:ff",)
        ):
            continue
        seen.add(ip)
        candidates.append(ip)
    return candidates


async def _probe_tcp_port(ip: str, port: int = 62078, timeout: float = 0.75) -> Optional[str]:
    try:
        _r, w = await asyncio.wait_for(asyncio.open_connection(ip, port), timeout=timeout)
        w.close()
        with suppress(Exception):
            await w.wait_closed()
        return ip
    except Exception:
        return None


async def discover_udid_wifi_ip_via_arp(
    udid: str,
    pair_record: dict[str, Any],
    exclude_ip: Optional[str] = None,
) -> Optional[str]:
    candidates = [ip for ip in _list_arp_ipv4_candidates() if ip != exclude_ip]
    if not candidates:
        return None
    probed = await asyncio.gather(*(_probe_tcp_port(ip, 62078, 0.75) for ip in candidates))
    live_ips = [ip for ip in probed if ip is not None]
    for ip in live_ips:
        try:
            lc = await asyncio.wait_for(
                create_using_tcp(hostname=ip, identifier=udid, pair_record=pair_record, autopair=False),
                timeout=3.0,
            )
            matched = str(getattr(lc, "udid", "") or "").lower() == udid.lower()
            await lc.close()
            if matched:
                return ip
        except Exception:
            continue
    return None


async def open_wifi_lockdown_with_retry(udid: str, wifi_ip: str, pair_record: dict[str, Any]):
    last_err: Optional[Exception] = None
    explicit_ip = wifi_ip.strip() if wifi_ip and wifi_ip.strip().lower() != "auto" else ""

    for attempt in range(2):
        target_ip = explicit_ip
        if not target_ip:
            target_ip = await discover_udid_wifi_ip_via_arp(udid, pair_record) or ""
        if target_ip:
            try:
                lc = await asyncio.wait_for(
                    create_using_tcp(
                        hostname=target_ip,
                        identifier=udid,
                        pair_record=pair_record,
                        autopair=False,
                    ),
                    timeout=4.5 if explicit_ip else 6.0,
                )
                _tune_writer_socket(getattr(getattr(lc, "service", None), "writer", None), enable_keepalive=True)
                emit(f"DISBOT_WIFI_RESOLVED_IP ip={target_ip}")
                return lc
            except Exception as exc:
                last_err = exc
                # Cached IP may be stale after DHCP/network change; scan ARP neighbors for TCP :62078 matching UDID
                arp_ip = await discover_udid_wifi_ip_via_arp(udid, pair_record, exclude_ip=target_ip)
                if arp_ip:
                    try:
                        lc = await asyncio.wait_for(
                            create_using_tcp(
                                hostname=arp_ip,
                                identifier=udid,
                                pair_record=pair_record,
                                autopair=False,
                            ),
                            timeout=5.0,
                        )
                        _tune_writer_socket(getattr(getattr(lc, "service", None), "writer", None), enable_keepalive=True)
                        emit(f"DISBOT_WIFI_RESOLVED_IP ip={arp_ip}")
                        return lc
                    except Exception as arp_exc:
                        last_err = arp_exc

        if attempt == 0:
            healed = await try_enable_wifi_connections_via_native(udid)
            if healed:
                await asyncio.sleep(0.8)
                continue
        break
    raise RuntimeError(f"Wi-Fi lockdown ({wifi_ip}:62078) failed: {last_err}") from last_err


def build_xctest_configuration(
    runner_app_info: dict[str, Any],
    sid: NSUUID,
    product_major: int,
    int_caps: XCTCapabilities,
) -> tuple[XCTestConfiguration, str, str]:
    exec_name: str = runner_app_info["CFBundleExecutable"]
    if not exec_name.endswith("-Runner"):
        raise RuntimeError(f"Invalid runner executable name: {exec_name}")
    target_name = exec_name[: -len("-Runner")]
    app_path = runner_app_info["Path"]
    bundle_id = runner_app_info["CFBundleIdentifier"]
    automation_fw = (
        "/System/Developer/Library/PrivateFrameworks/XCTAutomationSupport.framework"
        if product_major >= 17
        else "/Developer/Library/PrivateFrameworks/XCTAutomationSupport.framework"
    )

    xctest_cfg = XCTestConfiguration(
        {
            "testBundleURL": NSURL(None, f"file://{app_path}/PlugIns/{target_name}.xctest"),
            "sessionIdentifier": sid,
            "testsToRun": None,
            "testIdentifiersToRun": None,
            "testsToSkip": None,
            "testIdentifiersToSkip": None,
            "testsMustRunOnMainThread": True,
            "reportResultsToIDE": True,
            "reportActivities": True,
            "testApplicationDependencies": None,
            "automationFrameworkPath": automation_fw,
            "productModuleName": target_name,
            "initializeForUITesting": True,
            "targetApplicationBundleID": bundle_id,
            "targetApplicationPath": app_path,
            "targetApplicationEnvironment": {},
            "targetApplicationArguments": [],
            "IDECapabilities": int_caps,
        }
    )
    return xctest_cfg, app_path, target_name


async def start_tunnel_port_forwarder(
    tunnel: UserspaceRsdTunnel,
    rsd: RemoteServiceDiscoveryService,
    local_port: int,
    device_port: int,
) -> asyncio.AbstractServer:
    device_addr = str(rsd.service.address[0])

    async def handle_client(local_reader: asyncio.StreamReader, local_writer: asyncio.StreamWriter) -> None:
        _tune_writer_socket(local_writer)
        tun = tunnel.tun

        # Fast path: connect directly on the in-process pmd-pytcp stack (eliminates UserspaceDialPlane's
        # extra AF_UNIX socketpair hop, enables TCP_NODELAY on PyTCP, and sends an immediate TCP RST via
        # SO_LINGER=(1,0) when an infinite /mjpeg stream disconnects so pmd-pytcp never sits in FIN_WAIT_2
        # ACKing zombie @MainActor frame producers on the iPhone for 60s!).
        if tun is not None:
            psock: Any = None
            try:
                psock = pytcp_socket(AF_INET6, SOCK_STREAM)
                psock.setsockopt(IPPROTO_TCP, TCP_NODELAY, 1)
                await asyncio.wait_for(psock.connect((device_addr, device_port)), timeout=5.0)
            except BaseException:
                if psock is not None:
                    with suppress(Exception):
                        psock.setsockopt(SOL_SOCKET, SO_LINGER, _ABORT_LINGER)
                    with suppress(Exception):
                        psock.close()
                with suppress(Exception):
                    local_writer.close()
                    await local_writer.wait_closed()
                return

            bytes_from_device = 0
            device_eof = False
            is_streaming = False

            async def local_to_device_direct() -> None:
                nonlocal is_streaming
                first_chunk = True
                try:
                    while True:
                        chunk = await local_reader.read(_PIPE_CHUNK)
                        if not chunk:
                            break
                        if first_chunk:
                            first_chunk = False
                            head = chunk[:96].lower()
                            if b"/mjpeg" in head or b"/stream" in head:
                                is_streaming = True
                        await psock.send(chunk)
                except (asyncio.CancelledError, ConnectionError, OSError, BrokenPipeError, Exception):
                    pass

            async def device_to_local_direct() -> None:
                nonlocal bytes_from_device, device_eof, is_streaming
                first_chunk = True
                try:
                    while True:
                        chunk = await psock.recv(_PIPE_CHUNK)
                        if not chunk:
                            device_eof = True
                            with suppress(Exception):
                                await local_writer.drain()
                            with suppress(Exception):
                                if local_writer.can_write_eof():
                                    local_writer.write_eof()
                            break
                        if first_chunk:
                            first_chunk = False
                            if b"multipart/x-mixed-replace" in chunk[:256].lower():
                                is_streaming = True
                        bytes_from_device += len(chunk)
                        local_writer.write(chunk)
                        # Yield/drain only when transport buffer exceeds 32 KiB to minimize per-segment loop stalls
                        transport = local_writer.transport
                        if transport is None or transport.get_write_buffer_size() > 32768:
                            await local_writer.drain()
                except (asyncio.CancelledError, ConnectionError, OSError, BrokenPipeError, Exception):
                    pass

            t1 = asyncio.create_task(local_to_device_direct())
            t2 = asyncio.create_task(device_to_local_direct())
            try:
                done, pending = await asyncio.wait({t1, t2}, return_when=asyncio.FIRST_COMPLETED)
                if t1 in done and t2 in pending and bytes_from_device == 0 and not is_streaming:
                    with suppress(asyncio.TimeoutError, Exception):
                        await asyncio.wait_for(t2, timeout=5.0)
                for p in pending:
                    if not p.done():
                        p.cancel()
                        with suppress(asyncio.CancelledError, Exception):
                            await p
            finally:
                # Emit an immediate TCP RST ONLY when the local client disconnected BEFORE the device
                # reached EOF (e.g. closing an active infinite /mjpeg stream), so FlyingFox stops
                # @MainActor frame capture within <5ms without sending spurious RSTs on clean server EOFs!
                if not device_eof:
                    with suppress(Exception):
                        psock.setsockopt(SOL_SOCKET, SO_LINGER, _ABORT_LINGER)
                with suppress(Exception):
                    psock.close()
                with suppress(Exception):
                    local_writer.close()
                    await local_writer.wait_closed()
            return

        sc = None
        try:
            sc = await asyncio.wait_for(rsd.create_service_connection(device_port), timeout=5.0)
        except Exception:
            with suppress(Exception):
                local_writer.close()
                await local_writer.wait_closed()
            return

        bytes_from_device = 0

        async def local_to_device() -> None:
            try:
                while True:
                    chunk = await local_reader.read(_PIPE_CHUNK)
                    if not chunk:
                        break
                    await sc.sendall(chunk)
            except (asyncio.CancelledError, ConnectionError, OSError, BrokenPipeError):
                pass

        async def device_to_local() -> None:
            nonlocal bytes_from_device
            try:
                while True:
                    chunk = await sc.recv_any(_PIPE_CHUNK)
                    if not chunk:
                        break
                    bytes_from_device += len(chunk)
                    local_writer.write(chunk)
                    await local_writer.drain()
            except (asyncio.CancelledError, ConnectionError, OSError, BrokenPipeError):
                pass

        t1 = asyncio.create_task(local_to_device())
        t2 = asyncio.create_task(device_to_local())
        try:
            done, pending = await asyncio.wait({t1, t2}, return_when=asyncio.FIRST_COMPLETED)
            if t1 in done and t2 in pending and bytes_from_device == 0:
                with suppress(asyncio.TimeoutError, Exception):
                    await asyncio.wait_for(t2, timeout=5.0)
            for p in pending:
                if not p.done():
                    p.cancel()
                    with suppress(asyncio.CancelledError, Exception):
                        await p
        finally:
            with suppress(Exception):
                await sc.close()
            with suppress(Exception):
                local_writer.close()
                await local_writer.wait_closed()

    server = await asyncio.start_server(
        handle_client,
        host="127.0.0.1",
        port=local_port,
        reuse_address=True,
    )
    return server


_SAFE_BUNDLE_RE = re.compile(r"^[A-Za-z0-9._-]{1,180}$")
_PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
_ICON_SENTINEL_BUNDLE = "com.disbot.__nonexistent_icon_sentinel__"


async def start_in_tunnel_icons_server(
    rsd: RemoteServiceDiscoveryService,
    local_port: int,
) -> asyncio.AbstractServer:
    """
    Lightweight local HTTP server (`POST /icons`) that fetches SpringBoard app icons directly
    through the ALREADY-ACTIVE `UserspaceRsdTunnel` (`com.apple.springboardservices.shim.remote`).
    NEVER opens a competing `:62078` Wi-Fi lockdownd connection, so iOS 27.2 never evicts our
    active Wi-Fi heartbeat / CoreDeviceProxy session!
    """
    sb_lock = asyncio.Lock()

    async def handle_http(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        def send_json(status: int, payload: dict[str, Any]) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            reason = "OK" if status == 200 else "Bad Request" if status == 400 else "Internal Server Error"
            hdr = (
                f"HTTP/1.1 {status} {reason}\r\n"
                f"Content-Type: application/json; charset=utf-8\r\n"
                f"Content-Length: {len(body)}\r\n"
                f"Connection: close\r\n\r\n"
            ).encode("ascii")
            writer.write(hdr + body)

        try:
            raw_hdr = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=5.0)
            lines = raw_hdr.decode("latin1", errors="replace").split("\r\n")
            req_line = lines[0].split(" ") if lines else []
            method = req_line[0].upper() if len(req_line) >= 1 else ""
            req_path = req_line[1] if len(req_line) >= 2 else ""

            content_length = 0
            for ln in lines[1:]:
                if ":" in ln:
                    k, v = ln.split(":", 1)
                    if k.strip().lower() == "content-length":
                        with suppress(ValueError):
                            content_length = max(0, min(2 * 1024 * 1024, int(v.strip())))

            raw_body = b""
            if content_length > 0:
                raw_body = await asyncio.wait_for(reader.readexactly(content_length), timeout=5.0)

            if method != "POST" or req_path.split("?", 1)[0] != "/icons":
                send_json(400, {"ok": False, "error": "Expected POST /icons"})
                await writer.drain()
                return

            body = json.loads(raw_body.decode("utf-8") or "{}")
            out_dir = Path(str(body.get("outDir") or "")).expanduser()
            raw_bundles = body.get("bundles")
            if not str(out_dir) or not isinstance(raw_bundles, list):
                send_json(400, {"ok": False, "error": "Missing outDir or bundles"})
                await writer.drain()
                return

            out_dir.mkdir(parents=True, exist_ok=True)
            ordered: list[str] = []
            seen: set[str] = set()
            for item in raw_bundles:
                b = str(item or "").strip()
                if b and ".." not in b and not b.startswith(".") and _SAFE_BUNDLE_RE.match(b) and b not in seen:
                    seen.add(b)
                    ordered.append(b)

            cached: list[str] = []
            needed: list[str] = []
            for b in ordered:
                target = out_dir / f"{b}.png"
                if target.is_file() and target.stat().st_size > 64:
                    cached.append(b)
                else:
                    needed.append(b)

            fetched: list[str] = []
            missing: list[str] = []

            if needed:
                placeholder_file = out_dir / ".springboard-placeholder.sha256"
                placeholder_sha: Optional[str] = None
                with suppress(OSError):
                    txt = placeholder_file.read_text(encoding="utf-8").strip()
                    if len(txt) == 64:
                        placeholder_sha = txt

                pid = os.getpid()
                async with sb_lock:
                    async with SpringBoardServicesService(lockdown=rsd) as sb:
                        if not placeholder_sha:
                            with suppress(Exception):
                                sdata = await asyncio.wait_for(
                                    sb.get_icon_pngdata(_ICON_SENTINEL_BUNDLE), timeout=2.5
                                )
                                if isinstance(sdata, (bytes, bytearray)) and len(sdata) > 64 and bytes(sdata[:8]) == _PNG_MAGIC:
                                    placeholder_sha = hashlib.sha256(bytes(sdata)).hexdigest()
                                    with suppress(OSError):
                                        placeholder_file.write_text(placeholder_sha, encoding="utf-8")

                        for b in needed:
                            target = out_dir / f"{b}.png"
                            if target.is_file() and target.stat().st_size > 64:
                                cached.append(b)
                                continue
                            try:
                                data = await asyncio.wait_for(sb.get_icon_pngdata(b), timeout=3.5)
                                raw = bytes(data) if isinstance(data, (bytes, bytearray)) else b""
                                if len(raw) > 64 and raw[:8] == _PNG_MAGIC:
                                    if placeholder_sha and hashlib.sha256(raw).hexdigest() == placeholder_sha:
                                        missing.append(b)
                                        continue
                                    tmp = out_dir / f".{b}.{pid}.tmp"
                                    tmp.write_bytes(raw)
                                    os.replace(tmp, target)
                                    fetched.append(b)
                                else:
                                    missing.append(b)
                            except Exception:
                                missing.append(b)

            send_json(200, {"ok": True, "cached": cached, "fetched": fetched, "missing": missing})
            await writer.drain()
        except Exception as exc:
            with suppress(Exception):
                send_json(500, {"ok": False, "error": str(exc)})
                await writer.drain()
        finally:
            with suppress(Exception):
                writer.close()
                await writer.wait_closed()

    return await asyncio.start_server(handle_http, host="127.0.0.1", port=local_port, reuse_address=True)


async def ensure_ddi_mounted_on_lockdown(lc) -> None:
    """Best-effort: check mounted DDI on the Wi-Fi lockdown client and auto-mount if empty."""
    try:
        from pymobiledevice3.services.mobile_image_mounter import MobileImageMounterService, auto_mount

        async with MobileImageMounterService(lc) as mounter:
            imgs = await mounter.lookup_image("Personalized")
            if imgs:
                return
        emit("DISBOT_WIFI_INFO ddi_missing attempting auto-mount over Wi-Fi lockdown...")
        await auto_mount(lc)
        emit("DISBOT_WIFI_INFO ddi auto-mount succeeded")
    except Exception as exc:
        emit(f"DISBOT_WIFI_WARN ddi_check_or_mount={exc}")


async def run_wifi_runner(args: argparse.Namespace) -> int:
    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        with suppress(NotImplementedError):
            loop.add_signal_handler(sig, stop_event.set)

    try:
        pair_record = await read_usbmux_pair_record(args.udid)
    except Exception as exc:
        emit_error("pair_record_missing", f"No local usbmux pair record for {args.udid}: {exc}")
        return 2

    lc_holder: dict[str, Any] = {}

    async def provider_factory() -> TunnelProvider:
        lc = await open_wifi_lockdown_with_retry(args.udid, args.wifi_ip, pair_record)
        lc_holder["lc"] = lc
        if args.mount_ddi_if_needed:
            await ensure_ddi_mounted_on_lockdown(lc)
        proxy = await tunnel_service.CoreDeviceTunnelProxy.create(lc)
        # Enable TCP_NODELAY + 1 MiB socket buffers + TCP keepalive on outer Wi-Fi TLS CoreDeviceProxy socket!
        _tune_writer_socket(getattr(getattr(proxy, "_service", None), "writer", None), enable_keepalive=True)
        return TunnelProvider(proxy, lc)

    try:
        tunnel = UserspaceRsdTunnel(provider_factory=provider_factory)
        async with tunnel as rsd:
            product_version = str(rsd.product_version or "17.0")
            product_major = Version(product_version).major
            emit(
                f"DISBOT_WIFI_TUNNEL_READY address={rsd.service.address[0]} "
                f"port={rsd.service.address[1]} ios={product_version}"
            )

            # Confirm testmanagerd & appservice are exposed in RSD (DDI mounted)
            services = rsd.peer_info.get("Services", {}) if isinstance(rsd.peer_info, dict) else {}
            if "com.apple.dt.testmanagerd.remote" not in services or "com.apple.coredevice.appservice" not in services:
                emit_error(
                    "ddi_missing",
                    "Developer Disk Image services (testmanagerd/appservice) are not present in RSD.",
                )
                return 3

            async with InstallationProxyService(lockdown=rsd) as install_svc:
                apps = await install_svc.get_apps(bundle_identifiers=[args.bundle_id])
                if args.bundle_id not in apps:
                    emit_error("runner_not_installed", f"Runner bundle {args.bundle_id} is not installed on device.")
                    return 4
                runner_app_info = apps[args.bundle_id]

            sid = NSUUID.uuid4()
            int_caps = XCTCapabilities(
                {
                    "XCTIssue capability": 1,
                    "daemon container sandbox extension": 1,
                    "delayed attachment transfer": 1,
                    "expected failure test capability": 1,
                    "request diagnostics for specific devices": 1,
                    "skipped test capability": 1,
                    "test case run configurations": 1,
                    "test iterations": 1,
                    "test timeout capability": 1,
                    "ubiquitous test identifiers": 1,
                }
            )
            xctest_cfg, app_path, target_name = build_xctest_configuration(
                runner_app_info, sid, product_major, int_caps
            )

            env: dict[str, str] = {
                "CA_ASSERT_MAIN_THREAD_TRANSACTIONS": "0",
                "CA_DEBUG_TRANSACTIONS": "0",
                "DYLD_FRAMEWORK_PATH": "/System/Developer/Library/Frameworks",
                "DYLD_LIBRARY_PATH": "/System/Developer/usr/lib",
                "MTC_CRASH_ON_REPORT": "1",
                "NSUnbufferedIO": "YES",
                "OS_ACTIVITY_DT_MODE": "YES",
                "SQLITE_ENABLE_THREAD_ASSERTIONS": "1",
                "XCTestBundlePath": f"{app_path}/PlugIns/{target_name}.xctest",
                "XCTestConfigurationFilePath": "",
                "XCTestManagerVariant": "DDI",
                "XCTestSessionIdentifier": str(sid).upper(),
            }
            if args.protocol == "devicekit":
                env["DEVICEKIT_LISTEN_HOST"] = "::"
                env["DEVICEKIT_LISTEN_PORT"] = str(args.api_device_port)
            elif args.protocol == "wda":
                env["USE_PORT"] = str(args.api_device_port)
                if args.mjpeg_device_port:
                    env["MJPEG_SERVER_PORT"] = str(args.mjpeg_device_port)

            for item in args.env or []:
                if "=" in item:
                    k, v = item.split("=", 1)
                    env[k] = v

            opts = {
                "ActivateSuspended": 1,
                "StartSuspendedKey": 0,
                "__ActivateSuspended": 1,
            }

            servers: list[asyncio.AbstractServer] = []
            launched_pid: Optional[int] = None

            main_tm = _TestManagerProvider(rsd)
            ctrl_tm = _TestManagerProvider(rsd)
            async with main_tm, ctrl_tm:
                main_tm.dtx.ctx["xctest_config"] = xctest_cfg
                ctrl_tm.dtx.ctx["xctest_config"] = xctest_cfg
                test_done = asyncio.Event()
                main_tm.dtx.ctx["test_done_event"] = test_done
                ctrl_tm.dtx.ctx["test_done_event"] = test_done

                async with ProxyIdeToDaemonService(main_tm) as main_proxy:
                    await main_proxy.remote_service._IDE_initiateSessionWithIdentifier_capabilities_(sid, int_caps)

                    async with OpenStdioSocketService(rsd) as stdio:
                        async with AppServiceService(rsd) as app_svc:
                            launch_res = await app_svc.launch_application(
                                bundle_id=args.bundle_id,
                                arguments=[],
                                environment=env,
                                stdio_identifier=stdio.identifier,
                                start_suspended=False,
                                kill_existing=True,
                                extra_options=opts,
                            )
                            launched_pid = int(
                                launch_res["processToken"]["processIdentifier"]
                                if isinstance(launch_res, dict) and "processToken" in launch_res
                                else launch_res["processIdentifier"]
                            )
                            emit(f"DISBOT_WIFI_RUNNER_LAUNCHED pid={launched_pid}")

                            async def pump_stdio() -> None:
                                try:
                                    while True:
                                        chunk = await stdio.read(4096)
                                        if not chunk:
                                            break
                                        text = chunk.decode("utf-8", "replace")
                                        for ln in text.splitlines():
                                            ln_clean = ln.strip()
                                            if ln_clean:
                                                emit(f"[runner-stdio] {ln_clean}")
                                except asyncio.CancelledError:
                                    raise
                                except Exception:
                                    pass

                            stdio_task = asyncio.create_task(pump_stdio())
                            try:
                                async with ProxyIdeToDaemonService(ctrl_tm) as ctrl_proxy:
                                    await ctrl_proxy.remote_service._IDE_initiateControlSessionWithCapabilities_(
                                        XCTCapabilities({})
                                    )
                                    auth = await ctrl_proxy.remote_service._IDE_authorizeTestSessionWithProcessID_(
                                        launched_pid
                                    )
                                    if not auth:
                                        emit_error("launch_failed", f"authorizeTestSession returned {auth!r}")
                                        return 5

                                    async with ProxyIdeToDriverService(main_tm) as driver_ch:
                                        await driver_ch.remote_service.start_executing_test_plan(36)

                                        # Start local TCP forwarders through the userspace IPv6 tunnel!
                                        api_srv = await start_tunnel_port_forwarder(
                                            tunnel, rsd, args.api_local_port, args.api_device_port
                                        )
                                        servers.append(api_srv)
                                        mjpeg_local = args.api_local_port
                                        if (
                                            args.mjpeg_local_port
                                            and args.mjpeg_device_port
                                            and args.mjpeg_local_port != args.api_local_port
                                        ):
                                            mjpeg_srv = await start_tunnel_port_forwarder(
                                                tunnel, rsd, args.mjpeg_local_port, args.mjpeg_device_port
                                            )
                                            servers.append(mjpeg_srv)
                                            mjpeg_local = args.mjpeg_local_port

                                        icons_local = 0
                                        if (
                                            args.icons_local_port
                                            and args.icons_local_port not in (args.api_local_port, mjpeg_local)
                                        ):
                                            icons_srv = await start_in_tunnel_icons_server(
                                                rsd, args.icons_local_port
                                            )
                                            servers.append(icons_srv)
                                            icons_local = args.icons_local_port

                                        emit(
                                            f"DISBOT_WIFI_RUNNER_READY api=127.0.0.1:{args.api_local_port} "
                                            f"mjpeg=127.0.0.1:{mjpeg_local}"
                                            + (f" icons=127.0.0.1:{icons_local}" if icons_local else "")
                                        )

                                        # Run until stopped, test plan finishes, or DTX disconnects
                                        stop_fut = asyncio.create_task(stop_event.wait())
                                        done_fut = asyncio.create_task(test_done.wait())
                                        disc_fut = asyncio.create_task(main_tm.dtx.wait_disconnected())
                                        try:
                                            await asyncio.wait(
                                                {stop_fut, done_fut, disc_fut},
                                                return_when=asyncio.FIRST_COMPLETED,
                                            )
                                        finally:
                                            for f in (stop_fut, done_fut, disc_fut):
                                                f.cancel()
                                                with suppress(asyncio.CancelledError, Exception):
                                                    await f
                            finally:
                                for s in servers:
                                    s.close()
                                    with suppress(Exception):
                                        await s.wait_closed()
                                stdio_task.cancel()
                                with suppress(asyncio.CancelledError, Exception):
                                    await stdio_task
                                if launched_pid is not None:
                                    with suppress(Exception):
                                        await asyncio.wait_for(
                                            app_svc.send_signal_to_process(launched_pid, int(signal.SIGKILL)),
                                            timeout=2.0,
                                        )
            return 0
    except (DeviceHasPasscodeSetError, PasswordRequiredError) as exc:
        emit_error("locked", str(exc))
        return 10
    except AppNotInstalledError as exc:
        emit_error("runner_not_installed", str(exc))
        return 4
    except InvalidServiceError as exc:
        emit_error("ddi_missing", str(exc))
        return 3
    except ConnectionTerminatedError as exc:
        emit_error(classify_error_text(str(exc)), str(exc))
        return 6
    except Exception as exc:
        msg = f"{type(exc).__name__}: {exc}"
        if "Wi-Fi lockdown" in msg or "Connect call failed" in msg or "TimeoutError" in msg:
            emit_error("wifi_unreachable", msg)
            return 7
        emit_error(classify_error_text(msg), msg)
        return 1


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Disbot pure Wi-Fi iOS runner & userspace tunnel")
    p.add_argument("--udid", required=True)
    p.add_argument("--wifi-ip", required=True)
    p.add_argument("--bundle-id", required=True)
    p.add_argument("--protocol", choices=("disbot", "devicekit", "wda"), default="devicekit")
    p.add_argument("--api-local-port", type=int, default=18100)
    p.add_argument("--api-device-port", type=int, default=12004)
    p.add_argument("--mjpeg-local-port", type=int, default=0)
    p.add_argument("--mjpeg-device-port", type=int, default=0)
    p.add_argument("--icons-local-port", type=int, default=0)
    p.add_argument("--env", action="append", default=[])
    p.add_argument("--mount-ddi-if-needed", action="store_true")
    return p.parse_args()


def main() -> None:
    args = parse_args()
    try:
        rc = asyncio.run(run_wifi_runner(args))
    except KeyboardInterrupt:
        rc = 0
    sys.exit(rc)


if __name__ == "__main__":
    main()
