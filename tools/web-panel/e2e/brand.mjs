// The logo of the panel. In the sign: that it is read over each colour that the sign can have, that it fits with every state in
// both languages, and that it takes one to the chats. And where one signs in.
import assert from 'node:assert/strict';
import { join } from 'node:path';

const SIZES = {
  wide: [1_440, 900],
  tablet: [768, 1_024],
  phone: [390, 844],
  // The widest one with only the Y.
  almost: [389, 844],
  small: [375, 667],
  narrow: [320, 640],
};
/** Where the whole logo does not fit next to the longest state. */
const ONLY_Y = ['almost', 'small', 'narrow'];
/** Free around the logo, in points. */
const AIR = 8;
const BRAND = '[data-key="brand"]';
/** One for each light of the sign, in the pictures; and in Spanish, where the states are longer. */
const PICTURES = { connected: 'on', connecting: 'half', disconnected: 'off' };
const TAKEN = ['wide-en', 'phone-en', 'phone-es', 'narrow-en'];

/** For the page: how much a colour stands out over another one. */
function contrastOf(one, other) {
  const pen = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  const light = (color) => {
    pen.fillStyle = color;
    pen.fillRect(0, 0, 1, 1);
    const [red, green, blue] = [...pen.getImageData(0, 0, 1, 1).data].map((one) =>
      one <= 10 ? one / 3294.6 : ((one / 255 + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const [least, most] = [light(one), light(other)].sort((a, b) => a - b);
  return (most + 0.05) / (least + 0.05);
}

/** For the page: the colour behind what is in the button of the logo. With the colours of the system it has its own. */
function behindLogo(button) {
  const own = getComputedStyle(button).backgroundColor;
  return own === 'rgba(0, 0, 0, 0)' ? getComputedStyle(button.closest('.crown')).backgroundColor : own;
}

/** For the page: the logo that is seen in there, where it is and the colour of its letters. */
async function logoIn(brand) {
  const images = [...brand.querySelectorAll('img')].filter((image) => getComputedStyle(image).opacity === '1');
  await Promise.all(images.map((image) => image.decode()));
  const text = await (await fetch(images[0].src)).text();
  // As text: the policy of the page does not let anybody parse it.
  const [, ink] = /<g [^>]*>\s*<path fill="([^"]+)"/.exec(text) ?? [];
  if (!ink) throw new Error(`the letters of the logo have no colour in ${images[0].src}`);
  const { objectFit, objectPosition } = getComputedStyle(images[0]);
  const box = images[0].getBoundingClientRect();
  return {
    box,
    ink,
    count: images.length,
    size: [box.width, box.height],
    cut: [objectFit, objectPosition],
  };
}

const HELPERS = `Object.assign(globalThis, { contrastOf: ${contrastOf}, behindLogo: ${behindLogo}, logoIn: ${logoIn} })`;

/** The whole logo, or only its Y where it does not fit; and one of the two. */
function checkSize({ count, size: found, cut }, size, where) {
  assert.equal(count, 1, where);
  const isWhole = !ONLY_Y.includes(size);
  assert.deepEqual(found, [isWhole ? 144 : 30, 30], where);
  if (!isWhole) assert.deepEqual(cut, ['cover', '0% 50%'], where);
}

/** Puts the sign as with that state of the line, and says what is seen of the logo: where, how large, and how much it stands out. */
const seen = (page, how) =>
  page.evaluate(
    async ([brand, { theme, language, line }]) => {
      const { state, update } = await import('/store.js');
      const yapyeti = { checking: 'checking', noAnswer: 'noAnswer' }[line] ?? 'ok';
      Object.assign(state, {
        language,
        line: line === 'offline' ? 'cut' : 'open',
        status: { ...state.status, yapyeti, whatsapp: line },
      });
      document.documentElement.dataset.theme = theme;
      update('crown');

      const button = document.querySelector(brand);
      const crown = button.closest('.crown');
      // It changes its colour little by little.
      getComputedStyle(crown).backgroundColor;
      for (const one of document.getAnimations()) one.finish();
      const { box, ink, ...logo } = await globalThis.logoIn(button);
      const sign = crown.getBoundingClientRect();
      const next = [...crown.querySelectorAll('nav .link, .line')].find((one) => one.offsetWidth);
      const after = next.getBoundingClientRect().left + parseFloat(getComputedStyle(next).paddingLeft);
      return {
        ...logo,
        air: [box.left - sign.left, box.top - sign.top, sign.bottom - box.bottom, after - box.right],
        contrast: globalThis.contrastOf(globalThis.behindLogo(button), ink),
        tall: crown.querySelector('.line').offsetHeight,
        // Out of the sign, or out of the page.
        over: Math.max(
          [...crown.children].at(-1).getBoundingClientRect().right - sign.right,
          document.documentElement.scrollWidth - innerWidth,
        ),
      };
    },
    [BRAND, how],
  );

/**
 * As with a system that has dark colours of its own. Firefox takes then from the sign the colour that it had, and Chromium only when
 * it paints: here it is taken away by hand, so that a logo that counts on it is seen to fail.
 */
async function useSystemColors(page, isOn) {
  await page.emulateMedia({ forcedColors: isOn ? 'active' : 'none', colorScheme: isOn ? 'dark' : 'light' });
  await page.evaluate(
    (color) => (document.querySelector('.crown').style.backgroundColor = color),
    isOn ? 'Canvas' : '',
  );
}

/** The logo where one signs in, over the sky, with a page that nobody has entered. */
export async function walkDoor(page, { out, passed }) {
  const before = page.viewportSize();
  await page.locator('#login .brand').waitFor();
  await page.evaluate(HELPERS);
  const was = await page.evaluate(() => document.documentElement.dataset.theme);
  const contrasts = [];
  for (const colors of ['none', 'active']) {
    await page.emulateMedia({ forcedColors: colors, colorScheme: 'dark' });
    for (const [size, [width, height]] of Object.entries(SIZES)) {
      await page.setViewportSize({ width, height });
      for (const theme of ['dark', 'light'])
        for (const language of ['es', 'en']) {
          const found = await page.evaluate(
            async ([theme, language]) => {
              const { state, update } = await import('/store.js');
              Object.assign(state, { language });
              document.documentElement.dataset.theme = theme;
              update('login');
              const brand = document.querySelector('#login .brand');
              const { box, ink, ...logo } = await globalThis.logoIn(brand);
              const own = getComputedStyle(brand).backgroundColor;
              const sky = getComputedStyle(document.documentElement).getPropertyValue('--sky');
              const tops = [...document.querySelectorAll('#login header button')].map((one) => one.offsetTop);
              // What is beside it, or under it.
              const gaps = [...document.querySelectorAll('#login header button, #login > :not(header)')].map((one) => {
                const { left, top } = one.getBoundingClientRect();
                return Math.max(left - box.right, top - box.bottom);
              });
              return {
                ...logo,
                air: [box.left, box.top, ...gaps],
                contrast: globalThis.contrastOf(own === 'rgba(0, 0, 0, 0)' ? sky : own, ink),
                over: document.documentElement.scrollWidth - innerWidth,
                rows: new Set(tops).size,
              };
            },
            [theme, language],
          );
          const where = `signing in, ${size}, ${theme}, ${language}, ${colors}: ${JSON.stringify(found)}`;
          // With the colours of the system the controls have a border, and only the Y is seen from a little more.
          if (colors === 'none') checkSize(found, size, where);
          else assert.equal(found.count, 1, where);
          assert.ok(Math.min(...found.air) >= AIR && found.contrast >= 4.5 && found.over <= 0, where);
          assert.equal(found.rows, 1, `a button falls over the picture, ${where}`);
          contrasts.push(found.contrast);
          if (colors === 'none' && ['wide', 'phone'].includes(size) && language === 'en')
            await page.screenshot({ path: join(out, `brand-door-${size}-${theme}.png`) });
        }
    }
  }
  assert.equal(await page.getByRole('heading', { level: 1, name: 'YapYeti', exact: true }).count(), 1);
  await page.emulateMedia({ forcedColors: null, colorScheme: null });
  await page.setViewportSize(before);
  await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), was);
  passed('the logo is read and fits where one signs in', `${Math.min(...contrasts).toFixed(1)} to 1 or more`);
}

export async function walkBrand(page, { out, passed }) {
  const before = page.viewportSize();
  const was = await page.evaluate(async () => {
    const { state, t } = await import('/store.js');
    const { language, line, status, session, about } = state;
    // The least room that there can be: a long name, and the link of the phone.
    Object.assign(state, {
      session: { ...session, user: 'maria.fernandez' },
      about: { ...about, links: { phone: 'https://phone.example/' } },
    });
    return {
      theme: document.documentElement.dataset.theme,
      state: { language, line, status, session, about },
      lines: Object.keys(t().line),
    };
  });
  await page.evaluate(HELPERS);
  const contrasts = [];
  for (const [size, [width, height]] of Object.entries(SIZES)) {
    await page.setViewportSize({ width, height });
    for (const theme of ['dark', 'light'])
      for (const language of ['en', 'es'])
        for (const line of was.lines) {
          const found = await seen(page, { theme, language, line });
          const where = `${size}, ${theme}, ${language}, ${line}: ${JSON.stringify(found)}`;
          checkSize(found, size, where);
          assert.ok(Math.min(...found.air) >= AIR, where);
          assert.ok(found.contrast >= 4.5, where);
          assert.ok(found.over <= 0, where);
          assert.ok(found.tall <= 44, `the state takes two lines, ${where}`);
          contrasts.push(found.contrast);
          if (TAKEN.includes(`${size}-${language}`) && PICTURES[line])
            await page.screenshot({ path: join(out, `brand-${size}-${language}-${theme}-${PICTURES[line]}.png`) });
        }
  }

  // When WhatsApp goes, the logo changes with the sign and not before.
  await seen(page, { theme: 'dark', language: 'en', line: 'connected' });
  const midway = await page.evaluate(async (brand) => {
    const { state, update } = await import('/store.js');
    state.status = { ...state.status, whatsapp: 'disconnected' };
    update('crown');
    const crown = document.querySelector(brand).closest('.crown');
    getComputedStyle(crown).backgroundColor;
    for (const one of document.getAnimations()) Object.assign(one, { currentTime: 125 });
    return [...crown.querySelectorAll('.brand img')].map((image) => Number(getComputedStyle(image).opacity));
  }, BRAND);
  assert.ok(
    midway.length === 2 && midway.every((one) => one > 0.1 && one < 0.9),
    `the logo changes at once: ${midway}`,
  );

  // With the colours of the system, here dark ones, each button has a border more, and the logo needs its own colour behind.
  await useSystemColors(page, true);
  for (const size of ['wide', 'tablet', 'phone', 'narrow'])
    for (const theme of ['dark', 'light'])
      for (const language of ['en', 'es'])
        for (const line of was.lines) {
          await page.setViewportSize({ width: SIZES[size][0], height: SIZES[size][1] });
          const found = await seen(page, { theme, language, line });
          const where = `colours of the system, ${size}, ${theme}, ${language}, ${line}: ${JSON.stringify(found)}`;
          assert.equal(found.count, 1, where);
          assert.ok(Math.min(...found.air) >= AIR && found.over <= 0 && found.contrast >= 4.5, where);
        }
  await useSystemColors(page, false);

  await page.setViewportSize(before);
  await page.evaluate(async ({ theme, state: old }) => {
    const { state, update } = await import('/store.js');
    Object.assign(state, old);
    document.documentElement.dataset.theme = theme;
    update('crown');
  }, was);
  const least = Math.min(...contrasts).toFixed(1);
  passed('the logo is read and fits with every state, in both languages and themes', `${least} to 1 or more`);

  const brand = page.getByRole('button', { name: 'YapYeti', exact: true });
  await page.click('[data-key="line"]');
  await page.locator('#app[data-view="connection"]').waitFor();
  // With the keyboard: back to the first thing of the sign, and Enter.
  for (let at = 0; at < 20 && !(await brand.evaluate((one) => one === document.activeElement)); at++)
    await page.keyboard.press('Shift+Tab');
  assert.ok(await brand.evaluate((one) => one.matches(':focus-visible')), 'the keyboard does not get to the logo');
  for (const [size, theme, forcedColors] of [
    ['wide', 'dark', 'none'],
    ['phone', 'light', 'none'],
    ['narrow', 'dark', 'none'],
    ['wide', 'dark', 'active'],
    ['phone', 'light', 'active'],
    ['narrow', 'dark', 'active'],
  ]) {
    await page.setViewportSize({ width: SIZES[size][0], height: SIZES[size][1] });
    await useSystemColors(page, forcedColors === 'active');
    const mark = await brand.evaluate((one, chosen) => {
      document.documentElement.dataset.theme = chosen;
      getComputedStyle(one.closest('.crown')).backgroundColor;
      for (const each of document.getAnimations()) each.finish();
      const { outlineColor, outlineOffset, outlineWidth } = getComputedStyle(one);
      const box = one.getBoundingClientRect();
      const logo = one.querySelector('img').getBoundingClientRect();
      const sign = one.closest('.crown').getBoundingClientRect();
      const out = parseFloat(outlineOffset) + parseFloat(outlineWidth);
      const least = (outer, inner) =>
        Math.min(
          inner.left - outer.left,
          inner.top - outer.top,
          outer.right - inner.right,
          outer.bottom - inner.bottom,
        );
      const place = out <= 0 ? 'inside' : parseFloat(outlineOffset) >= 0 ? 'outside' : 'over the edge';
      const behind =
        place === 'inside' ? globalThis.behindLogo(one) : getComputedStyle(one.closest('.crown')).backgroundColor;
      return {
        width: parseFloat(outlineWidth),
        place,
        contrast: globalThis.contrastOf(outlineColor, behind),
        toLogo: least(box, logo) + out - parseFloat(outlineWidth),
        toEdge: least(sign, box) - out,
      };
    }, theme);
    const where = `${size}, ${forcedColors}: ${JSON.stringify(mark)}`;
    assert.ok(
      mark.width >= 2 && mark.contrast >= 3 && mark.toLogo >= 1 && mark.toEdge >= 0,
      `the mark of the keyboard is not seen, or touches something, ${where}`,
    );
    // A colour of the system is only sure to be seen over another one of the system, and the button has its own.
    assert.equal(mark.place, forcedColors === 'none' ? 'inside' : 'outside', where);
    await page.screenshot({ path: join(out, `brand-focus-${size}${forcedColors === 'active' ? '-system' : ''}.png`) });
  }
  await useSystemColors(page, false);
  await page.setViewportSize(before);
  await brand.evaluate((_, theme) => (document.documentElement.dataset.theme = theme), was.theme);
  await page.keyboard.press('Enter');
  await page.locator('#app[data-view="inbox"]').waitFor();
  passed('the logo has its name, and takes to the chats also with the keyboard');
}
