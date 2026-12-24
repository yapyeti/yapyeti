import axios from 'axios';
import express, { Router } from 'express';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

import Telemetry from '@api/guards/telemetry.guard';
import { ConfigService, configService, type Telemetry as TelemetryConfig } from '@config/env.config';
import { sendTelemetry } from '@utils/sendTelemetry';

const URL = 'https://stats.example.test/usage';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const use = (config: TelemetryConfig) => {
  const get = configService.get.bind(configService);
  vi.spyOn(configService, 'get').mockImplementation(((key: any) => (key === 'TELEMETRY' ? config : get(key))) as any);
  return vi.spyOn(axios, 'post').mockResolvedValue({});
};

describe('usage data', () => {
  it.each([
    [undefined, false],
    ['', false],
    ['false', false],
    ['true', true],
  ])('with TELEMETRY_ENABLED=%j is enabled: %j', (value, enabled) => {
    vi.stubEnv('TELEMETRY_ENABLED', value);
    expect(new ConfigService().get<TelemetryConfig>('TELEMETRY').ENABLED).toBe(enabled);
  });

  it('is not sent anywhere unless it is enabled and has a destination', async () => {
    for (const config of [{ ENABLED: true }, { ENABLED: true, URL: '' }, { ENABLED: false, URL }]) {
      const post = use(config);
      await sendTelemetry('/message/sendText');
      expect(post).not.toHaveBeenCalled();
      vi.restoreAllMocks();
    }
  });

  it('carries the pattern of the route, without the name of the instance', async () => {
    const post = use({ ENABLED: true, URL });
    const message = Router().post('/sendText/:instanceName', (_req, res) => void res.json({}));
    const app = express()
      .use(new Telemetry().collectTelemetry)
      .use('/message', message);
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });

    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      await fetch(`${base}/message/sendText/customer-name`, { method: 'POST' });
      await fetch(`${base}/unknown/customer-name`);
      await vi.waitFor(() => expect(post).toHaveBeenCalled());
    } finally {
      server.close();
    }

    expect(post.mock.calls.map(([url, data]: any) => [url, data.route])).toEqual([
      [URL, '/message/sendText/:instanceName'],
    ]);
    expect(JSON.stringify(post.mock.calls)).not.toContain('customer-name');
  });
});
