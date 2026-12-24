import { Readable } from 'stream';

import { VoipBackend, VoipCallManager } from './voip.types';

/**
 * Loads baileys-voip (whatsapp-rust's calling stack in WebAssembly, plus node-datachannel for the
 * media relay). Imported on demand so an instance without VoIP never loads the engine.
 */
export async function loadVoipBackend(): Promise<VoipBackend> {
  const voip = await import('baileys-voip');
  return {
    createCallManager: (sock, onRelaySendStats) =>
      voip.createCallManager(sock as Parameters<typeof voip.createCallManager>[0], {
        dialRelay: voip.createNodeDatachannelDialer({ onSendStats: onRelaySendStats }),
      }) as unknown as VoipCallManager,
    createAudioPlayer: () => voip.createAudioPlayer(),
    createPcmResource: (pcm: Readable) => voip.createAudioResource(pcm, { inputType: voip.StreamType.Raw }),
  };
}
