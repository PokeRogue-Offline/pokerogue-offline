/**
 * Drawing helpers shared by the Enhanced Run History screens. Coordinates are
 * in the game's 320x180 logical canvas, measured from the top left of the
 * screen's container. Only sprites the game already ships are used.
 */

import { globalScene } from "#app/global-scene";
import { PokemonType } from "#enums/pokemon-type";
import { TextStyle } from "#enums/text-style";
import { SettingKeyboard } from "#system/settings-keyboard";
import { getTextStyleOptions } from "#ui/text";

export const COLOR = {
  bg: 0x1b1f2e,
  panel: 0x272d41,
  raised: 0x313850,
  accent: 0xffd45e,
  nuzlocke: 0xb93b52,
  tooltip: 0x10131d,
} as const;

export const TEXT = {
  main: "#f4f5fa",
  muted: "#8f97b3",
  soft: "#c3c8da",
  accent: "#ffd45e",
  victory: "#7fdc9a",
  defeat: "#ff8f86",
  up: "#ff8f86",
  down: "#5cc4f5",
  money: "#f8e070",
  luck: "#7fd0ff",
} as const;

const TYPE_COLORS: Partial<Record<PokemonType, number>> = {
  [PokemonType.NORMAL]: 0xa8a878,
  [PokemonType.FIGHTING]: 0xc03028,
  [PokemonType.FLYING]: 0xa890f0,
  [PokemonType.POISON]: 0xa040a0,
  [PokemonType.GROUND]: 0xe0c068,
  [PokemonType.ROCK]: 0xb8a038,
  [PokemonType.BUG]: 0xa8b820,
  [PokemonType.GHOST]: 0x705898,
  [PokemonType.STEEL]: 0xb8b8d0,
  [PokemonType.FIRE]: 0xf08030,
  [PokemonType.WATER]: 0x6890f0,
  [PokemonType.GRASS]: 0x78c850,
  [PokemonType.ELECTRIC]: 0xf8d030,
  [PokemonType.PSYCHIC]: 0xf85888,
  [PokemonType.ICE]: 0x98d8d8,
  [PokemonType.DRAGON]: 0x7038f8,
  [PokemonType.DARK]: 0x705848,
  [PokemonType.FAIRY]: 0xee99ac,
};

export function typeColor(type: PokemonType): number {
  return TYPE_COLORS[type] ?? 0x68a090;
}

type Parent = Phaser.GameObjects.Container;
export type Align = "left" | "center" | "right";

/** Draws (or redraws) a box into an existing graphics object. */
export function paint(
  g: Phaser.GameObjects.Graphics,
  x: number,
  y: number,
  width: number,
  height: number,
  color: number,
  radius = 0,
  line?: number,
  alpha = 1,
): Phaser.GameObjects.Graphics {
  g.clear();
  g.fillStyle(color, alpha);
  const r = Math.min(radius, width / 2, height / 2);
  if (r > 0) {
    g.fillRoundedRect(x, y, width, height, r);
  } else {
    g.fillRect(x, y, width, height);
  }
  if (line !== undefined) {
    g.lineStyle(0.8, line, 1);
    g.strokeRoundedRect(x, y, width, height, r || 0.1);
  }
  return g;
}

export function rect(
  parent: Parent,
  x: number,
  y: number,
  width: number,
  height: number,
  color: number,
  radius = 0,
  line?: number,
  alpha = 1,
): Phaser.GameObjects.Graphics {
  const g = paint(globalScene.add.graphics(), x, y, width, height, color, radius, line, alpha);
  parent.add(g);
  return g;
}

/**
 * `size` is the text height in canvas units.
 *
 * Everything is passed in the style: each later call on a Phaser text redraws
 * its image and uploads it again, which made these screens slow to respond.
 */
export function text(
  parent: Parent,
  x: number,
  y: number,
  content: string,
  size = 9,
  color: string = TEXT.main,
  align: Align = "left",
  extra?: Phaser.Types.GameObjects.Text.TextStyle,
): Phaser.GameObjects.Text {
  const { scale, styleOptions } = getTextStyleOptions(TextStyle.WINDOW, { fontSize: `${Math.round(size * 6)}px` });
  const style = {
    ...styleOptions,
    color,
    lineSpacing: scale * 30,
    ...extra,
  } as Phaser.Types.GameObjects.Text.TextStyle;
  const t = globalScene.add.text(x, y + 0.5, content, style).setScale(scale);
  t.setOrigin(align === "left" ? 0 : align === "center" ? 0.5 : 1, 0);
  parent.add(t);
  return t;
}

/** Shrinks a text object to fit a width. */
export function fitText(t: Phaser.GameObjects.Text, width: number): Phaser.GameObjects.Text {
  if (t.displayWidth > width) {
    t.setScale(t.scaleX * (width / t.displayWidth), t.scaleY);
  }
  return t;
}

export function pill(
  parent: Parent,
  x: number,
  y: number,
  label: string,
  color: number,
  textColor: string = TEXT.main,
  size = 7.5,
): number {
  const index = parent.length;
  const t = text(parent, x + 4, y + 0.5, label, size, textColor);
  const width = t.displayWidth + 8;
  const g = rect(parent, x, y, width, 9.5, color, 4.7);
  parent.moveTo(g, index);
  return width;
}

/** An invisible area that reacts to a tap or click, and optionally to hover. */
export function tap(
  parent: Parent,
  x: number,
  y: number,
  width: number,
  height: number,
  onTap: () => void,
  onOver?: () => void,
): Phaser.GameObjects.Zone {
  const zone = globalScene.add.zone(x, y, width, height).setOrigin(0, 0);
  zone.setInteractive({ useHandCursor: true });
  zone.on("pointerup", onTap);
  if (onOver) {
    zone.on("pointerover", onOver);
  }
  parent.add(zone);
  return zone;
}

export type KeyName =
  "up" | "down" | "left" | "right" | "action" | "back" | "prevTab" | "nextTab" | "favorite" | "search";

const KEYS: Record<KeyName, [setting: SettingKeyboard, fallbackFrame: string]> = {
  up: [SettingKeyboard.BUTTON_UP, "KEY_ARROW_UP.png"],
  down: [SettingKeyboard.BUTTON_DOWN, "KEY_ARROW_DOWN.png"],
  left: [SettingKeyboard.BUTTON_LEFT, "KEY_ARROW_LEFT.png"],
  right: [SettingKeyboard.BUTTON_RIGHT, "KEY_ARROW_RIGHT.png"],
  action: [SettingKeyboard.BUTTON_ACTION, "SPACE.png"],
  back: [SettingKeyboard.BUTTON_CANCEL, "BACK.png"],
  prevTab: [SettingKeyboard.BUTTON_CYCLE_FORM, "F.png"],
  nextTab: [SettingKeyboard.BUTTON_CYCLE_SHINY, "R.png"],
  favorite: [SettingKeyboard.BUTTON_CYCLE_ABILITY, "E.png"],
  search: [SettingKeyboard.BUTTON_STATS, "C.png"],
};

/** The icon of whatever is currently bound, on whichever controller was last used. Returns its width. */
export function keyIcon(parent: Parent, x: number, y: number, key: KeyName, height = 9): number {
  const [setting, fallback] = KEYS[key];
  const { inputController } = globalScene;
  let atlas = inputController?.getLastSourceType();
  let frame = inputController?.getIconForLatestInputRecorded(setting);
  if (!atlas || !frame || !globalScene.textures.exists(atlas)) {
    atlas = "keyboard";
    frame = fallback;
  }
  const icon = globalScene.add.sprite(x, y, atlas, frame).setOrigin(0, 0);
  icon.setScale(height / icon.height);
  parent.add(icon);
  return icon.displayWidth;
}

/** The instruction line along the bottom. Returns the x after the last hint. */
export function hints(parent: Parent, list: [KeyName[], string][], x = 4, y = 169.5): number {
  for (const [keys, label] of list) {
    for (const key of keys) {
      x += keyIcon(parent, x, y, key) + 0.5;
    }
    x += 1.5;
    x += text(parent, x, y + 0.8, label, 7.5, TEXT.muted).displayWidth + 5;
  }
  return x;
}

export function backButton(parent: Parent, onTap: () => void): void {
  rect(parent, 2.5, 2, 12, 11.5, COLOR.raised, 3);
  text(parent, 8.5, 1.8, "‹", 11, TEXT.main, "center");
  tap(parent, 0, 0, 18, 16, onTap);
}

/** The three-way tab strip at the top right, with the keys that cycle it. */
export function tabStrip(
  parent: Parent,
  labels: string[],
  active: number,
  showKeys: boolean,
  onPick: (index: number) => void,
): void {
  const x = 177;
  const width = 43;
  rect(parent, x, 1.8, width * labels.length, 11.5, COLOR.panel, 3);
  rect(parent, x + 1 + active * width, 2.8, width - 2, 9.5, COLOR.raised, 2);
  labels.forEach((label, i) => {
    const color = i === active ? TEXT.accent : TEXT.muted;
    fitText(text(parent, x + i * width + width / 2, 2.8, label, 8.5, color, "center"), width - 3);
    tap(parent, x + i * width, 0, width, 15, () => onPick(i));
  });
  if (showKeys) {
    keyIcon(parent, x - 11, 3, "prevTab");
    keyIcon(parent, x + width * labels.length + 2, 3, "nextTab");
  }
}

/** A small item icon in a rounded box, with its stack count. Returns a way to move the selection outline. */
export function itemBox(
  parent: Parent,
  x: number,
  y: number,
  frame: string,
  count: number,
  selected = false,
): (selected: boolean) => void {
  const box = rect(parent, x, y, 19, 20.5, COLOR.raised, 4, selected ? COLOR.accent : undefined);
  const icon = globalScene.add.sprite(x + 9.5, y + 10, "items", frame);
  icon.setScale(0.5);
  parent.add(icon);
  if (count > 1) {
    text(parent, x + 18, y + 12.5, String(count), 7, TEXT.main, "right", { stroke: "#10131d", strokeThickness: 12 });
  }
  return on => {
    paint(box, x, y, 19, 20.5, COLOR.raised, 4, on ? COLOR.accent : undefined);
  };
}
