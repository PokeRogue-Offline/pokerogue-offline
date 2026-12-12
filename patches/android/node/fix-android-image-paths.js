#!/usr/bin/env node
/**
 * Patch: fix-android-image-paths.js
 *
 * Fixes broken image loading on Android Capacitor builds where the title logo
 * (and any other root-level image) shows as a green box with a diagonal line.
 *
 * Root cause:
 *   loadImage("logo", "") builds a path like
 *   `images/${folder}/${filename}` — with an empty folder this produces
 *   "images//logo.png" (double slash).
 *
 *   The CacheBustedLoaderPlugin normalizes "//" → "/" only when a manifest
 *   exists. In an offline Capacitor build the manifest fetch may fail, leaving
 *   globalManifest undefined and the normalization branch skipped. Phaser then
 *   hands the raw "images//logo.png" URL to the WebView.
 *
 *   iOS WebViews silently collapse double slashes in local HTTP requests.
 *   Android WebViews do not — the asset 404s and Phaser renders its
 *   missing-texture placeholder (green box with a diagonal line).
 *
 * Fix:
 *   In imageAsset() (src/asset-requests.ts - upstream moved path building out
 *   of SceneBase.loadImage into the asset-request builders), build the asset
 *   path through a helper that inserts the folder segment only when folder is
 *   non-empty, matching the pattern already used by atlasAsset().
 *
 * Order-independent with mobile/skip-legacy-ui-duplicate-textures.js (anchors are single
 * lines that patch doesn't touch).
 *
 * Targets: pokerogue-src/src/asset-requests.ts
 */

const fs = require("fs");
const path = require("path");

const TARGET = path.join("pokerogue-src", "src", "asset-requests.ts");

if (!fs.existsSync(TARGET)) {
  console.error(`ERROR: Could not find target file: ${TARGET}`);
  console.error("Make sure this script is run from the repo root.");
  process.exit(1);
}

let src = fs.readFileSync(TARGET, "utf8");

if (src.includes("fix-android-image-paths")) {
  console.log("Android image path fix already present, skipping.");
  process.exit(0);
}

// ── imageAsset: two single-line anchors ──────────────────────────────────────
// Deliberately NOT the whole request-building block: mobile's
// skip-legacy-ui-duplicate-textures.js rewrites the `if (folder.startsWith("ui"))`
// line between these two lines, so anchoring on the block would break whenever
// that patch has run first. Each anchor below is independent of it.

const FIRST_ANCHOR =
  "  const requests: ImageAssetRequest[] = [{ kind: \"image\", key, url: getCachedUrl(`images/${folder}/${filename}`) }];\n";
const FIRST_REPLACEMENT =
  "  // fix-android-image-paths: avoid double slash when folder is empty\n" +
  "  const imgPath = (f: string) => `images/${f ? `${f}/` : \"\"}${filename}`;\n" +
  "  const requests: ImageAssetRequest[] = [{ kind: \"image\", key, url: getCachedUrl(imgPath(folder)) }];\n";

const LEGACY_ANCHOR =
  "    requests.push({ kind: \"image\", key: `${key}_legacy`, url: getCachedUrl(`images/${folder}/${filename}`) });\n";
const LEGACY_REPLACEMENT =
  "    requests.push({ kind: \"image\", key: `${key}_legacy`, url: getCachedUrl(imgPath(folder)) });\n";

// ── Apply ─────────────────────────────────────────────────────────────────────

for (const [anchor, label] of [
  [FIRST_ANCHOR, "imageAsset() main request line"],
  [LEGACY_ANCHOR, "imageAsset() legacy request line"],
]) {
  if (!src.includes(anchor)) {
    console.error(`ERROR: Could not find anchor for "${label}" in asset-requests.ts.`);
    console.error("The file may have been updated upstream. Manual inspection required.");
    process.exit(1);
  }
}
src = src.replace(FIRST_ANCHOR, FIRST_REPLACEMENT).replace(LEGACY_ANCHOR, LEGACY_REPLACEMENT);

fs.writeFileSync(TARGET, src, "utf8");
console.log(`Patched imageAsset in ${TARGET}`);
console.log("Android image path fix applied successfully.");
