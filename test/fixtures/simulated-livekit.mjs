import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';

/** With `--import`, the LiveKit bridge gets this instead of the two libraries of LiveKit. It writes which rooms end. */
registerHooks({
  resolve: (name, context, next) =>
    /^(@livekit\/rtc-node|livekit-server-sdk)$/.test(name)
      ? { url: import.meta.url, shortCircuit: true }
      : next(name, context),
});

export class Room extends EventEmitter {
  isConnected = true;
  remoteParticipants = new Map();
  localParticipant = { publishTrack: async () => undefined, publishData: async () => undefined };
  async connect() {}
  async disconnect() {}
}
export class RoomServiceClient {
  async deleteRoom(name) {
    console.log(`deleted ${name}`);
  }
}
export class AgentDispatchClient {
  async createDispatch() {}
}
export class AccessToken {
  addGrant() {}
  toJwt = async () => 'token';
}
export class AudioSource {
  async captureFrame() {}
  async close() {}
}
export class AudioFrame {}
export class AudioStream {}
export class TrackPublishOptions {}
export const LocalAudioTrack = { createAudioTrack: () => ({}) };
export const RoomEvent = {
  DataReceived: 'data',
  TrackSubscribed: 'track',
  LocalTrackSubscribed: 'local',
  ParticipantDisconnected: 'left',
  Disconnected: 'disconnected',
};
export const TrackKind = { KIND_AUDIO: 1 };
export const TrackSource = { SOURCE_MICROPHONE: 1 };
