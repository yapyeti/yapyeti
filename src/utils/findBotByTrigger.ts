// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { advancedOperatorsSearch } from './advancedOperatorsSearch';
import { testPattern } from './testPattern';

type Bot = { triggerValue?: string };

/**
 * The bot for a text: the one with the most concrete trigger, among the ones that can attend it. If a trigger matches but
 * none of its bots can, it is still the answer, so that the message is not for the fallback.
 */
export const findBotByTrigger = async (
  botRepository: any,
  content: string,
  instanceId: string,
  canAttend: (bot: any) => boolean = () => true,
) => {
  const find = (trigger: object): Promise<Bot[]> =>
    botRepository.findMany({ where: { enabled: true, ...trigger, instanceId } });
  const keyword = (triggerOperator: string, value: object = {}) =>
    find({ triggerType: 'keyword', triggerOperator, ...value });

  const steps: Array<() => Promise<Bot[]>> = [
    async () =>
      (await find({ triggerType: 'advanced' })).filter((bot) => advancedOperatorsSearch(content, bot.triggerValue)),
    () => keyword('equals', { triggerValue: content }),
    // Each expression takes time: the others are not tried when one is enough.
    async () => {
      const matching: Bot[] = [];
      for (const bot of await keyword('regex')) {
        if (!testPattern(bot.triggerValue, content, instanceId)) continue;
        matching.push(bot);
        if (canAttend(bot)) break;
      }
      return matching;
    },
    async () => (await keyword('startsWith')).filter((bot) => content.startsWith(bot.triggerValue)),
    async () => (await keyword('endsWith')).filter((bot) => content.endsWith(bot.triggerValue)),
    async () => (await keyword('contains')).filter((bot) => content.includes(bot.triggerValue)),
  ];
  // The one that takes everything is for what no other takes. Without a text (media-only messages) no other can.
  const takesEverything = () => find({ triggerType: { in: ['all', 'none'] } });

  let unable: Bot | null = null;
  for (const step of content?.trim() ? [...steps, takesEverything] : [takesEverything]) {
    const matching = await step();
    const able = matching.find(canAttend);
    if (able) return able as any;
    unable ??= matching[0] ?? null;
  }
  return unable as any;
};
