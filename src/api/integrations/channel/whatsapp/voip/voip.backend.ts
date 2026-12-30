import { Readable } from 'stream';

import { VoipBackend, VoipCallManager } from './voip.types';

const CALLS_NOT_INSTALLED =
  'calls need the packages baileys-voip and node-datachannel, which this installation does not have: ' +
  'add docker-compose.calls.yaml, as "Calls" in docs/docker.md says';

/**
 * Loads baileys-voip (whatsapp-rust's calling stack in WebAssembly, plus node-datachannel for the
 * media relay). Imported on demand so an instance without VoIP never loads the engine.
 */
export async function loadVoipBackend(engine = () => import('baileys-voip')): Promise<VoipBackend> {
  // The published image goes without them, and whoever wants calls adds them on their own machine.
  const voip = await engine().catch((error) => {
    if (error?.code !== 'MODULE_NOT_FOUND' && error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    throw new Error(CALLS_NOT_INSTALLED);
  });
  return {
    createCallManager: (sock, onRelaySendStats) =>
      voip.createCallManager(sock as Parameters<typeof voip.createCallManager>[0], {
        dialRelay: voip.createNodeDatachannelDialer({ onSendStats: onRelaySendStats }),
      }) as unknown as VoipCallManager,
    createAudioPlayer: () => voip.createAudioPlayer(),
    createPcmResource: (pcm: Readable) => voip.createAudioResource(pcm, { inputType: voip.StreamType.Raw }),
  };
}
