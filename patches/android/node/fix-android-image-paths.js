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

// ── imageAsset: single pristine shape ────────────────────────────────────────

const IMAGE_ASSET_PRISTINE =
  "  const requests: ImageAssetRequest[] = [{ kind: \"image\", key, url: getCachedUrl(`images/${folder}/${filename}`) }];\n" +
  "  if (folder.startsWith(\"ui\")) {\n" +
  "    folder = folder.replace(\"ui\", \"ui/legacy\");\n" +
  "    requests.push({ kind: \"image\", key: `${key}_legacy`, url: getCachedUrl(`images/${folder}/${filename}`) });\n" +
  "  }\n";

const IMAGE_ASSET_REPLACEMENT =
  "  // fix-android-image-paths: avoid double slash when folder is empty\n" +
  "  const imgPath = (f: string) => `images/${f ? `${f}/` : \"\"}${filename}`;\n" +
  "  const requests: ImageAssetRequest[] = [{ kind: \"image\", key, url: getCachedUrl(imgPath(folder)) }];\n" +
  "  if (folder.startsWith(\"ui\")) {\n" +
  "    folder = folder.replace(\"ui\", \"ui/legacy\");\n" +
  "    requests.push({ kind: \"image\", key: `${key}_legacy`, url: getCachedUrl(imgPath(folder)) });\n" +
  "  }\n";

// ── Apply ─────────────────────────────────────────────────────────────────────

if (src.includes(IMAGE_ASSET_PRISTINE)) {
  src = src.replace(IMAGE_ASSET_PRISTINE, IMAGE_ASSET_REPLACEMENT);
} else {
  console.error("ERROR: Could not find imageAsset() request-building pattern in asset-requests.ts.");
  console.error("The file may have been updated upstream. Manual inspection required.");
  process.exit(1);
}

fs.writeFileSync(TARGET, src, "utf8");
console.log(`Patched imageAsset in ${TARGET}`);
console.log("Android image path fix applied successfully.");
