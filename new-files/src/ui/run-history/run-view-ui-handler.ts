/**
 * One archived run, in three tabs.
 *
 *   Team    - the six cards with the run's challenges, made to be screenshot.
 *             Picking a card shows that Pokemon on its own.
 *   Details - every held item, with what each one does.
 *   Run     - how it ended, the mode, the numbers and the player's items.
 *
 * Everything the game's own run info screen shows is on one of these.
 */

import { globalScene } from "#app/global-scene";
import { settings } from "#app/global-settings-manager";
import type { PokemonMove } from "#data/moves/pokemon-move";
import { getNatureName, getNatureStatMultiplier } from "#data/nature";
import { Button } from "#enums/buttons";
import type { MysteryEncounterType } from "#enums/mystery-encounter-type";
import { PlayerGender } from "#enums/player-gender";
import { PokemonType } from "#enums/pokemon-type";
import { TextStyle } from "#enums/text-style";
import { TrainerVariant } from "#enums/trainer-variant";
import { UiMode } from "#enums/ui-mode";
import type { Pokemon } from "#field/pokemon";
import type { PersistentModifier } from "#modifiers/modifier";
import { getLuckString, getLuckTextTint } from "#modifiers/modifier-type";
import { getVariantTint } from "#sprites/variant";
import {
  abilityName,
  activeChallengeLabels,
  isNuzlocke,
  resolveAbilities,
  withRunContext,
} from "#system/offline/run-context";
import { addTextObject, RAINBOW_TINT } from "#ui/text";
import { UiHandler } from "#ui/ui-handler";
import {
  formatFancyLargeNumber,
  formatLargeNumber,
  formatMoney,
  getLocalizedSpriteKey,
  getPlayTimeString,
} from "#utils/common";
import i18next from "i18next";
import Phaser from "phaser";
import {
  defeatedByTrainer,
  isPersonalBest,
  modeName,
  type RunItems,
  runItems,
  trainerName,
  type ViewedRun,
} from "./run-data";
import {
  backButton,
  COLOR,
  fitText,
  hints,
  itemBox,
  type KeyName,
  paint,
  pill,
  rect,
  TEXT,
  tabStrip,
  tap,
  text,
  typeColor,
} from "./run-ui-kit";

enum Tab {
  TEAM,
  DETAILS,
  RUN,
}

/** A built screen, kept so that going back to it is only a matter of showing it. */
interface Page {
  root: Phaser.GameObjects.Container;
  cardPaint: ((selected: boolean) => void)[];
  railPaint: ((selected: boolean) => void)[];
  itemPaint: Map<number, (selected: boolean) => void>;
  buttonPaint: ((selected: boolean) => void)[];
  tooltipLayer: Phaser.GameObjects.Container | null;
}

enum Art {
  NONE,
  HALL_OF_FAME,
  ENDING,
}

const GRID_COLUMNS = 13;
const GRID_ROWS = 6;
const STAT_KEYS = ["hp", "atk", "def", "spatk", "spdef", "spd"] as const;

/** What the screens need about one party member, read once when the run opens. */
interface Member {
  name: string;
  level: number;
  nature: string;
  natureValue: number;
  ability: string;
  passive: string;
  types: number[];
  stats: number[];
  moves: (PokemonMove | undefined)[];
  shiny: boolean;
  doubleShiny: boolean;
  shinyTint: number;
  fusionTint: number;
  fused: boolean;
}

export class RunViewUiHandler extends UiHandler {
  private container: Phaser.GameObjects.Container;
  /** Holds every built screen; `content` is the one being built or shown. */
  private pageLayer: Phaser.GameObjects.Container;
  private content: Phaser.GameObjects.Container;
  private pages = new Map<string, Page>();
  private warmup: ReturnType<typeof setTimeout> | undefined;
  private artContainer: Phaser.GameObjects.Container;

  private viewed: ViewedRun;
  private members: Member[] = [];
  /** The party, built once per run: making a Pokemon is slow. */
  private party: Pokemon[] = [];
  /** Move the selection outline without rebuilding the screen. */
  private cardPaint: ((selected: boolean) => void)[] = [];
  private railPaint: ((selected: boolean) => void)[] = [];
  private itemPaint: Page["itemPaint"] = new Map();
  private buttonPaint: ((selected: boolean) => void)[] = [];
  private tooltipLayer: Phaser.GameObjects.Container | null = null;
  private items: RunItems;
  private luck = 0;
  /** The controller whose key icons are on screen. */
  private drawnPad: string | undefined;

  private tab = Tab.TEAM;
  private member = 0;
  /** Team tab: whether one Pokemon's card is open. */
  private card = false;
  /** Details tab: cursor in the item grid, or -1 while it is on the list at the left. */
  private gridCursor = -1;
  private runButton = 0;
  private art = Art.NONE;

  override setup(): void {
    this.container = globalScene.add.container(0, -globalScene.scaledCanvas.height);
    this.container.setVisible(false);
    this.getUi().add(this.container);
    this.pageLayer = globalScene.add.container(0, 0);
    this.artContainer = globalScene.add.container(0, 0);
    this.container.add([this.pageLayer, this.artContainer]);
  }

  override show(args: any[]): boolean {
    super.show(args);
    this.viewed = args[0] as ViewedRun;
    this.tab = Tab.TEAM;
    this.member = 0;
    this.card = false;
    this.gridCursor = -1;
    this.runButton = 0;
    this.art = Art.NONE;
    this.dropPages();
    this.read();
    this.setListSearchVisible(false);
    this.getUi().bringToTop(this.container);
    this.container.setVisible(true);
    this.getUi().hideTooltip();
    this.draw();
    this.buildAhead([Tab.DETAILS, Tab.RUN]);
    return true;
  }

  override clear(): void {
    super.clear();
    this.dropPages();
    this.artContainer.removeAll(true);
    this.releaseParty();
    this.container.setVisible(false);
    this.setListSearchVisible(true);
  }

  /** The list's search box is a page element; it would sit above this screen. */
  private setListSearchVisible(visible: boolean): void {
    (this.getUi() as any).handlers[UiMode.RUN_ARCHIVE]?.setSearchVisible?.(visible);
  }

  private read(): void {
    const { run } = this.viewed;
    const abilities = this.viewed.abilities ?? resolveAbilities(run);
    this.releaseParty();
    this.party = withRunContext(run, () => run.party.map(data => data.toPokemon()));
    this.members = withRunContext(run, () =>
      this.party.map((pokemon, i) => {
        const doubleShiny = pokemon.isFusion() && pokemon.shiny && pokemon.fusionShiny;
        const shiny = pokemon.isShiny();
        const member: Member = {
          name: pokemon.getNameToRender(),
          level: pokemon.level,
          nature: getNatureName(pokemon.getNature()),
          natureValue: pokemon.getNature(),
          ability: abilityName(abilities[i]?.ability ?? null),
          passive: abilityName(abilities[i]?.passive ?? null),
          types: pokemon.getTypes(),
          stats: [...pokemon.stats],
          moves: [...pokemon.getMoveset(true)],
          shiny,
          doubleShiny,
          shinyTint: shiny ? getVariantTint(doubleShiny ? pokemon.variant : pokemon.getVariant()) : 0,
          fusionTint: doubleShiny ? getVariantTint(pokemon.fusionVariant) : 0,
          fused: !!pokemon.fusionSpecies,
        };
        return member;
      }),
    );
    this.items = runItems(run);
    this.luck = Phaser.Math.Clamp(
      this.party.reduce((total, pokemon) => total + pokemon.getLuck(), 0),
      0,
      14,
    );
  }

  private releaseParty(): void {
    for (const pokemon of this.party) {
      pokemon.destroy();
    }
    this.party = [];
  }

  // ── Input ────────────────────────────────────────────────────────────────

  private setTab(tab: Tab): void {
    this.tab = tab;
    this.card = false;
    this.gridCursor = -1;
    this.runButton = 0;
    // "Run items" in the Details list has no counterpart on the Team tab.
    this.member = Math.min(this.member, this.members.length - (tab === Tab.DETAILS ? 0 : 1));
    this.draw();
  }

  private back(): void {
    if (this.art !== Art.NONE) {
      this.showArt(Art.NONE);
    } else if (this.card) {
      this.card = false;
      this.draw();
    } else {
      this.getUi().revertMode();
    }
  }

  override processInput(button: Button): boolean {
    // Cursor moves only repaint, so rebuild when the key icons belong to another controller.
    if (globalScene.inputController?.getLastSourceType() !== this.drawnPad) {
      this.dropPages();
      this.draw();
    }
    if (button === Button.CANCEL) {
      this.back();
      this.getUi().playSelect();
      return true;
    }
    if (this.art !== Art.NONE) {
      if (button !== Button.ACTION) {
        return false;
      }
      this.showArt(Art.NONE);
      this.getUi().playSelect();
      return true;
    }

    let success = false;
    if (button === Button.CYCLE_FORM) {
      this.setTab((this.tab + 2) % 3);
      success = true;
    } else if (button === Button.CYCLE_SHINY) {
      this.setTab((this.tab + 1) % 3);
      success = true;
    } else if (this.tab === Tab.TEAM) {
      success = this.teamInput(button);
    } else if (this.tab === Tab.DETAILS) {
      success = this.detailsInput(button);
    } else {
      success = this.runInput(button);
    }

    if (success) {
      this.getUi().playSelect();
    }
    return success;
  }

  private teamInput(button: Button): boolean {
    const count = this.members.length;
    if (this.card) {
      if (button !== Button.UP && button !== Button.DOWN) {
        return false;
      }
      this.member = (this.member + (button === Button.UP ? -1 : 1) + count) % count;
      this.draw();
      return true;
    }
    let next = this.member;
    switch (button) {
      case Button.LEFT:
        next -= 1;
        break;
      case Button.RIGHT:
        next += 1;
        break;
      case Button.UP:
        next -= 2;
        break;
      case Button.DOWN:
        next += 2;
        break;
      case Button.ACTION:
        this.card = true;
        this.draw();
        return true;
      default:
        return false;
    }
    if (next < 0 || next >= count) {
      return false;
    }
    this.cardPaint[this.member]?.(false);
    this.member = next;
    this.cardPaint[next]?.(true);
    return true;
  }

  private get gridItems(): PersistentModifier[] {
    return this.member < this.members.length ? this.items.held[this.member] : this.items.player;
  }

  private detailsInput(button: Button): boolean {
    const entries = this.members.length + 1;
    const total = this.gridItems.length;
    const before = this.gridCursor;
    let cursor = before;
    if (before < 0) {
      if (button === Button.UP || button === Button.DOWN) {
        this.member = (this.member + (button === Button.UP ? -1 : 1) + entries) % entries;
        this.draw();
        return true;
      }
      if ((button === Button.RIGHT || button === Button.ACTION) && total > 0) {
        cursor = 0;
      } else {
        return false;
      }
    } else if (button === Button.LEFT) {
      cursor = before % GRID_COLUMNS === 0 ? -1 : before - 1;
    } else if (button === Button.RIGHT && before < total - 1) {
      cursor = before + 1;
    } else if (button === Button.UP && before >= GRID_COLUMNS) {
      cursor = before - GRID_COLUMNS;
    } else if (button === Button.DOWN && before + GRID_COLUMNS - (before % GRID_COLUMNS) < total) {
      cursor = Math.min(before + GRID_COLUMNS, total - 1);
    } else {
      return false;
    }
    this.moveItemCursor(cursor);
    return true;
  }

  /** The first item shown: the grid scrolls by whole rows to keep the cursor in view. */
  private firstItem(cursor: number): number {
    return Math.max(0, Math.floor(Math.max(cursor, 0) / GRID_COLUMNS) - GRID_ROWS + 1) * GRID_COLUMNS;
  }

  private moveItemCursor(cursor: number): void {
    const before = this.gridCursor;
    this.gridCursor = cursor;
    if (this.firstItem(before) !== this.firstItem(cursor)) {
      this.draw();
      return;
    }
    this.itemPaint.get(before)?.(false);
    this.itemPaint.get(cursor)?.(true);
    this.railPaint[this.member]?.(true);
    this.drawItemTooltip();
  }

  private runInput(button: Button): boolean {
    if (!this.viewed.summary.isVictory) {
      return false;
    }
    if (button === Button.LEFT || button === Button.RIGHT) {
      this.runButton = button === Button.LEFT ? 0 : 1;
      this.buttonPaint.forEach((paintButton, i) => paintButton(i === this.runButton));
      return true;
    }
    if (button === Button.ACTION) {
      this.showArt(this.runButton === 0 ? Art.HALL_OF_FAME : Art.ENDING);
      return true;
    }
    return false;
  }

  // ── Drawing ──────────────────────────────────────────────────────────────

  private draw(): void {
    this.drawnPad = globalScene.inputController?.getLastSourceType();
    const key = this.pageKey();
    const page = this.pages.get(key) ?? this.buildPage(key);
    for (const other of this.pages.values()) {
      other.root.setVisible(other === page);
    }
    this.content = page.root;
    this.cardPaint = page.cardPaint;
    this.railPaint = page.railPaint;
    this.itemPaint = page.itemPaint;
    this.buttonPaint = page.buttonPaint;
    this.tooltipLayer = page.tooltipLayer;
    // A kept screen may show an older cursor position.
    this.cardPaint.forEach((paintCard, i) => paintCard(i === this.member));
    this.railPaint.forEach((paintEntry, i) => paintEntry(i === this.member));
    this.itemPaint.forEach((paintItem, i) => paintItem(i === this.gridCursor));
    this.buttonPaint.forEach((paintButton, i) => paintButton(i === this.runButton));
    this.drawItemTooltip();
  }

  /** What makes one built screen differ from another; cursors are only repainted. */
  private pageKey(): string {
    if (this.tab === Tab.TEAM) {
      return this.card ? `card:${this.member}` : "team";
    }
    return this.tab === Tab.DETAILS ? `details:${this.member}:${this.firstItem(this.gridCursor)}` : "run";
  }

  private buildPage(key: string): Page {
    this.content = globalScene.add.container(0, 0);
    this.pageLayer.add(this.content);
    this.cardPaint = [];
    this.railPaint = [];
    this.itemPaint = new Map();
    this.buttonPaint = [];
    this.tooltipLayer = null;
    const { width, height } = globalScene.scaledCanvas;
    rect(this.content, 0, 0, width, height, COLOR.bg);
    tap(this.content, 0, 0, width, height, () => {}).input!.cursor = "default";
    this.drawHeader();
    if (this.tab === Tab.TEAM) {
      this.card ? this.drawCard() : this.drawOverview();
    } else if (this.tab === Tab.DETAILS) {
      this.drawDetails();
    } else {
      this.drawRun();
    }
    const page: Page = {
      root: this.content,
      cardPaint: this.cardPaint,
      railPaint: this.railPaint,
      itemPaint: this.itemPaint,
      buttonPaint: this.buttonPaint,
      tooltipLayer: this.tooltipLayer,
    };
    this.pages.set(key, page);
    return page;
  }

  /** Builds the other tabs while nothing is happening, one per turn, so the first switch is quick too. */
  private buildAhead(tabs: Tab[]): void {
    const [next, ...rest] = tabs;
    if (next === undefined) {
      return;
    }
    this.warmup = setTimeout(() => {
      const shown = this.tab;
      this.tab = next;
      if (!this.pages.has(this.pageKey())) {
        this.buildPage(this.pageKey()).root.setVisible(false);
      }
      this.tab = shown;
      this.draw();
      this.buildAhead(rest);
    }, 120);
  }

  private dropPages(): void {
    clearTimeout(this.warmup);
    this.pages.clear();
    this.pageLayer.removeAll(true);
    this.tooltipLayer = null;
  }

  private drawHeader(): void {
    const { run, summary } = this.viewed;
    backButton(this.content, () => this.back());
    const title = fitText(text(this.content, 18, 1.8, run.name || modeName(run), 10), 80);
    let x = 22 + title.displayWidth;
    if (isNuzlocke(run)) {
      x += pill(this.content, x, 2.5, "NUZLOCKE", COLOR.nuzlocke);
    }
    const wave = `${i18next.t("saveSlotSelectUiHandler:wave")} ${run.waveIndex}`;
    const result = summary.isVictory ? i18next.t("runHistory:victory") : "Defeat";
    const status = this.viewed.preview ? wave : `${result} · ${wave}`;
    const color = this.viewed.preview ? TEXT.soft : summary.isVictory ? TEXT.victory : TEXT.defeat;
    const statusText = text(this.content, 163, 3, status, 8.5, color, "right");
    fitText(statusText, Math.max(30, 161 - x));
    tabStrip(this.content, ["Team", "Details", "Run"], this.tab, true, i => this.setTab(i));
  }

  /** The active challenges as one wrapping line of text. Returns the y below it. */
  private drawChallengeLine(): number {
    const { run } = this.viewed;
    const labels = activeChallengeLabels(run);
    if (labels.length === 0) {
      labels.push(isPersonalBest(run) ? `${modeName(run)} [${i18next.t("runHistory:personalBest")}]` : modeName(run));
    }
    let x = 5;
    let y = 15;
    for (const label of labels) {
      const [name, option] = label.split(/ \((.*)\)$/);
      const head = text(this.content, x, y, option ? `${name}: ` : name, 8);
      const tail = option ? text(this.content, x + head.displayWidth, y, option, 8, TEXT.accent) : null;
      const width = head.displayWidth + (tail?.displayWidth ?? 0);
      if (x > 5 && x + width > 315) {
        x = 5;
        y += 7.5;
        head.setPosition(x, y + 0.5);
        tail?.setPosition(x + head.displayWidth, y + 0.5);
      } else if (x > 5) {
        rect(this.content, x - 4, y + 1.5, 0.7, 6, 0x596080);
      }
      x += width + 8;
    }
    return y + 10;
  }

  private drawMarks(member: Member, x: number, y: number): number {
    if (member.shiny) {
      const star = globalScene.add.image(x, y, `shiny_star_small${member.doubleShiny ? "_1" : ""}`).setOrigin(0, 0);
      star.setScale(0.65).setTint(member.shinyTint);
      this.content.add(star);
      if (member.doubleShiny) {
        const second = globalScene.add.image(x + 1, y + 1, "shiny_star_small_2").setOrigin(0, 0);
        second.setScale(0.5).setTint(member.fusionTint);
        this.content.add(second);
      }
      x += 8;
    }
    if (member.fused) {
      const spliced = globalScene.add.image(x, y, "icon_spliced").setOrigin(0, 0).setScale(0.35);
      this.content.add(spliced);
      x += 8;
    }
    return x;
  }

  private drawTypes(types: number[], right: number, y: number, scale: number, step: number): void {
    types.forEach((type, i) => {
      const chip = globalScene.add
        .sprite(right - (types.length - i) * step, y, getLocalizedSpriteKey("types"), PokemonType[type].toLowerCase())
        .setOrigin(0, 0)
        .setScale(scale);
      this.content.add(chip);
    });
  }

  /** The Pokemon's battle sprite, as the Hall of Fame draws it, fitted into a square. */
  private drawSprite(index: number, x: number, bottom: number, size: number): void {
    const pokemon = this.party[index];
    const { shiny, formIndex, variant } = pokemon;
    const female = pokemon.gender === 1;
    const species = pokemon.getSpeciesForm();

    const holder = globalScene.add.container(x, bottom);
    this.content.add(holder);
    species.loadAssets(female, formIndex, shiny, variant).then(() => {
      // The screen may have been redrawn while the sprite was loading.
      if (!holder.active) {
        return;
      }
      const key = species.getSpriteKey(female, formIndex, shiny, variant);
      const sprite = globalScene.add
        .sprite(0, 0, "pkmn__sub")
        .setRenderNodeRole("Submitter", globalScene.spriteSubmitter, { tone: [0, 0, 0, 0], ignoreTimeTint: true })
        .setRenderNodeRole("BatchHandler", globalScene.spriteBatchHandler);
      sprite
        .play(key)
        .setRenderNodeData(globalScene.spriteSubmitter, "shiny", shiny)
        .setRenderNodeData(globalScene.spriteSubmitter, "variant", variant)
        .setRenderNodeData(globalScene.spriteSubmitter, "spriteKey", key);
      sprite.setOrigin(0.5, 1).setScale(Math.min(1, size / Math.max(sprite.width, sprite.height)));
      holder.add(sprite);
    });
  }

  private drawIcon(index: number, x: number, y: number, scale: number): void {
    const icon = globalScene.addPokemonIcon(this.party[index], x, y, 0.5, 0);
    icon.setScale(scale);
    this.content.add(icon);
  }

  private drawMove(
    move: PokemonMove | undefined,
    x: number,
    y: number,
    width: number,
    height: number,
    size: number,
  ): void {
    rect(this.content, x, y, width, height, COLOR.raised, 1.5);
    const data = move?.getMove();
    if (data) {
      rect(this.content, x + 2, y + 1.2, 2, height - 2.4, typeColor(data.type));
    }
    const label = text(this.content, x + 7, y + (height - size) / 2 - 1, move ? move.getName() : "-", size);
    fitText(label, width - 9);
  }

  private drawOverview(): void {
    const { run } = this.viewed;
    const top = this.drawChallengeLine();
    const cardHeight = Math.min(45.2, (169 - top) / 3 - 0.8);
    const line = cardHeight >= 44 ? 6.6 : (cardHeight - 24) / 3;
    const moveHeight = cardHeight >= 44 ? 7.1 : 6.4;
    const movesY = 8.8 + 3 * line + 0.6;

    this.members.forEach((member, i) => {
      const x = 3 + (i % 2) * 158.5;
      const y = top + Math.floor(i / 2) * (cardHeight + 0.8);
      const box = rect(this.content, x, y, 155.5, cardHeight, COLOR.panel, 3);
      const paintCard = (on: boolean) => {
        paint(box, x, y, 155.5, cardHeight, COLOR.panel, 3, on ? COLOR.accent : undefined);
      };
      paintCard(i === this.member);
      this.cardPaint.push(paintCard);
      this.drawSprite(i, x + 19, y + movesY - 1, 28);

      const name = fitText(text(this.content, x + 39, y, member.name, 9.2), 60);
      const after = this.drawMarks(member, x + 41 + name.displayWidth, y + 1.5);
      const level = `${i18next.t("saveSlotSelectUiHandler:lv")} ${formatFancyLargeNumber(member.level, 1)}`;
      text(this.content, after + 2, y + 1.5, level, 7.2, TEXT.muted);
      this.drawTypes(member.types, x + 153, y + 1.5, 0.44, 15);

      [
        ["Nature", member.nature],
        [i18next.t("starterSelectUiHandler:ability"), member.ability],
        [i18next.t("starterSelectUiHandler:passive"), member.passive || "-"],
      ].forEach(([label, value], k) => {
        const rowY = y + 8.9 + k * line;
        fitText(text(this.content, x + 39, rowY, label.replace(/:$/, ""), 6.9, TEXT.muted), 25);
        text(this.content, x + 66, rowY - 0.3, value, 7.6);
      });

      for (let k = 0; k < 4; k++) {
        const moveY = y + movesY + (k > 1 ? moveHeight + 0.3 : 0);
        this.drawMove(member.moves[k], x + 3 + (k % 2) * 75.5, moveY, 74, moveHeight - 0.2, 7.5);
      }

      tap(this.content, x, y, 155.5, cardHeight, () => {
        this.member = i;
        this.card = true;
        this.draw();
      });
    });

    // Numbers along the bottom, then the keys, then the date.
    let x = 5;
    for (const [label, value, color] of this.numbers().slice(0, 4)) {
      x += text(this.content, x, 171.5, label, 7.2, TEXT.muted).displayWidth + 2;
      x += text(this.content, x, 171.5, value, 7.5, color).displayWidth + 5;
    }
    const date = text(this.content, 317, 171.5, new Date(run.timestamp).toLocaleDateString(), 7.2, TEXT.soft, "right");
    const keys = globalScene.add.container(0, 0);
    this.content.add(keys);
    const end = hints(
      keys,
      [
        [["up", "down", "left", "right"], "Pick"],
        [["action"], "Open"],
        [["back"], "Back"],
      ],
      0,
      0,
    );
    const room = 315 - date.displayWidth - x - 2;
    const scale = Math.min(1, room / end);
    keys.setScale(scale).setPosition(x + 1, 170 + (9 * (1 - scale)) / 2);
  }

  /** Time, money, luck, score, date. */
  private numbers(): [label: string, value: string, color: string][] {
    const { run } = this.viewed;
    const money = formatMoney(settings.display.moneyFormat, run.money);
    return [
      ["Time", getPlayTimeString(run.playTime), TEXT.main],
      ["Money", i18next.t("battleScene:moneyOwned", { formattedMoney: money }), TEXT.money],
      [
        i18next.t("runHistory:luck"),
        getLuckString(this.luck),
        `#${getLuckTextTint(this.luck).toString(16).padStart(6, "0")}`,
      ],
      ["Score", run.score.toLocaleString(), TEXT.main],
      ["Date", new Date(run.timestamp).toLocaleString(), TEXT.main],
    ];
  }

  /** The list of party members down the left side. */
  private drawRail(withRunItems: boolean): void {
    const count = this.members.length + (withRunItems ? 1 : 0);
    for (let i = 0; i < count; i++) {
      const y = 19 + i * 21.3;
      const box = rect(this.content, 4, y, 36, 20, COLOR.panel, 5);
      const paintEntry = (selected: boolean) => {
        const color = selected ? COLOR.raised : COLOR.panel;
        paint(box, 4, y, 36, 20, color, 5, selected && this.gridCursor < 0 ? COLOR.accent : undefined);
      };
      paintEntry(i === this.member);
      this.railPaint.push(paintEntry);
      if (i < this.members.length) {
        this.drawIcon(i, 22, y - 1, 0.7);
      } else {
        text(this.content, 22, y + 5, "Run", 8.5, TEXT.muted, "center");
      }
      tap(this.content, 4, y, 36, 20, () => {
        this.member = i;
        this.gridCursor = -1;
        this.draw();
      });
    }
  }

  private drawCard(): void {
    const member = this.members[this.member];
    this.drawRail(false);
    rect(this.content, 44, 19, 272, 148, COLOR.panel, 6);
    this.drawSprite(this.member, 73, 70, 44);

    const name = text(this.content, 101, 22, member.name, 12);
    const after = this.drawMarks(member, 104 + name.displayWidth, 25);
    const level = `${i18next.t("saveSlotSelectUiHandler:lv")} ${formatFancyLargeNumber(member.level, 1)}`;
    text(this.content, after + 2, 24, level, 8.5, TEXT.muted);
    this.drawTypes(member.types, 310, 23, 0.62, 22);

    [
      ["Nature", member.nature],
      [i18next.t("starterSelectUiHandler:ability"), member.ability],
      [i18next.t("starterSelectUiHandler:passive"), member.passive || "-"],
    ].forEach(([label, value], k) => {
      fitText(text(this.content, 101, 39 + k * 10, label.replace(/:$/, ""), 8, TEXT.muted), 33);
      text(this.content, 136, 38.7 + k * 10, value, 9);
    });

    STAT_KEYS.forEach((key, i) => {
      const x = 49 + i * 44;
      const multiplier = getNatureStatMultiplier(member.natureValue, i);
      const color = multiplier > 1 ? TEXT.up : multiplier < 1 ? TEXT.down : TEXT.main;
      const arrow = multiplier > 1 ? " ↑" : multiplier < 1 ? " ↓" : "";
      rect(this.content, x, 73, 42, 24, COLOR.raised, 3);
      text(this.content, x + 21, 75, i18next.t(`pokemonInfo:stat.${key}Shortened`), 7.5, TEXT.muted, "center");
      text(this.content, x + 21, 84, formatFancyLargeNumber(member.stats[i], 1) + arrow, 10, color, "center");
    });

    for (let k = 0; k < 4; k++) {
      this.drawMove(member.moves[k], 49 + (k % 2) * 131.5, 102 + (k > 1 ? 12.5 : 0), 130, 11.5, 9);
    }

    text(this.content, 50, 130, "Held items", 8, TEXT.muted);
    const held = this.items.held[this.member];
    const shown = held.length > GRID_COLUMNS ? GRID_COLUMNS - 1 : held.length;
    held.slice(0, shown).forEach((item, k) => {
      itemBox(this.content, 49 + k * 20.2, 141, item.type.iconImage, item.stackCount);
    });
    if (held.length > shown) {
      text(this.content, 49 + shown * 20.2 + 2, 146, `+${held.length - shown}`, 9, TEXT.muted);
    }
    if (held.length > 0) {
      // Held items open in Details, where each one can be read.
      tap(this.content, 49, 141, GRID_COLUMNS * 20.2, 21, () => this.setTab(Tab.DETAILS));
    }

    hints(this.content, [
      [["up", "down"], "Pokemon"],
      [["back"], "Back"],
    ]);
  }

  private drawDetails(): void {
    this.drawRail(true);
    rect(this.content, 44, 19, 272, 148, COLOR.panel, 6);
    const items = this.gridItems;
    const isRun = this.member >= this.members.length;
    text(this.content, 50, 23, isRun ? "Run items" : this.members[this.member].name, 10);
    const label = isRun ? "items" : "held items";
    text(this.content, 310, 24, `${items.length} ${label}`, 8.5, TEXT.muted, "right");

    const first = this.firstItem(this.gridCursor);
    items.slice(first, first + GRID_COLUMNS * GRID_ROWS).forEach((item, i) => {
      const index = first + i;
      const [x, y] = this.itemPosition(index);
      this.itemPaint.set(
        index,
        itemBox(this.content, x, y, item.type.iconImage, item.stackCount, index === this.gridCursor),
      );
      const select = () => {
        if (this.gridCursor !== index) {
          this.moveItemCursor(index);
        }
      };
      tap(this.content, x, y, 19, 20.5, select, select);
    });
    if (items.length === 0) {
      text(this.content, 180, 90, "No items.", 9, TEXT.muted, "center");
    }

    this.tooltipLayer = globalScene.add.container(0, 0);
    this.content.add(this.tooltipLayer);

    const keys: [KeyName[], string][] = [[["up", "down"], "Pokemon / Run items"]];
    if (items.length > 0) {
      keys.push([["left", "right"], "Items"]);
    }
    keys.push([["back"], "Back"]);
    hints(this.content, keys);
  }

  private itemPosition(index: number): [number, number] {
    const slot = index - this.firstItem(this.gridCursor);
    return [49 + (slot % GRID_COLUMNS) * 20.2, 35 + Math.floor(slot / GRID_COLUMNS) * 21.7];
  }

  private drawItemTooltip(): void {
    this.tooltipLayer?.removeAll(true);
    const chosen = this.gridItems[this.gridCursor];
    if (chosen) {
      const [x, y] = this.itemPosition(this.gridCursor);
      this.drawTooltip(chosen, x + 9.5, y);
    }
  }

  private drawTooltip(item: PersistentModifier, centerX: number, itemY: number): void {
    const width = 180;
    const box = globalScene.add.container(0, 0);
    this.tooltipLayer?.add(box);
    const description = addTextObject(7, 14, item.type.getDescription().replace(/\[[^\]]*\]/g, ""), TextStyle.WINDOW, {
      fontSize: "48px",
      wordWrap: { width: (width - 14) * 6 },
    });
    const height = Math.max(31, 18 + description.displayHeight);
    rect(box, 0, 0, width, height, COLOR.tooltip, 5, COLOR.accent);
    box.add(description);
    text(box, 7, 4, item.type.name, 10, TEXT.accent);
    text(box, width - 7, 5, `x${item.stackCount}`, 8.5, TEXT.main, "right");
    const x = Phaser.Math.Clamp(centerX - width / 2, 48, 312 - width);
    const y = itemY - height - 2 >= 19 ? itemY - height - 2 : itemY + 22;
    box.setPosition(x, y);
  }

  private drawBox(x: number, y: number, width: number, height: number, title: string): void {
    rect(this.content, x, y, width, height, COLOR.panel, 6);
    text(this.content, x + 8, y + 5, title, 8.5, TEXT.muted);
  }

  private drawRun(): void {
    const { run, summary } = this.viewed;

    if (summary.isVictory) {
      this.drawBox(4, 19, 154, 64, "Result");
      text(
        this.content,
        12,
        33,
        `${i18next.t("runHistory:victory")} · ${i18next.t("saveSlotSelectUiHandler:wave")} ${run.waveIndex}`,
        11,
        TEXT.victory,
      );
      this.members.forEach((_, i) => this.drawIcon(i, 21 + i * 24, 45, 0.65));
      [
        ["Hall of Fame", Art.HALL_OF_FAME],
        ["Ending art", Art.ENDING],
      ].forEach(([label, art], i) => {
        const x = 11 + i * 72;
        const button = rect(this.content, x, 69, 68, 10.5, COLOR.raised, 5);
        const paintButton = (on: boolean) => {
          paint(button, x, 69, 68, 10.5, COLOR.raised, 5, on ? COLOR.accent : undefined);
        };
        paintButton(this.runButton === i);
        this.buttonPaint.push(paintButton);
        text(this.content, x + 34, 69.8, label as string, 8, TEXT.main, "center");
        tap(this.content, x, 67, 68, 15, () => {
          this.runButton = i;
          this.showArt(art as Art);
        });
      });
    } else if (this.viewed.preview) {
      this.drawBox(4, 19, 154, 64, "Saved run");
      text(this.content, 12, 33, `${i18next.t("saveSlotSelectUiHandler:wave")} ${run.waveIndex}`, 11);
      this.members.forEach((_, i) => this.drawIcon(i, 21 + i * 24, 45, 0.65));
    } else {
      this.drawBox(
        4,
        19,
        154,
        64,
        i18next.t("runHistory:defeated", { context: PlayerGender[settings.general.playerGender] }),
      );
      this.drawDefeat();
    }

    this.drawBox(162, 19, 154, 64, `${i18next.t("runHistory:mode")}: ${modeName(run)}`);
    const labels = activeChallengeLabels(run);
    if (isPersonalBest(run)) {
      const best = text(this.content, 170, 33, `[${i18next.t("runHistory:personalBest")}]`, 9);
      best.setTint(...RAINBOW_TINT);
    }
    const twoColumns = labels.length > 5;
    const perColumn = twoColumns ? Math.ceil(labels.length / 2) : labels.length;
    const step = Math.min(10, 48 / Math.max(perColumn, 1));
    labels.forEach((label, i) => {
      const x = 170 + (twoColumns && i >= perColumn ? 73 : 0);
      const y = 32 + (i % perColumn) * step;
      fitText(text(this.content, x, y, label, twoColumns ? 7 : 8.5), twoColumns ? 71 : 142);
    });

    this.drawBox(4, 87, 154, 80, "Run");
    this.numbers().forEach(([label, value, color], i) => {
      text(this.content, 12, 101 + i * 12, label, 9, TEXT.muted);
      const t = text(this.content, 150, 101 + i * 12, value, 9, color, "right");
      if (label === i18next.t("runHistory:luck") && this.luck >= 14) {
        t.setTint(...RAINBOW_TINT);
      }
    });

    this.drawBox(162, 87, 154, 80, "Player items");
    const items = this.items.player;
    const columns = items.length > 18 ? 9 : 6;
    const cell = columns === 9 ? 16 : 24;
    const fits = columns * 3;
    const shown = items.length > fits ? fits - 1 : items.length;
    items.slice(0, shown).forEach((item, i) => {
      const x = 168 + (i % columns) * cell;
      const y = 100 + Math.floor(i / columns) * 22;
      const icon = globalScene.add.sprite(x + cell / 2 - 2, y + 9, "items", item.type.iconImage);
      icon.setScale(columns === 9 ? 0.48 : 0.6);
      this.content.add(icon);
      if (item.stackCount > 1) {
        text(this.content, x + cell - 2, y + 11, `x${item.stackCount}`, 6.5, TEXT.main, "right", {
          stroke: "#10131d",
          strokeThickness: 12,
        });
      }
    });
    if (items.length > shown) {
      const x = 168 + (shown % columns) * cell;
      const y = 100 + Math.floor(shown / columns) * 22;
      text(this.content, x + 2, y + 5, `+${items.length - shown}`, 8, TEXT.muted);
    }
    if (items.length > 0) {
      // All of them, with descriptions, are under Details > Run.
      tap(this.content, 162, 87, 154, 80, () => {
        this.setTab(Tab.DETAILS);
        this.member = this.members.length;
        this.draw();
      });
    }

    const keys: [KeyName[], string][] = summary.isVictory
      ? [
          [["left", "right"], "Pick"],
          [["action"], "Open"],
          [["back"], "Back"],
        ]
      : [[["back"], "Back"]];
    hints(this.content, keys);
  }

  private drawDefeat(): void {
    const { run } = this.viewed;
    const enemies = run.enemyParty;
    const trainer = defeatedByTrainer(run);

    if (trainer) {
      const holder = globalScene.add.container(26, 56);
      this.content.add(holder);
      const object = run.trainer.toTrainer();
      object.config.loadAssets(run.trainer.variant).then(() => {
        if (!holder.active) {
          return;
        }
        const female = run.trainer.variant === TrainerVariant.FEMALE;
        const double = run.trainer.variant === TrainerVariant.DOUBLE && !object.config.doubleOnly;
        const keys = double
          ? [object.config.getSpriteKey(false, false), object.config.getSpriteKey(true, true)]
          : [object.config.getSpriteKey(female, false)];
        keys.forEach((key, i) => {
          const sprite = globalScene.add.sprite(double ? -6 + i * 12 : 0, 0, key);
          sprite.setScale(Math.min(1, (double ? 30 : 42) / sprite.height));
          holder.add(sprite);
        });
      });
      fitText(text(this.content, 52, 31, trainerName(run), 9), 102);
    }

    const perRow = 3;
    const left = trainer ? 60 : 40;
    const step = trainer ? 33 : 44;
    enemies.forEach((data, i) => {
      const boss = data.boss;
      // Boss and enemy flags stop the icon from being built; the parsed run is ours to change.
      data.boss = false;
      (data as any).player = true;
      const enemy = data.toPokemon();
      data.boss = boss;
      const x = left + (i % perRow) * step;
      const y = (enemies.length > perRow ? 38 : 44) + Math.floor(i / perRow) * 21;
      const icon = globalScene.addPokemonIcon(enemy, x, y, 0.5, 0);
      icon.setScale(0.62);
      this.content.add(icon);
      const level = `${i18next.t("saveSlotSelectUiHandler:lv")}${formatLargeNumber(enemy.level, 1000)}`;
      text(this.content, x + 11, y + 14.5, level, 6.5, boss ? TEXT.defeat : TEXT.muted, "center");
      enemy.destroy();
    });

    if (!trainer && enemies.length === 0) {
      const encounter = globalScene.getMysteryEncounter(run.mysteryEncounterType as MysteryEncounterType, true);
      if (encounter) {
        text(this.content, 12, 40, i18next.t(`${encounter.localizationKey}:title`), 9);
      }
    }
  }

  // ── Hall of Fame and ending art ──────────────────────────────────────────

  private showArt(art: Art): void {
    this.art = art;
    this.artContainer.removeAll(true);
    this.content.setVisible(art === Art.NONE);
    if (art === Art.NONE) {
      this.draw();
      return;
    }
    const female = settings.general.playerGender === PlayerGender.FEMALE;
    const { width, height } = globalScene.scaledCanvas;
    const endCard = globalScene.add
      .image(0, 0, `end_${female ? "f" : "m"}`)
      .setOrigin(0)
      .setScale(0.5);
    this.artContainer.add(endCard);

    if (art === Art.ENDING) {
      const caption = addTextObject(width / 2, height - 16, i18next.t("battle:congratulations"), TextStyle.SUMMARY, {
        fontSize: "128px",
      });
      this.artContainer.add(caption.setOrigin(0.5));
    } else {
      const overlay = globalScene.add.image(159, 89, `hall_of_fame_${female ? "red" : "blue"}`).setAlpha(0.8);
      this.artContainer.add(overlay);
      const caption = addTextObject(
        width / 2,
        164,
        i18next.t("runHistory:hallofFameText", { context: PlayerGender[settings.general.playerGender].toLowerCase() }),
        TextStyle.WINDOW,
      );
      this.artContainer.add(caption.setOrigin(0.5, 0));
      // The sprite helper draws into `content`; point it here for the six of them.
      const content = this.content;
      this.content = this.artContainer;
      this.viewed.run.party.forEach((data, i) => {
        const x = 60 + 40 * i;
        const bottom = 70 + (i % 2) * 80;
        this.drawSprite(i, x, bottom, 80);
        if (data.fusionSpecies) {
          const pokemon = data.toPokemon();
          const fusion = globalScene.add.sprite(x + 20, bottom - 20, pokemon.getFusionIconAtlasKey()).setOrigin(0.5, 0);
          fusion.setFrame(pokemon.getFusionIconId(true));
          this.artContainer.add(fusion);
          pokemon.destroy();
        }
      });
      this.content = content;
    }
    tap(this.artContainer, 0, 0, width, height, () => this.showArt(Art.NONE));
  }
}
