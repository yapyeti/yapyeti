// The calls of the walk, with the phone of tools/voip-browser-phone as it is and the simulated calls of test/support. The
// voice is measured at both ends: nobody is dialled.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { tone, wav } from '../../voip-asterisk-connector/e2e/tones.mjs';
import { measure } from '../../voip-browser-phone/e2e/measure.mjs';

const RATE = 16_000;
const FROM_WHATSAPP = 1_500;
const FROM_BROWSER = 700;
const TOKEN = randomBytes(16).toString('hex');
const PHONE_PASSWORD = randomBytes(16).toString('hex');
/** Of the phone, which has its own page. The people of the panel never go there. */
const PHONE_PAGE = 'https://phone.example.test';
/** Three columns, the card over the chat, and a phone. */
const SIZES = { wide: [1_360, 850], middle: [1_000, 800], phone: [390, 844] };
const COMPUTER = { width: SIZES.wide[0], height: SIZES.wide[1] };
const MOBILE = { width: SIZES.phone[0], height: SIZES.phone[1] };

/** What the microphone of the browser hears. It is pulsed: the noise filter takes out a sound that never changes. */
export function microphoneFlags(folder) {
  const file = join(folder, 'microphone.wav');
  const pulse = Buffer.concat([tone(FROM_BROWSER, 300), Buffer.alloc(200 * 32)]);
  writeFileSync(file, wav(Buffer.concat(Array(20).fill(pulse))));
  return ['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${file}`];
}

/** Keeps what the page sends to the speakers. The page does not know. */
function listenToSpeakers() {
  const { connect } = AudioNode.prototype;
  const taps = new WeakMap();
  window.heard = { rate: 0, pieces: [] };
  AudioNode.prototype.connect = function (to, ...rest) {
    if (to instanceof AudioDestinationNode) {
      let tap = taps.get(this.context);
      if (!tap) {
        tap = this.context.createScriptProcessor(4_096, 1, 1);
        tap.onaudioprocess = ({ inputBuffer }) => window.heard.pieces.push(inputBuffer.getChannelData(0).slice());
        connect.call(tap, to);
        taps.set(this.context, tap);
        window.heard.rate = this.context.sampleRate;
      }
      connect.call(this, tap);
    }
    return connect.call(this, to, ...rest);
  };
}

/** The contrast of a text with what is behind it, a picture in this case: that of its worst points, without the last 2 of 100. */
export async function contrast(page, text) {
  const ink = await text.evaluate((node) => {
    const { color } = getComputedStyle(node);
    // That of the scene, and theirs with it: they are others each second, and one has a colour of its own.
    node.parentElement.style.setProperty('-webkit-text-fill-color', 'transparent');
    node.style.setProperty('border-color', 'transparent'); // that of a button is not behind its text
    return color;
  });
  const png = (await text.screenshot()).toString('base64');
  await text.evaluate((node) => {
    node.parentElement.style.removeProperty('-webkit-text-fill-color');
    node.style.removeProperty('border-color');
  });
  return page.evaluate(
    async ([png, ink]) => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (one) => one.charCodeAt(0))]));
      const pen = new OffscreenCanvas(image.width, image.height).getContext('2d', { willReadFrequently: true });
      const light = (at) => {
        const [red, green, blue] = [...at].map((one) =>
          one <= 10 ? one / 3294.6 : ((one / 255 + 0.055) / 1.055) ** 2.4,
        );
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
    },
    [png, ink],
  );
}

/** The Y of the brand, whole and over nothing that is read. */
export async function checkBrand(page, where) {
  const found = await page.evaluate(async () => {
    const brand = document.querySelector('.call-brand');
    await brand.decode();
    const box = brand.getBoundingClientRect();
    const call = document.getElementById('call').getBoundingClientRect();
    const over = [...document.querySelectorAll('#call :is(.sign, .scene, .actions) > *')]
      .filter((one) => {
        const { left, top, right, bottom } = one.getBoundingClientRect();
        return left < box.right && right > box.left && top < box.bottom && bottom > box.top;
      })
      .map((one) => one.className);
    const edge = Math.min(box.left - call.left, box.top - call.top, call.right - box.right, call.bottom - box.bottom);
    const { objectFit, objectPosition } = getComputedStyle(brand);
    return { size: [box.width, box.height], cut: [objectFit, objectPosition], over, edge };
  });
  const said = `${where}: ${JSON.stringify(found)}`;
  // Only the Y, and not the whole logo in its room.
  assert.deepEqual(
    [found.size, found.cut, found.over],
    [[30, 30], ['cover', '0% 50%'], []],
    `the Y of the brand, ${said}`,
  );
  assert.ok(found.edge >= 8, `the Y of the brand is at the edge, ${said}`);
}

/**
 * @param walk what the rest of the walk has: `run`, `until`, `passed`, `call`, `openTab`, `signIn`, `choose`, `key$`,
 * `newContext`, `startPanel`, `userLine`, `out`, `api` (its address), `ports` (`{ voip, phone, connector }`), `instance`, `key`, `person`
 * (`{ number, name }`) and `written`, a note that their card already has
 * @returns {Promise<string[]>} the secrets of the phone, which nobody can see either
 */
export async function walkCalls(walk) {
  const { run, until, passed, call, openTab, signIn, key$, ports, person, out } = walk;
  const whatsapp = async (path, body) => {
    const res = await fetch(`http://127.0.0.1:${ports.voip}/${path}`, {
      method: body ? 'POST' : 'GET',
      body: body && JSON.stringify(body),
      // What breaks in the simulated calls does not answer: without this, the walk waits five minutes to say it.
      signal: AbortSignal.timeout(10_000),
    });
    assert.ok(res.ok, `${path}: ${res.status}`);
    return res.json();
  };
  // Each time that WhatsApp connects there is a new one, and the rest of the walk made it connect again.
  const manager = async () => (await whatsapp('managers')) - 1;
  const calls = () => whatsapp('calls');
  const from = `${person.number}@s.whatsapp.net`;
  const stranger = '15550100099@s.whatsapp.net';
  const ring = async (id, who = from) =>
    whatsapp('ring', { manager: await manager(), id, from: who, name: 'Not hers' });

  async function startPhone() {
    const phone = run('phone', ['tools/voip-browser-phone/phone.mjs'], {
      PATH: process.env.PATH,
      YAPYETI_URL: walk.api,
      INSTANCE: walk.instance,
      INSTANCE_KEY: walk.key,
      CONNECTOR_TOKEN: TOKEN,
      PHONE_USERS: await walk.userLine('panel', PHONE_PASSWORD),
      PHONE_URL: PHONE_PAGE,
      TRUST_PROXY: 'false',
      PORT: String(ports.phone),
      CONNECTOR_PORT: String(ports.connector),
    });
    await until('the phone starts', () => phone.log.includes('connector on port'));
    return phone;
  }

  let phone = await startPhone();
  const connector = { url: `ws://127.0.0.1:${ports.connector}/call`, token: TOKEN, sharePeer: true };
  await call(`voip/settings/${walk.instance}`, { connector }, walk.key);
  await call(`voip/settings/${walk.instance}`, { limits: { allowedDestinations: [person.number] } });
  await walk.startPanel({
    PHONE_PAGE_URL: PHONE_PAGE,
    PHONE_SERVICE_URL: `http://127.0.0.1:${ports.phone}`,
    PHONE_USER: 'panel',
    PHONE_PASSWORD,
  });

  async function open(user, viewport) {
    const context = await walk.newContext({ viewport, locale: 'en-US', permissions: ['microphone'] });
    await context.addInitScript(listenToSpeakers);
    const page = await openTab(context);
    await signIn(page, user);
    return page;
  }
  const eva = await open('eva', COMPUTER);
  const leo = await open('leo', MOBILE);

  // ---- what each one sees and hears

  const says = (page, text) => page.locator(key$('call-state'), { hasText: text }).waitFor();
  const isQuiet = (page) => page.locator('#call').waitFor({ state: 'hidden' });
  const rings = (page) => page.locator('#call[data-shot="ring"]').waitFor();
  const openChat = (page) => page.locator('#rows .row', { hasText: person.name }).click();
  const note = (page, text) => page.locator('#card .entries li', { hasText: text });

  /** With each width and each theme. What is wider than the screen is cut, and what is over the picture has to be read. */
  async function look(page, name, sizes = SIZES) {
    const before = page.viewportSize();
    for (const [size, [width, height]] of Object.entries(sizes)) {
      await page.setViewportSize({ width, height });
      for (const theme of ['dark', 'light']) {
        await page.evaluate((next) => (document.documentElement.dataset.theme = next), theme);
        const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(over <= 0, `${name} is ${over} px wider than the screen (${size})`);
        await page.screenshot({ path: join(out, `call-${name}-${size}-${theme}.png`) });
        if (await page.locator('#call').isVisible()) await checkBrand(page, `${name}, ${size}, ${theme}`);
        for (const text of await page.locator('#call:not([hidden]) .scene > *').all()) {
          const found = await contrast(page, text);
          assert.ok(
            found >= 4.5,
            `${name}: “${await text.textContent()}” is ${found.toFixed(1)} to 1 (${size}, ${theme})`,
          );
        }
      }
    }
    await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'));
    await page.setViewportSize(before);
  }

  /** Where a button is with each width. */
  async function placeOf(page, name) {
    const before = page.viewportSize();
    const places = {};
    for (const [size, [width, height]] of Object.entries(SIZES)) {
      await page.setViewportSize({ width, height });
      places[size] = await page.locator(key$(name)).boundingBox();
    }
    await page.setViewportSize(before);
    return places;
  }

  const heardByWhatsApp = async (id) => {
    const pcm = Buffer.from((await whatsapp('heard', { id })).pcm, 'base64');
    return Float32Array.from({ length: pcm.length / 2 }, (_, i) => pcm.readInt16LE(i * 2) / 32_768);
  };
  const ofBrowser = async (id) => measure(await heardByWhatsApp(id), RATE, FROM_BROWSER, FROM_WHATSAPP);
  async function heardByBrowser(page) {
    const { rate, samples } = await page.evaluate(() => {
      const { rate, pieces } = window.heard;
      return { rate, samples: pieces.splice(0).flatMap((piece) => [...piece]) };
    });
    return measure(samples, rate, FROM_WHATSAPP, FROM_BROWSER);
  }
  /** Three seconds of both speaking at once. */
  async function voices(page, id) {
    await whatsapp('speak', { id, hz: FROM_WHATSAPP, ms: 6_000 });
    await sleep(1_500);
    await Promise.all([heardByWhatsApp(id), heardByBrowser(page)]);
    await sleep(3_000);
    const [up, down] = [await ofBrowser(id), await heardByBrowser(page)];
    // 300 ms of each 500.
    assert.ok(up.heardMs > 1_300, `WhatsApp heard ${JSON.stringify(up)}`);
    assert.ok(down.heardMs > 2_500, `the page heard ${JSON.stringify(down)}`);
    assert.deepEqual([up.otherMs, down.otherMs], [0, 0], 'one hears their own voice');
    return `${up.heardMs} ms up and ${down.heardMs} ms down, of 3 s`;
  }
  const ends = (id) => until(`${id} ends`, async () => (await calls()).find((one) => one.id === id).status === 'ended');
  async function placedBy(press, who = person.number) {
    const before = (await calls()).length;
    await press();
    const { id, peer } = await until('WhatsApp gets the call', async () => (await calls())[before]);
    assert.ok(peer.startsWith(who), 'another number was called');
    return id;
  }

  // ---- the calls

  await openChat(eva);
  await eva.locator(`${key$('call')}:enabled`).waitFor();
  assert.equal(await eva.locator('#call').isVisible(), false);
  const placed = await placedBy(() => eva.click(key$('call')));
  await says(eva, 'Calling');
  await whatsapp('alert', { id: placed });
  await says(eva, 'Ringing');
  await look(eva, 'calling');
  await whatsapp('answer', { id: placed });
  await says(eva, 'On the call');
  const measured = await voices(eva, placed);
  await look(eva, 'talk');
  passed('a person is called from their card, and both hear each other', measured);

  const place = await placeOf(eva, 'call-hang');
  await eva.click(key$('call-mute'));
  await says(eva, 'Muted');
  assert.deepEqual(await placeOf(eva, 'call-hang'), place, 'to hang up moves when they mute');
  await sleep(1_000);
  await heardByWhatsApp(placed);
  await look(eva, 'muted');
  await sleep(2_000);
  assert.equal((await ofBrowser(placed)).heardMs, 0, 'they were heard while muted');
  await eva.click(key$('call-mute'));
  await says(eva, 'On the call');
  await sleep(1_000);
  await heardByWhatsApp(placed);
  await sleep(1_500);
  const back = await ofBrowser(placed);
  assert.ok(back.heardMs > 600, JSON.stringify(back));
  passed('who mutes is not heard, and is heard again after', `${back.heardMs} ms of 1.5 s`);

  await eva.click(key$('call-hang'));
  await ends(placed);
  await says(eva, /You hung up · 0:\d\d/);
  await look(eva, 'over');
  await eva.click(key$('call-note'));
  await isQuiet(eva);
  assert.equal(await eva.evaluate(() => document.activeElement.dataset.key), 'note');
  await eva.keyboard.type(walk.written);
  await eva.click(key$('save-note'));
  await note(eva, walk.written).waitFor();
  passed('who hangs up writes down what was said, in the card of the person');

  await openChat(leo);
  const fromChat = await placedBy(() => leo.click(`${key$('call-chat')}:enabled`));
  await whatsapp('answer', { id: fromChat });
  await says(leo, 'On the call');
  await whatsapp('hangup', { id: fromChat });
  await says(leo, 'They hung up');
  await leo.click(key$('call-close'));
  await isQuiet(leo);
  const refused = await placedBy(() => leo.click(`${key$('call-chat')}:enabled`));
  await whatsapp('reject', { id: refused });
  await says(leo, 'They declined the call');
  await leo.click(key$('call-close'));
  passed('on a phone, they are called from the chat, and the page says who ended it');

  // Each one somewhere else: it rings wherever they are.
  await leo.click(key$('back'));
  await eva.click(key$('brand'));
  await ring('RING1');
  for (const page of [eva, leo]) {
    await rings(page);
    // With the name of their chat, as it was written, and not the one that comes with the call.
    assert.equal(await page.textContent(key$('call-who')), person.name);
    assert.equal(await page.locator('#call img[src="x"], #call script').count(), 0);
  }
  await look(eva, 'ring');
  await look(leo, 'ring-list');
  // One more tab, in which nobody has pressed anything: the browser does not let it sound.
  const silent = await openTab(eva.context());
  await silent.locator(key$('call-sound')).waitFor();
  await look(silent, 'ring-silent');
  await silent.close();
  await leo.click(key$('call-answer'));
  await says(leo, 'On the call');
  await note(leo, walk.written).waitFor();
  await says(eva, 'Answered in the panel already');
  const incoming = await voices(leo, 'RING1');
  await look(leo, 'answered');
  await isQuiet(eva);
  passed('who calls rings for everybody with their name, and who answers has their card', incoming);

  await leo.click(key$('card-back'));
  await walk.choose(leo, 'm-out');
  await leo.waitForSelector('#login:not([hidden])');
  await isQuiet(leo);
  await ends('RING1');
  passed('who signs out during a call ends it');

  await ring('RING2');
  await rings(eva);
  await eva.context().clearPermissions();
  await eva.click(key$('call-answer'));
  await eva.locator('#call .bad', { hasText: 'does not let this page use the microphone' }).waitFor();
  await rings(eva);
  await look(eva, 'no-microphone');
  passed('who cannot use the microphone is told why, and it goes on ringing');

  await eva.context().grantPermissions(['microphone']);
  await eva.click(key$('call-decline'));
  await says(eva, 'The call was declined');
  await isQuiet(eva);
  passed('who is declined stops ringing');

  await ring('RING3');
  await rings(eva);
  await whatsapp('miss', { manager: await manager(), id: 'RING3', from });
  const missed = eva.locator('#notices .notice', { hasText: `Missed call from ${person.name}` });
  await missed.waitFor();
  await isQuiet(eva);
  await look(eva, 'missed');
  await missed.locator('[data-key^="missed-see-"]').click();
  await note(eva, walk.written).waitFor();
  assert.equal(await missed.count(), 0);
  passed('a call that nobody answered is a notice, and from it one goes to the card');

  await ring('RING4', stranger);
  await rings(eva);
  assert.doesNotMatch(await eva.textContent('#call'), /Not hers/);
  await eva.click(key$('call-who'));
  await eva.locator('#compose', { hasText: 'The panel has no chat with this person' }).waitFor();
  assert.equal(await eva.locator(key$('write')).isVisible(), false);
  await look(eva, 'stranger');
  await whatsapp('miss', { manager: await manager(), id: 'RING4', from: stranger });
  await isQuiet(eva);
  await openChat(eva);
  await note(eva, walk.written).waitFor();
  await eva.click('[data-key^="missed-see-"]');
  await note(eva, walk.written).waitFor({ state: 'detached' });
  await eva.locator(key$('note')).waitFor();
  passed('who calls and never wrote has a card, and the panel does not begin to write to them');

  // ---- who can be called: `eva` is on the card of the stranger, who is not on the list

  const SETTINGS = { wide: [1_440, 900], phone: SIZES.phone };
  const [number] = stranger.split('@');
  const saved = (page) => page.locator('#page fieldset input:enabled').first().waitFor();
  /** Presses to call, and nobody is called. */
  async function isRefused(page, name, says) {
    const before = (await calls()).length;
    await page.click(`${key$(name)}:enabled`);
    await page.locator('#call', { hasText: says }).waitFor();
    assert.equal((await calls()).length, before, 'WhatsApp got a call that is not allowed');
  }
  const change = (page) =>
    page.request.post(`${new URL(page.url()).origin}/api/calls/allowed`, {
      data: { isAnyone: true },
      headers: { origin: new URL(page.url()).origin },
    });

  await isRefused(eva, 'call', 'Calls to this number are not allowed');
  await look(eva, 'not-allowed', SETTINGS);
  await eva.click(key$('call-allow'));
  await eva.locator('#page', { hasText: 'It cannot be changed from this panel yet' }).waitFor();
  assert.equal((await change(eva)).status(), 409);
  await look(eva, 'settings-locked', SETTINGS);
  passed('a number out of the list is refused, and without the permission the settings say how to get it');

  await call(`voip/settings/${walk.instance}`, { limits: { instanceCanChange: true, instanceMaxConcurrentCalls: 3 } });
  await eva.click(key$('brand'));
  await walk.choose(eva, 'm-calls');
  await saved(eva);
  assert.equal(await eva.isChecked(key$('who-list')), true, 'the permission has opened the calls');
  await eva.locator('#page', { hasText: `+${person.number}` }).waitFor();
  await look(eva, 'settings-list', SETTINGS);
  await eva.click(key$('who-anyone'));
  await eva.locator('#page', { hasText: 'can make WhatsApp restrict the number' }).waitFor();
  await look(eva, 'settings-sure', SETTINGS);
  await eva.click(key$('anyone-now'));
  await eva.locator('#page', { hasText: 'Your list is still saved, with 1 number' }).waitFor();
  await look(eva, 'settings-anyone', SETTINGS);

  const toStranger = async (id) => {
    await ring(id, stranger);
    await rings(eva);
    await eva.click(key$('call-who'));
    await whatsapp('miss', { manager: await manager(), id, from: stranger });
    await isQuiet(eva);
  };
  await toStranger('RING5');
  const allowed = await placedBy(() => eva.click(`${key$('call')}:enabled`), number);
  await whatsapp('answer', { id: allowed });
  await says(eva, 'On the call');
  await eva.click(key$('call-hang'));
  await ends(allowed);
  await eva.click(key$('call-close'));
  await isQuiet(eva);
  passed('with any number, that same number is called');

  await walk.choose(eva, 'm-calls');
  await saved(eva);
  await eva.click(key$('who-list'));
  await eva.locator(key$('allowed-number')).waitFor();
  await toStranger('RING6');
  await isRefused(eva, 'call', 'Calls to this number are not allowed');
  await eva.click(key$('call-allow'));
  await saved(eva);
  await eva.fill(key$('allowed-number'), '+1 555 010 0099');
  await eva.keyboard.press('Enter');
  await eva.locator(key$(`off-${number}`)).waitFor();
  const focused = () => eva.evaluate(() => document.activeElement.dataset.key);
  assert.equal(await focused(), 'allowed-number', 'who adds several has to go back to the field');
  await eva.click(key$(`off-${person.number}`));
  await eva.locator(key$(`off-${person.number}`)).waitFor({ state: 'detached' });
  await until('the focus is on the list', async () => (await focused()) === 'list-title');
  await eva.selectOption(key$('at-once'), '3');
  await until('YapYeti has what the panel shows', async () => {
    const { limits } = (await call(`voip/status/${walk.instance}`, {}, walk.key)).settings;
    return limits.allowedDestinations.join() === number && limits.maxConcurrentCalls === 3;
  });
  passed('back to the list it is refused again, and the list is changed from the panel');

  await signIn(leo, 'leo');
  await openChat(leo);
  await isRefused(leo, 'call-chat', 'An owner of the panel changes it, in “Call settings”');
  assert.equal(await leo.locator(key$('call-allow')).count(), 0);
  await look(leo, 'not-allowed-team', SETTINGS);
  assert.equal((await change(leo)).status(), 403);
  await leo.click(key$('call-close'));
  await leo.click(key$('back'));
  await leo.click(key$('menu'));
  assert.equal(await leo.locator(key$('m-calls')).count(), 0);
  await leo.click(key$('menu'));
  passed('who is not an owner is told whom to ask, and can neither see the settings nor change them');

  await eva.fill(key$('allowed-number'), person.number);
  await eva.click(key$('allowed-add'));
  await eva.locator(key$(`off-${person.number}`)).waitFor();
  await eva.click(key$('brand'));
  await openChat(eva);

  // ---- without the phone

  phone.kill('SIGTERM');
  await once(phone, 'exit');
  await eva.locator(`${key$('call')}:disabled`).waitFor();
  await eva.locator('#card', { hasText: 'The phone does not answer' }).waitFor();
  await look(eva, 'no-phone');
  phone = await startPhone();
  await eva.locator(`${key$('call')}:enabled`).waitFor({ timeout: 60_000 });
  passed('without the phone the panel says it and goes on, and it comes back by itself');

  return [TOKEN, PHONE_PASSWORD];
}
