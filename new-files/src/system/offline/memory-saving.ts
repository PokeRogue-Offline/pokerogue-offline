/*
 * Offline fork: per-wave memory saving, layered on upstream's AssetManager.
 *
 * Added by patches/all/node/memory-saving-asset-manager.js and called from
 * NewBattlePhase. Upstream's assetManager.sweep() decides *what* is safe to
 * unload (party/enemy/trainer/turn/biome assets, textures still on screen,
 * audio still playing); this file only decides *when* (every wave, behind the
 * "Aggressive Memory Saving" toggle) and adds the one thing upstream's manager
 * doesn't do: destroying idle one-shot Sound objects.
 */

import { assetManager } from "#app/global-asset-manager";
import { globalScene } from "#app/global-scene";
import { settings } from "#app/global-settings-manager";
import { isScoomDev } from "#system/offline/scooom-dev";

const LOG_KEY = "offline_memoryPatchLog";
const LOG_MAX_LINES = 200;
const IDLE_SOUND_KEY = /^(se|battle_anims|cry)\//;

/** Appends one line (capped to the last {@linkcode LOG_MAX_LINES}) to the persisted debug log. Never throws. */
function appendMemoryDebugLog(line: string): void {
  try {
    const log: string[] = JSON.parse(localStorage.getItem(LOG_KEY) ?? "[]");
    log.push(`${new Date().toISOString()} ${line}`);
    while (log.length > LOG_MAX_LINES) {
      log.shift();
    }
    localStorage.setItem(LOG_KEY, JSON.stringify(log));
  } catch {
    // best-effort only - never let logging itself break anything
  }
}

/**
 * Phaser only destroys a one-shot sound on its COMPLETE event, so a sound stopped or interrupted before finishing
 * stays in `sound.sounds` forever. Destroy every idle (not playing, not paused) se/, battle_anims/ and cry/ sound.
 * Never touches music.
 * @returns How many sounds were destroyed, and how many failed to be
 */
function sweepIdleSounds(): { swept: number; errors: number } {
  let swept = 0;
  let errors = 0;
  // NoAudioSoundManager (no Web/HTML5 Audio) doesn't declare `sounds` - nothing to sweep
  const sounds: Phaser.Sound.BaseSound[] = (globalScene.sound as any).sounds ?? [];
  for (const sound of [...sounds]) {
    if (!IDLE_SOUND_KEY.test(sound.key) || sound.isPlaying || sound.isPaused) {
      continue;
    }
    try {
      sound.destroy();
      swept++;
    } catch (err) {
      errors++;
      if (isScoomDev) {
        console.error(`[memory-patch] Failed to sweep idle sound "${sound.key}":`, err);
        appendMemoryDebugLog(`ERROR sweeping idle sound "${sound.key}": ${err}`);
      }
    }
  }
  return { swept, errors };
}

/**
 * Unload assets the new wave no longer needs. Called right after `newBattle()`, so the party and the new wave's
 * combatants are already what {@linkcode assetManager} protects, and only the previous wave's leftovers are freed.
 * A complete no-op when "Aggressive Memory Saving" is off.
 */
export function pruneAssetsEveryWave(): void {
  if (!settings.offline.aggressiveMemorySaving) {
    return;
  }
  try {
    assetManager.sweep();
  } catch (err) {
    console.error("[memory-patch] assetManager.sweep() failed:", err);
    if (isScoomDev) {
      appendMemoryDebugLog(`ERROR assetManager.sweep(): ${err}`);
    }
  }
  const { swept, errors } = sweepIdleSounds();
  if (isScoomDev) {
    const summary = `wave=${globalScene.currentBattle?.waveIndex ?? "?"} swept=${swept}idle-sound(s)${errors ? ` errors=${errors}` : ""}`;
    console.log(`[memory-patch] pruneAssetsEveryWave: ${summary}`);
    appendMemoryDebugLog(summary);
  }
}
