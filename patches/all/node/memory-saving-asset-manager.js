#!/usr/bin/env node
/**
 * Patch: memory-saving-asset-manager.js
 *
 * Replaces prune-stale-pokemon-assets.js and prune-stale-move-anim-assets.js,
 * whose anchors (loadPokemonAtlas(), getActiveKeys(), ...) were removed when
 * upstream replaced ad-hoc asset loading with src/asset-manager.ts.
 *
 * Policy (see patches/FEATURES.md "Memory usage"): our previous behavior wins
 * unless upstream does it better.
 *   - WHAT is unloaded: upstream's AssetManager wins. It ref-protects both
 *     parties, the trainer, mystery encounter, this turn's assets, the biome
 *     and delayed-attack anims, skips textures still used by any game object,
 *     and only removes audio once its sounds finish. Broader than our old
 *     getActiveKeys() + getInUseTextureKeys() + hand-rolled tracking, so none
 *     of that is carried forward.
 *   - WHEN: ours wins. Upstream sweeps after trainer fights, on biome change
 *     and every 5th wave; we sweep on EVERY wave (NewBattlePhase), gated by the
 *     "Aggressive Memory Saving" toggle (settings.offline.aggressiveMemorySaving,
 *     added by app-settings-menu.js, so it must run first).
 *   - Idle one-shot Sound objects (se/, battle_anims/, cry/) leaking in
 *     sound.sounds: ours; upstream has no general sweep for these.
 *   - isScoomDev-gated diagnostics (console + capped localStorage log
 *     "offline_memoryPatchLog"): ours.
 *
 * All logic lives in the new file src/system/offline/memory-saving.ts
 * (copied from new-files/); the only upstream edit is one import and one call
 * in src/phases/new-battle-phase.ts, so upstream drift is cheap to follow.
 *
 * Targets:
 *   pokerogue-src/src/system/offline/scooom-dev.ts      (new file)
 *   pokerogue-src/src/system/offline/memory-saving.ts   (new file)
 *   pokerogue-src/src/phases/new-battle-phase.ts
 */

const fs = require("fs");
const path = require("path");

const NEW_FILES_DIR = path.join(__dirname, "..", "..", "..", "new-files", "src", "system", "offline");

function copyNewFile(name) {
  const target = path.join("pokerogue-src", "src", "system", "offline", name);
  if (fs.existsSync(target)) {
    console.log(`SKIP ${name} — already exists`);
    return;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, fs.readFileSync(path.join(NEW_FILES_DIR, name), "utf8"), "utf8");
  console.log(`  Written: ${target}`);
}

copyNewFile("scooom-dev.ts");
copyNewFile("memory-saving.ts");

const PHASE_PATH = path.join("pokerogue-src", "src", "phases", "new-battle-phase.ts");
if (!fs.existsSync(PHASE_PATH)) {
  console.error(`ERROR: Could not find target file: ${PHASE_PATH}`);
  process.exit(1);
}
let phase = fs.readFileSync(PHASE_PATH, "utf8").replace(/\r\n/g, "\n");

if (phase.includes("pruneAssetsEveryWave")) {
  console.log("SKIP new-battle-phase.ts — pruneAssetsEveryWave already present");
  process.exit(0);
}

function requireAnchor(src, anchor, label) {
  if (!src.includes(anchor)) {
    console.error(`ERROR: Could not find anchor for "${label}".`);
    console.error("The upstream file may have changed. Manual inspection required.");
    process.exit(1);
  }
}

const IMPORT_ANCHOR = `import { BattlePhase } from "#phases/battle-phase";\n`;
requireAnchor(phase, IMPORT_ANCHOR, "BattlePhase import in new-battle-phase.ts");
phase = phase.replace(
  IMPORT_ANCHOR,
  `${IMPORT_ANCHOR}import { pruneAssetsEveryWave } from "#system/offline/memory-saving";\n`,
);

const CALL_ANCHOR = `    globalScene.newBattle();\n`;
requireAnchor(phase, CALL_ANCHOR, "globalScene.newBattle() call in new-battle-phase.ts");
phase = phase.replace(
  CALL_ANCHOR,
  `${CALL_ANCHOR}\n` +
    `    // Offline: free the previous wave's assets now (every wave, not just upstream's sweep cadence).\n` +
    `    pruneAssetsEveryWave();\n`,
);

fs.writeFileSync(PHASE_PATH, phase, "utf8");
console.log("Patched new-battle-phase.ts — per-wave memory saving applied successfully.");
