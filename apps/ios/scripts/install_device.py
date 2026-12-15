#!/usr/bin/env python3
"""
Install Disbot.app onto a real iOS device (over Wi-Fi CoreDevice, pymobiledevice3 Wi-Fi/USB, or disbot-ios USB).

Usage:
  python3 apps/ios/scripts/install_device.py \
    --app apps/ios/build/Device/Disbot.app \
    [--udid <DEVICE_UDID>] \
    [--method auto|devicectl|pmd|usb] \
    [--launch]
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any


REPO_ROOT = Path(__file__).resolve().parents[3]
DISBOT_IOS_BIN = REPO_ROOT / "apps/daemon/native/bin/disbot-ios"
DEVELOPER_DIR = os.environ.get("DEVELOPER_DIR", "/Applications/Xcode.app/Contents/Developer")


def read_app_info(app_path: Path) -> dict[str, Any]:
    info_plist = app_path / "Info.plist"
    if not info_plist.is_file():
        raise FileNotFoundError(f"Missing Info.plist in {app_path}")
    with info_plist.open("rb") as f:
        info = plistlib.load(f)
    embedded = app_path / "embedded.mobileprovision"
    profile_info: dict[str, Any] = {}
    if embedded.is_file():
        raw = subprocess.check_output(["security", "cms", "-D", "-i", str(embedded)])
        pl = plistlib.loads(raw)
        profile_info = {
            "uuid": pl.get("UUID"),
            "name": pl.get("Name"),
            "expiration": str(pl.get("ExpirationDate")),
            "devices": pl.get("ProvisionedDevices") or [],
            "provisions_all": bool(pl.get("ProvisionsAllDevices")),
        }
    return {
        "bundle_id": info.get("CFBundleIdentifier"),
        "display_name": info.get("CFBundleDisplayName") or info.get("CFBundleName"),
        "executable": info.get("CFBundleExecutable"),
        "profile": profile_info,
    }


def find_devicectl_identifier(udid: str) -> tuple[str | None, str | None]:
    env = {**os.environ, "DEVELOPER_DIR": DEVELOPER_DIR}
    with tempfile.NamedTemporaryFile(suffix=".json", delete=False) as tf:
        json_path = tf.name
    try:
        res = subprocess.run(
            ["xcrun", "devicectl", "list", "devices", "--json-output", json_path],
            env=env,
            capture_output=True,
            text=True,
            timeout=20,
        )
        if res.returncode != 0 or not os.path.exists(json_path):
            return None, None
        data = json.loads(Path(json_path).read_text(encoding="utf-8"))
        devices = data.get("result", {}).get("devices", [])
        for dev in devices:
            hw = dev.get("hardwareProperties", {})
            conn = dev.get("connectionProperties", {})
            if udid and hw.get("udid") == udid:
                return dev.get("identifier"), conn.get("tunnelState")
        if not udid:
            for dev in devices:
                hw = dev.get("hardwareProperties", {})
                conn = dev.get("connectionProperties", {})
                if hw.get("platform") == "iOS" and conn.get("pairingState") == "paired":
                    return dev.get("identifier"), conn.get("tunnelState")
        return None, None
    finally:
        try:
            os.unlink(json_path)
        except OSError:
            pass


def autodetect_udid() -> str:
    env = {**os.environ, "DEVELOPER_DIR": DEVELOPER_DIR}
    with tempfile.NamedTemporaryFile(suffix=".json", delete=False) as tf:
        json_path = tf.name
    try:
        res = subprocess.run(
            ["xcrun", "devicectl", "list", "devices", "--json-output", json_path],
            env=env,
            capture_output=True,
            text=True,
            timeout=20,
        )
        if res.returncode != 0 or not os.path.exists(json_path):
            return ""
        data = json.loads(Path(json_path).read_text(encoding="utf-8"))
        for dev in data.get("result", {}).get("devices", []):
            hw = dev.get("hardwareProperties", {})
            conn = dev.get("connectionProperties", {})
            if hw.get("platform") == "iOS" and conn.get("pairingState") == "paired" and hw.get("udid"):
                return str(hw["udid"])
        return ""
    finally:
        try:
            os.unlink(json_path)
        except OSError:
            pass


def install_via_devicectl(app_path: Path, udid: str, launch: bool, bundle_id: str) -> tuple[bool, str]:
    dev_id, tunnel_state = find_devicectl_identifier(udid)
    if not dev_id:
        return False, f"devicectl could not find device with UDID {udid}"
    env = {**os.environ, "DEVELOPER_DIR": DEVELOPER_DIR}
    print(f"[install_device] Using xcrun devicectl (id={dev_id}, tunnelState={tunnel_state})...", flush=True)
    res = subprocess.run(
        ["xcrun", "devicectl", "device", "install", "app", "--device", dev_id, str(app_path)],
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )
    out = (res.stdout + "\n" + res.stderr).strip()
    if res.returncode != 0:
        return False, out
    print(out, flush=True)
    if launch and bundle_id:
        print(f"[install_device] Launching {bundle_id} via devicectl...", flush=True)
        lres = subprocess.run(
            ["xcrun", "devicectl", "device", "process", "launch", "--device", dev_id, bundle_id],
            env=env,
            capture_output=True,
            text=True,
            timeout=30,
        )
        print((lres.stdout + "\n" + lres.stderr).strip(), flush=True)
    return True, out


def install_via_usb_cli(app_path: Path, udid: str) -> tuple[bool, str]:
    if not DISBOT_IOS_BIN.is_file():
        return False, f"disbot-ios binary not found at {DISBOT_IOS_BIN}"
    print(f"[install_device] Using disbot-ios USB install for {udid}...", flush=True)
    res = subprocess.run(
        [str(DISBOT_IOS_BIN), "install", f"--path={app_path}", f"--udid={udid}"],
        capture_output=True,
        text=True,
        timeout=120,
    )
    out = (res.stdout + "\n" + res.stderr).strip()
    return res.returncode == 0, out


async def _install_via_pmd_async(app_path: Path, udid: str, wifi_ip: str | None) -> tuple[bool, str]:
    from pymobiledevice3.lockdown import create_using_usbmux, create_using_tcp
    from pymobiledevice3.services.installation_proxy import InstallationProxyService

    ld = None
    try:
        try:
            ld = await create_using_usbmux(serial=udid, connection_type="USB")
        except Exception:
            if wifi_ip:
                ld = await create_using_tcp(hostname=wifi_ip, autopair=False)
            else:
                ld = await create_using_usbmux(serial=udid)
        async with ld:
            svc = InstallationProxyService(lockdown=ld)
            print(f"[install_device] Installing via pymobiledevice3 InstallationProxyService...", flush=True)
            await svc.install_from_local(str(app_path))
        return True, "pymobiledevice3 InstallationProxyService install succeeded"
    except Exception as exc:
        return False, f"pymobiledevice3 install failed: {exc}"


def main() -> int:
    p = argparse.ArgumentParser(description="Install Disbot.app onto a real iPhone.")
    p.add_argument("--app", default=str(REPO_ROOT / "apps/ios/build/Device/Disbot.app"))
    p.add_argument(
        "--udid",
        default=os.environ.get("IOS_DEVICE_ID") or os.environ.get("DISBOT_IOS_UDID") or "",
        help="Target iOS device UDID (auto-detected via devicectl if omitted)",
    )
    p.add_argument("--wifi-ip", default=None, help="Optional iPhone LAN IP for pymobiledevice3 TCP fallback")
    p.add_argument("--method", choices=["auto", "devicectl", "pmd", "usb"], default="auto")
    p.add_argument("--launch", action="store_true", help="Launch app immediately after install")
    args = p.parse_args()

    if not args.udid:
        args.udid = autodetect_udid()
        if not args.udid:
            print("[install_device] ERROR: Pass --udid <UDID> (or set IOS_DEVICE_ID); no paired iOS device auto-detected.", file=sys.stderr)
            return 2

    app_path = Path(args.app).resolve()
    if not app_path.is_dir():
        print(f"[install_device] ERROR: App bundle not found: {app_path}", file=sys.stderr)
        return 2

    info = read_app_info(app_path)
    bundle_id = str(info.get("bundle_id") or "")
    prof = info.get("profile") or {}
    devices = prof.get("devices") or []
    covers = bool(prof.get("provisions_all")) or (args.udid in devices)

    print(
        f"[install_device] App={app_path.name} | BundleID={bundle_id} | DisplayName={info.get('display_name')} | "
        f"ProfileCoversUDID={covers} | ProfileExp={prof.get('expiration')}",
        flush=True,
    )
    if prof and not covers:
        print(
            f"[install_device] WARNING: Embedded provisioning profile ({prof.get('uuid')}) lists devices {devices}, "
            f"which does NOT include target UDID {args.udid}. iOS installation will be rejected by AMFI/installd until "
            f"{args.udid} is registered on the signing team.",
            file=sys.stderr,
        )

    methods = [args.method] if args.method != "auto" else ["devicectl", "usb", "pmd"]
    errors: list[str] = []

    for m in methods:
        if m == "devicectl":
            ok, msg = install_via_devicectl(app_path, args.udid, args.launch, bundle_id)
        elif m == "usb":
            ok, msg = install_via_usb_cli(app_path, args.udid)
        else:
            ok, msg = asyncio.run(_install_via_pmd_async(app_path, args.udid, args.wifi_ip))
        if ok:
            print(f"[install_device] SUCCESS via {m}!")
            return 0
        errors.append(f"[{m}] {msg}")

    print("[install_device] FAILED across all attempted methods:\n" + "\n".join(errors), file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
