#!/usr/bin/env node
/**
 * Patch: run-history.js
 *
 * Unlimited run history, the Enhanced Run History screens, and two fixes to
 * how finished runs are described.
 *
 * Must run after app-settings-menu.js (it adds a row to the Offline settings
 * and extends the input lists that patch extends) and after gacha-calendar.js
 * (new UiModes are appended at the end, in the order the handlers are pushed).
 *
 * Sub-patches:
 *
 *   1. new-files: system/offline/run-archive.ts, run-context.ts and
 *      ui/run-history/*.ts
 *   2. ui-mode.ts, ui.ts: RUN_ARCHIVE and RUN_VIEW
 *   3. game-data.ts: every saved run is copied into the archive, which has no
 *      25-run limit. The game's own list in localStorage is unchanged.
 *   4. title-phase.ts: "Run History" opens the Enhanced screen when the setting
 *      is on. This is the only change to how the original screens are reached.
 *   5. Offline settings: the "Enhanced Run History" toggle.
 *   6. ui-inputs.ts, index.css: let the screens receive their buttons.
 *
 * Bug fixes, which apply with the setting on or off:
 *   7. run-info-ui-handler.ts: abilities and passives are read with the run's
 *      own challenges and seed, so a randomizer run shows what it really had.
 *   8. run-info-ui-handler.ts, save-slot-select-ui-handler.ts: a challenge with
 *      options names the chosen one ("Fresh Start (Full Reset)"). Save slot
 *      names already stored are left as they are. The run screen's item icons
 *      move down so the longer text does not run into them.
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

const NEW_FILES_DIR = path.join(__dirname, "..", "..", "..", "new-files");
const game = (...parts) => path.join("pokerogue-src", ...parts);

/** Applies [label, anchor, replacement] edits to one file, failing loudly on a missing anchor. */
function edit(file, marker, edits) {
  let src = readFile(file);
  if (src.includes(marker)) {
    console.log(`SKIP ${file} — ${marker} already present`);
    return;
  }
  for (const [label, anchor, replacement] of edits) {
    if (!src.includes(anchor)) {
      console.error(`ERROR: Could not find anchor for "${label}" in ${file}.`);
      console.error("The upstream file may have changed. Manual inspection required.");
      process.exit(1);
    }
    src = src.replace(anchor, () => replacement);
  }
  writeFile(file, src);
}

// ── 1. New files ────────────────────────────────────────────────────────────

const NEW_FILES = [
  "src/system/offline/run-archive.ts",
  "src/system/offline/run-context.ts",
  "src/ui/run-history/run-data.ts",
  "src/ui/run-history/run-ui-kit.ts",
  "src/ui/run-history/run-archive-ui-handler.ts",
  "src/ui/run-history/run-view-ui-handler.ts",
  "test/tests/system/offline/run-archive.test.ts",
];
for (const file of NEW_FILES) {
  writeFile(game(file), readFile(path.join(NEW_FILES_DIR, file)));
}

// ── 2. UiModes ──────────────────────────────────────────────────────────────

const uiModePath = game("src", "enums", "ui-mode.ts");
const uiModeSrc = readFile(uiModePath);
if (uiModeSrc.includes("RUN_ARCHIVE")) {
  console.log("SKIP ui-mode.ts — RUN_ARCHIVE already present");
} else {
  // Appended last, whatever other patches have already appended.
  const end = uiModeSrc.lastIndexOf("}");
  writeFile(uiModePath, `${uiModeSrc.slice(0, end)}  RUN_ARCHIVE,\n  RUN_VIEW,\n${uiModeSrc.slice(end)}`);
}

const uiPath = game("src", "ui", "ui.ts");
let uiSrc = readFile(uiPath);
if (uiSrc.includes("RunArchiveUiHandler")) {
  console.log("SKIP ui.ts — RunArchiveUiHandler already present");
} else {
  // The handler list is ordered by UiMode; ours go after the last registered one.
  const registrations = [...uiSrc.matchAll(/\n( +)new [A-Za-z]+UiHandler\([^\n]*\),/g)];
  const last = registrations.at(-1);
  if (!last) {
    console.error("ERROR: Could not find the handler list in ui.ts.");
    process.exit(1);
  }
  const at = last.index + last[0].length;
  uiSrc =
    uiSrc.slice(0, at)
    + `\n${last[1]}new RunArchiveUiHandler(),\n${last[1]}new RunViewUiHandler(),`
    + uiSrc.slice(at);
  const anchor = "const noTransitionModes = [";
  if (!uiSrc.includes(anchor)) {
    console.error("ERROR: Could not find noTransitionModes in ui.ts.");
    process.exit(1);
  }
  uiSrc = uiSrc.replace(anchor, `${anchor}\n  UiMode.RUN_ARCHIVE,\n  UiMode.RUN_VIEW,`);
  uiSrc =
    `import { RunArchiveUiHandler } from "#ui/run-history/run-archive-ui-handler";\n`
    + `import { RunViewUiHandler } from "#ui/run-history/run-view-ui-handler";\n`
    + uiSrc;
  writeFile(uiPath, uiSrc);
}

// ── 3. Keep every run ───────────────────────────────────────────────────────

edit(game("src", "system", "game-data.ts"), "run-archive", [
  [
    "RUN_HISTORY_LIMIT import",
    `import { RUN_HISTORY_LIMIT } from "#ui/run-history-ui-handler";`,
    `import { RUN_HISTORY_LIMIT } from "#ui/run-history-ui-handler";\n`
      + `import { archiveRuns } from "#system/offline/run-archive";\n`
      + `import { resolveAbilities } from "#system/offline/run-context";`,
  ],
  [
    "saveRunHistory trimming",
    `    // Arbitrary limit of 25 entries per user --> Can increase or decrease\n`,
    `    // pkr-offline: copy what is there now before the oldest is dropped.\n`
      + `    await archiveRuns(\`\${loggedInUser?.username}\`, runHistoryData).catch(err =>\n`
      + `      console.warn("pkr-offline: could not archive run history", err),\n`
      + `    );\n\n`
      + `    // Arbitrary limit of 25 entries per user --> Can increase or decrease\n`,
  ],
  [
    "saveRunHistory write",
    `      encrypt(JSON.stringify(runHistoryData), bypassLogin),\n    );\n`,
    `      encrypt(JSON.stringify(runHistoryData), bypassLogin),\n    );\n\n`
      + `    // pkr-offline: archive the new run, with the abilities it really had.\n`
      + `    try {\n`
      + `      const run = this.parseSessionData(JSON.stringify(runEntry));\n`
      + `      await archiveRuns(\`\${loggedInUser?.username}\`, runHistoryData, {\n`
      + `        [runEntry.timestamp]: resolveAbilities(run),\n`
      + `      });\n`
      + `    } catch (err) {\n`
      + `      console.warn("pkr-offline: could not archive the finished run", err);\n`
      + `    }\n`,
  ],
]);

// ── 4. Title menu ───────────────────────────────────────────────────────────

edit(game("src", "phases", "title-phase.ts"), "RUN_ARCHIVE", [
  [
    "Run History title option",
    `          ui.setOverlayMode(UiMode.RUN_HISTORY);`,
    `          // pkr-offline: the Enhanced screen needs IndexedDB; without it, the original.\n`
      + `          ui.setOverlayMode(\n`
      + `            settings.offline.enhancedRunHistory && runArchiveAvailable() ? UiMode.RUN_ARCHIVE : UiMode.RUN_HISTORY,\n`
      + `          );`,
  ],
]);
{
  const file = game("src", "phases", "title-phase.ts");
  let src = readFile(file);
  if (!src.includes("#system/offline/run-archive")) {
    if (!/import \{[^}]*\bsettings\b[^}]*\} from "#app\/global-settings-manager";/.test(src)) {
      src = `import { settings } from "#app/global-settings-manager";\n${src}`;
    }
    writeFile(file, `import { runArchiveAvailable } from "#system/offline/run-archive";\n${src}`);
  }
}

// ── Right on a save in Load Game ─────────────────────────────────────────────
edit(game("src", "ui", "handlers", "save-slot-select-ui-handler.ts"), "previewOfSave", [
  [
    "save preview",
    `            globalScene.ui.setOverlayMode(\n`
      + `              UiMode.RUN_INFO,\n`
      + `              this.sessionSlots[cursorPosition].saveData,\n`
      + `              RunDisplayMode.SESSION_PREVIEW,\n`
      + `            );\n`,
    `            // pkr-offline: with Enhanced Run History on, a save opens on its team view.\n`
      + `            if (settings.offline.enhancedRunHistory) {\n`
      + `              globalScene.ui.setOverlayMode(\n`
      + `                UiMode.RUN_VIEW,\n`
      + `                previewOfSave(this.sessionSlots[cursorPosition].saveData),\n`
      + `              );\n`
      + `            } else {\n`
      + `              globalScene.ui.setOverlayMode(\n`
      + `                UiMode.RUN_INFO,\n`
      + `                this.sessionSlots[cursorPosition].saveData,\n`
      + `                RunDisplayMode.SESSION_PREVIEW,\n`
      + `              );\n`
      + `            }\n`,
  ],
  [
    "import",
    `import i18next from "i18next";\n`,
    `import i18next from "i18next";\nimport { settings } from "#app/global-settings-manager";\nimport { previewOfSave } from "#ui/run-history/run-data";\n`,
  ],
]);

// ── 5. The toggle ───────────────────────────────────────────────────────────

edit(game("src", "@types", "settings.ts"), "enhancedRunHistory", [
  [
    "OfflineSettings interface",
    `export interface OfflineSettings {\n`,
    `export interface OfflineSettings {\n  enhancedRunHistory: boolean;\n`,
  ],
]);
edit(game("src", "system", "settings", "default-settings.ts"), "enhancedRunHistory", [
  [
    "defaultOfflineSettings",
    `const defaultOfflineSettings: OfflineSettings = {\n`,
    `const defaultOfflineSettings: OfflineSettings = {\n  enhancedRunHistory: false,\n`,
  ],
]);
edit(game("src", "ui", "settings", "settings-ui-items.ts"), "enhancedRunHistory", [
  [
    "Damage Range row",
    `  {\n    // Fight-menu damage-range/KO-label preview`,
    `  {\n`
      + `    // Which Run History screens the title menu opens (patches/all/node/run-history.js).\n`
      + `    key: "enhancedRunHistory",\n`
      + `    label: "Enhanced Run History",\n`
      + `    options: useOnOffOptions(),\n`
      + `  },\n`
      + `  {\n    // Fight-menu damage-range/KO-label preview`,
  ],
]);

// ── 6. Buttons ──────────────────────────────────────────────────────────────

edit(game("src", "ui-inputs.ts"), "RunArchiveUiHandler", [
  [
    "cycle button whitelist",
    `      RunInfoUiHandler,\n`,
    `      RunInfoUiHandler,\n      RunArchiveUiHandler,\n      RunViewUiHandler,\n`,
  ],
  [
    "filter button whitelist",
    `const whitelist = [StarterSelectUiHandler, PokedexUiHandler, PokedexPageUiHandler];`,
    `const whitelist = [StarterSelectUiHandler, PokedexUiHandler, PokedexPageUiHandler, RunArchiveUiHandler];`,
  ],
]);
{
  const file = game("src", "ui-inputs.ts");
  const src = readFile(file);
  if (!src.includes("#ui/run-history/")) {
    writeFile(
      file,
      `import { RunArchiveUiHandler } from "#ui/run-history/run-archive-ui-handler";\n`
        + `import { RunViewUiHandler } from "#ui/run-history/run-view-ui-handler";\n${src}`,
    );
  }
}

// The touch controls only show the tab and action buttons on the screens that use them.
{
  const file = game("index.css");
  let src = readFile(file);
  if (src.includes("RUN_ARCHIVE")) {
    console.log("SKIP index.css — RUN_ARCHIVE already present");
  } else {
    const extend = (button, modes) => {
      const rule = new RegExp(`(\\[data-ui-mode="[A-Z_]+"\\])(\\s*\\)\\s*#${button}\\b)`);
      if (!rule.test(src)) {
        console.error(`ERROR: Could not find the touch rule for #${button} in index.css.`);
        process.exit(1);
      }
      src = src.replace(rule, (_, last, tail) => `${last}${modes.map(m => `, [data-ui-mode="${m}"]`).join("")}${tail}`);
    };
    extend("apadCycleForm", ["RUN_ARCHIVE", "RUN_VIEW"]);
    extend("apadCycleShiny", ["RUN_ARCHIVE", "RUN_VIEW"]);
    extend("apadCycleAbility", ["RUN_ARCHIVE"]);
    writeFile(file, src);
  }
}

// ── 7 & 8. Fixes to the original screens ────────────────────────────────────

edit(game("src", "ui", "handlers", "run-info-ui-handler.ts"), "run-context", [
  [
    "ability lookup",
    `      const pPassiveInfo = pokemon.passive ? passiveLabel + ": " + pokemon.getPassiveAbility().name : "";\n`
      + `      const pAbilityInfo = abilityLabel + ": " + pokemon.getAbility(true).name;\n`,
    `      // pkr-offline: a randomizer run's abilities depend on its own challenges and seed.\n`
      + `      const [pPassiveInfo, pAbilityInfo] = withRunContext(this.runInfo, () => [\n`
      + `        pokemon.passive ? passiveLabel + ": " + pokemon.getPassiveAbility().name : "",\n`
      + `        abilityLabel + ": " + pokemon.getAbility(true).name,\n`
      + `      ]);\n`,
  ],
  [
    "challenge names",
    `          const localizationKey = toCamelCase(Challenges[chal.id]);\n`
      + `          rules.push(i18next.t(\`challenges:\${localizationKey}.name\`));\n`,
    `          // pkr-offline: include the chosen option.\n`
      + `          rules.push(challengeLabel(chal));\n`,
  ],
  [
    "held item position",
    `      const modifierIconsContainer = globalScene.add.container(\n`
      + `        8,\n`
      + `        this.runInfo.gameMode === GameModes.CHALLENGE ? 20 : 15,\n`
      + `      );\n`,
    `      // pkr-offline: start the icons under the rules text, and shrink a very long list of rules\n`
      + `      // so that one row of icons still fits above the run length.\n`
      + `      while (modeText.y + modeText.displayHeight > 52 && modeText.scale > 0.08) {\n`
      + `        modeText.setScale(modeText.scale * 0.95);\n`
      + `      }\n`
      + `      const iconsY = Math.max(\n`
      + `        this.runInfo.gameMode === GameModes.CHALLENGE ? 20 : 15,\n`
      + `        modeText.y + modeText.displayHeight - 5,\n`
      + `      );\n`
      + `      const iconRows = Phaser.Math.Clamp(Math.floor((68 - iconsY) / 15.75), 1, 3);\n`
      + `      const maxIcons = Math.min(20, iconRows * 7);\n`
      + `      const modifierIconsContainer = globalScene.add.container(8, iconsY);\n`,
  ],
  [
    "held item limit",
    `        if (++visibleModifierIndex === 20) {\n`
      + `          const maxItems = addTextObject(45, 90, "+", TextStyle.WINDOW);\n`
      + `          maxItems.setPositionRelative(modifierIconsContainer, 70, 45);\n`,
    `        if (++visibleModifierIndex === maxIcons) {\n`
      + `          const maxItems = addTextObject(45, 90, "+", TextStyle.WINDOW);\n`
      + `          maxItems.setPositionRelative(modifierIconsContainer, 70, 13 + 16 * (iconRows - 1));\n`,
  ],
  [
    "import",
    `import i18next from "i18next";\n`,
    `import i18next from "i18next";\nimport { challengeLabel, withRunContext } from "#system/offline/run-context";\n`,
  ],
]);

edit(game("src", "ui", "handlers", "save-slot-select-ui-handler.ts"), "run-context", [
  [
    "fallback name",
    `        fallbackName = "";\n`
      + `        for (const challenge of activeChallenges.slice(0, 3)) {\n`
      + `          if (fallbackName !== "") {\n`
      + `            fallbackName += ", ";\n`
      + `          }\n`
      + `          fallbackName += challenge.toChallenge().name;\n`
      + `        }\n\n`
      + `        if (activeChallenges.length > 3) {\n`
      + `          fallbackName += ", ...";\n`
      + `        } else if (fallbackName === "") {\n`
      + `          // Something went wrong when retrieving the names of the active challenges,\n`
      + `          // so fall back to just naming the run "Challenge"\n`
      + `          fallbackName = \`\${GameMode.getModeName(data.gameMode)}\`;\n`
      + `        }\n`,
    `        // pkr-offline: name the chosen options. Fewer fit on the line with them,\n`
      + `        // so the rest are counted.\n`
      + `        {\n`
      + `          const labels = activeChallenges.map(challengeLabel);\n`
      + `          const probe = addTextObject(0, 0, "", TextStyle.WINDOW);\n`
      + `          let shown = Math.min(3, labels.length);\n`
      + `          do {\n`
      + `            const rest = labels.length - shown;\n`
      + `            fallbackName = labels.slice(0, shown).join(", ") + (rest > 0 ? \`, +\${rest}\` : "");\n`
      + `            probe.setText(fallbackName);\n`
      + `          } while (probe.displayWidth > 288 && --shown > 0);\n`
      + `          probe.destroy();\n`
      + `        }\n`,
  ],
  [
    "import",
    `import i18next from "i18next";\n`,
    `import i18next from "i18next";\nimport { challengeLabel } from "#system/offline/run-context";\n`,
  ],
]);
