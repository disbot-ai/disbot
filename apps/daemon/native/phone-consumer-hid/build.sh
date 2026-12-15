#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT_DIR="$SCRIPT_DIR/bin"
OUT_BIN="$OUT_DIR/disbot-consumer-bridge"

export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
mkdir -p "$OUT_DIR"

TMP_BIN="$OUT_BIN.tmp.$$"
trap 'rm -f "$TMP_BIN"' EXIT

echo "[disbot-consumer-bridge] Compiling DisbotConsumerBridge + vendored YueChen-C/iPhone-use & esp32-iphone-agent Swift modules -> $OUT_BIN..."
xcrun --sdk macosx swiftc \
  -O \
  -framework Accelerate \
  -framework AppKit \
  -framework CoreBluetooth \
  -framework CoreGraphics \
  -framework Foundation \
  -framework ImageIO \
  -framework IOBluetooth \
  -framework NaturalLanguage \
  -framework Network \
  -framework Vision \
  "$SCRIPT_DIR/main.swift" \
  "$SCRIPT_DIR/DisbotConsumerBridge.swift" \
  "$SCRIPT_DIR/BlePairingPeripheral.swift" \
  "$SCRIPT_DIR/UpstreamShim.swift" \
  "$SCRIPT_DIR/UpstreamIntegrations.swift" \
  "$SCRIPT_DIR/IPhoneUseShim.swift" \
  "$SCRIPT_DIR/IPhoneUseAdapter.swift" \
  "$SCRIPT_DIR"/vendor/iphone-use/*.swift \
  "$SCRIPT_DIR"/vendor/esp32-iphone-agent/*.swift \
  -o "$TMP_BIN"

chmod +x "$TMP_BIN"
codesign --force --sign - --timestamp=none "$TMP_BIN" 2>/dev/null || true
mv -f "$TMP_BIN" "$OUT_BIN"
trap - EXIT
echo "[disbot-consumer-bridge] Built OK -> $OUT_BIN"
file "$OUT_BIN"
