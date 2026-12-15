#!/usr/bin/env bash
set -euo pipefail

# Builds Disbot's precompiled, unsigned ~4MB hostless iOS XCTest Runner directly with swiftc.
# ZERO xcodebuild and ZERO 8GB iOS simulator runtime required!
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
OUT_APP="$SCRIPT_DIR/prebuilt/DisbotPhoneRunner-Runner.app"
XCTEST_BUNDLE="$OUT_APP/PlugIns/DisbotPhoneRunnerUITests.xctest"

XCODE_DEV="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
TOOLCHAIN="$XCODE_DEV/Toolchains/XcodeDefault.xctoolchain/usr/bin"
PLATFORM="$XCODE_DEV/Platforms/iPhoneOS.platform/Developer"
SDK="$PLATFORM/SDKs/iPhoneOS.sdk"
XCTRUNNER_TEMPLATE="$PLATFORM/Library/Xcode/Agents/XCTRunner.app"

if [ ! -d "$SDK" ] || [ ! -d "$XCTRUNNER_TEMPLATE" ]; then
  echo "Missing iPhoneOS.sdk or XCTRunner.app template at $PLATFORM" >&2
  exit 1
fi

rm -rf "$OUT_APP"
mkdir -p "$OUT_APP/Frameworks" "$XCTEST_BUNDLE"

# 1. Copy Apple's tiny 260KB XCTRunner executable and base metadata
cp "$XCTRUNNER_TEMPLATE/XCTRunner" "$OUT_APP/DisbotPhoneRunner-Runner"
chmod +x "$OUT_APP/DisbotPhoneRunner-Runner"
printf 'APPL????' > "$OUT_APP/PkgInfo"

cat > "$OUT_APP/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>Disbot Runner</string>
  <key>CFBundleExecutable</key>
  <string>DisbotPhoneRunner-Runner</string>
  <key>CFBundleIdentifier</key>
  <string>com.disbot.phone.runner.xctrunner</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>DisbotPhoneRunner-Runner</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSRequiresIPhoneOS</key>
  <true/>
  <key>MinimumOSVersion</key>
  <string>16.0</string>
  <key>UIDeviceFamily</key>
  <array>
    <integer>1</integer>
    <integer>2</integer>
  </array>
  <key>UIBackgroundModes</key>
  <array>
    <string>continuous</string>
  </array>
</dict>
</plist>
PLIST

# 2. Bundle required iOS XCTest runtime frameworks (unsigned; signed cleanly at install time)
for fw in XCTest.framework XCUIAutomation.framework Testing.framework; do
  if [ -d "$PLATFORM/Library/Frameworks/$fw" ]; then
    cp -R "$PLATFORM/Library/Frameworks/$fw" "$OUT_APP/Frameworks/"
    rm -rf "$OUT_APP/Frameworks/$fw/_CodeSignature" "$OUT_APP/Frameworks/$fw/Headers" "$OUT_APP/Frameworks/$fw/Modules"
  fi
done
for pfw in XCTestCore.framework XCTestSupport.framework XCTAutomationSupport.framework XCUnit.framework; do
  if [ -d "$PLATFORM/Library/PrivateFrameworks/$pfw" ]; then
    cp -R "$PLATFORM/Library/PrivateFrameworks/$pfw" "$OUT_APP/Frameworks/"
    rm -rf "$OUT_APP/Frameworks/$pfw/_CodeSignature"
  fi
done
for dylib in libXCTestBundleInject.dylib libXCTestSwiftSupport.dylib; do
  if [ -f "$PLATFORM/usr/lib/$dylib" ]; then
    cp "$PLATFORM/usr/lib/$dylib" "$OUT_APP/Frameworks/"
  fi
done

# 3. Compile DisbotRunnerServer.swift directly to arm64 iOS Mach-O test bundle (ZERO xcodebuild!)
"$TOOLCHAIN/swiftc" \
  -target arm64-apple-ios16.0 \
  -sdk "$SDK" \
  -F "$PLATFORM/Library/Frameworks" \
  -F "$PLATFORM/Library/PrivateFrameworks" \
  -I "$PLATFORM/usr/lib" \
  -L "$PLATFORM/usr/lib" \
  -parse-as-library \
  -O \
  -emit-library \
  -Xlinker -bundle \
  -Xlinker -rpath -Xlinker @executable_path/Frameworks \
  -Xlinker -rpath -Xlinker @loader_path/Frameworks \
  -framework XCTest \
  -framework XCUIAutomation \
  -framework UIKit \
  -framework Network \
  -framework CoreGraphics \
  -lXCTestSwiftSupport \
  -module-name DisbotPhoneRunnerUITests \
  "$SCRIPT_DIR/Sources/DisbotRunnerServer.swift" \
  -o "$XCTEST_BUNDLE/DisbotPhoneRunnerUITests"

cat > "$XCTEST_BUNDLE/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleExecutable</key>
  <string>DisbotPhoneRunnerUITests</string>
  <key>CFBundleIdentifier</key>
  <string>com.disbot.phone.runner.uitests</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>DisbotPhoneRunnerUITests</string>
  <key>CFBundlePackageType</key>
  <string>BNDL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>MinimumOSVersion</key>
  <string>16.0</string>
  <key>NSPrincipalClass</key>
  <string>DisbotRunnerTests</string>
</dict>
</plist>
PLIST

echo "✓ Built precompiled unsigned DisbotPhoneRunner-Runner.app:"
du -sh "$OUT_APP"
file "$XCTEST_BUNDLE/DisbotPhoneRunnerUITests"
