#!/usr/bin/env node
/**
 * Patch: skip-legacy-ui-duplicate-textures.js
 *
 * Part of the memory-usage project (see memory-saving-asset-manager.js).
 * Every UI image/spritesheet/atlas (~150 files) is loaded TWICE at boot:
 * imageAsset()/spritesheetAsset()/atlasAsset() (src/asset-requests.ts) each
 * build the request, then - whenever the folder starts with "ui" - ALSO a
 * "<key>_legacy" request from "ui/legacy", used only if the player switches
 * `settings.display.uiTheme` to Legacy. Legacy is opt-in, so for everyone else
 * this doubles UI texture memory from boot. (Upstream has a TODO for this.)
 *
 * Fix: only add the "_legacy" request when the persisted UI theme is already
 * Legacy. Switching to Legacy therefore needs an app restart to take effect.
 *
 * `settings` (src/globals/global-settings-manager.ts) is still undefined
 * while LoadingScene.preload() queues these assets (it is assigned in the
 * async initSettingsManager() at the end of preload), so reading
 * `settings.isLegacyTheme` here throws and black-screens the app (the v1
 * bug). The guard therefore reads localStorage "settings" directly.
 *
 * ORDERING: runs before android/fix-android-image-paths.js, which edits other
 * lines of imageAsset(). This patch only touches the three
 * `if (folder.startsWith("ui")) {` lines, so the two do not overlap.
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

let src = fs.readFileSync(TARGET, "utf8").replace(/\r\n/g, "\n");

if (src.includes("isLegacyThemeStored()")) {
  console.log("Legacy UI duplicate-texture skip already present, skipping.");
  process.exit(0);
}

function fail(label) {
  console.error(`ERROR: Could not find anchor for "${label}".`);
  console.error("The upstream file may have changed. Manual inspection required.");
  process.exit(1);
}

// ── Import + helper ──────────────────────────────────────────────────────────

const IMPORT_ANCHOR = `import { getCachedUrl } from "#utils/fetch-utils";\n`;
if (!src.includes(IMPORT_ANCHOR)) {
  fail("getCachedUrl import in asset-requests.ts");
}
src = src.replace(IMPORT_ANCHOR, `${IMPORT_ANCHOR}import { UiTheme } from "#enums/ui-theme";\n`);

const HELPER_ANCHOR = `// TODO: Make it so that legacy assets are only loaded when user has legacy UI enabled.\n`;
if (!src.includes(HELPER_ANCHOR)) {
  fail("legacy-assets TODO above imageAsset() in asset-requests.ts");
}
src = src.replace(
  HELPER_ANCHOR,
  `/**\n` +
    ` * Offline: whether the persisted UI theme is Legacy. Reads localStorage directly because the \`settings\`\n` +
    ` * singleton is not assigned yet while LoadingScene.preload() queues UI assets (see\n` +
    ` * patches/mobile/node/skip-legacy-ui-duplicate-textures.js). Defaults to false on any missing data or parse failure.\n` +
    ` */\n` +
    `function isLegacyThemeStored(): boolean {\n` +
    `  try {\n` +
    `    const stored = localStorage.getItem("settings");\n` +
    `    if (!stored) {\n` +
    `      return false;\n` +
    `    }\n` +
    `    return JSON.parse(stored)?.display?.uiTheme === UiTheme.LEGACY;\n` +
    `  } catch {\n` +
    `    return false;\n` +
    `  }\n` +
    `}\n\n` +
    `${HELPER_ANCHOR}`,
);

// ── Guard the three "_legacy" duplicate requests ─────────────────────────────
// imageAsset, spritesheetAsset and atlasAsset each contain the same guard line.
// Replace all of them in one pass and require exactly three, so an upstream
// change to the count fails loudly instead of silently half-patching.

const GUARD = `  if (folder.startsWith("ui")) {`;
const count = src.split(GUARD).length - 1;
if (count !== 3) {
  console.error(`ERROR: expected 3 occurrences of the legacy "ui" folder guard in asset-requests.ts, found ${count}.`);
  console.error("The upstream file may have changed. Manual inspection required.");
  process.exit(1);
}
src = src.split(GUARD).join(`  if (isLegacyThemeStored() && folder.startsWith("ui")) {`);

fs.writeFileSync(TARGET, src, "utf8");
console.log(`Patched imageAsset/spritesheetAsset/atlasAsset in ${TARGET}`);
console.log("Legacy UI duplicate-texture skip applied successfully.");
