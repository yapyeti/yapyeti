import { examples } from './description';
import { recordedAnswers } from './recorded-answers';

const { person, messageId, phone } = examples;
const account = '15550100000@s.whatsapp.net';
const done = { update: 'success' };
const created = recordedAnswers['POST /instance/create'] as { instance: Record<string, unknown> };
const webhookDone = { status: 'success' };
const qrCode = { pairingCode: 'ABCD1234', code: '2@aBcDeFgH…', base64: 'data:image/png;base64,iVBORw0KGgo…', count: 1 };

const callId = '00EE5A7B9C1D2F3A4B5C6D7E8F901234';
const at = '2026-01-15T10:00:00.000Z';
const call = {
  callId,
  direction: 'outgoing',
  peer: person,
  status: 'offering',
  createdAt: at,
  played: { clips: 0 },
  relay: { sentPackets: 0, sentBytes: 0, shedAll: 0 },
};
const ringing = { ...call, direction: 'incoming' };
const active = { ...call, status: 'active', activeAt: at };
const voice = {
  enabled: true,
  connected: true,
  settings: {
    autoAnswer: true,
    autoAnswerMode: 'list',
    autoAnswerNumberCount: 1,
    autoAnswerDelayMs: 15000,
    record: false,
    audio: false,
    bridge: false,
    connector: { source: 'none', sharePeer: false },
    limits: {
      allowedDestinations: ['1555*'],
      maxConcurrentCalls: 1,
      maxCallsPerDay: 50,
      maxAnswersPerDay: 50,
      maxAnswersPerCaller: 10,
      maxCallSeconds: 300,
      transferDestinations: [],
      maxTransfersPerDay: 20,
      maxTransfersPerCaller: 3,
      instanceCanChange: false,
      instanceMaxConcurrentCalls: 1,
    },
  },
  bridgeConfigured: false,
  callsLastDay: { placed: 0, answered: 0, transferred: 0 },
  calls: [] as unknown[],
};

/** Routes that the simulated WhatsApp of the tests cannot answer: written from what their code returns. */
const answersInCode: Record<string, unknown> = {
  // The simulated WhatsApp is linked at once, and never shows a code.
  'POST /instance/create': {
    ...created,
    instance: { ...created.instance, status: 'connecting' },
    qrcode: { ...qrCode, pairingCode: null },
  },
  'POST /message/sendPollVote/:instanceName': {
    status: 'SENT',
    voteMessageId: '3EB0A1B2C3D4E5F60718',
    poll: { id: messageId, remoteJid: person },
    options: ['Monday'],
    crypto: { creator: person, voter: account, keyRemoteJid: person },
  },
  'POST /message/sendEventResponse/:instanceName': {
    status: 'SENT',
    responseMessageId: '3EB0A1B2C3D4E5F60718',
    event: { id: messageId, remoteJid: person },
    response: 'going',
    crypto: { creator: person, responder: account, keyRemoteJid: person },
  },
  'POST /call/offer/:instanceName': { callId, jid: person, encType: 'msg', raw: '{"tag":"ack","attrs":{…}}' },
  'POST /voip/place/:instanceName': call,
  'POST /voip/accept/:instanceName': { ...ringing, status: 'connecting' },
  'POST /voip/reject/:instanceName': { ...ringing, status: 'rejected', endedAt: at, endReason: { by: 'local' } },
  'POST /voip/hangup/:instanceName': {
    ...active,
    status: 'ended',
    endedAt: '2026-01-15T10:00:42.000Z',
    endReason: { by: 'local' },
    stats: {
      codec: 'mlow',
      rtpReceived: 2100,
      audioFramesDecoded: 2100,
      audioFramesDelivered: 2100,
      audioFramesConcealed: 0,
      foreignFramesDecoded: 0,
      audioFramesWithoutDecoder: 0,
      srtpUnprotectFailed: 0,
      inboundDropped: 0,
      sinkDropped: 0,
      videoRtpReceived: 0,
      videoAccessUnitsCompleted: 0,
    },
  },
  'POST /voip/play/:instanceName': { ...active, played: { clips: 1 } },
  'POST /voip/transfer/:instanceName': {
    callId,
    transferId: 'api-1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed',
    status: 'accepted',
  },
  'POST /voip/status/:instanceName': voice,
  'POST /voip/settings/:instanceName': voice,
  'POST /voip/limits/:instanceName': {
    ...voice,
    settings: {
      ...voice.settings,
      limits: { ...voice.settings.limits, allowedDestinations: ['1555*', phone], instanceCanChange: true },
    },
  },
  'POST /voip/history/:instanceName': {
    calls: [
      {
        id: '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed',
        callId,
        direction: 'incoming',
        peer: person,
        peerNumber: person.split('@')[0],
        ownNumber: account.split('@')[0],
        status: 'ended',
        createdAt: '2026-01-15T09:59:50.000Z',
        activeAt: at,
        endedAt: '2026-01-15T10:00:42.000Z',
        durationMs: 42000,
        endReason: { by: 'peer', reason: 'terminate' },
        error: null,
        recording: { available: true, bytes: 1344000, durationMs: 42000 },
        transfer: null,
        transferOfId: null,
      },
    ],
    nextCursor: '1768471190000_1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed',
  },
  'POST /voip/recording/:instanceName': {
    callId,
    mimetype: 'audio/wav',
    fileName: `${callId}.wav`,
    durationMs: 42000,
    base64: 'UklGRiQAAABXQVZF…',
  },
  'GET /instance/connect/:instanceName': qrCode,
  'GET /instance/historyStatus/:instanceName': {
    history: {
      pending: 0,
      received: 120,
      saved: 118,
      discarded: 2,
      failed: 0,
      errors: 0,
      progress: 100,
      updatedAt: '2026-01-15T10:00:00.000Z',
    },
  },
  'POST /chat/archiveChat/:instanceName': { chatId: person, archived: true },
  'POST /chat/markChatUnread/:instanceName': { chatId: person, markedChatUnread: true },
  'POST /chat/fetchHistoryOnDemand/:instanceName': {
    chat: person,
    anchor: { id: messageId, timestamp: 1700000000 },
    count: 50,
    requestId: '3EB0A1B2C3D4E5F60718',
  },
  'POST /chat/getBase64FromMediaMessage/:instanceName': {
    mediaType: 'imageMessage',
    fileName: `${messageId}.jpeg`,
    caption: 'Our new shop',
    size: { fileLength: '20480', height: 720, width: 1280 },
    mimetype: 'image/jpeg',
    base64: '/9j/4AAQSkZJRg…',
    buffer: null,
  },
  'POST /chat/updateBlockStatus/:instanceName': { block: 'success' },
  'POST /chat/updateProfileName/:instanceName': done,
  'POST /chat/updateProfileStatus/:instanceName': done,
  'POST /chat/updateContact/:instanceName': { ...done, remoteJid: person, lid: null, fullName: 'Alex Example' },
  'POST /label/handleLabel/:instanceName': { numberJid: person, labelId: '1', add: true },
  'POST /proxy/set/:instanceName': {
    proxy: {
      instanceName: 'support',
      proxy: {
        enabled: true,
        host: 'proxy.example.com',
        port: '8080',
        protocol: 'http',
        username: 'user',
        password: 'pass',
      },
    },
  },
  'DELETE /openai/creds/:openaiCredsId/:instanceName': { openaiCreds: { id: examples.id } },
  'POST /webhook/evolution': webhookDone,
  'POST /webhook/evolution/secret/:instanceName': {
    webhookSecret: 'secret-of-the-instance',
    header: 'x-webhook-secret',
  },
  'DELETE /webhook/evolution/secret/:instanceName': { webhookSecret: null },
};

/** What each route gives back, by its name. */
export const answers: Record<string, unknown> = { ...recordedAnswers, ...answersInCode };
