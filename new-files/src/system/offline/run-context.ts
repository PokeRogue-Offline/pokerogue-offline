/**
 * Reading a finished run correctly.
 *
 * A randomizer challenge swaps abilities at lookup time, using the challenges
 * and seed of whatever game is currently loaded. On the history screens that is
 * not the run being shown, so the species' normal abilities come out instead.
 * {@link withRunContext} puts the run's own challenges and seed in place for the
 * duration of one synchronous read.
 */

import { getGameMode } from "#app/game-mode";
import { globalScene } from "#app/global-scene";
import { allAbilities } from "#data/data-lists";
import { Challenges } from "#enums/challenges";
import { GameModes } from "#enums/game-modes";
import { PokemonType } from "#enums/pokemon-type";
import type { ResolvedAbilities } from "#system/offline/run-archive";
import type { SessionSaveData } from "#types/save-data";
import { toCamelCase } from "#utils/strings";
import i18next from "i18next";

export function withRunContext<T>(run: SessionSaveData, read: () => T): T {
  const previousMode = globalScene.gameMode;
  const previousSeed = globalScene.seed;
  const mode = getGameMode(run.gameMode || GameModes.CLASSIC);
  if (run.challenges?.length) {
    mode.challenges = run.challenges.map(c => c.toChallenge());
  }
  globalScene.gameMode = mode;
  globalScene.seed = run.seed || previousSeed;
  try {
    return read();
  } finally {
    globalScene.gameMode = previousMode;
    globalScene.seed = previousSeed;
  }
}

/** Ability ids of every party member, as the run had them. */
export function resolveAbilities(run: SessionSaveData): ResolvedAbilities[] {
  return withRunContext(run, () =>
    run.party.map(data => {
      const pokemon = data.toPokemon();
      const resolved = {
        ability: pokemon.getAbility(true).id,
        passive: pokemon.passive ? pokemon.getPassiveAbility().id : null,
      };
      pokemon.destroy();
      return resolved;
    }),
  );
}

export function abilityName(id: number | null): string {
  return id == null ? "" : (allAbilities[id]?.name ?? "");
}

/** A challenge's name, followed by the chosen option when it has more than one. */
export function challengeLabel(data: { id: number; value: number; toChallenge?: () => any }): string {
  const challenge = data.toChallenge?.();
  switch (data.id) {
    case Challenges.SINGLE_GENERATION:
      return i18next.t(`runHistory:challengeMonoGen${data.value}`);
    case Challenges.SINGLE_TYPE:
      return i18next.t(`pokemonInfo:type.${toCamelCase(PokemonType[data.value - 1])}`);
    case Challenges.INVERSE_BATTLE:
      return i18next.t("challenges:inverseBattle.shortName");
    default: {
      const name = i18next.t(`challenges:${toCamelCase(Challenges[data.id])}.name`);
      return challenge && challenge.maxValue > 1 ? `${name} (${challenge.getValue()})` : name;
    }
  }
}

export function activeChallengeLabels(run: SessionSaveData): string[] {
  return (run.challenges ?? []).filter(c => c.value !== 0).map(challengeLabel);
}

/** Hardcore, Limited Catch and Fresh Start together. */
export function isNuzlocke(run: SessionSaveData): boolean {
  const active = new Set((run.challenges ?? []).filter(c => c.value !== 0).map(c => c.id));
  return [Challenges.HARDCORE, Challenges.LIMITED_CATCH, Challenges.FRESH_START].every(c => active.has(c));
}
