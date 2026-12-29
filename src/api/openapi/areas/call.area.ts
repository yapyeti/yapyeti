import {
  callLinkSchema,
  offerCallSchema,
  voipAcceptSchema,
  voipCallIdSchema,
  voipHistorySchema,
  voipLimitsChangeSchema,
  voipPlaceSchema,
  voipPlaySchema,
  voipRecordingSchema,
  voipSettingsSchema,
  voipStatusSchema,
  voipTransferSchema,
} from '@validate/validate.schema';

import { Area, examples, whatsappErrors } from '../description';

const callId = '00EE5A7B9C1D2F3A4B5C6D7E8F901234';
const view =
  'The call: its state, when it was answered (`activeAt`) and ended (`endedAt`), and whether there is a recording.';
const unknown = { 404: 'There is no call with that id.' };
const notRinging = { 404: 'There is no call ringing with that id.' };

export const callArea: Area = {
  name: 'Calls',
  description: 'Ring a contact or create a call link.',
  only: 'web',
  errors: whatsappErrors,
  routes: {
    'POST /call/offer/:instanceName': {
      summary: 'Ring a contact and hang up',
      details: 'Only makes the phone ring for `callDuration` seconds: no voice. To talk, use `POST /voip/place`.',
      schema: offerCallSchema,
      example: { number: examples.phone, isVideo: false, callDuration: 5 },
      status: 201,
      returns: 'The id of the call. `raw` is the answer of WhatsApp.',
    },
    'POST /call/createLink/:instanceName': {
      summary: 'Create a link for a voice call',
      schema: callLinkSchema,
      example: { startTime: 1900000000 },
      status: 201,
      returns: 'The link to share.',
    },
  },
};

export const voipArea: Area = {
  name: 'Voice calls',
  description:
    'Calls with real voice: place and answer them, play audio, record, or connect them to a voice agent. Only with `VOIP_ENABLED=true` on the server.',
  only: 'web',
  routes: {
    'POST /voip/place/:instanceName': {
      summary: 'Place a call',
      details:
        'The settings of the instance limit who can be called and how often. `audio`, in base64, is played when the person answers. Without `audio` or `bridge` they hear nothing until you call `POST /voip/play/{instanceName}`.',
      schema: voipPlaceSchema,
      example: { number: examples.phone, record: false, maxDurationSeconds: 120 },
      status: 201,
      returns: 'The call that started. Its `callId` names it in the other routes.',
      errors: {
        403: 'The number is not in `allowedDestinations`. Nobody is until you add them in `POST /voip/settings/{instanceName}` with the global key, or in `POST /voip/limits/{instanceName}`.',
        429: 'A call limit is full. The message starts with its name.',
        503: 'The voice connector did not answer. The call was not placed.',
      },
    },
    'POST /voip/accept/:instanceName': {
      summary: 'Answer a call that is ringing',
      schema: voipAcceptSchema,
      example: { callId, record: false },
      returns: view,
      errors: {
        ...notRinging,
        429: 'A call limit is full. The message starts with its name.',
        503: 'The voice connector did not answer. The call keeps ringing.',
      },
    },
    'POST /voip/reject/:instanceName': {
      summary: 'Reject a call that is ringing',
      schema: voipCallIdSchema,
      example: { callId },
      returns: view,
      errors: notRinging,
    },
    'POST /voip/hangup/:instanceName': {
      summary: 'Hang up',
      schema: voipCallIdSchema,
      example: { callId },
      returns: view,
      errors: { ...unknown, 400: 'The data is not valid, or the call is not in progress.' },
    },
    'POST /voip/play/:instanceName': {
      summary: 'Play audio in a call',
      details:
        '`audio` goes in base64, not as a URL. It replaces what was playing. Not available while a voice connector is on the call.',
      schema: voipPlaySchema,
      example: { callId, audio: 'UklGRiQAAABXQVZFZm10IBAAAAABAAEA' },
      returns: view,
      errors: {
        ...unknown,
        400: 'The data is not valid, nobody has answered the call, or a voice connector is on it.',
        409: 'The call is part of a transfer to another WhatsApp: two people are speaking on it, or are about to.',
      },
    },
    'POST /voip/transfer/:instanceName': {
      summary: 'Transfer a call to somebody else',
      details:
        'Nobody can take a transfer until you add them, with the global key: `{ "limits": { "transferDestinations": [{ "type": "phone", "number": "15550100001" }] } }`. Until they answer, the person goes on with whoever was speaking to them. Another WhatsApp is called from the instance; a phone is dialled by the voice connector of the call, if it can. Send `sessionId`, the id the connector knows the call by, if you do not have the `callId`.',
      schema: voipTransferSchema,
      example: { callId, target: { type: 'phone', number: examples.phone } },
      returns:
        'That the transfer is allowed and under way. How it goes is in `transfer` of `POST /voip/status/{instanceName}` and in the `CALL` event, as `voip.transfer`.',
      errors: {
        ...unknown,
        400: 'The data is not valid, nobody has answered the call, or it is a group call.',
        403: 'The number is not in `transferDestinations`, or it is already on the call.',
        409: 'The call is being transferred, or already was.',
        429: 'Two transfers were already asked for in this call, a limit of the day is full, or the server has no room for one more WhatsApp call. The message starts with its name.',
        503: 'There is no voice connector on the call to dial the phone.',
      },
    },
    'POST /voip/status/:instanceName': {
      summary: 'See the calls and the voice settings',
      details: 'With `callId`, only that call.',
      schema: voipStatusSchema,
      example: {},
      returns: 'The settings, the calls of the last day and the calls the server remembers; or the call you asked for.',
      errors: unknown,
    },
    'POST /voip/history/:instanceName': {
      summary: 'See the calls, also from before a restart',
      details:
        'The newest first, with the ones in progress. For the next page, send the `nextCursor` of this one as `cursor`, with the same filters. `since` and `until` look at when each call started or, if it was missed or taken elsewhere while the server was off, at when it stopped ringing: WhatsApp gives no other time, and `createdAt` and `endedAt` are the same. Not here: the calls of `POST /call/offer/{instanceName}` and of Wavoip.',
      schema: voipHistorySchema,
      example: { direction: 'incoming', since: '2026-01-01T00:00:00Z', limit: 20 },
      returns:
        'The calls, and `nextCursor`: `null` on the last page. `peer` is the other person as WhatsApp names them, and `peerNumber` their phone number if WhatsApp confirmed it. The ones in progress have no `endedAt`. `status` is `interrupted` if the call is not in progress and its end was never saved, because the server stopped at once. `transferOfId` is the `id` of the call that this one was placed to take. With `recording.available`, send the `id` to `POST /voip/recording/{instanceName}`.',
      errors: { 400: 'The data is not valid, or voice calls are off on this server.' },
    },
    'POST /voip/recording/:instanceName': {
      summary: 'Get the recording of a call',
      details:
        'Only after the call has ended. Send its `callId` or, better, its `id` in `POST /voip/history/{instanceName}`: whoever calls chooses the `callId` and can repeat it, and then it gives the last one.',
      schema: voipRecordingSchema,
      example: { callId },
      returns: 'The audio, as a WAV file in base64.',
      errors: { 400: 'The data is not valid, or the call has not ended.', 404: 'The call has no recording.' },
    },
    'POST /voip/settings/:instanceName': {
      summary: 'Change the voice settings',
      details:
        'Only changes the fields you send. `limits` can only be changed with the global key: `{ "limits": { "allowedDestinations": ["1555*"] } }` lets the instance call the numbers that begin with 1555. With `{ "limits": { "instanceCanChange": true } }`, the key of the instance can then change who can be called and how many calls there are at the same time, in `POST /voip/limits/{instanceName}`. Recording keeps the voices of people: check that you may do it.',
      schema: voipSettingsSchema,
      example: { autoAnswer: true, autoAnswerMode: 'list', autoAnswerNumbers: [examples.phone], record: false },
      returns: 'The settings as they are now, and the calls. The audio and the token are never shown.',
      errors: { 401: 'The key is missing or wrong, or `limits` was sent with the key of an instance.' },
    },
    'POST /voip/limits/:instanceName': {
      summary: 'Change who can be called, with the key of the instance',
      details:
        'Only if the global key allowed it, with `limits.instanceCanChange` in `POST /voip/settings/{instanceName}`. `add` and `remove` change `allowedDestinations` one by one, and leave the rest of the list as it is. **`{ "add": ["*"] }` lets the instance call anyone**, and `{ "remove": ["*"] }` goes back to the list, which is kept meanwhile. `maxConcurrentCalls` cannot go over `instanceMaxConcurrentCalls`. The change counts from the next call.',
      schema: voipLimitsChangeSchema,
      example: { add: [examples.phone] },
      returns: 'The settings as they are now, and the calls.',
      errors: {
        400: 'The data is not valid, the list has no room for more, or voice calls are off on this server.',
        403: 'The global key has not allowed it, or `maxConcurrentCalls` goes over what it allows. The message starts with the name of the limit.',
      },
    },
  },
};
