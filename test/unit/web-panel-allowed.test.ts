import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeYapYeti, GLOBAL_KEY, KEY, Panel, Person, startPanel, startYapYeti } from '../fixtures/web-panel';
import { ANA, from, openPage } from '../fixtures/web-panel-page';
import { SmallElement } from '../support/small-dom';

// Who the phone can call, changed from the panel: what its service lets each person do, and what the page shows.

const LISTED = '15550100001';
const STRANGER = '15550100099';
const PHONE_PAGE = 'https://phone.example.test/';

describe('who can be called, in the service of the web panel', () => {
  let api: FakeYapYeti;
  let panel: Panel;
  const people: Person[] = [];
  const enter = async (user: string) => {
    const person = await new Person(panel).signIn(user);
    people.push(person);
    return person;
  };
  const start = async (env = {}) => {
    panel = await startPanel({ YAPYETI_URL: api.url, PHONE_PAGE_URL: PHONE_PAGE, ...env });
    return enter('ana');
  };
  const change = (person: Person, body: unknown) => person.get('calls/allowed', { body });

  beforeEach(async () => {
    api = await startYapYeti();
    Object.assign(api.limits, { allowedDestinations: [LISTED, '1444*'], instanceCanChange: true });
  });
  afterEach(async () => {
    for (const person of people.splice(0)) person.leave();
    await panel?.stop();
    api.stop();
  });

  it('is seen and changed by an owner, and the list stays when any number can be called', async () => {
    const ana = await start();
    const shown = { isOff: false, isAnyone: false, numbers: [LISTED, '1444*'], atOnce: 1, most: 1, canChange: true };
    // Whole: the address of the connector, and all else that YapYeti says, stays in the service.
    expect(await ana.get('calls/allowed')).toEqual({ status: 200, ...shown });
    expect(await change(ana, { isAnyone: true })).toEqual({ status: 200, ...shown, isAnyone: true });
    expect(api.limits.allowedDestinations).toEqual([LISTED, '1444*', '*']);
    expect(await change(ana, { isAnyone: false })).toEqual({ status: 200, ...shown });

    expect((await change(ana, { add: STRANGER })).numbers).toEqual([LISTED, '1444*', STRANGER]);
    expect((await change(ana, { remove: LISTED })).numbers).toEqual(['1444*', STRANGER]);
    expect((await change(ana, { remove: '1444*' })).numbers).toEqual([STRANGER]);
    expect(api.asked('limits').every(({ key }) => key === KEY && key !== GLOBAL_KEY)).toBe(true);
  });

  it('is not for the team, neither to see nor to change', async () => {
    await start();
    const leo = await enter('leo');
    const refused = { status: 403, error: 'ownerOnly' };
    expect(await leo.get('calls/allowed')).toEqual(refused);
    for (const body of [{ isAnyone: true }, { add: STRANGER }, { remove: LISTED }, { atOnce: 1 }])
      expect(await change(leo, body)).toEqual(refused);
    expect(api.asked('limits')).toEqual([]);
    expect(leo.said).not.toContain(LISTED);
  });

  it('is not changed from another page, nor by who is not in', async () => {
    const ana = await start();
    const headers = { origin: 'https://other.example.test' };
    expect((await ana.get('calls/allowed', { body: { isAnyone: true }, headers })).error).toBe('otherOrigin');
    expect((await change(new Person(panel), { isAnyone: true })).error).toBe('signedOut');
    expect(api.asked('limits')).toEqual([]);
  });

  it('says why YapYeti did not change it, each reason with its own name', async () => {
    const ana = await start();
    api.limits.instanceMaxConcurrentCalls = 2;
    expect(await change(ana, { atOnce: 2 })).toMatchObject({ status: 200, atOnce: 2, most: 2 });
    expect(await change(ana, { atOnce: 3 })).toEqual({ status: 409, error: 'overTheMost' });
    api.limits.allowedDestinations = Array.from({ length: 1_000 }, (_, at) => String(15550200000 + at));
    expect(await change(ana, { isAnyone: true })).toEqual({ status: 409, error: 'listFull' });
    api.limits.instanceCanChange = false;
    expect(await change(ana, { isAnyone: true })).toEqual({ status: 409, error: 'limitsLocked' });
    expect(await ana.get('calls/allowed')).toMatchObject({ status: 200, canChange: false });
    const missing = (why: string) => () => ({ status: 404, body: { response: { message: [why] } } });
    api.answers.limits = missing('Cannot POST /voip/limits/support');
    expect(await change(ana, { isAnyone: true })).toEqual({ status: 409, error: 'limitsTooOld' });
    api.answers.limits = missing('The "support" instance does not exist');
    expect(await change(ana, { isAnyone: true })).toEqual({ status: 503, error: 'refused' });
    api.answers.limits = () => ({ status: 401, body: { message: 'Unauthorized' } });
    expect(await change(ana, { isAnyone: true })).toEqual({ status: 503, error: 'refused' });
  });

  it('is only seen with a YapYeti from before, and says if the calls are off', async () => {
    Object.assign(api.limits, { instanceCanChange: undefined, instanceMaxConcurrentCalls: undefined });
    const ana = await start();
    expect(await ana.get('calls/allowed')).toMatchObject({ canChange: null, numbers: [LISTED, '1444*'], most: 1 });
    api.answers.status = () => ({ status: 200, body: { enabled: false, settings: {}, calls: [] } });
    expect(await ana.get('calls/allowed')).toMatchObject({ status: 200, isOff: true, numbers: [], isAnyone: false });
  });

  it('takes one valid change at a time, and nothing else', async () => {
    const ana = await start();
    const wrong = [
      ...[{}, { isAnyone: 'yes' }, { isAnyone: true, add: STRANGER }, { remove: '*' }, { atOnce: 0 }, { atOnce: 1.5 }],
      ...[{ instanceCanChange: true }, { isAnyone: true, instanceCanChange: true }, { maxCallsPerDay: 9 }],
    ];
    for (const body of wrong) expect(await change(ana, body)).toEqual({ status: 400, error: 'badRequest' });
    for (const add of ['*', '1555*', '+15550100099', '123', 15550100099, ['*']])
      expect(await change(ana, { add })).toEqual({ status: 400, error: 'badNumber' });
    expect(api.asked('limits')).toEqual([]);
  });

  it('leaves in the log who changed it, and no whole number', async () => {
    const ana = await start();
    await change(ana, { isAnyone: true });
    await change(ana, { add: STRANGER });
    await change(ana, { remove: '1444*' });
    await change(ana, { atOnce: 9 });
    const log = panel.logs.join('\n');
    expect(log).toContain('ana let any number be called');
    expect(log).toContain('ana added the number ending in 099 to who can be called');
    expect(log).toContain('ana took a beginning of numbers off who can be called');
    // It was not saved.
    expect(log).not.toContain('at once');
    expect(log).not.toMatch(/\d{4}0099|1444/);
  });

  it('leaves in the log who asked for a change whose answer was lost', async () => {
    const ana = await start();
    api.answers.limits = () => ({ status: 502, body: {} });
    expect((await change(ana, { isAnyone: true })).status).toBe(503);
    expect(panel.logs.join('\n')).toContain('ana let any number be called, and it is not known if it was saved');
  });

  it.each([400, 401, 429])('does not leave a doubt in the log when YapYeti refused it with %i', async (status) => {
    const ana = await start();
    api.answers.limits = () => ({ status, body: { message: 'no' } });
    expect((await change(ana, { isAnyone: true })).status).toBeGreaterThanOrEqual(400);
    expect(api.asked('limits')).not.toEqual([]);
    expect(panel.logs.join('\n')).not.toContain('any number');
  });

  it('has nothing to say without a phone', async () => {
    const ana = await start({ PHONE_PAGE_URL: '' });
    expect(await ana.get('calls/allowed')).toEqual({ status: 404, error: 'noPhone' });
    expect(await change(ana, { isAnyone: true })).toEqual({ status: 404, error: 'noPhone' });
    expect((await ana.get('about')).links.allowed).toBeNull();
  });
});

describe('the settings of the calls, in the page', () => {
  let page: Awaited<ReturnType<typeof openPage>>;
  let root: SmallElement;
  let limits: Record<string, unknown>;
  const asked = () => page.asked('POST', 'calls/allowed').map(({ body }) => body);
  const press = async (key: string, type = 'click') => {
    await page.byKey(key).do(type);
    await vi.waitFor(() => expect(root.textContent).not.toContain('Loading'));
    await new Promise((resolve) => setTimeout(resolve, 5));
  };
  /** What the service has, changed as it changes it. */
  function serve(more = {}) {
    limits = { isOff: false, isAnyone: false, numbers: [LISTED], atOnce: 1, most: 1, canChange: true, ...more };
    page.answers['GET calls/allowed'] = () => ({ body: limits });
    page.answers['POST calls/allowed'] = ({ body: { isAnyone, add, remove, atOnce } }) => {
      const numbers = (limits.numbers as string[]).filter((one) => one !== remove);
      limits = {
        ...limits,
        numbers: add ? [...numbers, add] : numbers,
        ...(isAnyone !== undefined && { isAnyone }),
        ...(atOnce && { atOnce }),
      };
      return { body: limits };
    };
  }
  async function open(more = {}, role = 'owner') {
    serve(more);
    page.state.session = { user: 'ana', role };
    page.state.about = { links: { allowed: 'https://docs.example.test/#who' } };
    const { visit } = await from('crown.js');
    visit('allowed');
    await vi.waitFor(() => expect(root.textContent).not.toContain('Loading'));
  }

  beforeEach(async () => {
    page = await openPage();
    await page.signIn('ana');
    const { paintPage } = await from('pages.js');
    page.register({ page: paintPage });
    root = page.document.getElementById('page');
  });
  afterEach(() => {
    // The page paints a moment later what comes by itself, and by then there is no document.
    page.register({ page: () => {} });
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('asks once before any number can be called, and says what can happen', async () => {
    await open();
    expect(page.byKey('who-list').attributes.has('checked')).toBe(true);
    await press('who-anyone', 'change');
    expect(asked()).toEqual([]);
    expect(root.textContent).toContain('will be able to call anyone from this WhatsApp');
    expect(root.textContent).toContain('restrict the number');

    await press('anyone-not');
    expect(asked()).toEqual([]);
    expect(page.byKey('who-list').attributes.has('checked')).toBe(true);

    await press('who-anyone', 'change');
    await press('anyone-now');
    expect(asked()).toEqual([{ isAnyone: true }]);
    expect(page.byKey('who-anyone').attributes.has('checked')).toBe(true);
    expect(root.textContent).toContain('Your list is still saved, with 1 number');

    // To close it again takes no question.
    await press('who-list', 'change');
    expect(asked()).toEqual([{ isAnyone: true }, { isAnyone: false }]);
    expect(root.textContent).toContain(`+${LISTED}`);
  });

  it('adds a number as a person writes it, and says what is wrong with one', async () => {
    await open();
    const write = async (text: string) => {
      page.byKey('allowed-number').value = text;
      await page.byKey('allowed-number').do('input');
      await root.querySelector('.label-form').do('submit');
      await new Promise((resolve) => setTimeout(resolve, 5));
    };
    await write('12');
    expect(root.textContent).toContain('Write the whole number');
    await write('+1 555 010 0001');
    expect(root.textContent).toContain('already on the list');
    expect(asked()).toEqual([]);
    await write('+1 (555) 010-0099');
    expect(asked()).toEqual([{ add: STRANGER }]);
    expect(root.textContent).toContain(`+${STRANGER}`);
    expect(page.byKey('allowed-number').value).toBe('');
  });

  it('keeps what they write while the one before is saved', async () => {
    await open();
    const save = page.answers['POST calls/allowed'];
    let release = () => {};
    page.answers['POST calls/allowed'] = async (request: any) => {
      await new Promise<void>((resolve) => (release = resolve));
      return save(request);
    };
    const write = async (text: string) => {
      page.byKey('allowed-number').value = text;
      await page.byKey('allowed-number').do('input');
    };
    page.byKey('allowed-number').focus();
    await write('+1 555 010 0099');
    void root.querySelector('.label-form').do('submit');
    await vi.waitFor(() => expect(asked()).toHaveLength(1));
    await write('+1 555 010 00');
    release();
    await vi.waitFor(() => expect(root.textContent).toContain(`+${STRANGER}`));
    expect(page.byKey('allowed-number').value).toBe('+1 555 010 00');
  });

  it('cannot be called off while it is being saved', async () => {
    await open();
    let release = () => {};
    const save = page.answers['POST calls/allowed'];
    page.answers['POST calls/allowed'] = async (request: any) => {
      await new Promise<void>((resolve) => (release = resolve));
      return save(request);
    };
    await press('who-anyone', 'change');
    void page.byKey('anyone-now').do('click');
    await vi.waitFor(() => expect(asked()).toHaveLength(1));
    await page.byKey('anyone-not').do('click');
    expect(page.byKey('anyone-not')).not.toBeNull();
    release();
    await vi.waitFor(() => expect(root.textContent).toContain('Your list is still saved'));
  });

  it('does not ask anything while the one before is saved, as its end would close the question', async () => {
    await open({ numbers: [LISTED, '1444*'] });
    let release = () => {};
    const save = page.answers['POST calls/allowed'];
    page.answers['POST calls/allowed'] = async (request: any) => {
      await new Promise<void>((resolve) => (release = resolve));
      return save(request);
    };
    void page.byKey(`off-${LISTED}`).do('click');
    await vi.waitFor(() => expect(asked()).toHaveLength(1));
    await page.byKey('off-1444*').do('click');
    expect(page.byKey('entry-off')).toBeNull();
    release();
    await vi.waitFor(() => expect(root.textContent).not.toContain(`+${LISTED}`));
    await press('off-1444*');
    expect(page.byKey('entry-off')).not.toBeNull();
  });

  it('takes a number off, and asks first for what cannot be written again here', async () => {
    await open({ numbers: [LISTED, '1444*'] });
    expect(root.textContent).toContain('The ones that begin with +1444');
    await press('off-1444*');
    expect(asked()).toEqual([]);
    await press('entry-off');
    await press(`off-${LISTED}`);
    expect(asked()).toEqual([{ remove: '1444*' }, { remove: LISTED }]);
    expect(root.textContent).toContain('Nobody can be called until you add a number');
  });

  it('shows the calls at once up to what is let, also if there are more', async () => {
    await open({ atOnce: 5, most: 2 });
    const options = page
      .byKey('at-once')
      .children.map(({ textContent, attributes }) => [textContent, attributes.has('selected')]);
    expect(options).toEqual([
      ['1', false],
      ['2', false],
      ['5', true],
    ]);
    page.byKey('at-once').value = '2';
    await press('at-once', 'change');
    expect(asked()).toEqual([{ atOnce: 2 }]);
  });

  it.each([
    [{ canChange: false }, 'instanceCanChange'],
    [{ canChange: null }, 'YapYeti has to be updated'],
  ])('only shows what there is with %j, and how to change it', async (more, how) => {
    await open({ ...more, atOnce: 2 });
    expect(root.textContent).toContain(`+${LISTED}`);
    expect(root.textContent).toContain('Calls at the same time: 2');
    expect(root.textContent).toContain(how);
    for (const key of ['who-anyone', 'allowed-number', 'allowed-add', `off-${LISTED}`, 'at-once'])
      expect(page.byKey(key)).toBeNull();
  });

  it('says that it was not saved, and shows how it is now', async () => {
    await open();
    page.answers['POST calls/allowed'] = () => {
      limits = { ...limits, canChange: false };
      return { status: 409, body: { error: 'limitsLocked' } };
    };
    await press('who-anyone', 'change');
    await press('anyone-now');
    await vi.waitFor(() => expect(root.textContent).toContain('instanceCanChange'));
    expect(root.textContent).toContain('took away the permission');
    expect(root.textContent).toContain('only the numbers of the list');
    // What was pressed is gone, and so is the choice.
    expect(page.document.activeElement).toBe(page.byKey('page-title'));
  });

  it.each([
    ['owner', 'Calls to this number are not allowed', true],
    ['team', 'An owner of the panel changes it, in “Call settings”', false],
  ])('is where a call that is not allowed leads the %s', async (role, words, hasLink) => {
    await open({}, role);
    const { paintCall } = await from('call.js');
    page.register({ call: paintCall });
    page.state.phone = { line: 'ready', rings: [] };
    page.state.call = {
      own: 1,
      direction: 'outgoing',
      id: null,
      chat: ANA,
      number: STRANGER,
      state: 'ended',
      reason: 'notAllowed',
    };
    paintCall();
    expect(page.document.body.textContent).toContain(words);
    expect(page.byKey('call-allow') !== null).toBe(hasLink);
    if (!hasLink) return;
    const { visit } = await from('crown.js');
    visit('inbox');
    await page.byKey('call-allow').do('click');
    expect(page.state.view).toBe('allowed');
    expect(page.state.call).toBeNull();
  });

  it('is where the phone on its own sends people, by the name that the page has in the panel', async () => {
    const { TEXTS: phone } = await import(`${process.cwd()}/tools/voip-browser-phone/page/texts.js`);
    const { TEXTS: panel } = await from('texts.js');
    for (const language of ['en', 'es']) {
      const said = Object.values<any>(phone[language]).find((part) => part?.notAllowed).notAllowed;
      expect(said).toContain(panel[language].menu.calls);
      expect(said).toMatch(/Whoever manages the panel changes it there|Lo cambia quien administra el panel/);
    }
  });
});
