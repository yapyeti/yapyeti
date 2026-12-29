// The logo of the phone, over each picture of the film: that it is read, whole or only its Y, and that it touches nothing.
import assert from 'node:assert/strict';
import { join } from 'node:path';

/** Each picture, and the moments in which its lamp is at its brightest and at its darkest, as parts of a turn. */
const SHOTS = {
  enter: [0],
  wait: [0],
  calling: [0],
  ringing: [0, 0.5],
  ring: [0, 0.17],
  talk: [0],
  muted: [0],
  over: [0],
};
const SIZES = {
  desktop: [1_280, 800],
  mobile: [390, 844],
  // The narrowest one with the whole logo, and the narrowest one.
  whole: [360, 740],
  narrow: [320, 640],
};
/** Free around the logo, in points. */
const AIR = 8;

/** For the page: how much is free around the logo, with the two buttons, as when somebody is in. */
function roomOf() {
  const leave = document.getElementById('logout');
  leave.hidden = false;
  const logo = [...document.querySelectorAll('h1 img')].find((image) => image.offsetWidth).getBoundingClientRect();
  const gaps = [...document.querySelectorAll('header button, main > *')]
    .filter((one) => one.getClientRects().length)
    .map((one) => {
      const { left, top } = one.getBoundingClientRect();
      return Math.max(left - logo.right, top - logo.bottom);
    });
  const beside = [...document.querySelectorAll('header button')].map((one) => one.getBoundingClientRect().top);
  const over = document.documentElement.scrollWidth - innerWidth;
  leave.hidden = true;
  return { air: Math.min(logo.left, logo.top, ...gaps), isOneLine: beside.every((top) => top < logo.bottom), over };
}

/** For the page: puts that picture, still and without snow, which falls over it. Says which logo is seen, and where. */
async function lookAt([shot, part]) {
  document.documentElement.dataset.shot = shot;
  getComputedStyle(document.body).color;
  for (const move of document.getAnimations()) {
    if (move instanceof CSSTransition) {
      move.finish();
      continue;
    }
    move.pause();
    move.currentTime = part * move.effect.getComputedTiming().duration;
  }
  for (const snow of document.querySelectorAll('.snow')) snow.style.visibility = 'hidden';
  const photos = [...document.querySelectorAll('.stage img')].filter((photo) => photo.getClientRects().length);
  for (const photo of photos) photo.loading = 'eager';
  await Promise.all(photos.map((photo) => photo.decode()));

  const images = [...document.querySelectorAll('h1 img')].filter((image) => image.offsetWidth);
  await Promise.all(images.map((image) => image.decode()));
  const text = await (await fetch(images[0].src)).text();
  // As text: the policy of the page does not let anybody parse it.
  const [, ink] = /<g [^>]*>\s*<path fill="([^"]+)"/.exec(text) ?? [];
  if (!ink) throw new Error(`the letters of the logo have no colour in ${images[0].src}`);
  const { x, y, width, height } = images[0].getBoundingClientRect();
  const { objectFit, objectPosition } = getComputedStyle(images[0]);
  return {
    count: images.length,
    ink,
    box: { x, y, width, height },
    cut: [objectFit, objectPosition],
  };
}

/** For the page: the contrast of that colour with a picture. That of its worst points, without the last 2 of 100. */
async function contrastWith([png, ink]) {
  const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (one) => one.charCodeAt(0))]));
  const pen = new OffscreenCanvas(image.width, image.height).getContext('2d', { willReadFrequently: true });
  const light = (at) => {
    const [red, green, blue] = [...at].map((one) => (one <= 10 ? one / 3294.6 : ((one / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  pen.fillStyle = ink;
  pen.fillRect(0, 0, 1, 1);
  const own = light(pen.getImageData(0, 0, 1, 1).data.slice(0, 3));
  pen.drawImage(image, 0, 0);
  const { data } = pen.getImageData(0, 0, image.width, image.height);
  const all = [];
  for (let at = 0; at < data.length; at += 4) {
    const behind = light(data.subarray(at, at + 3));
    all.push((Math.max(own, behind) + 0.05) / (Math.min(own, behind) + 0.05));
  }
  return all.sort((one, other) => one - other)[Math.floor(all.length / 50)];
}

/** @returns {Promise<{ least: number }>} the least that the letters stand out, in all of them */
export async function walkLogo(page, { out }) {
  const before = page.viewportSize();
  const was = await page.evaluate(() => document.documentElement.dataset.shot);
  const title = page.getByRole('heading', { level: 1, name: /^(YapYeti phone|Teléfono de YapYeti)$/ });
  assert.equal(await title.count(), 1, 'the logo has no name');
  const contrasts = [];
  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme });
    for (const [size, [width, height]] of Object.entries(SIZES)) {
      await page.setViewportSize({ width, height });
      // In the two languages: with the second one, it is as it was.
      for (let time = 0; time < 2; time++) {
        await page.click('#language');
        const { air, isOneLine, over } = await page.evaluate(roomOf);
        assert.ok(air >= AIR && isOneLine && over <= 0, `${size}: ${JSON.stringify({ air, isOneLine, over })}`);
      }
      for (const [shot, part] of Object.entries(SHOTS).flatMap(([shot, parts]) => parts.map((part) => [shot, part]))) {
        const { ink, box, count, cut } = await page.evaluate(lookAt, [shot, part]);
        const picture = join(out, `logo-${shot}-${size}-${colorScheme}.png`);
        if (!part && ['desktop', 'mobile'].includes(size)) await page.screenshot({ path: picture });
        // Its letters begin at a quarter of it. The Y has its own colour behind.
        const isWhole = size !== 'narrow';
        const letters = isWhole ? { ...box, x: box.x + box.width / 4, width: (box.width * 3) / 4 } : box;
        await page.evaluate(() => (document.querySelector('h1').style.opacity = 0));
        const behind = (await page.screenshot({ clip: letters })).toString('base64');
        await page.evaluate(() => (document.querySelector('h1').style.opacity = ''));
        const contrast = await page.evaluate(contrastWith, [behind, ink]);

        const where = `${shot} at ${part}, ${size}, ${colorScheme}: ${JSON.stringify({ count, box, cut, contrast })}`;
        assert.deepEqual([count, box.width, box.height], [1, isWhole ? 144 : 30, 30], where);
        // Only the Y, and not the whole logo in its room.
        if (!isWhole) assert.deepEqual(cut, ['cover', '0% 50%'], where);
        if (!isWhole) continue;
        assert.ok(contrast >= 4.5, where);
        contrasts.push(contrast);
      }
    }
  }
  await page.emulateMedia({ colorScheme: null });
  await page.setViewportSize(before);
  await page.evaluate((shot) => {
    document.documentElement.dataset.shot = shot;
    for (const snow of document.querySelectorAll('.snow')) snow.style.visibility = '';
  }, was);
  return { least: Number(Math.min(...contrasts).toFixed(1)) };
}
