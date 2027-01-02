#!/usr/bin/env node
/**
 * Patch: auto-drive-sync.js
 *
 * Adds an automatic backup upload attempt every 5 waves, matching the
 * online game's own server-checkpoint cadence (`waveIndex % 5 === 1` — see
 * the "Game syncs to server on waves X1 and X6" comment this patch anchors
 * on). Calls #system/offline/backup-manager.ts's autoSyncCheckpoint(), which
 * routes to whichever backup provider (Google Drive, Dropbox, ...) is
 * currently active and is itself gated by a dirty flag, a debounce interval,
 * and an anti-overwrite safety check against that provider's own revision
 * fingerprint — see that module's doc-comment for the full design. This
 * patch's own job is intentionally tiny: fire the checkpoint at the right
 * moment, fire-and-forget, and nothing else.
 *
 * Only fires on a successful local save (inside the existing `if (!success)`
 * early-return's else-branch) — a failed local save must never trigger a
 * backup attempt. Deliberately does NOT also key off the online game's
 * `lastSavePlayTime >= 300` long-wave fallback (that governs its own
 * server-sync cadence, not ours) — auto-sync here uses a fixed 5-wave
 * cadence with its own independent debounce, per the anti-overwrite design.
 *
 * Depends on app-settings-menu.js having already run (needs
 * backup-manager.ts already copied into pokerogue-src, since this patch
 * imports from it). Must be applied after app-settings-menu.js.
 *
 * Also signs the active provider back in silently at startup, and shows the
 * result of each due upload on the save icon (#ui/cloud-sync-badge).
 *
 * Targets: pokerogue-src/src/phases/encounter-phase.ts
 *          pokerogue-src/src/main.ts
 *          pokerogue-src/src/ui/containers/cloud-sync-badge.ts (new file)
 */

const fs = require("fs");
const path = require("path");

function readFile(filePath) {
  if (!fs.existsSync(filePath)) {
    console.error(`ERROR: Could not find ${filePath}`);
    console.error("Make sure this script is run from the repo root and all submodules are initialised.");
    process.exit(1);
  }
  return fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n");
}

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
  console.log(`  Written: ${filePath}`);
}

function requireAnchor(src, anchor, label) {
  if (!src.includes(anchor)) {
    console.error(`ERROR: Could not find anchor for "${label}".`);
    console.error("The upstream file may have changed. Manual inspection required.");
    process.exit(1);
  }
}

const TARGET = path.join("pokerogue-src", "src", "phases", "encounter-phase.ts");

let src = readFile(TARGET);

// ── Sub-patch 0: silent sign-in at startup, so auto-sync works without the
// player ever opening the Backup screen ─────────────────────────────────────

const MAIN_PATH = path.join("pokerogue-src", "src", "main.ts");
let mainSrc = readFile(MAIN_PATH);

if (mainSrc.includes("restoreSessionAtStartup")) {
  console.log("SKIP main.ts — startup sign-in already present");
} else {
  const INIT_ANCHOR = "  await initSettingsManager();";
  requireAnchor(mainSrc, INIT_ANCHOR, "initSettingsManager() call in main.ts");
  mainSrc = mainSrc.replace(
    INIT_ANCHOR,
    `${INIT_ANCHOR}\n` +
      `  // Not awaited: a slow or absent network must not delay the game.\n` +
      `  void import("#system/offline/backup-manager").then(manager => manager.restoreSessionAtStartup());`,
  );
  writeFile(MAIN_PATH, mainSrc);
}

// ── The save-icon cloud (new file) ─────────────────────────────────────────

const BADGE_PARTS = ["src", "ui", "containers", "cloud-sync-badge.ts"];
writeFile(
  path.join("pokerogue-src", ...BADGE_PARTS),
  fs.readFileSync(path.join(__dirname, "..", "..", "..", "new-files", ...BADGE_PARTS), "utf8"),
);

if (src.includes("autoSyncCheckpoint")) {
  console.log("Auto Drive sync checkpoint already present, skipping.");
  process.exit(0);
}

// ── Sub-patch 1: new import, alongside the existing #system/achv import ────

const IMPORT_ANCHOR = `import { achvs } from "#system/achv";\n`;
requireAnchor(src, IMPORT_ANCHOR, '\'import { achvs } from "#system/achv";\' in encounter-phase.ts');
src = src.replace(
  IMPORT_ANCHOR,
  `${IMPORT_ANCHOR}import { autoSyncCheckpoint } from "#system/offline/backup-manager";\n` +
    `import { showCloudSyncBadge } from "#ui/cloud-sync-badge";\n`,
);

// ── Sub-patch 2: fire the checkpoint right after a successful checkpoint-wave local save ──

const SAVE_ANCHOR =
  `          globalScene.gameData\n` +
  `            .saveAll(true, battle.waveIndex % 5 === 1 || (globalScene.lastSavePlayTime ?? 0) >= 300)\n` +
  `            .then(success => {\n` +
  `              globalScene.disableMenu = false;\n` +
  `              if (!success) {\n` +
  `                return globalScene.reset(true);\n` +
  `              }\n` +
  `              this.doEncounter();\n` +
  `              globalScene.resetSeed();\n` +
  `            });`;
requireAnchor(src, SAVE_ANCHOR, "wave-checkpoint saveAll(...).then(success => {...}) block in encounter-phase.ts");
src = src.replace(
  SAVE_ANCHOR,
  `          globalScene.gameData\n` +
    `            .saveAll(true, battle.waveIndex % 5 === 1 || (globalScene.lastSavePlayTime ?? 0) >= 300)\n` +
    `            .then(success => {\n` +
    `              globalScene.disableMenu = false;\n` +
    `              if (!success) {\n` +
    `                return globalScene.reset(true);\n` +
    `              }\n` +
    `              // auto-drive-sync: attempt an auto-upload on the same 5-wave\n` +
    `              // cadence the online game itself checkpoints on. Fire-and-forget —\n` +
    `              // autoSyncCheckpoint() never throws and must never block gameplay.\n` +
    `              if (battle.waveIndex % 5 === 1) {\n` +
    `                void autoSyncCheckpoint().then(result => {\n` +
    `                  if (result) {\n` +
    `                    showCloudSyncBadge(result.ok);\n` +
    `                  }\n` +
    `                });\n` +
    `              }\n` +
    `              this.doEncounter();\n` +
    `              globalScene.resetSeed();\n` +
    `            });`,
);

writeFile(TARGET, src);
console.log("Auto Drive sync checkpoint applied successfully.");
