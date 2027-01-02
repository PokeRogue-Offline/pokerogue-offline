/** Turning an archived run into what the Enhanced Run History screens draw. */

import { loggedInUser } from "#app/account";
import { globalScene } from "#app/global-scene";
import { BattleType } from "#enums/battle-type";
import { GameModes } from "#enums/game-modes";
import { TrainerVariant } from "#enums/trainer-variant";
// biome-ignore lint/performance/noNamespaceImport: modifiers are looked up by class name
import * as Modifier from "#modifiers/modifier";
import { archiveRuns, getRun, type ResolvedAbilities, type RunSummary } from "#system/offline/run-archive";
import type { SessionSaveData } from "#types/save-data";
import i18next from "i18next";

export interface ViewedRun {
  summary: RunSummary;
  run: SessionSaveData;
  abilities?: ResolvedAbilities[] | undefined;
  /** A save in progress, opened from Load Game: it has no result yet. */
  preview?: boolean;
}

export function previewOfSave(run: SessionSaveData): ViewedRun {
  const summary = { id: "", user: "", timestamp: run.timestamp, isVictory: false, isFavorite: false, species: [] };
  return { summary, run, preview: true };
}

export function archiveUser(): string {
  return `${loggedInUser?.username}`;
}

/** Brings in anything the game's own history has that the archive does not (first launch, imports, restores). */
export async function syncArchive(): Promise<void> {
  await archiveRuns(archiveUser(), await globalScene.gameData.getRunHistoryData());
}

export async function loadRun(summary: RunSummary): Promise<ViewedRun | null> {
  const record = await getRun(summary.id);
  if (!record) {
    return null;
  }
  return { summary, run: globalScene.gameData.parseSessionData(record.entry), abilities: record.abilities };
}

export function modeName(run: SessionSaveData): string {
  switch (run.gameMode) {
    case GameModes.DAILY:
      return i18next.t("gameMode:dailyRun");
    case GameModes.SPLICED_ENDLESS:
      return i18next.t("gameMode:endlessSpliced");
    case GameModes.ENDLESS:
      return i18next.t("gameMode:endless");
    case GameModes.CHALLENGE:
      return i18next.t("gameMode:challenge");
    default:
      return i18next.t("gameMode:classic");
  }
}

export function isPersonalBest(run: SessionSaveData): boolean {
  return (
    (run.gameMode === GameModes.ENDLESS || run.gameMode === GameModes.SPLICED_ENDLESS)
    && run.waveIndex === globalScene.gameData.gameStats.highestEndlessWave
  );
}

export function defeatedByTrainer(run: SessionSaveData): boolean {
  return run.battleType === BattleType.TRAINER || (run.battleType === BattleType.MYSTERY_ENCOUNTER && !!run.trainer);
}

export function trainerName(run: SessionSaveData): string {
  const trainer = run.trainer.toTrainer();
  // Rival names and titles are stored differently from every other trainer's.
  const RIVAL_TRAINER_ID_THRESHOLD = 375;
  let name: string;
  if (run.trainer.trainerType >= RIVAL_TRAINER_ID_THRESHOLD) {
    const female = trainer.variant === TrainerVariant.FEMALE;
    const title = (female && trainer.config.titleFemale) || trainer.config.title;
    name = `${title} ${i18next.t(female ? "trainerNames:rivalFemale" : "trainerNames:rival")}`;
  } else {
    name = trainer.getName(0, true);
  }
  trainer.destroy();
  return name;
}

export interface RunItems {
  /** Held items, one list per party member. */
  held: Modifier.PersistentModifier[][];
  player: Modifier.PersistentModifier[];
}

export function runItems(run: SessionSaveData): RunItems {
  const ids = run.party.map(p => p.id);
  const items: RunItems = { held: run.party.map(() => []), player: [] };
  for (const data of run.modifiers) {
    const modifier = data.toModifier((Modifier as any)[data.className]);
    if (!modifier) {
      continue;
    }
    if (modifier instanceof Modifier.PokemonHeldItemModifier) {
      const slot = ids.indexOf(modifier.pokemonId);
      if (slot >= 0) {
        modifier.stackCount = (data as any).stackCount;
        items.held[slot].push(modifier);
      }
    } else {
      items.player.push(modifier);
    }
  }
  for (const list of [...items.held, items.player]) {
    list.sort(Modifier.modifierSortFunc);
  }
  return items;
}
