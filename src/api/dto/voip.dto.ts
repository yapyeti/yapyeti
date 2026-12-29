export class VoipPlaceDto {
  number: string;
  /** Base64 clip played into the call once it is active. */
  audio?: string;
  /** Record the peer and any bridge reply to WAV. Default false. */
  record?: boolean;
  maxDurationSeconds?: number;
  /** Stream the call through the voice connector. */
  bridge?: boolean;
}

export class VoipAcceptDto {
  callId: string;
  audio?: string;
  record?: boolean;
  maxDurationSeconds?: number;
  bridge?: boolean;
}

export class VoipCallIdDto {
  callId: string;
}

export class VoipPlayDto {
  callId: string;
  audio: string;
}

export class VoipTransferDto {
  callId?: string;
  /** The id the voice connector knows the call by, in place of `callId`. */
  sessionId?: string;
  target: { type: 'whatsapp' | 'phone'; number: string };
}

export class VoipStatusDto {
  callId?: string;
}

export class VoipRecordingDto {
  callId?: string;
  /** The id of the call in the history, in place of `callId`. */
  id?: string;
}

export class VoipHistoryDto {
  direction?: 'incoming' | 'outgoing';
  since?: string;
  until?: string;
  limit?: number;
  /** The `nextCursor` of the page before. */
  cursor?: string;
}

export class VoipSettingsDto {
  autoAnswer?: boolean;
  autoAnswerMode?: 'list' | 'all';
  autoAnswerNumbers?: string[];
  autoAnswerDelayMs?: number;
  record?: boolean;
  /** Base64 clip for calls answered automatically; an empty string clears it. */
  audio?: string;
  /** Hand calls answered automatically to the voice connector. */
  bridge?: boolean;
  /** The voice connector of this instance. The token is never returned. */
  connector?: { url?: string; token?: string; sharePeer?: boolean };
  /** Only with the global API key. */
  limits?: {
    allowedDestinations?: string[];
    maxConcurrentCalls?: number;
    maxCallsPerDay?: number;
    maxAnswersPerDay?: number;
    maxAnswersPerCaller?: number;
    maxCallSeconds?: number;
    transferDestinations?: { type: 'whatsapp' | 'phone'; number: string }[];
    maxTransfersPerDay?: number;
    maxTransfersPerCaller?: number;
    instanceCanChange?: boolean;
    instanceMaxConcurrentCalls?: number;
  };
}

export class VoipLimitsDto {
  add?: string[];
  remove?: string[];
  maxConcurrentCalls?: number;
}
