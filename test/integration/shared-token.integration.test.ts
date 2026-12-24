import { EventEmitter2 } from 'eventemitter2';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { type Delivery, startDelivery } from '../support/delivery';

let app: Delivery;
beforeAll(async () => {
  app = await startDelivery();
}, 60_000);
afterAll(() => app?.stop());

it('instances that already share a token are loaded, and the log names them without the token', async () => {
  const { WAMonitoringService } = await import('@api/services/monitor.service');
  const clientName = 'shared-token';
  app.config.get<any>('DATABASE').CONNECTION.CLIENT_NAME = clientName;
  const tokens = { first: 'the-same-token', second: 'the-same-token', third: 'its-own-token', fourth: null as string };
  for (const [name, token] of Object.entries(tokens))
    await app.db.instance.create({ data: { name, token, clientName, integration: 'WHATSAPP-BAILEYS' } });
  await app.db.instance.create({ data: { name: 'fifth', token: null, clientName } });
  const setInstance = vi.fn();
  app.refs.channel = { init: () => ({ setInstance }) };

  const monitor: any = new WAMonitoringService(
    new EventEmitter2(),
    app.config,
    app.db,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  );
  const warn = vi.spyOn(monitor.logger, 'warn');
  await monitor.loadInstance();

  expect(Object.keys(monitor.waInstances).sort()).toEqual(['fifth', 'first', 'fourth', 'second', 'third']);
  const warnings = warn.mock.calls.flat().filter((text) => String(text).includes('same token'));
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toMatch(/"first", "second"|"second", "first"/);
  expect(warnings[0]).not.toMatch(/third|the-same-token/);
  expect(warnings[0]).toMatch(/deletes its data.*linked again/);
});
