/**
 * Cloud-with-a-check / cloud-with-an-X laid over the save icon after an
 * auto-sync, fired from encounter-phase.ts (patches/all/node/auto-drive-sync.js).
 * It draws its own copy of the save icon underneath, because the upload can
 * finish after the real one has already faded.
 *
 * Icon paths: Tabler Icons "cloud-check" and "cloud-x", MIT license,
 * Copyright (c) 2020-2026 Paweł Kuna - see THIRD_PARTY_NOTICES.txt.
 */

import { globalScene } from "#app/global-scene";
import { fixedInt } from "#utils/common";

interface CloudIcon {
  paths: string[];
  /** Centre and width (outline included) of the drawn shape, in 24x24 icon units. */
  centerX: number;
  centerY: number;
  width: number;
  color: string;
}

const SUCCESS: CloudIcon = {
  paths: [
    "M11 18.004h-4.343c-2.572 -.004 -4.657 -2.011 -4.657 -4.487c0 -2.475 2.085 -4.482 4.657 -4.482c.393 -1.762 1.794 -3.2 3.675 -3.773c1.88 -.572 3.956 -.193 5.444 1c1.488 1.19 2.162 3.007 1.77 4.769h.99c1.388 0 2.585 .82 3.138 2.007",
    "M15 19l2 2l4 -4",
  ],
  centerX: 11.5,
  centerY: 13,
  width: 24,
  color: "#4ade80",
};

const FAILURE: CloudIcon = {
  paths: [
    "M13 18.004h-6.343c-2.572 -.004 -4.657 -2.011 -4.657 -4.487c0 -2.475 2.085 -4.482 4.657 -4.482c.393 -1.762 1.794 -3.2 3.675 -3.773c1.88 -.572 3.956 -.193 5.444 1c1.488 1.19 2.162 3.007 1.77 4.769h.99c1.37 0 2.556 .8 3.117 1.964",
    "M22 22l-5 -5",
    "M17 22l5 -5",
  ],
  centerX: 12,
  centerY: 13.5,
  width: 25,
  color: "#ff5a5a",
};

/** The UI is drawn at 6x, so a texture at 6x the on-screen size stays sharp. */
const TEXTURE_SCALE = 6;
/** The save icon is 16x16; the cloud takes about 10 of those across. */
const TEXTURE_SIZE = 16 * TEXTURE_SCALE;
const CLOUD_WIDTH = 59;
const HOLD_MS = 2000;
const FADE_MS = 250;

function cloudTexture(key: string, icon: CloudIcon): string {
  if (globalScene.textures.exists(key)) {
    return key;
  }
  const texture = globalScene.textures.createCanvas(key, TEXTURE_SIZE, TEXTURE_SIZE);
  if (!texture) {
    return key;
  }
  const ctx = texture.getContext();
  const scale = CLOUD_WIDTH / icon.width;
  ctx.translate(TEXTURE_SIZE / 2, TEXTURE_SIZE / 2);
  ctx.scale(scale, scale);
  ctx.translate(-icon.centerX, -icon.centerY);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  // Dark outline first, then the colour on top of it.
  for (const [color, lineWidth] of [
    ["#15131a", 5],
    [icon.color, 2.25],
  ] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    for (const d of icon.paths) {
      ctx.stroke(new Path2D(d));
    }
  }
  texture.refresh();
  return key;
}

export function showCloudSyncBadge(ok: boolean): void {
  const key = cloudTexture(ok ? "cloud_sync_ok" : "cloud_sync_failed", ok ? SUCCESS : FAILURE);

  // Same anchor as SavingIconContainer, so the disk lines up exactly.
  const container = globalScene.add.container(globalScene.scaledCanvas.width - 4, globalScene.scaledCanvas.height - 4);
  const disk = globalScene.add.sprite(0, 0, "saving_icon").setOrigin(1, 1);
  const cloud = globalScene.add.image(-disk.width / 2, -disk.height / 2, key).setScale(1 / TEXTURE_SCALE);
  container.add([disk, cloud]);
  container.setAlpha(0);
  globalScene.uiContainer.add(container);

  globalScene.tweens.add({
    targets: container,
    alpha: 1,
    duration: fixedInt(FADE_MS),
    ease: "Sine.easeInOut",
    onComplete: () => {
      globalScene.tweens.add({
        targets: container,
        alpha: 0,
        delay: fixedInt(HOLD_MS),
        duration: fixedInt(FADE_MS),
        ease: "Sine.easeInOut",
        onComplete: () => container.destroy(),
      });
    },
  });
}
