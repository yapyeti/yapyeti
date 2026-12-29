import { describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { VoipLimitsDto } from '@api/dto/voip.dto';
import { CallLimits, CallSlots, hiddenEntry } from '@api/integrations/channel/whatsapp/voip/call-limits';
import { VoipCallService } from '@api/integrations/channel/whatsapp/voip/voip.service';
import { validate } from '@utils/schemaValidator';
import { voipLimitsChangeSchema } from '@validate/voip.schema';

import { caught, FakeCall, FakeManager } from '../fixtures/voip-fakes';

// Who can be called, changed with the key of the instance: only if the global key allowed it, and nothing else.

const LISTED = '15550100001';
const STRANGER = '15550100099';
const ANOTHER = '15550100055';
const jid = (number: string) => `${number}@s.whatsapp.net`;

/** The fields of `limits` that 3.1.0 knows. It refuses to read the settings with any other. */
const KNOWN_BEFORE = [
  ...['allowedDestinations', 'maxConcurrentCalls', 'maxCallsPerDay', 'maxAnswersPerDay', 'maxAnswersPerCaller'],
  ...['maxCallSeconds', 'transferDestinations', 'maxTransfersPerDay', 'maxTransfersPerCaller'],
];

type Row = Record<'config' | 'connector' | 'limits' | 'limitsPermission', any>;

/** An instance with its settings in a database, which stays for the next start. */
async function start(limits?: Partial<CallLimits>, rows = new Map<string, Row>(), more = {}) {
  const manager = new FakeManager();
  let id = 0;
  manager.place.mockImplementation(async (to: string) => new FakeCall(`CALL${++id}`, to, 'offering'));
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const settingsStore = {
    read: async (instance: string) => structuredClone(rows.get(instance)),
    saveAttempts: async () => {},
    write: vi.fn(async (instance: string, config: any, access: any) => {
      rows.set(instance, JSON.parse(JSON.stringify({ config, ...access })));
    }),
  };
  const voip = new VoipCallService({
    enabled: true,
    recordingsDir: '/nonexistent',
    maxCallSeconds: 300,
    ffmpegPath: 'ffmpeg',
    instanceId: () => 'instance-1',
    loadBackend: async () =>
      ({
        createCallManager: () => manager,
        createAudioPlayer: () => ({ play: vi.fn(), stop: vi.fn() }),
        createPcmResource: () => ({ playbackDuration: 0 }),
      }) as any,
    emit: () => {},
    logger,
    callSlots: new CallSlots(),
    settingsStore,
    ...more,
  } as any);
  voip.attach({} as any);
  await vi.waitFor(() => expect(voip.connected).toBe(true));
  // As the global key does.
  if (limits) await voip.updateSettings({ limits });
  logger.info.mockClear();
  settingsStore.write.mockClear();
  const now = () => (voip.status() as any).settings.limits as CallLimits;
  return { voip, manager, rows, settingsStore, now, said: () => logger.info.mock.calls.flat().join('\n') };
}
const many = (length: number) => Array.from({ length }, (_, at) => String(15550200000 + at));

describe('the permission to change who can be called', () => {
  it('is off until the global key gives it, and nothing changes meanwhile', async () => {
    const { voip, settingsStore, now } = await start({ allowedDestinations: [LISTED] });
    expect(now()).toMatchObject({ instanceCanChange: false });
    for (const change of [{ add: ['*'] }, { remove: [LISTED] }, { maxConcurrentCalls: 1 }]) {
      const error = await caught(() => voip.changeLimits(change));
      expect(error).toMatchObject({ status: 403 });
      expect(String(error.message)).toMatch(/^instanceCanChange: /);
    }
    expect(settingsStore.write).not.toHaveBeenCalled();
    expect(now().allowedDestinations).toEqual([LISTED]);
    expect(await caught(() => voip.place(jid(STRANGER)))).toMatchObject({ status: 403 });
  });

  it('stops counting as soon as it is taken away, also for a change that comes at the same time', async () => {
    const { voip, now } = await start({ instanceCanChange: true });
    await voip.changeLimits({ add: [LISTED] });
    const taken = voip.updateSettings({ limits: { instanceCanChange: false } });
    expect(await caught(() => voip.changeLimits({ add: ['*'] }))).toMatchObject({ status: 403 });
    await taken;
    expect(now()).toMatchObject({ instanceCanChange: false, allowedDestinations: [LISTED] });
  });

  it.each([
    [{ add: [STRANGER] }, true],
    [{ add: ['*'] }, true],
    [{ remove: ['1555*'], maxConcurrentCalls: 2 }, true],
    [{}, false],
    [{ add: [] }, false],
    [{ add: ['+1555'] }, false],
    [{ add: [STRANGER], instanceCanChange: true }, false],
    [{ instanceCanChange: true }, false],
    [{ instanceMaxConcurrentCalls: 50 }, false],
    [{ maxCallsPerDay: 1_000 }, false],
    [{ allowedDestinations: ['*'] }, false],
    [{ limits: { instanceCanChange: true } }, false],
    [{ connector: { url: 'wss://voice.example.test/' } }, false],
  ])('takes %j: %s', (change, isTaken) => {
    expect(validate(change, voipLimitsChangeSchema).valid).toBe(isTaken);
  });

  it.each(['{"instanceCanChange":true}', '{"maxCallsPerDay":1000}', '{"add":["+1555"]}'])(
    'is not given by %s hidden in the prototype',
    (hidden) => {
      // As dataValidate makes the data of a route.
      const data = Object.assign(new VoipLimitsDto(), JSON.parse(`{"__proto__":${hidden}}`));
      expect(validate(data, voipLimitsChangeSchema).valid).toBe(false);
    },
  );
});

describe('any number, or only the ones of a list', () => {
  it('counts from the next call, and the list is still there after going back to it', async () => {
    const { voip, manager, now } = await start({ allowedDestinations: [LISTED], instanceCanChange: true });
    expect(await caught(() => voip.place(jid(STRANGER)))).toMatchObject({ status: 403, limit: 'allowedDestinations' });

    await voip.changeLimits({ add: ['*'] });
    const { callId } = await voip.place(jid(STRANGER));
    expect(manager.place).toHaveBeenLastCalledWith(jid(STRANGER));
    await voip.hangup(callId);

    await voip.changeLimits({ remove: ['*'] });
    expect(now().allowedDestinations).toEqual([LISTED]);
    expect(await caught(() => voip.place(jid(STRANGER)))).toMatchObject({ status: 403 });
    await voip.place(jid(LISTED));
    expect(manager.place).toHaveBeenCalledTimes(2);
  });

  it('keeps the other limits with any number', async () => {
    const { voip } = await start({ maxCallsPerDay: 2, maxConcurrentCalls: 1, instanceCanChange: true });
    await voip.changeLimits({ add: ['*'] });
    const { callId } = await voip.place(jid(STRANGER));
    expect(await caught(() => voip.place(jid(ANOTHER)))).toMatchObject({ status: 429, limit: 'maxConcurrentCalls' });
    await voip.hangup(callId);
    await voip.hangup((await voip.place(jid(ANOTHER))).callId);
    expect(await caught(() => voip.place(jid(ANOTHER)))).toMatchObject({ status: 429, limit: 'maxCallsPerDay' });
  });

  it('keeps what two people change at once', async () => {
    const { voip, now } = await start({ allowedDestinations: [LISTED], instanceCanChange: true });
    await Promise.all([
      voip.changeLimits({ add: [STRANGER] }),
      voip.changeLimits({ remove: [LISTED] }),
      voip.changeLimits({ add: [STRANGER, ANOTHER] }),
    ]);
    expect(now().allowedDestinations).toEqual([STRANGER, ANOTHER]);
  });

  it('refuses what the settings could not be read with after a restart', async () => {
    const { voip, now, rows } = await start({ allowedDestinations: many(1_000), instanceCanChange: true });
    const error = await caught(() => voip.changeLimits({ add: ['*'] }));
    expect(error).toMatchObject({ status: 400 });
    expect(String(error.message)).toMatch(/^allowedDestinations: .*1000/);
    expect(now().allowedDestinations).toHaveLength(1_000);
    await voip.changeLimits({ remove: many(1), add: ['*'] });
    const again = await start(undefined, rows);
    await again.voip.restoreSettings();
    expect(again.now().allowedDestinations).toHaveLength(1_000);
  });
});

describe('the most calls at once that the key of the instance can set', () => {
  it('is what the global key says, or what there was when it gave the permission', async () => {
    const { voip, now } = await start({ maxConcurrentCalls: 2, instanceCanChange: true });
    expect(now().instanceMaxConcurrentCalls).toBe(2);
    await voip.changeLimits({ maxConcurrentCalls: 1 });
    await voip.changeLimits({ maxConcurrentCalls: 2 });
    const error = await caught(() => voip.changeLimits({ maxConcurrentCalls: 3 }));
    expect(error).toMatchObject({ status: 403 });
    expect(String(error.message)).toMatch(/^maxConcurrentCalls: .*2/);
    await voip.updateSettings({ limits: { instanceMaxConcurrentCalls: 3 } });
    expect(now().maxConcurrentCalls).toBe(2);
    await voip.changeLimits({ maxConcurrentCalls: 3 });
    expect(now().maxConcurrentCalls).toBe(3);
  });

  it('is what there is each time that it is allowed again, and not that of the time before', async () => {
    const { voip, now } = await start({ maxConcurrentCalls: 3, instanceCanChange: true });
    await voip.updateSettings({ limits: { maxConcurrentCalls: 1, instanceCanChange: false } });
    await voip.updateSettings({ limits: { instanceCanChange: true } });
    expect(now()).toMatchObject({ maxConcurrentCalls: 1, instanceMaxConcurrentCalls: 1 });
    expect(await caught(() => voip.changeLimits({ maxConcurrentCalls: 2 }))).toMatchObject({ status: 403 });
    // To say it once more while it is allowed changes nothing.
    await voip.updateSettings({ limits: { instanceMaxConcurrentCalls: 4 } });
    await voip.updateSettings({ limits: { instanceCanChange: true } });
    expect(now().instanceMaxConcurrentCalls).toBe(4);
  });

  it('goes down with the calls that the global key lowers, and not with the ones that the instance does', async () => {
    const { voip, now } = await start({ maxConcurrentCalls: 5, instanceCanChange: true });
    await voip.changeLimits({ maxConcurrentCalls: 1 });
    await voip.changeLimits({ add: [LISTED] });
    expect(now()).toMatchObject({ maxConcurrentCalls: 1, instanceMaxConcurrentCalls: 5 });
    await voip.updateSettings({ limits: { maxConcurrentCalls: 2 } });
    expect(await caught(() => voip.changeLimits({ maxConcurrentCalls: 3 }))).toMatchObject({ status: 403 });
    await voip.updateSettings({ limits: { maxConcurrentCalls: 4 } });
    expect(now()).toMatchObject({ maxConcurrentCalls: 4, instanceMaxConcurrentCalls: 2 });
    await voip.changeLimits({ add: ['*'] });
    expect(now().maxConcurrentCalls).toBe(4);
  });

  it('lowers what there is when the global key lowers it', async () => {
    const { voip, now } = await start({ maxConcurrentCalls: 5, instanceCanChange: true });
    await voip.updateSettings({ limits: { instanceMaxConcurrentCalls: 2 } });
    expect(now()).toMatchObject({ maxConcurrentCalls: 2, instanceMaxConcurrentCalls: 2 });
  });
});

describe('the settings in the database', () => {
  it('can be read by the version before, also with any number', async () => {
    const { voip, rows } = await start({ allowedDestinations: [LISTED], instanceCanChange: true });
    await voip.changeLimits({ add: ['*'], maxConcurrentCalls: 1 });
    const { limits, limitsPermission } = rows.get('instance-1');
    expect(limits.allowedDestinations).toEqual([LISTED, '*']);
    expect(Object.keys(limits).filter((name) => !KNOWN_BEFORE.includes(name))).toEqual([]);
    expect(limitsPermission).toEqual({ instanceCanChange: true, instanceMaxConcurrentCalls: 1 });
  });

  it('keep the permission after a restart, and have none in the rows of the version before', async () => {
    const { rows } = await start({ allowedDestinations: [LISTED], instanceCanChange: true });
    const again = await start(undefined, rows);
    await again.voip.changeLimits({ add: [STRANGER] });
    expect(again.now().allowedDestinations).toEqual([LISTED, STRANGER]);

    const { limitsPermission: _, ...before } = rows.get('instance-1');
    const old = await start(undefined, new Map([['instance-1', { ...before, limitsPermission: null }]]));
    expect(await caught(() => old.voip.changeLimits({ add: ['*'] }))).toMatchObject({ status: 403 });
    expect(old.now().allowedDestinations).toEqual([LISTED, STRANGER]);
  });
});

describe('the log of the limits', () => {
  it('says each change once it is saved, and no whole number', async () => {
    const { voip, said, settingsStore } = await start({ allowedDestinations: [LISTED], instanceCanChange: true });
    settingsStore.write.mockRejectedValueOnce(new Error('unavailable'));
    expect(await caught(() => voip.changeLimits({ add: [ANOTHER] }))).toMatchObject({ status: 400 });
    expect(said()).toBe('');

    await voip.changeLimits({ add: ['*', STRANGER] });
    await voip.changeLimits({ remove: [LISTED] });
    await voip.updateSettings({
      limits: { instanceCanChange: false, transferDestinations: [{ type: 'phone', number: ANOTHER }] },
    });
    expect(said()).toContain('allowedDestinations with *, …099');
    expect(said()).toContain('allowedDestinations without …001');
    expect(said()).toContain('instanceCanChange from true to false');
    expect(said()).toContain('transferDestinations');
    for (const number of [LISTED, STRANGER, ANOTHER]) expect(said()).not.toContain(number.slice(-5));
  });

  it('says nothing of what stays the same', async () => {
    const { voip, said } = await start({ allowedDestinations: [LISTED], instanceCanChange: true });
    await voip.changeLimits({ add: [LISTED] });
    await voip.updateSettings({ record: true });
    expect(said()).toBe('');
  });

  it.each([
    ['*', '*'],
    ['1*', '…*'],
    ['1555*', '1…*'],
    ['15550100099', '…099'],
    ['15550', '…0'],
    ['155501000999999', '…9999'],
  ])('hides %s as %s', (entry, hidden) => expect(hiddenEntry(entry)).toBe(hidden));
});
