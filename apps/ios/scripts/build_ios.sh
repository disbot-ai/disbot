#!/usr/bin/env bash
# Disbot iOS v1 Zero-Download Build, Provisioning & Codesign Pipeline
# Usage:
#   ./apps/ios/scripts/build_ios.sh simulator
#   ./apps/ios/scripts/build_ios.sh appstore [--bundle-id <id>]
#   ./apps/ios/scripts/build_ios.sh consumer-device [--udid <UDID>] [--profile <path.mobileprovision>] [--identity "<name>"] [--bundle-id <id>] [--team <TEAMID>] [--refresh-profile]
#   ./apps/ios/scripts/build_ios.sh device [--udid <UDID>] [--profile <path.mobileprovision>] [--identity "<name>"] [--bundle-id <id>] [--team <TEAMID>] [--refresh-profile]

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IOS_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$IOS_ROOT/../.." && pwd)"

export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
TEAM_ID="${DEVELOPMENT_TEAM:-${DISBOT_IOS_TEAM:-}}"
SIGN_IDENTITY="${DISBOT_IOS_IDENTITY:-}"
TARGET_UDID="${IOS_DEVICE_ID:-${DISBOT_IOS_UDID:-}}"
DEVICE_BUNDLE_ID="${DISBOT_IOS_BUNDLE_ID:-com.disbot.ios}"
APPSTORE_BUNDLE_ID="${DISBOT_APPSTORE_BUNDLE_ID:-com.disbot.ios}"
SIM_BUNDLE_ID="com.disbot.ios"
EXPLICIT_PROFILE=""
REFRESH_PROFILE="0"

MODE="${1:-}"
if [[ -z "$MODE" || ( "$MODE" != "simulator" && "$MODE" != "device" && "$MODE" != "consumer-device" && "$MODE" != "appstore" ) ]]; then
  echo "Usage: $0 <simulator|appstore|consumer-device|device> [--udid <UDID>] [--profile <path>] [--identity <name>] [--bundle-id <id>] [--team <TEAMID>] [--refresh-profile]" >&2
  exit 2
fi
shift || true

while [[ $# -gt 0 ]]; do
  case "$1" in
    --udid)
      TARGET_UDID="$2"; shift 2 ;;
    --profile)
      EXPLICIT_PROFILE="$2"; shift 2 ;;
    --identity)
      SIGN_IDENTITY="$2"; shift 2 ;;
    --bundle-id)
      DEVICE_BUNDLE_ID="$2"
      APPSTORE_BUNDLE_ID="$2"
      shift 2 ;;
    --team)
      TEAM_ID="$2"; shift 2 ;;
    --refresh-profile)
      REFRESH_PROFILE="1"; shift 1 ;;
    *)
      echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

# Collect Swift source files cleanly
APP_SOURCES=()
for dir in "$IOS_ROOT/Sources/Core" "$IOS_ROOT/Sources/Views" "$IOS_ROOT/Sources/AppEntry"; do
  if [[ -d "$dir" ]]; then
    while IFS= read -r -d '' f; do
      APP_SOURCES+=("$f")
    done < <(find "$dir" -maxdepth 2 -name "*.swift" -print0 | sort -z)
  fi
done

if [[ ${#APP_SOURCES[@]} -eq 0 ]]; then
  echo "[build_ios] ERROR: No Swift source files found under $IOS_ROOT/Sources/{Core,Views,AppEntry}" >&2
  exit 1
fi

echo "[build_ios] Mode=$MODE | Swift files=${#APP_SOURCES[@]} | DEVELOPER_DIR=$DEVELOPER_DIR"

copy_app_icons() {
  local app_dir="$1"
  local res_dir="$IOS_ROOT/Resources"
  if [[ -d "$res_dir" ]]; then
    for png in "$res_dir"/AppIcon*.png; do
      if [[ -f "$png" ]]; then
        cp -f "$png" "$app_dir/"
      fi
    done
  fi
}

build_broadcast_extension() {
  local sdk_name="$1"
  local sdk_path="$2"
  local target_triple="$3"
  local platform_name="$4"
  local app_bundle_id="$5"
  local app_dir="$6"
  local sign_id="$7"
  local ext_profile_path="${8:-}"
  local obj_work_dir="${9:-}"

  local ext_src="$IOS_ROOT/BroadcastExtension/SampleHandler.swift"
  local ext_plist="$IOS_ROOT/Config/Info-BroadcastExtension.plist"
  if [[ ! -f "$ext_src" || ! -f "$ext_plist" ]]; then
    echo "[build_ios] WARNING: BroadcastExtension source or plist missing; skipping DisbotBroadcast.appex" >&2
    return 0
  fi

  local ext_name="DisbotBroadcast"
  local ext_dir="$app_dir/PlugIns/${ext_name}.appex"
  local ext_bundle_id="${app_bundle_id}.broadcast"
  mkdir -p "$ext_dir"

  echo "[build_ios] Compiling ReplayKit extension (${ext_name}.appex) for ${target_triple} (${ext_bundle_id})..."
  xcrun --sdk "$sdk_name" swiftc \
    -target "$target_triple" \
    -sdk "$sdk_path" \
    -module-name "$ext_name" \
    -application-extension \
    -parse-as-library \
    -O \
    -Xlinker -e -Xlinker _NSExtensionMain \
    -Xlinker -rpath -Xlinker @executable_path/Frameworks \
    -Xlinker -rpath -Xlinker @executable_path/../../Frameworks \
    -framework Foundation \
    -framework UIKit \
    -framework ReplayKit \
    -framework Network \
    -framework CoreImage \
    -framework CoreMedia \
    -framework CoreVideo \
    -framework CoreGraphics \
    -framework ImageIO \
    -framework UniformTypeIdentifiers \
    "$ext_src" \
    -o "$ext_dir/$ext_name"

  cp -f "$ext_plist" "$ext_dir/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $ext_bundle_id" "$ext_dir/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleExecutable $ext_name" "$ext_dir/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleName $ext_name" "$ext_dir/Info.plist"
  /usr/libexec/PlistBuddy -c "Delete :CFBundleSupportedPlatforms" "$ext_dir/Info.plist" 2>/dev/null || true
  /usr/libexec/PlistBuddy -c "Add :CFBundleSupportedPlatforms array" "$ext_dir/Info.plist"
  /usr/libexec/PlistBuddy -c "Add :CFBundleSupportedPlatforms:0 string $platform_name" "$ext_dir/Info.plist"
  printf 'XPC!????' > "$ext_dir/PkgInfo"

  xattr -cr "$ext_dir" 2>/dev/null || true
  find "$ext_dir" -name "._*" -delete 2>/dev/null || true

  if [[ -n "$ext_profile_path" && -f "$ext_profile_path" && -n "$obj_work_dir" ]]; then
    cp -f "$ext_profile_path" "$ext_dir/embedded.mobileprovision"
    local ext_ent="$obj_work_dir/broadcast-entitlements.plist"
    python3 - "$ext_profile_path" "$ext_bundle_id" "$ext_ent" <<'PY'
import plistlib, subprocess, sys
prof_path, bundle_id, out_path = sys.argv[1], sys.argv[2], sys.argv[3]
raw = subprocess.check_output(["security", "cms", "-D", "-i", prof_path])
pl = plistlib.loads(raw)
ent = dict(pl.get("Entitlements") or {})
team = (pl.get("TeamIdentifier") or [""])[0]
if team and bundle_id:
    app_id = f"{team}.{bundle_id}"
    ent["application-identifier"] = app_id
    ent["com.apple.developer.team-identifier"] = team
    ent["keychain-access-groups"] = [app_id]
ent["get-task-allow"] = True
with open(out_path, "wb") as f:
    plistlib.dump(ent, f)
PY
    codesign --force --sign "$sign_id" --entitlements "$ext_ent" --timestamp=none --generate-entitlement-der "$ext_dir"
  else
    codesign --force --sign "$sign_id" --timestamp=none "$ext_dir"
  fi
}

# ==============================================================================
# MODE 1: SIMULATOR (arm64-apple-ios17.0-simulator, pure App Store client — NO XCTest)
# ==============================================================================
if [[ "$MODE" == "simulator" ]]; then
  SIM_SDK="$(xcrun --sdk iphonesimulator --show-sdk-path)"
  OUT_DIR="$IOS_ROOT/build/Simulator"
  APP_DIR="$OUT_DIR/Disbot.app"
  EXEC_NAME="Disbot"

  rm -rf "$APP_DIR"
  mkdir -p "$APP_DIR"

  echo "[build_ios] Compiling Disbot.app for arm64-apple-ios17.0-simulator (SDK: $(basename "$SIM_SDK"))..."
  xcrun --sdk iphonesimulator swiftc \
    -target arm64-apple-ios17.0-simulator \
    -sdk "$SIM_SDK" \
    -module-name DisbotIOS \
    -O \
    -Xlinker -rpath -Xlinker @executable_path/Frameworks \
    -framework SwiftUI \
    -framework UIKit \
    -framework Foundation \
    -framework AVFoundation \
    -framework AVKit \
    -framework CoreMedia \
    -framework CoreVideo \
    -framework CoreImage \
    -framework CoreGraphics \
    -framework QuartzCore \
    -framework Network \
    -framework ReplayKit \
    -framework Combine \
    "${APP_SOURCES[@]}" \
    -o "$APP_DIR/$EXEC_NAME"

  cp -f "$IOS_ROOT/Config/Info-App.plist" "$APP_DIR/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $SIM_BUNDLE_ID" "$APP_DIR/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleExecutable $EXEC_NAME" "$APP_DIR/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName Disbot" "$APP_DIR/Info.plist"
  /usr/libexec/PlistBuddy -c "Add :CFBundleSupportedPlatforms array" "$APP_DIR/Info.plist" 2>/dev/null || true
  /usr/libexec/PlistBuddy -c "Delete :CFBundleSupportedPlatforms" "$APP_DIR/Info.plist" 2>/dev/null || true
  /usr/libexec/PlistBuddy -c "Add :CFBundleSupportedPlatforms array" "$APP_DIR/Info.plist"
  /usr/libexec/PlistBuddy -c "Add :CFBundleSupportedPlatforms:0 string iPhoneSimulator" "$APP_DIR/Info.plist"
  printf 'APPL????' > "$APP_DIR/PkgInfo"
  copy_app_icons "$APP_DIR"

  build_broadcast_extension iphonesimulator "$SIM_SDK" "arm64-apple-ios17.0-simulator" "iPhoneSimulator" "$SIM_BUNDLE_ID" "$APP_DIR" "-"

  codesign --force --sign - --timestamp=none "$APP_DIR"
  codesign --verify --deep --strict "$APP_DIR"

  echo "[build_ios] Simulator build OK -> $APP_DIR"
  file "$APP_DIR/$EXEC_NAME"
  file "$APP_DIR/PlugIns/DisbotBroadcast.appex/DisbotBroadcast"
  exit 0
fi

# ==============================================================================
# MODE 1B: APPSTORE (arm64-apple-ios17.0, 100% App Store / TestFlight compliant —
# ZERO PlugIns/*.xctest, ZERO XCTest frameworks, ZERO -D DISBOT_EMBED_RUNNER!)
# ==============================================================================
if [[ "$MODE" == "appstore" ]]; then
  IOS_SDK="$(xcrun --sdk iphoneos --show-sdk-path)"
  OUT_DIR="$IOS_ROOT/build/AppStore"
  APP_DIR="$OUT_DIR/Disbot.app"
  EXEC_NAME="Disbot"

  rm -rf "$APP_DIR"
  mkdir -p "$APP_DIR"

  echo "[build_ios] Compiling pure App Store Disbot.app (arm64-apple-ios17.0, NO XCTest)..."
  xcrun --sdk iphoneos swiftc \
    -target arm64-apple-ios17.0 \
    -sdk "$IOS_SDK" \
    -module-name DisbotIOS \
    -O \
    -Xlinker -rpath -Xlinker @executable_path/Frameworks \
    -framework SwiftUI \
    -framework UIKit \
    -framework Foundation \
    -framework AVFoundation \
    -framework AVKit \
    -framework CoreMedia \
    -framework CoreVideo \
    -framework CoreImage \
    -framework CoreGraphics \
    -framework QuartzCore \
    -framework Network \
    -framework ReplayKit \
    -framework Combine \
    "${APP_SOURCES[@]}" \
    -o "$APP_DIR/$EXEC_NAME"

  cp -f "$IOS_ROOT/Config/Info-App.plist" "$APP_DIR/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $APPSTORE_BUNDLE_ID" "$APP_DIR/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleExecutable $EXEC_NAME" "$APP_DIR/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName Disbot" "$APP_DIR/Info.plist"
  /usr/libexec/PlistBuddy -c "Delete :CFBundleSupportedPlatforms" "$APP_DIR/Info.plist" 2>/dev/null || true
  /usr/libexec/PlistBuddy -c "Add :CFBundleSupportedPlatforms array" "$APP_DIR/Info.plist"
  /usr/libexec/PlistBuddy -c "Add :CFBundleSupportedPlatforms:0 string iPhoneOS" "$APP_DIR/Info.plist"
  printf 'APPL????' > "$APP_DIR/PkgInfo"
  copy_app_icons "$APP_DIR"

  build_broadcast_extension iphoneos "$IOS_SDK" "arm64-apple-ios17.0" "iPhoneOS" "$APPSTORE_BUNDLE_ID" "$APP_DIR" "-"

  xattr -cr "$APP_DIR" 2>/dev/null || true
  find "$APP_DIR" -name "._*" -delete 2>/dev/null || true
  codesign --force --sign - --timestamp=none "$APP_DIR"
  codesign --verify --deep --strict "$APP_DIR"

  echo "[build_ios] AppStore-compliant build OK -> $APP_DIR (0 XCTest symbols/plugins)"
  file "$APP_DIR/$EXEC_NAME"
  file "$APP_DIR/PlugIns/DisbotBroadcast.appex/DisbotBroadcast"
  exit 0
fi

# ==============================================================================
# MODE 2: REAL DEVICE (`device` = All-in-One with XCTest; `consumer-device` = Pure Consumer + ReplayKit)
# ==============================================================================
IOS_SDK="$(xcrun --sdk iphoneos --show-sdk-path)"
IOS_PLATFORM="$DEVELOPER_DIR/Platforms/iPhoneOS.platform"
IS_CONSUMER_DEVICE="0"
if [[ "$MODE" == "consumer-device" ]]; then
  IS_CONSUMER_DEVICE="1"
  OUT_DIR="$IOS_ROOT/build/ConsumerDevice"
  EXEC_NAME="Disbot"
else
  OUT_DIR="$IOS_ROOT/build/Device"
  EXEC_NAME="DisbotRunnerUITests-Runner"
fi
OBJ_DIR="$OUT_DIR/obj"
APP_DIR="$OUT_DIR/Disbot.app"
PLUGIN_NAME="DisbotRunnerUITests"
PLUGIN_DIR="$APP_DIR/PlugIns/${PLUGIN_NAME}.xctest"
FRAMEWORKS_DIR="$APP_DIR/Frameworks"

rm -rf "$APP_DIR" "$OBJ_DIR"
mkdir -p "$APP_DIR" "$OBJ_DIR"
if [[ "$IS_CONSUMER_DEVICE" == "0" ]]; then
  mkdir -p "$PLUGIN_DIR" "$FRAMEWORKS_DIR"
fi

# 1. Resolve or mint a valid non-expired .mobileprovision (preferring profiles covering TARGET_UDID + matching local Keychain cert)
resolve_profile() {
  python3 - "$EXPLICIT_PROFILE" "$TARGET_UDID" "$DEVICE_BUNDLE_ID" "$TEAM_ID" <<'PY'
import glob, hashlib, os, plistlib, re, subprocess, sys
from datetime import datetime, timezone

explicit, target_udid, desired_bundle, preferred_team = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]

# Discover valid local codesigning identity SHA-1 hashes from Keychain
id_out = subprocess.check_output(["security", "find-identity", "-v", "-p", "codesigning"], text=True)
local_certs = {}
for line in id_out.splitlines():
    m = re.search(r"\)\s+([0-9A-Fa-f]{40})\s+\"([^\"]+)\"", line)
    if m:
        local_certs[m.group(1).upper()] = m.group(2)

candidates = []
if explicit and os.path.isfile(explicit):
    candidates.append(explicit)
else:
    search_dirs = [
        os.path.expanduser("~/.pilot/phone-runner/profiles"),
        os.path.expanduser("~/Library/Developer/Xcode/UserData/Provisioning Profiles"),
        os.path.expanduser("~/Library/MobileDevice/Provisioning Profiles"),
    ]
    for d in search_dirs:
        if os.path.isdir(d):
            candidates.extend(sorted(glob.glob(os.path.join(d, "*.mobileprovision"))))

now = datetime.now(timezone.utc)
scored = []
for p in candidates:
    try:
        raw = subprocess.check_output(["security", "cms", "-D", "-i", p], stderr=subprocess.DEVNULL)
        pl = plistlib.loads(raw)
        exp = pl.get("ExpirationDate")
        if exp is None:
            continue
        if exp.tzinfo is None:
            exp = exp.replace(tzinfo=timezone.utc)
        if exp <= now:
            continue
        matched_sha = ""
        for cert_der in (pl.get("DeveloperCertificates") or []):
            sha = hashlib.sha1(cert_der).hexdigest().upper()
            if sha in local_certs:
                matched_sha = sha
                break
        if not matched_sha:
            continue
        ent = pl.get("Entitlements", {})
        app_id = str(ent.get("application-identifier", ""))
        team_ids = pl.get("TeamIdentifier") or []
        team = team_ids[0] if team_ids else ""
        bundle_pat = app_id[len(team) + 1:] if team and app_id.startswith(team + ".") else app_id
        devs = pl.get("ProvisionedDevices") or []
        has_udid = bool(pl.get("ProvisionsAllDevices")) or (target_udid in devs)
        team_match = (not preferred_team) or (team == preferred_team)
        is_exact = (bundle_pat == desired_bundle)
        is_disbot = ("disbot" in bundle_pat.lower())
        is_wild = (bundle_pat == "*" or bundle_pat.endswith(".*"))
        score = (
            2000 if has_udid else 0,
            500 if team_match else 0,
            200 if is_exact else (150 if is_wild else (120 if is_disbot else 0)),
            int(exp.timestamp()),
        )
        scored.append((score, has_udid, p, bundle_pat, pl.get("UUID", ""), exp.isoformat(), matched_sha, team))
    except Exception:
        continue

if not scored:
    sys.exit(1)

scored.sort(key=lambda x: x[0], reverse=True)
best = scored[0]
print(f"{best[2]}|{best[3]}|{best[4]}|{1 if best[1] else 0}|{best[5]}|{best[6]}|{best[7]}")
PY
}

PROFILE_INFO="$(resolve_profile || true)"
PROFILE_PATH=""
PROFILE_BUNDLE_PAT=""
PROFILE_UUID=""
PROFILE_HAS_UDID="0"
PROFILE_EXP=""
PROFILE_CERT_SHA=""
PROFILE_TEAM=""

if [[ -n "$PROFILE_INFO" ]]; then
  IFS='|' read -r PROFILE_PATH PROFILE_BUNDLE_PAT PROFILE_UUID PROFILE_HAS_UDID PROFILE_EXP PROFILE_CERT_SHA PROFILE_TEAM <<< "$PROFILE_INFO"
fi

# If refreshing or no matching profile for TEAM_ID / TARGET_UDID exists yet, mint via ProvisioningStub.xcodeproj
if [[ "$REFRESH_PROFILE" == "1" || -z "$PROFILE_PATH" || "$PROFILE_HAS_UDID" != "1" ]]; then
  STUB_PROJ="$IOS_ROOT/Config/ProvisioningStub/ProvisioningStub.xcodeproj"
  if [[ -d "$STUB_PROJ" && -z "$EXPLICIT_PROFILE" ]]; then
    # When --refresh-profile is requested or no profile exists at all, ask Xcode to refresh from Apple Portal
    if [[ "$REFRESH_PROFILE" == "1" || -z "$PROFILE_PATH" ]]; then
      # If refreshing because cached profile lacks TARGET_UDID, move stale cached profile aside so Xcode contacts Apple Portal
      STALE_BACKUP=""
      if [[ "$REFRESH_PROFILE" == "1" && "$PROFILE_HAS_UDID" != "1" && -n "$PROFILE_PATH" && -f "$PROFILE_PATH" ]]; then
        STALE_BACKUP="/tmp/disbot-stale-prof-$$.mobileprovision"
        mv "$PROFILE_PATH" "$STALE_BACKUP"
        # Also remove any duplicate copy under ~/.pilot/phone-runner/profiles
        if [[ -n "$PROFILE_UUID" && -f "$HOME/.pilot/phone-runner/profiles/${PROFILE_UUID}.mobileprovision" ]]; then
          rm -f "$HOME/.pilot/phone-runner/profiles/${PROFILE_UUID}.mobileprovision"
        fi
      fi
      echo "[build_ios] Minting/refreshing Apple Team Provisioning Profile (team=$TEAM_ID, bundle=$DEVICE_BUNDLE_ID)..."
      STUB_BUILD="$IOS_ROOT/build/ProvisionStub"
      /Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild \
        -project "$STUB_PROJ" \
        -target DisbotProvisionStub \
        -configuration Debug \
        -sdk iphoneos \
        -allowProvisioningUpdates \
        -allowProvisioningDeviceRegistration \
        DEVELOPMENT_TEAM="$TEAM_ID" \
        PRODUCT_BUNDLE_IDENTIFIER="$DEVICE_BUNDLE_ID" \
        CODE_SIGN_STYLE=Automatic \
        CODE_SIGN_IDENTITY="Apple Development" \
        SYMROOT="$STUB_BUILD/sym" \
        OBJROOT="$STUB_BUILD/obj" \
        build >/dev/null 2>&1 || true

      STUB_EMBED="$STUB_BUILD/sym/Debug-iphoneos/DisbotProvisionStub.app/embedded.mobileprovision"
      if [[ -f "$STUB_EMBED" ]]; then
        mkdir -p "$HOME/.pilot/phone-runner/profiles"
        STUB_UUID="$(python3 -c 'import subprocess, plistlib, sys; print(plistlib.loads(subprocess.check_output(["security", "cms", "-D", "-i", sys.argv[1]])).get("UUID", "disbot"))' "$STUB_EMBED")"
        cp -f "$STUB_EMBED" "$HOME/.pilot/phone-runner/profiles/${STUB_UUID}.mobileprovision"
        [[ -n "$STALE_BACKUP" ]] && rm -f "$STALE_BACKUP"
      elif [[ -n "$STALE_BACKUP" && -f "$STALE_BACKUP" ]]; then
        mv "$STALE_BACKUP" "$PROFILE_PATH"
      fi
      PROFILE_INFO="$(resolve_profile || true)"
      if [[ -n "$PROFILE_INFO" ]]; then
        IFS='|' read -r PROFILE_PATH PROFILE_BUNDLE_PAT PROFILE_UUID PROFILE_HAS_UDID PROFILE_EXP PROFILE_CERT_SHA PROFILE_TEAM <<< "$PROFILE_INFO"
      fi
    fi
  fi
fi

if [[ -z "$PROFILE_PATH" || ! -f "$PROFILE_PATH" ]]; then
  echo "[build_ios] ERROR: No valid non-expired .mobileprovision with a matching Keychain identity found." >&2
  exit 1
fi

if [[ -z "$SIGN_IDENTITY" && -n "$PROFILE_CERT_SHA" ]]; then
  SIGN_IDENTITY="$PROFILE_CERT_SHA"
fi

# Resolve effective CFBundleIdentifier from the chosen profile
EFFECTIVE_BUNDLE_ID="$DEVICE_BUNDLE_ID"
if [[ "$PROFILE_BUNDLE_PAT" == "*" ]]; then
  EFFECTIVE_BUNDLE_ID="com.disbot.ios"
elif [[ "$PROFILE_BUNDLE_PAT" != *.*\* && -n "$PROFILE_BUNDLE_PAT" ]]; then
  EFFECTIVE_BUNDLE_ID="$PROFILE_BUNDLE_PAT"
fi

echo "[build_ios] Using profile: $(basename "$PROFILE_PATH") | team=$PROFILE_TEAM | bundleId=$EFFECTIVE_BUNDLE_ID | cert=$SIGN_IDENTITY | coversTargetUDID=$PROFILE_HAS_UDID | exp=$PROFILE_EXP"
if [[ "$PROFILE_HAS_UDID" != "1" ]]; then
  echo "[build_ios] WARNING: Provisioning profile does NOT list target UDID $TARGET_UDID yet (Apple Personal Team portal currently has other registered devices). Build & codesign will succeed, but real-device installation on $TARGET_UDID requires registering $TARGET_UDID on Team $TEAM_ID." >&2
fi

# 2. Compile main Disbot app binary (arm64-apple-ios17.0)
SWIFT_EXTRA_FLAGS=()
if [[ "$IS_CONSUMER_DEVICE" == "0" ]]; then
  SWIFT_EXTRA_FLAGS+=(-D DISBOT_EMBED_RUNNER)
  echo "[build_ios] Compiling Disbot.app main executable ($EXEC_NAME) for arm64-apple-ios17.0 (-D DISBOT_EMBED_RUNNER)..."
else
  echo "[build_ios] Compiling pure Consumer Disbot.app ($EXEC_NAME) for arm64-apple-ios17.0 (NO XCTest)..."
fi
xcrun --sdk iphoneos swiftc \
  -target arm64-apple-ios17.0 \
  -sdk "$IOS_SDK" \
  -module-name DisbotIOS \
  ${SWIFT_EXTRA_FLAGS[@]+"${SWIFT_EXTRA_FLAGS[@]}"} \
  -O \
  -Xlinker -rpath -Xlinker @executable_path/Frameworks \
  -Xlinker -rpath -Xlinker /System/Developer/Library/Frameworks \
  -Xlinker -rpath -Xlinker /System/Developer/usr/lib \
  -Xlinker -rpath -Xlinker /Developer/Library/Frameworks \
  -Xlinker -rpath -Xlinker /Developer/usr/lib \
  -framework SwiftUI \
  -framework UIKit \
  -framework Foundation \
  -framework AVFoundation \
  -framework AVKit \
  -framework CoreMedia \
  -framework CoreVideo \
  -framework CoreImage \
  -framework CoreGraphics \
  -framework QuartzCore \
  -framework Network \
  -framework ReplayKit \
  -framework Combine \
  "${APP_SOURCES[@]}" \
  -o "$APP_DIR/$EXEC_NAME"

# 3. Compile embedded RunnerPlugin (PlugIns/DisbotRunnerUITests.xctest) ONLY in `device` mode
if [[ "$IS_CONSUMER_DEVICE" == "0" ]]; then
PLUGIN_SOURCES=()
if [[ -d "$IOS_ROOT/RunnerPlugin" ]]; then
  while IFS= read -r -d '' f; do
    PLUGIN_SOURCES+=("$f")
  done < <(find "$IOS_ROOT/RunnerPlugin" -maxdepth 2 -name "*.swift" -print0 | sort -z)
fi

if [[ ${#PLUGIN_SOURCES[@]} -gt 0 ]]; then
  echo "[build_ios] Compiling embedded RunnerPlugin (${#PLUGIN_SOURCES[@]} files) -> PlugIns/${PLUGIN_NAME}.xctest..."
  xcrun --sdk iphoneos swiftc \
    -target arm64-apple-ios17.0 \
    -sdk "$IOS_SDK" \
    -F "$IOS_PLATFORM/Developer/Library/Frameworks" \
    -I "$IOS_PLATFORM/Developer/usr/lib" \
    -module-name "$PLUGIN_NAME" \
    -parse-as-library \
    -O \
    -emit-object \
    "${PLUGIN_SOURCES[@]}" \
    -o "$OBJ_DIR/${PLUGIN_NAME}.o"

  xcrun --sdk iphoneos clang \
    -target arm64-apple-ios17.0 \
    -isysroot "$IOS_SDK" \
    -bundle \
    -F "$IOS_PLATFORM/Developer/Library/Frameworks" \
    -L "$IOS_PLATFORM/Developer/usr/lib" \
    -L "$DEVELOPER_DIR/Toolchains/XcodeDefault.xctoolchain/usr/lib/swift/iphoneos" \
    -L /usr/lib/swift \
    -fobjc-link-runtime \
    -Xlinker -rpath -Xlinker @executable_path/Frameworks \
    -Xlinker -rpath -Xlinker @loader_path/Frameworks \
    -Xlinker -rpath -Xlinker /usr/lib/swift \
    -framework XCTest \
    -framework XCUIAutomation \
    -framework UIKit \
    -framework Foundation \
    -framework CoreGraphics \
    -framework UniformTypeIdentifiers \
    -lXCTestSwiftSupport \
    "$OBJ_DIR/${PLUGIN_NAME}.o" \
    -o "$PLUGIN_DIR/$PLUGIN_NAME"

  cp -f "$IOS_ROOT/Config/Info-RunnerPlugin.plist" "$PLUGIN_DIR/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier ${EFFECTIVE_BUNDLE_ID}.uitests" "$PLUGIN_DIR/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleExecutable ${PLUGIN_NAME}" "$PLUGIN_DIR/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleName ${PLUGIN_NAME}" "$PLUGIN_DIR/Info.plist"
else
  echo "[build_ios] WARNING: No Swift files found under $IOS_ROOT/RunnerPlugin; skipping embedded xctest plugin." >&2
  rm -rf "$PLUGIN_DIR"
fi

# 4. Embed required XCTest frameworks & dylibs into Disbot.app/Frameworks
PREBUILT_FW_DIR="$REPO_ROOT/apps/daemon/native/phone-runner/prebuilt/DisbotPhoneRunner-Runner.app/Frameworks"
if [[ -d "$PREBUILT_FW_DIR" ]]; then
  echo "[build_ios] Embedding XCTest frameworks from prebuilt DisbotPhoneRunner..."
  cp -R "$PREBUILT_FW_DIR"/* "$FRAMEWORKS_DIR/"
else
  echo "[build_ios] Embedding XCTest frameworks from iPhoneOS.platform..."
  for fw in XCTest.framework XCUIAutomation.framework Testing.framework; do
    [[ -d "$IOS_PLATFORM/Developer/Library/Frameworks/$fw" ]] && cp -R "$IOS_PLATFORM/Developer/Library/Frameworks/$fw" "$FRAMEWORKS_DIR/"
  done
  for fw in XCTestCore.framework XCTAutomationSupport.framework XCUnit.framework XCTestSupport.framework; do
    [[ -d "$IOS_PLATFORM/Developer/Library/PrivateFrameworks/$fw" ]] && cp -R "$IOS_PLATFORM/Developer/Library/PrivateFrameworks/$fw" "$FRAMEWORKS_DIR/"
  done
  for dylib in libXCTestSwiftSupport.dylib libXCTestBundleInject.dylib; do
    [[ -f "$IOS_PLATFORM/Developer/usr/lib/$dylib" ]] && cp -f "$IOS_PLATFORM/Developer/usr/lib/$dylib" "$FRAMEWORKS_DIR/"
  done
fi
fi

# 5. Populate Info.plist, PkgInfo, App Icons, embedded.mobileprovision
cp -f "$IOS_ROOT/Config/Info-App.plist" "$APP_DIR/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $EFFECTIVE_BUNDLE_ID" "$APP_DIR/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleExecutable $EXEC_NAME" "$APP_DIR/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName Disbot" "$APP_DIR/Info.plist"
/usr/libexec/PlistBuddy -c "Delete :CFBundleSupportedPlatforms" "$APP_DIR/Info.plist" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Add :CFBundleSupportedPlatforms array" "$APP_DIR/Info.plist"
/usr/libexec/PlistBuddy -c "Add :CFBundleSupportedPlatforms:0 string iPhoneOS" "$APP_DIR/Info.plist"
printf 'APPL????' > "$APP_DIR/PkgInfo"
copy_app_icons "$APP_DIR"
cp -f "$PROFILE_PATH" "$APP_DIR/embedded.mobileprovision"

# 6. Extract exact Entitlements from embedded.mobileprovision
ENT_OUT="$OBJ_DIR/entitlements.plist"
python3 - "$PROFILE_PATH" "$EFFECTIVE_BUNDLE_ID" "$ENT_OUT" <<'PY'
import plistlib, subprocess, sys
prof_path, bundle_id, out_path = sys.argv[1], sys.argv[2], sys.argv[3]
raw = subprocess.check_output(["security", "cms", "-D", "-i", prof_path])
pl = plistlib.loads(raw)
ent = dict(pl.get("Entitlements") or {})
team = (pl.get("TeamIdentifier") or [""])[0]
if team and bundle_id:
    app_id = f"{team}.{bundle_id}"
    ent["application-identifier"] = app_id
    ent["com.apple.developer.team-identifier"] = team
    ent["keychain-access-groups"] = [app_id]
ent["get-task-allow"] = True
with open(out_path, "wb") as f:
    plistlib.dump(ent, f)
PY

# Strip extended attributes / AppleDouble files before codesign
xattr -cr "$APP_DIR" 2>/dev/null || true
find "$APP_DIR" -name "._*" -delete 2>/dev/null || true

# 7. Codesign inside-out: Frameworks/dylibs -> PlugIns/*.xctest -> PlugIns/DisbotBroadcast.appex (with its own mobileprovision + DER entitlements) -> Disbot.app
echo "[build_ios] Codesigning Frameworks, PlugIns, and Disbot.app with \"$SIGN_IDENTITY\"..."
if [[ -d "$FRAMEWORKS_DIR" ]]; then
  for item in "$FRAMEWORKS_DIR"/*.dylib "$FRAMEWORKS_DIR"/*.framework; do
    [[ -e "$item" ]] || continue
    codesign --force --sign "$SIGN_IDENTITY" --timestamp=none "$item"
  done
fi

if [[ -d "$PLUGIN_DIR" ]]; then
  codesign --force --sign "$SIGN_IDENTITY" --timestamp=none "$PLUGIN_DIR"
fi

# Resolve matching .mobileprovision for PlugIns/DisbotBroadcast.appex
EXT_PROFILE_PATH="$PROFILE_PATH"
if [[ "$PROFILE_BUNDLE_PAT" != "*" && "$PROFILE_BUNDLE_PAT" != *.*\* ]]; then
  EXT_DESIRED_ID="${EFFECTIVE_BUNDLE_ID}.broadcast"
  EXT_FOUND="$(DEVICE_BUNDLE_ID="$EXT_DESIRED_ID" resolve_profile || true)"
  if [[ -n "$EXT_FOUND" ]]; then
    IFS='|' read -r EXT_P _ _ _ _ _ _ <<< "$EXT_FOUND"
    [[ -f "$EXT_P" ]] && EXT_PROFILE_PATH="$EXT_P"
  fi
fi

# 7B. Build & embed ReplayKit Broadcast Upload Extension (PlugIns/DisbotBroadcast.appex) with matching mobileprovision & DER entitlements
build_broadcast_extension iphoneos "$IOS_SDK" "arm64-apple-ios17.0" "iPhoneOS" "$EFFECTIVE_BUNDLE_ID" "$APP_DIR" "$SIGN_IDENTITY" "$EXT_PROFILE_PATH" "$OBJ_DIR"

codesign --force --sign "$SIGN_IDENTITY" --entitlements "$ENT_OUT" --timestamp=none --generate-entitlement-der "$APP_DIR"

echo "[build_ios] Verifying strict deep code signature..."
codesign --verify --deep --strict "$APP_DIR"

echo "[build_ios] Device build & codesign OK -> $APP_DIR"
echo "[build_ios] Bundle ID: $EFFECTIVE_BUNDLE_ID | Executable: $EXEC_NAME | Profile covers $TARGET_UDID: $PROFILE_HAS_UDID"
file "$APP_DIR/$EXEC_NAME"
[[ -f "$PLUGIN_DIR/$PLUGIN_NAME" ]] && file "$PLUGIN_DIR/$PLUGIN_NAME"
exit 0
