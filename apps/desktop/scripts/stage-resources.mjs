import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as esbuild } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(desktopDir, "../..");
const stagedDir = path.join(desktopDir, "staged-resources");
const stagedDaemonDist = path.join(stagedDir, "daemon", "dist");
const stagedBridgeDir = path.join(stagedDir, "daemon", "native", "phone-consumer-hid", "bin");
const stagedWebDist = path.join(stagedDir, "web", "dist");

fs.rmSync(stagedDir, { recursive: true, force: true });
fs.mkdirSync(stagedDaemonDist, { recursive: true });
fs.mkdirSync(stagedBridgeDir, { recursive: true });
fs.mkdirSync(stagedWebDist, { recursive: true });

// 1. Bundle @pilot/daemon into a single self-contained ESM entrypoint (zero external node_modules needed)
const daemonSrcEntry = path.join(repoRoot, "apps/daemon/src/index.ts");
const daemonBundleOut = path.join(stagedDaemonDist, "index.mjs");
console.log(`[stage] Bundling daemon -> ${path.relative(repoRoot, daemonBundleOut)}`);
await esbuild({
  entryPoints: [daemonSrcEntry],
  outfile: daemonBundleOut,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: false,
  minify: false,
  banner: {
    js: [
      'import { createRequire as __disbotCreateRequire } from "node:module";',
      "const require = __disbotCreateRequire(import.meta.url);",
    ].join("\n"),
  },
  external: ["electron"],
});

// 2. Copy compiled macOS native helpers from apps/daemon/dist
for (const helper of ["disbot-livecap", "disbot-appstatus", "disbot-remoteinput"]) {
  const src = path.join(repoRoot, "apps/daemon/dist", helper);
  const dst = path.join(stagedDaemonDist, helper);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, dst);
    fs.chmodSync(dst, 0o755);
    console.log(`[stage] Copied native helper ${helper}`);
  } else {
    console.warn(`[stage] Warning: native helper missing at ${src}`);
  }
}

// 3. Copy compiled disbot-consumer-bridge binary
const bridgeSrc = path.join(repoRoot, "apps/daemon/native/phone-consumer-hid/bin/disbot-consumer-bridge");
const bridgeDst = path.join(stagedBridgeDir, "disbot-consumer-bridge");
if (!fs.existsSync(bridgeSrc)) {
  throw new Error(`Missing disbot-consumer-bridge binary at ${bridgeSrc}. Run apps/daemon/native/phone-consumer-hid/build.sh first.`);
}
fs.copyFileSync(bridgeSrc, bridgeDst);
fs.chmodSync(bridgeDst, 0o755);
console.log(`[stage] Copied disbot-consumer-bridge (${(fs.statSync(bridgeDst).size / 1024 / 1024).toFixed(2)} MB)`);

// 4. Copy built web frontend bundle
const webSrc = path.join(repoRoot, "apps/web/dist");
if (!fs.existsSync(path.join(webSrc, "index.html"))) {
  throw new Error(`Missing web dist at ${webSrc}. Run pnpm --filter @pilot/web build first.`);
}
fs.cpSync(webSrc, stagedWebDist, { recursive: true });
console.log(`[stage] Copied web dist -> ${path.relative(repoRoot, stagedWebDist)}`);

// 5. Generate macOS .icns icon from AppIcon-1024.png if assets/icon.icns does not exist yet
const assetsDir = path.join(desktopDir, "assets");
const icnsPath = path.join(assetsDir, "icon.icns");
const pngSrc = path.join(repoRoot, "apps/ios/Resources/AppIcon-1024.png");
if (!fs.existsSync(icnsPath) && process.platform === "darwin" && fs.existsSync(pngSrc)) {
  fs.mkdirSync(assetsDir, { recursive: true });
  const iconsetDir = path.join(stagedDir, "Disbot.iconset");
  fs.mkdirSync(iconsetDir, { recursive: true });
  const sizes = [
    [16, "icon_16x16.png"],
    [32, "icon_16x16@2x.png"],
    [32, "icon_32x32.png"],
    [64, "icon_32x32@2x.png"],
    [128, "icon_128x128.png"],
    [256, "icon_128x128@2x.png"],
    [256, "icon_256x256.png"],
    [512, "icon_256x256@2x.png"],
    [512, "icon_512x512.png"],
    [1024, "icon_512x512@2x.png"],
  ];
  for (const [px, filename] of sizes) {
    execFileSync("sips", ["-z", String(px), String(px), pngSrc, "--out", path.join(iconsetDir, filename)], {
      stdio: "ignore",
    });
  }
  execFileSync("iconutil", ["-c", "icns", iconsetDir, "-o", icnsPath], { stdio: "inherit" });
  fs.rmSync(iconsetDir, { recursive: true, force: true });
  console.log(`[stage] Generated ${path.relative(repoRoot, icnsPath)}`);
}
