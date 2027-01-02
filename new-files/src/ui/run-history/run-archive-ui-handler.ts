/**
 * Enhanced Run History: every run, five to a page, with Favorites and a search
 * by Pokemon. Opening a run shows it in RunViewUiHandler.
 */

import { globalScene } from "#app/global-scene";
import { speciesDataRegistry } from "#app/global-species-data-registry";
import { Button } from "#enums/buttons";
import { TextStyle } from "#enums/text-style";
import { UiMode } from "#enums/ui-mode";
import type { Pokemon } from "#field/pokemon";
import { listRuns, type RunSummary, setFavorite } from "#system/offline/run-archive";
import { isNuzlocke } from "#system/offline/run-context";
import { addTextInputObject } from "#ui/text";
import { UiHandler } from "#ui/ui-handler";
import { formatLargeNumber } from "#utils/common";
import i18next from "i18next";
import { archiveUser, loadRun, modeName, syncArchive, type ViewedRun } from "./run-data";
import { backButton, COLOR, hints, type KeyName, paint, pill, rect, TEXT, tabStrip, tap, text } from "./run-ui-kit";

const PAGE_SIZE = 5;
/** Built pages kept for going back and forth. */
const KEPT_PAGES = 8;
const ROW_Y = 17.5;
const ROW_STEP = 30.5;
const ROW_HEIGHT = 29.3;
const MAX_MATCHES = 3;

enum Tab {
  ALL,
  FAVORITES,
  SEARCH,
}

/** A built page of the list, kept so that going back to it is only a matter of showing it. */
interface Page {
  root: Phaser.GameObjects.Container;
  rowPaint: Map<number, (selected: boolean) => void>;
  hintLayer: Phaser.GameObjects.Container | null;
}

interface SpeciesMatch {
  speciesId: number;
  name: string;
  runs: number;
}

export class RunArchiveUiHandler extends UiHandler {
  private container: Phaser.GameObjects.Container;
  /** Holds every built page; `content` is the one being built or shown. */
  private pageLayer: Phaser.GameObjects.Container;
  private content: Phaser.GameObjects.Container;
  private pages = new Map<string, Page>();
  private searchLayer: Phaser.GameObjects.Container;
  private input: any;

  private runs: RunSummary[] = [];
  private loaded = false;
  private failed = false;
  private tab = Tab.ALL;
  private selected = 0;
  /** The species being shown on the Search tab; null while the player is still typing. */
  private species: SpeciesMatch | null = null;
  private matches: SpeciesMatch[] = [];
  private matchCursor = 0;
  /** Rows of the current page, read once per draw. */
  private pageRuns = new Map<string, ViewedRun | null>();
  private generation = 0;
  /** The controller whose key icons are on screen. */
  private drawnPad: string | undefined;
  /** Each run's party, built once: making a Pokemon is slow. */
  private parties = new Map<string, Pokemon[]>();
  /** Repaints a row of the page on screen, by run index. */
  private rowPaint: Page["rowPaint"] = new Map();
  private hintLayer: Phaser.GameObjects.Container | null = null;

  override setup(): void {
    this.container = globalScene.add.container(0, -globalScene.scaledCanvas.height);
    this.container.setVisible(false);
    this.getUi().add(this.container);

    this.pageLayer = globalScene.add.container(0, 0);
    this.searchLayer = globalScene.add.container(0, 0);
    this.container.add([this.pageLayer, this.searchLayer]);

    globalScene //
      .loadImage("hall_of_fame_red", "ui")
      .loadImage("hall_of_fame_blue", "ui")
      // The game unloads the rival sprites; the run screen needs them back.
      .loadAtlas("rival_f", "trainer")
      .loadAtlas("rival_m", "trainer");
    globalScene.load.start();
  }

  override show(args: any[]): boolean {
    super.show(args);
    this.tab = Tab.ALL;
    this.selected = 0;
    this.species = null;
    this.matches = [];
    this.runs = [];
    this.loaded = false;
    this.failed = false;
    this.getUi().bringToTop(this.container);
    this.container.setVisible(true);
    this.dropPages();
    this.draw();

    syncArchive()
      .catch(err => console.warn("pkr-offline: could not copy runs into the archive", err))
      .then(() => listRuns(archiveUser()))
      .then(runs => {
        this.runs = runs;
        this.loaded = true;
        if (this.active) {
          this.dropPages();
          this.draw();
          this.loadAhead();
        }
      })
      .catch(err => {
        console.error("pkr-offline: could not read the run archive", err);
        this.failed = true;
        this.dropPages();
        this.draw();
      });
    return true;
  }

  override clear(): void {
    super.clear();
    this.generation++;
    this.removeSearchBox();
    this.dropPages();
    this.pageRuns.clear();
    for (const party of this.parties.values()) {
      for (const pokemon of party) {
        pokemon.destroy();
      }
    }
    this.parties.clear();
    this.container.setVisible(false);
  }

  // ── State ────────────────────────────────────────────────────────────────

  private get visibleRuns(): RunSummary[] {
    if (this.tab === Tab.FAVORITES) {
      return this.runs.filter(r => r.isFavorite);
    }
    if (this.tab === Tab.SEARCH) {
      const species = this.species?.speciesId;
      return species ? this.runs.filter(r => r.species.includes(species)) : [];
    }
    return this.runs;
  }

  /** Keyboard keys currently held down in the search box. */
  private readonly heldKeys = new Set<string>();

  private get typing(): boolean {
    return this.tab === Tab.SEARCH && !this.species;
  }

  private get inputFocused(): boolean {
    return !!this.input?.isFocused;
  }

  private setTab(tab: Tab): void {
    this.tab = tab;
    this.selected = 0;
    this.species = null;
    // The search box starts empty again, so the last matches must go too.
    this.matches = [];
    this.draw();
  }

  private newSearch(): void {
    this.species = null;
    this.matches = [];
    this.selected = 0;
    this.draw();
  }

  private findMatches(query: string): SpeciesMatch[] {
    const wanted = query.trim().toLowerCase();
    if (!wanted) {
      return [];
    }
    const counts = new Map<number, number>();
    for (const run of this.runs) {
      for (const id of run.species) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return [...counts]
      .map(([speciesId, runs]) => ({
        speciesId,
        runs,
        name: speciesDataRegistry.getSpecies(speciesId as any)?.name ?? "",
      }))
      .filter(m => m.name.toLowerCase().includes(wanted))
      .sort(
        (a, b) =>
          Number(!a.name.toLowerCase().startsWith(wanted)) - Number(!b.name.toLowerCase().startsWith(wanted))
          || a.name.localeCompare(b.name),
      )
      .slice(0, MAX_MATCHES);
  }

  private pickMatch(index: number): boolean {
    const match = this.matches[index];
    if (!match) {
      return false;
    }
    this.species = match;
    this.selected = 0;
    this.draw();
    return true;
  }

  private toggleFavorite(run: RunSummary): void {
    run.isFavorite = !run.isFavorite;
    setFavorite(run.id, run.isFavorite).catch(err => console.warn("pkr-offline: could not save favorite", err));
    // Kept pages show the old ribbon and the old Favorites list.
    this.dropPages();
    this.selected = Math.max(0, Math.min(this.selected, this.visibleRuns.length - 1));
    this.draw();
  }

  private async open(run: RunSummary): Promise<void> {
    const viewed = await loadRun(run).catch(err => {
      console.error("pkr-offline: could not open run", err);
      return null;
    });
    if (!viewed) {
      this.getUi().playError();
      return;
    }
    if (this.active && this.getUi().mode === UiMode.RUN_ARCHIVE) {
      this.getUi().setOverlayMode(UiMode.RUN_VIEW, viewed);
    }
  }

  private close(): void {
    this.getUi().revertMode();
  }

  private back(): void {
    if (this.inputFocused) {
      this.input.setBlur();
    }
    this.close();
  }

  // ── Input ────────────────────────────────────────────────────────────────

  override processInput(button: Button): boolean {
    // Cursor moves only repaint, so rebuild when the key icons belong to another controller.
    if (globalScene.inputController?.getLastSourceType() !== this.drawnPad) {
      this.dropPages();
      this.draw();
    }
    // While the player types, the keyboard's letters and Backspace are text, not game buttons.
    if (this.inputFocused) {
      if (button === Button.SUBMIT) {
        return this.pickMatch(0);
      }
      // A held key here is Backspace or a letter bound to Cancel; without one it is a pad or touch button.
      if (button === Button.CANCEL && this.heldKeys.size === 0) {
        this.input.setBlur();
        return true;
      }
      return false;
    }

    const runs = this.visibleRuns;
    const pages = Math.ceil(runs.length / PAGE_SIZE);
    const success = true;

    switch (button) {
      case Button.CANCEL:
        this.close();
        break;
      case Button.CYCLE_FORM:
        this.setTab((this.tab + 2) % 3);
        break;
      case Button.CYCLE_SHINY:
        this.setTab((this.tab + 1) % 3);
        break;
      case Button.STATS:
        if (this.tab !== Tab.SEARCH) {
          return false;
        }
        this.newSearch();
        break;
      case Button.UP:
      case Button.DOWN: {
        if (runs.length === 0) {
          return false;
        }
        const step = button === Button.UP ? -1 : 1;
        this.select((this.selected + step + runs.length) % runs.length);
        break;
      }
      case Button.LEFT:
      case Button.RIGHT: {
        const step = button === Button.LEFT ? -1 : 1;
        if (this.typing) {
          if (this.matches.length === 0) {
            return false;
          }
          this.matchCursor = (this.matchCursor + step + this.matches.length) % this.matches.length;
          this.draw();
          break;
        }
        const page = Math.floor(this.selected / PAGE_SIZE) + step;
        if (page < 0 || page >= pages) {
          return false;
        }
        this.selected = page * PAGE_SIZE;
        this.draw();
        break;
      }
      case Button.ACTION:
      case Button.SUBMIT:
        if (this.typing) {
          if (this.matches.length > 0) {
            this.pickMatch(this.matchCursor);
          } else {
            // Deferred so the key that got us here is not typed into the box.
            setTimeout(() => this.input?.setFocus(), 50);
          }
        } else if (runs[this.selected]) {
          void this.open(runs[this.selected]);
        } else {
          return false;
        }
        break;
      case Button.CYCLE_ABILITY:
        if (!runs[this.selected] || this.typing) {
          return false;
        }
        this.toggleFavorite(runs[this.selected]);
        break;
      default:
        return false;
    }

    if (success) {
      this.getUi().playSelect();
    }
    return success;
  }

  /** Moves the cursor, rebuilding the screen only when the page changes. */
  private select(index: number): void {
    const from = this.rowPaint.get(this.selected);
    const to = this.rowPaint.get(index);
    const wasFavorite = this.visibleRuns[this.selected]?.isFavorite;
    this.selected = index;
    if (!from || !to) {
      this.draw();
      return;
    }
    from(false);
    to(true);
    if (this.visibleRuns[index]?.isFavorite !== wasFavorite) {
      this.drawHints();
    }
  }

  private drawHints(): void {
    if (!this.hintLayer) {
      this.hintLayer = globalScene.add.container(0, 0);
      this.content.add(this.hintLayer);
    }
    this.hintLayer.removeAll(true);
    const keys: [KeyName[], string][] = [
      [["up", "down"], "Run"],
      [["left", "right"], "Page"],
      [["action"], "Open"],
      [["favorite"], this.visibleRuns[this.selected]?.isFavorite ? "Unfavorite" : "Favorite"],
    ];
    if (this.tab === Tab.SEARCH) {
      keys.push([["search"], "New search"]);
    }
    keys.push([["back"], "Back"]);
    hints(this.hintLayer, keys);
  }

  // ── Drawing ──────────────────────────────────────────────────────────────

  private draw(): void {
    this.drawnPad = globalScene.inputController?.getLastSourceType();
    const generation = ++this.generation;
    if (!this.typing) {
      this.removeSearchBox();
    }
    const key = this.pageKey();
    const kept = key ? this.pages.get(key) : undefined;
    // Anything not kept (the search screen, a page left half built) is finished with.
    const keptRoots = new Set([...this.pages.values()].map(p => p.root));
    for (const child of [...this.pageLayer.list] as Phaser.GameObjects.Container[]) {
      if (keptRoots.has(child)) {
        child.setVisible(child === kept?.root);
      } else {
        child.destroy();
      }
    }
    if (kept) {
      this.content = kept.root;
      this.rowPaint = kept.rowPaint;
      this.hintLayer = kept.hintLayer;
      this.rowPaint.forEach((paintRow, i) => paintRow(i === this.selected));
      this.drawHints();
      return;
    }

    this.content = globalScene.add.container(0, 0);
    this.pageLayer.add(this.content);
    this.rowPaint = new Map();
    this.hintLayer = null;
    const { width, height } = globalScene.scaledCanvas;
    rect(this.content, 0, 0, width, height, COLOR.bg);
    // Swallow taps so nothing underneath reacts to them.
    tap(this.content, 0, 0, width, height, () => this.input?.setBlur()).input!.cursor = "default";

    backButton(this.content, () => this.back());
    text(this.content, 18, 3, "Run History", 11);
    tabStrip(this.content, ["All Runs", "Favorites", "Search"], this.tab, !this.typing, i => this.setTab(i));

    if (this.typing) {
      this.drawSearch();
      return;
    }
    if (this.species) {
      const label = `${this.species.name}  ×`;
      const w = pill(this.content, 84, 3.5, label, COLOR.raised, TEXT.accent, 8);
      tap(this.content, 84, 0, w, 15, () => this.newSearch());
    }
    void this.drawPage(generation, key);
  }

  /** What a kept page is filed under; empty for screens that are not kept. */
  private pageKey(): string {
    if (this.typing || !this.loaded) {
      return "";
    }
    return `${this.tab}:${this.species?.speciesId ?? 0}:${Math.floor(this.selected / PAGE_SIZE)}`;
  }

  private dropPages(): void {
    this.pages.clear();
    this.pageLayer.removeAll(true);
    this.rowPaint = new Map();
    this.hintLayer = null;
  }

  private keepPage(key: string): void {
    this.pages.set(key, { root: this.content, rowPaint: this.rowPaint, hintLayer: this.hintLayer });
    const [oldest] = this.pages.keys();
    if (this.pages.size > KEPT_PAGES && oldest !== undefined && oldest !== key) {
      this.pages.get(oldest)?.root.destroy();
      this.pages.delete(oldest);
    }
  }

  /** The Pokemon on a run's row, made once. */
  private party(id: string, viewed: ViewedRun): Pokemon[] {
    let party = this.parties.get(id);
    if (!party) {
      party = viewed.run.party.map(data => data.toPokemon());
      this.parties.set(id, party);
    }
    return party;
  }

  /** Reads the next page and the first favorites ahead of time, one run per turn. */
  private loadAhead(): void {
    const favorites = this.runs.filter(r => r.isFavorite).slice(0, PAGE_SIZE);
    const queue = [...this.runs.slice(PAGE_SIZE, PAGE_SIZE * 2), ...favorites];
    const generation = this.runs;
    const next = async () => {
      const summary = queue.shift();
      if (!summary || !this.active || generation !== this.runs) {
        return;
      }
      const viewed = this.pageRuns.get(summary.id) ?? (await loadRun(summary).catch(() => null));
      if (viewed && this.active && generation === this.runs) {
        this.pageRuns.set(summary.id, viewed);
        this.party(summary.id, viewed);
      }
      setTimeout(next, 60);
    };
    setTimeout(next, 250);
  }

  private drawEmpty(message: string): void {
    text(this.content, globalScene.scaledCanvas.width / 2, 80, message, 10, TEXT.muted, "center");
  }

  private async drawPage(generation: number, key: string): Promise<void> {
    const runs = this.visibleRuns;
    const pages = Math.max(1, Math.ceil(runs.length / PAGE_SIZE));
    const page = Math.floor(this.selected / PAGE_SIZE);
    const shown = runs.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

    await Promise.all(
      shown
        .filter(r => !this.pageRuns.has(r.id))
        .map(async r => this.pageRuns.set(r.id, await loadRun(r).catch(() => null))),
    );
    if (generation !== this.generation) {
      return;
    }

    if (this.failed) {
      this.drawEmpty("Run history could not be read on this device.");
    } else if (!this.loaded) {
      this.drawEmpty(i18next.t("menu:loading"));
    } else if (runs.length === 0) {
      this.drawEmpty(
        this.tab === Tab.FAVORITES
          ? "No favorites yet."
          : this.tab === Tab.SEARCH
            ? "No runs with that Pokemon."
            : "No runs yet.",
      );
    }

    shown.forEach((run, i) => this.drawRow(run, page * PAGE_SIZE + i, ROW_Y + i * ROW_STEP));

    this.drawHints();

    this.drawPager(page, pages);
    if (key) {
      this.keepPage(key);
    }
  }

  private drawPager(page: number, pages: number): void {
    const arrow = (x: number, glyph: string, enabled: boolean, to: number) => {
      rect(this.content, x, 169.5, 14, 10, COLOR.raised, 3);
      text(this.content, x + 7, 168.6, glyph, 11, enabled ? TEXT.main : "#565d78", "center");
      if (enabled) {
        tap(this.content, x - 2, 166, 18, 14, () => {
          this.selected = to * PAGE_SIZE;
          this.draw();
        });
      }
    };
    arrow(264, "‹", page > 0, page - 1);
    arrow(304, "›", page < pages - 1, page + 1);
    text(this.content, 291, 171, `${page + 1} / ${pages}`, 7.5, TEXT.main, "center");
  }

  private drawRow(summary: RunSummary, index: number, y: number): void {
    const box = globalScene.add.graphics();
    this.content.add(box);
    const paintRow = (selected: boolean) => {
      const color = selected ? COLOR.raised : COLOR.panel;
      paint(box, 3, y, 314, ROW_HEIGHT, color, 3, selected ? COLOR.accent : undefined);
    };
    paintRow(index === this.selected);
    this.rowPaint.set(index, paintRow);

    const middle = y + ROW_HEIGHT / 2;
    const ribbon = globalScene.add.image(11, middle - 5, "favorite").setAlpha(summary.isFavorite ? 1 : 0.25);
    ribbon.setScale(8 / ribbon.height);
    this.content.add(ribbon);

    const result = summary.isVictory ? i18next.t("runHistory:victory") : "Defeat";
    const resultText = text(this.content, 19, middle - 11, result, 10, summary.isVictory ? TEXT.victory : TEXT.defeat);

    const viewed = this.pageRuns.get(summary.id);
    if (viewed) {
      const { run } = viewed;
      const wave = text(
        this.content,
        22 + resultText.displayWidth,
        middle - 10.5,
        `${i18next.t("saveSlotSelectUiHandler:wave")} ${run.waveIndex}`,
        9,
      );
      if (isNuzlocke(run)) {
        pill(this.content, 27 + resultText.displayWidth + wave.displayWidth, middle - 11, "NUZLOCKE", COLOR.nuzlocke);
      }
      text(this.content, 19, middle + 1, modeName(run), 8.5, TEXT.soft);

      this.party(summary.id, viewed).forEach((pokemon, i) => {
        const x = 160 + i * 26;
        const icon = globalScene.addPokemonIcon(pokemon, x + 13, middle - 14, 0.5, 0);
        icon.setScale(0.65);
        this.content.add(icon);
        const level = `${i18next.t("saveSlotSelectUiHandler:lv")}${formatLargeNumber(pokemon.level, 1000)}`;
        text(this.content, x + 13, middle + 5, level, 6.8, TEXT.muted, "center");
      });
    }
    text(this.content, 82, middle + 1, new Date(summary.timestamp).toLocaleDateString(), 8.5, TEXT.muted);

    tap(this.content, 3, y, 314, ROW_HEIGHT, () => {
      this.select(index);
      void this.open(summary);
    });
    tap(this.content, 3, y, 16, ROW_HEIGHT, () => this.toggleFavorite(summary));
  }

  // ── Search ───────────────────────────────────────────────────────────────

  private createSearchBox(): void {
    const box = globalScene.add.container(0, 0);
    rect(box, 3, 18, 314, 15, COLOR.panel, 4, COLOR.accent);
    this.input = addTextInputObject(8, 17, 1820, 96, TextStyle.TOOLTIP_CONTENT, {
      type: "text",
      maxLength: 24,
      placeholder: "Type a Pokemon name",
    }).setOrigin(0, 0);
    // Keeps the game at full size while the on-screen keyboard is open (see canvas-scale-fix.js).
    this.input.node?.setAttribute("data-pkr-hold-scale", "");
    this.input.node?.setAttribute("autocomplete", "off");
    this.input.node?.setAttribute("enterkeyhint", "search");
    box.add(this.input);
    this.heldKeys.clear();
    this.input.node?.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        this.input?.setBlur();
      } else {
        this.heldKeys.add(event.code);
      }
    });
    this.input.node?.addEventListener("keyup", (event: KeyboardEvent) => this.heldKeys.delete(event.code));
    this.input.node?.addEventListener("blur", () => this.heldKeys.clear());
    this.input.on("textchange", () => {
      this.matches = this.findMatches(this.input.text);
      this.matchCursor = 0;
      this.draw();
    });
    this.searchLayer.add(box);
  }

  private removeSearchBox(): void {
    if (this.input) {
      this.input.setBlur();
      this.input = null;
    }
    this.searchLayer.removeAll(true);
  }

  private drawSearch(): void {
    if (!this.input) {
      this.createSearchBox();
    }
    // Keep the input above the background that was just redrawn.
    this.container.bringToTop(this.searchLayer);

    this.matches.forEach((match, i) => {
      const x = 3 + i * 106;
      const selected = i === this.matchCursor;
      rect(this.content, x, 36, 102, 26, selected ? COLOR.raised : COLOR.panel, 4, selected ? COLOR.accent : undefined);
      const species = speciesDataRegistry.getSpecies(match.speciesId as any);
      const icon = globalScene.add.sprite(x + 16, 36, species.getIconAtlasKey()).setOrigin(0.5, 0);
      icon.setFrame(species.getIconId(false)).setScale(0.7);
      this.content.add(icon);
      text(this.content, x + 34, 40, match.name, 9);
      text(this.content, x + 34, 50, match.runs === 1 ? "1 run" : `${match.runs} runs`, 7.5, TEXT.muted);
      tap(this.content, x, 36, 102, 26, () => this.pickMatch(i));
    });
    if (this.matches.length === 0 && this.input.text) {
      text(this.content, 8, 40, "No runs with that Pokemon.", 9, TEXT.muted);
    }
    hints(this.content, [
      [["left", "right"], "Match"],
      [["action"], this.matches.length > 0 ? "Pick" : "Type"],
      [["back"], "Back"],
    ]);
  }

  /** Hidden while a run is open: the text box is a page element and would sit above it. */
  setSearchVisible(visible: boolean): void {
    this.input?.setVisible(visible);
  }
}
