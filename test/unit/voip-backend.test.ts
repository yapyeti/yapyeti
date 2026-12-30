import { describe, expect, it } from 'vitest';

import { loadVoipBackend } from '@api/integrations/channel/whatsapp/voip/voip.backend';

const failing = (code: string) => () => Promise.reject(Object.assign(new Error('it did not load'), { code }));

describe('the call engine that cannot be imported', () => {
  // The published image goes without baileys-voip: whoever turns calls on has to learn what to add.
  it.each(['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'])(
    'with %s, says which packages are missing and how to add them',
    async (code) => {
      await expect(loadVoipBackend(failing(code))).rejects.toThrow(
        /baileys-voip and node-datachannel.*docker-compose\.calls\.yaml.*docs\/docker\.md/,
      );
    },
  );

  it('keeps any other failure as it is', async () => {
    await expect(loadVoipBackend(failing('ERR_DLOPEN_FAILED'))).rejects.toThrow('it did not load');
  });
});
