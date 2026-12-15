#!/usr/bin/env python3
"""
Disbot Batch On-Device iOS SpringBoard App Icon Extractor (USB + Pure Wi-Fi).

Opens ONE authenticated lockdownd session (USB or Wi-Fi TCP using the host's
usbmuxd pair record), queries `com.apple.springboardservices` (`getIconPNGData`)
for all requested bundle IDs in a single pass, and atomically caches valid PNGs
into the target directory (`~/.pilot/phone-runner/app-icons/`).
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import logging
import os
import plistlib
import re
import subprocess
import sys
from contextlib import suppress
from pathlib import Path
from typing import Any, Optional

from pymobiledevice3.lockdown import create_using_tcp, create_using_usbmux
from pymobiledevice3.services.springboard import SpringBoardServicesService
from pymobiledevice3.usbmux import create_mux

logging.basicConfig(level=logging.CRITICAL, stream=sys.stderr)
for _noisy in ("pymobiledevice3", "asyncio", "pmd_pytcp", "qh3"):
    logging.getLogger(_noisy).setLevel(logging.CRITICAL)

_SAFE_BUNDLE_RE = re.compile(r"^[A-Za-z0-9._-]{1,180}$")
_PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
_SENTINEL_BUNDLE = "com.disbot.__nonexistent_icon_sentinel__"


def _read_cached_placeholder_hash(out_dir: Path) -> Optional[str]:
    p = out_dir / ".springboard-placeholder.sha256"
    try:
        val = p.read_text(encoding="utf-8").strip()
        return val if len(val) == 64 else None
    except OSError:
        return None


def _write_cached_placeholder_hash(out_dir: Path, digest: str) -> None:
    try:
        p = out_dir / ".springboard-placeholder.sha256"
        p.write_text(digest, encoding="utf-8")
    except OSError:
        pass


def sanitize_bundle_id(bundle_id: str) -> Optional[str]:
    clean = bundle_id.strip()
    if not clean or ".." in clean or clean.startswith(".") or not _SAFE_BUNDLE_RE.match(clean):
        return None
    return clean


def icon_path_for(out_dir: Path, bundle_id: str) -> Path:
    return out_dir / f"{bundle_id}.png"


def is_cached_icon(path: Path) -> bool:
    try:
        return path.is_file() and path.stat().st_size > 64
    except OSError:
        return False


def _list_arp_ipv4_candidates() -> list[str]:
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
            or mac == "ff:ff:ff:ff:ff:ff"
        ):
            continue
        seen.add(ip)
        candidates.append(ip)
    return candidates


async def _probe_tcp_port(ip: str, port: int = 62078, timeout: float = 0.65) -> Optional[str]:
    try:
        _r, w = await asyncio.wait_for(asyncio.open_connection(ip, port), timeout=timeout)
        w.close()
        with suppress(Exception):
            await w.wait_closed()
        return ip
    except Exception:
        return None


async def load_pair_record(udid: str) -> Optional[dict[str, Any]]:
    try:
        mux = await create_mux()
        try:
            pr = await mux.get_pair_record(udid)
            if isinstance(pr, dict) and pr:
                return pr
        finally:
            await mux.close()
    except Exception:
        pass

    # Fallback: Disbot local pair-record cache if present
    fallback = Path.home() / ".pilot" / "phone-runner" / "pair-records" / f"{udid}.plist"
    if fallback.is_file():
        with suppress(Exception):
            with fallback.open("rb") as f:
                pr = plistlib.load(f)
            if isinstance(pr, dict) and pr:
                return pr
    return None


async def try_open_usb_lockdown(udid: str) -> Any:
    try:
        return await asyncio.wait_for(
            create_using_usbmux(serial=udid, autopair=False),
            timeout=2.2,
        )
    except Exception:
        return None


async def try_open_wifi_lockdown(
    udid: str,
    wifi_ip: str,
    pair_record: dict[str, Any],
) -> tuple[Any, Optional[str]]:
    explicit_ip = wifi_ip.strip() if wifi_ip and wifi_ip.strip().lower() != "auto" else ""
    if explicit_ip:
        try:
            lc = await asyncio.wait_for(
                create_using_tcp(
                    hostname=explicit_ip,
                    identifier=udid,
                    pair_record=pair_record,
                    autopair=False,
                ),
                timeout=3.0,
            )
            if str(getattr(lc, "udid", "") or "").lower() == udid.lower():
                return lc, explicit_ip
            with suppress(Exception):
                await lc.close()
        except Exception:
            pass

    candidates = [ip for ip in _list_arp_ipv4_candidates() if ip != explicit_ip]
    if not candidates:
        return None, None
    probed = await asyncio.gather(*(_probe_tcp_port(ip, 62078, 0.65) for ip in candidates))
    live_ips = [ip for ip in probed if ip is not None]
    for ip in live_ips:
        try:
            lc = await asyncio.wait_for(
                create_using_tcp(
                    hostname=ip,
                    identifier=udid,
                    pair_record=pair_record,
                    autopair=False,
                ),
                timeout=3.0,
            )
            if str(getattr(lc, "udid", "") or "").lower() == udid.lower():
                return lc, ip
            with suppress(Exception):
                await lc.close()
        except Exception:
            continue
    return None, None


async def run_batch(args: argparse.Namespace) -> dict[str, Any]:
    out_dir = Path(args.out_dir).expanduser()
    out_dir.mkdir(parents=True, exist_ok=True)

    ordered: list[str] = []
    seen: set[str] = set()
    for raw in args.bundles:
        b = sanitize_bundle_id(raw)
        if b and b not in seen:
            seen.add(b)
            ordered.append(b)

    cached: list[str] = []
    needed: list[str] = []
    for b in ordered:
        if is_cached_icon(icon_path_for(out_dir, b)):
            cached.append(b)
        else:
            needed.append(b)

    if not needed:
        return {"ok": True, "cached": cached, "fetched": [], "missing": [], "wifiIp": None}

    lc = None
    resolved_ip: Optional[str] = None

    if args.usb_first:
        lc = await try_open_usb_lockdown(args.udid)

    if lc is None:
        pair_record = await load_pair_record(args.udid)
        if pair_record:
            lc, resolved_ip = await try_open_wifi_lockdown(args.udid, args.wifi_ip, pair_record)

    if lc is None and not args.usb_first:
        lc = await try_open_usb_lockdown(args.udid)

    if lc is None:
        return {
            "ok": False,
            "error": "device_unreachable",
            "cached": cached,
            "fetched": [],
            "missing": needed,
            "wifiIp": None,
        }

    fetched: list[str] = []
    missing: list[str] = []
    pid = os.getpid()

    try:
        async with SpringBoardServicesService(lockdown=lc) as sb:
            placeholder_sha = _read_cached_placeholder_hash(out_dir)
            if not placeholder_sha:
                with suppress(Exception):
                    sentinel_data = await asyncio.wait_for(
                        sb.get_icon_pngdata(_SENTINEL_BUNDLE), timeout=2.5
                    )
                    if (
                        isinstance(sentinel_data, (bytes, bytearray))
                        and len(sentinel_data) > 64
                        and bytes(sentinel_data[:8]) == _PNG_MAGIC
                    ):
                        placeholder_sha = hashlib.sha256(bytes(sentinel_data)).hexdigest()
                        _write_cached_placeholder_hash(out_dir, placeholder_sha)

            for bundle_id in needed:
                target = icon_path_for(out_dir, bundle_id)
                if is_cached_icon(target):
                    cached.append(bundle_id)
                    continue
                try:
                    data = await asyncio.wait_for(sb.get_icon_pngdata(bundle_id), timeout=3.5)
                    raw = bytes(data) if isinstance(data, (bytes, bytearray)) else b""
                    if len(raw) > 64 and raw[:8] == _PNG_MAGIC:
                        if placeholder_sha and hashlib.sha256(raw).hexdigest() == placeholder_sha:
                            missing.append(bundle_id)
                            continue
                        tmp = out_dir / f".{bundle_id}.{pid}.tmp"
                        tmp.write_bytes(raw)
                        os.replace(tmp, target)
                        fetched.append(bundle_id)
                    else:
                        missing.append(bundle_id)
                except asyncio.TimeoutError:
                    missing.append(bundle_id)
                except Exception as exc:
                    missing.append(bundle_id)
                    # Stop iterating if the underlying lockdown socket died mid-batch
                    low = str(exc).lower()
                    if "terminated" in low or "closed" in low or "reset" in low or "broken pipe" in low:
                        idx = needed.index(bundle_id)
                        missing.extend(needed[idx + 1 :])
                        break
    finally:
        with suppress(Exception):
            await lc.close()

    return {
        "ok": True,
        "cached": cached,
        "fetched": fetched,
        "missing": missing,
        "wifiIp": resolved_ip,
    }


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Disbot batch iOS SpringBoard icon extractor")
    p.add_argument("--udid", required=True)
    p.add_argument("--out-dir", required=True)
    p.add_argument("--wifi-ip", default="auto")
    p.add_argument("--usb-first", action="store_true")
    p.add_argument("--bundles", nargs="+", required=True)
    return p.parse_args()


def main() -> None:
    args = parse_args()
    try:
        result = asyncio.run(run_batch(args))
    except Exception as exc:
        result = {"ok": False, "error": str(exc), "fetched": [], "missing": args.bundles}
    print(json.dumps(result, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
