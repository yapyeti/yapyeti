// The scale of the phone: what is written and what is pressed is of the same family in every screen.
import assert from 'node:assert/strict';

/** The largest that each thing can be, in points: how long a call lasts, a number, and any other text. */
const LARGEST = { time: 88, number: 40, text: 28 };
/** How tall is what one presses to call, to answer and to end. On a phone on its side there is less room. */
const TALL = [52, 60];
/** What a finger needs. */
const FINGER = 48;

export async function checkTexts(page, where) {
  const { large, buttons, wrong } = await page.evaluate((largest) => {
    const isSeen = (one) => one.getClientRects().length > 0;
    const kindOf = (one) => (one.matches('.time') ? 'time' : one.matches('.who, #number') ? 'number' : 'text');
    return {
      large: [...document.querySelectorAll('main *')]
        .filter((one) => isSeen(one) && (one.matches('input') || one.textContent.trim()))
        .map((one) => [parseFloat(getComputedStyle(one).fontSize), kindOf(one), one.id || one.textContent.trim()])
        .filter(([points, kind]) => points > largest[kind]),
      buttons: [...document.querySelectorAll('main :is(.actions button, #place, #allow)')]
        .filter(isSeen)
        .map((one) => Math.round(one.getBoundingClientRect().height)),
      // What is wrong now, and what happened with the last call.
      wrong: ['notice', 'last']
        .map((id) => document.getElementById(id))
        .filter(isSeen)
        .map((one) => parseFloat(getComputedStyle(one).fontSize)),
    };
  }, LARGEST);
  assert.deepEqual(large, [], `${where}: larger than the scale of the page`);
  assert.ok(wrong.length < 2 || wrong[0] >= wrong[1], `${where}: what is wrong now is read after what is past`);
  assert.ok(new Set(buttons).size <= 1, `${where}: the buttons are not as tall: ${buttons}`);
  for (const tall of buttons) assert.ok(tall >= TALL[0] && tall <= TALL[1], `${where}: a button of ${tall} px`);
}

/** While it rings: to answer and to decline are as large, one beside the other, and the longest number goes in one line. */
export async function checkRing(page) {
  const before = page.viewportSize();
  for (const [width, height] of [
    [1_440, 900],
    [390, 844],
    [320, 640],
    [280, 653],
    [844, 390],
    [740, 360],
  ]) {
    await page.setViewportSize({ width, height });
    // In the two languages: with the second one, it is as it was.
    for (let time = 0; time < 2; time++) {
      await page.click('#language');
      const found = await page.evaluate(() => {
        const who = document.getElementById('ring-number');
        const number = who.textContent;
        who.textContent = `+${'5'.repeat(15)}`;
        const lines = Math.round(who.offsetHeight / parseFloat(getComputedStyle(who).lineHeight));
        const isWhole = who.scrollWidth <= who.clientWidth;
        who.textContent = number;
        const [answer, decline] = ['answer', 'decline'].map((id) => {
          const { top, width, height } = document.getElementById(id).getBoundingClientRect();
          return [top, width, height].map(Math.round);
        });
        return { lines, isWhole, answer, decline };
      });
      const where = `${width} px: ${JSON.stringify(found)}`;
      assert.deepEqual([found.lines, found.isWhole], [1, true], where);
      // In the narrowest one, and in Spanish, there is no room for the two in a line.
      const from = width < 320 ? 1 : 0;
      assert.deepEqual(found.answer.slice(from), found.decline.slice(from), where);
      assert.ok(Math.min(...found.answer.slice(1)) >= FINGER, where);
    }
  }
  await page.setViewportSize(before);
}
