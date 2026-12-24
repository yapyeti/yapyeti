import { afterEach, describe, expect, it, vi } from 'vitest';

import { EvolutionBotController } from '@api/integrations/chatbot/evolutionBot/controllers/evolutionBot.controller';
import { OpenaiService } from '@api/integrations/chatbot/openai/services/openai.service';
import { ConfigService } from '@config/env.config';

vi.mock('@api/server.module', () => ({}));

afterEach(() => vi.useRealTimers());

describe('bot message debounce', () => {
  it('keeps the messages of the same contact apart by instance', async () => {
    vi.useFakeTimers();
    const bot = { id: 'bot', debounceTime: 1 };
    const settings = { ignoreJids: [], splitMessages: false, timePerChar: 0 };
    const controller = new EvolutionBotController(
      {} as any,
      {
        evolutionBot: {
          findFirst: vi.fn(async () => bot),
          findMany: vi.fn(async ({ where }: any) => (where.triggerType.in ? [bot] : [])),
        },
        evolutionBotSetting: { findFirst: vi.fn(async () => settings) },
        integrationSession: { findFirst: vi.fn(async () => null) },
      } as any,
      { waInstances: { a: { name: 'a' }, b: { name: 'b' } } } as any,
    );
    controller.integrationEnabled = true;
    const processBot = vi.spyOn(controller as any, 'processBot').mockResolvedValue(undefined);

    for (const [name, text] of [
      ['a', 'for a'],
      ['b', 'for b'],
    ]) {
      await controller.emit({
        instance: { instanceName: name, instanceId: `id-${name}` },
        remoteJid: '00000000001@s.whatsapp.net',
        msg: { key: { fromMe: false }, message: { conversation: text } },
      } as any);
    }
    await vi.advanceTimersByTimeAsync(1100);

    const processed = processBot.mock.calls.map(([instance, , , , , content]: any[]) => [instance.name, content]);
    expect(processed).toEqual([
      ['a', 'for a'],
      ['b', 'for b'],
    ]);
  });
});

describe('OpenaiService.speechToText', () => {
  const build = () => {
    const findFirst = vi.fn(async () => null);
    const service = new OpenaiService({} as any, { openaiSetting: { findFirst } } as any, new ConfigService());
    return { service, findFirst };
  };

  it('looks up the settings of the instance, also when it gets the database row', async () => {
    const { service, findFirst } = build();
    await service.speechToText({}, { instanceId: 'id-a' });
    await service.speechToText({}, { id: 'id-b', name: 'b' });

    expect(findFirst.mock.calls).toEqual([[{ where: { instanceId: 'id-a' } }], [{ where: { instanceId: 'id-b' } }]]);
  });

  it('never looks up settings without an instance id', async () => {
    const { service, findFirst } = build();
    await expect(service.speechToText({}, {})).rejects.toThrow('needs an instance');
    expect(findFirst).not.toHaveBeenCalled();
  });
});
