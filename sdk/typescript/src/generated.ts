// Written by `npm run sdk:generate` from the description of the API, src/api/openapi. Do not edit it.
import type { RequestOptions, Route } from './request.js';

export type ServerMetricsAnswer = string;

export type ServerInfoAnswer = unknown;

export type ServerVerifyKeyAnswer = unknown;

export interface InstancesCreateData {
  instanceName: string;
  /** In the official API, the access token of Meta, which is required and opens every instance that has it. In the others, the key that you want for the instance: without it, one is made. */
  token?: string;
  /** In WhatsApp Web, the phone of the account, to also get a pairing code. In the official API, the id that Meta gives to the number, not the phone. */
  number?: string;
  /** Id of the business account. Only for the official API of WhatsApp. */
  businessId?: string;
  /** Start connecting and give back the QR code. */
  qrcode?: boolean;
  /** Hang up on whoever calls. */
  rejectCall?: boolean;
  /** Message for whoever was hung up on. */
  msgCall?: string;
  /** Ignore what happens in groups. */
  groupsIgnore?: boolean;
  /** Show the account as online all the time. */
  alwaysOnline?: boolean;
  readMessages?: boolean;
  /** Also receive the statuses of the contacts. */
  readStatus?: boolean;
  /** Ask WhatsApp for the whole history when linking the account. */
  syncFullHistory?: boolean;
  /** Token of Wavoip, to call through its service. */
  wavoipToken?: string;
  proxyHost?: string;
  proxyPort?: string;
  proxyProtocol?: string;
  proxyUsername?: string;
  proxyPassword?: string;
  /** With the token and the URL, connects it to Chatwoot. */
  chatwootAccountId?: string;
  chatwootToken?: string;
  chatwootUrl?: string;
  /** Required with Chatwoot. */
  chatwootSignMsg?: boolean;
  /** Required with Chatwoot. */
  chatwootReopenConversation?: boolean;
  /** Required with Chatwoot. */
  chatwootConversationPending?: boolean;
  chatwootImportContacts?: boolean;
  chatwootNameInbox?: string;
  chatwootMergeBrazilContacts?: boolean;
  chatwootImportMessages?: boolean;
  chatwootDaysLimitImportMessages?: number;
  /** How it connects to WhatsApp. */
  integration?: 'WHATSAPP-BUSINESS' | 'WHATSAPP-BAILEYS' | 'EVOLUTION' | 'EVOHUB';
  /** Send it to turn it on, unless it has `enabled: false`. Without `events`, all of them. The fields are the ones of `POST /webhook/set/{instanceName}`. */
  webhook?: {
    enabled?: boolean;
    url?: string;
    /** Headers that go with every event. */
    headers?: Record<string, unknown>;
    /** Send each event to its own path after the URL. */
    byEvents?: boolean;
    /** Put the files inside the event. In instances of kind `EVOLUTION`, only the ones you send, when the server has no S3. */
    base64?: boolean;
    /** Which events to send. */
    events?: Array<
      | 'APPLICATION_STARTUP'
      | 'QRCODE_UPDATED'
      | 'MESSAGES_SET'
      | 'MESSAGES_UPSERT'
      | 'MESSAGES_EDITED'
      | 'MESSAGES_UPDATE'
      | 'MESSAGES_DELETE'
      | 'SEND_MESSAGE'
      | 'SEND_MESSAGE_UPDATE'
      | 'CONTACTS_SET'
      | 'CONTACTS_UPSERT'
      | 'CONTACTS_UPDATE'
      | 'PRESENCE_UPDATE'
      | 'CHATS_SET'
      | 'CHATS_UPSERT'
      | 'CHATS_UPDATE'
      | 'CHATS_DELETE'
      | 'GROUPS_UPSERT'
      | 'GROUPS_UPDATE'
      | 'GROUP_PARTICIPANTS_UPDATE'
      | 'GROUP_JOIN_REQUEST'
      | 'ACCOUNT_LIMITS_UPDATE'
      | 'CONNECTION_UPDATE'
      | 'LABELS_EDIT'
      | 'LABELS_ASSOCIATION'
      | 'CALL'
      | 'TYPEBOT_START'
      | 'TYPEBOT_CHANGE_STATUS'
      | 'MESSAGING_HISTORY_SET'
      | 'REMOVE_INSTANCE'
      | 'LOGOUT_INSTANCE'
      | 'INSTANCE_CREATE'
      | 'INSTANCE_DELETE'
      | 'STATUS_INSTANCE'
      | 'GROUP_UPDATE'
    >;
  };
  /** Send it to turn it on, unless it has `enabled: false`. */
  websocket?: {
    enabled?: boolean;
    /** Which events to send. */
    events?: Array<
      | 'APPLICATION_STARTUP'
      | 'QRCODE_UPDATED'
      | 'MESSAGES_SET'
      | 'MESSAGES_UPSERT'
      | 'MESSAGES_EDITED'
      | 'MESSAGES_UPDATE'
      | 'MESSAGES_DELETE'
      | 'SEND_MESSAGE'
      | 'SEND_MESSAGE_UPDATE'
      | 'CONTACTS_SET'
      | 'CONTACTS_UPSERT'
      | 'CONTACTS_UPDATE'
      | 'PRESENCE_UPDATE'
      | 'CHATS_SET'
      | 'CHATS_UPSERT'
      | 'CHATS_UPDATE'
      | 'CHATS_DELETE'
      | 'GROUPS_UPSERT'
      | 'GROUPS_UPDATE'
      | 'GROUP_PARTICIPANTS_UPDATE'
      | 'GROUP_JOIN_REQUEST'
      | 'ACCOUNT_LIMITS_UPDATE'
      | 'CONNECTION_UPDATE'
      | 'LABELS_EDIT'
      | 'LABELS_ASSOCIATION'
      | 'CALL'
      | 'TYPEBOT_START'
      | 'TYPEBOT_CHANGE_STATUS'
      | 'MESSAGING_HISTORY_SET'
      | 'REMOVE_INSTANCE'
      | 'LOGOUT_INSTANCE'
      | 'INSTANCE_CREATE'
      | 'INSTANCE_DELETE'
      | 'STATUS_INSTANCE'
      | 'GROUP_UPDATE'
    >;
  };
  /** Send it to turn it on, unless it has `enabled: false`. */
  rabbitmq?: {
    enabled?: boolean;
    /** Which events to send. */
    events?: Array<
      | 'APPLICATION_STARTUP'
      | 'QRCODE_UPDATED'
      | 'MESSAGES_SET'
      | 'MESSAGES_UPSERT'
      | 'MESSAGES_EDITED'
      | 'MESSAGES_UPDATE'
      | 'MESSAGES_DELETE'
      | 'SEND_MESSAGE'
      | 'SEND_MESSAGE_UPDATE'
      | 'CONTACTS_SET'
      | 'CONTACTS_UPSERT'
      | 'CONTACTS_UPDATE'
      | 'PRESENCE_UPDATE'
      | 'CHATS_SET'
      | 'CHATS_UPSERT'
      | 'CHATS_UPDATE'
      | 'CHATS_DELETE'
      | 'GROUPS_UPSERT'
      | 'GROUPS_UPDATE'
      | 'GROUP_PARTICIPANTS_UPDATE'
      | 'GROUP_JOIN_REQUEST'
      | 'ACCOUNT_LIMITS_UPDATE'
      | 'CONNECTION_UPDATE'
      | 'LABELS_EDIT'
      | 'LABELS_ASSOCIATION'
      | 'CALL'
      | 'TYPEBOT_START'
      | 'TYPEBOT_CHANGE_STATUS'
      | 'MESSAGING_HISTORY_SET'
      | 'REMOVE_INSTANCE'
      | 'LOGOUT_INSTANCE'
      | 'INSTANCE_CREATE'
      | 'INSTANCE_DELETE'
      | 'STATUS_INSTANCE'
      | 'GROUP_UPDATE'
    >;
  };
  /** Send it to turn it on, unless it has `enabled: false`. */
  nats?: {
    enabled?: boolean;
    /** Which events to send. */
    events?: Array<
      | 'APPLICATION_STARTUP'
      | 'QRCODE_UPDATED'
      | 'MESSAGES_SET'
      | 'MESSAGES_UPSERT'
      | 'MESSAGES_EDITED'
      | 'MESSAGES_UPDATE'
      | 'MESSAGES_DELETE'
      | 'SEND_MESSAGE'
      | 'SEND_MESSAGE_UPDATE'
      | 'CONTACTS_SET'
      | 'CONTACTS_UPSERT'
      | 'CONTACTS_UPDATE'
      | 'PRESENCE_UPDATE'
      | 'CHATS_SET'
      | 'CHATS_UPSERT'
      | 'CHATS_UPDATE'
      | 'CHATS_DELETE'
      | 'GROUPS_UPSERT'
      | 'GROUPS_UPDATE'
      | 'GROUP_PARTICIPANTS_UPDATE'
      | 'GROUP_JOIN_REQUEST'
      | 'ACCOUNT_LIMITS_UPDATE'
      | 'CONNECTION_UPDATE'
      | 'LABELS_EDIT'
      | 'LABELS_ASSOCIATION'
      | 'CALL'
      | 'TYPEBOT_START'
      | 'TYPEBOT_CHANGE_STATUS'
      | 'MESSAGING_HISTORY_SET'
      | 'REMOVE_INSTANCE'
      | 'LOGOUT_INSTANCE'
      | 'INSTANCE_CREATE'
      | 'INSTANCE_DELETE'
      | 'STATUS_INSTANCE'
      | 'GROUP_UPDATE'
    >;
  };
  /** Send it to turn it on, unless it has `enabled: false`. */
  sqs?: {
    enabled?: boolean;
    /** Which events to send. */
    events?: Array<
      | 'APPLICATION_STARTUP'
      | 'QRCODE_UPDATED'
      | 'MESSAGES_SET'
      | 'MESSAGES_UPSERT'
      | 'MESSAGES_EDITED'
      | 'MESSAGES_UPDATE'
      | 'MESSAGES_DELETE'
      | 'SEND_MESSAGE'
      | 'SEND_MESSAGE_UPDATE'
      | 'CONTACTS_SET'
      | 'CONTACTS_UPSERT'
      | 'CONTACTS_UPDATE'
      | 'PRESENCE_UPDATE'
      | 'CHATS_SET'
      | 'CHATS_UPSERT'
      | 'CHATS_UPDATE'
      | 'CHATS_DELETE'
      | 'GROUPS_UPSERT'
      | 'GROUPS_UPDATE'
      | 'GROUP_PARTICIPANTS_UPDATE'
      | 'GROUP_JOIN_REQUEST'
      | 'ACCOUNT_LIMITS_UPDATE'
      | 'CONNECTION_UPDATE'
      | 'LABELS_EDIT'
      | 'LABELS_ASSOCIATION'
      | 'CALL'
      | 'TYPEBOT_START'
      | 'TYPEBOT_CHANGE_STATUS'
      | 'MESSAGING_HISTORY_SET'
      | 'REMOVE_INSTANCE'
      | 'LOGOUT_INSTANCE'
      | 'INSTANCE_CREATE'
      | 'INSTANCE_DELETE'
      | 'STATUS_INSTANCE'
      | 'GROUP_UPDATE'
    >;
  };
  /** Send it to turn it on, unless it has `enabled: false`. */
  kafka?: {
    enabled?: boolean;
    /** Which events to send. */
    events?: Array<
      | 'APPLICATION_STARTUP'
      | 'QRCODE_UPDATED'
      | 'MESSAGES_SET'
      | 'MESSAGES_UPSERT'
      | 'MESSAGES_EDITED'
      | 'MESSAGES_UPDATE'
      | 'MESSAGES_DELETE'
      | 'SEND_MESSAGE'
      | 'SEND_MESSAGE_UPDATE'
      | 'CONTACTS_SET'
      | 'CONTACTS_UPSERT'
      | 'CONTACTS_UPDATE'
      | 'PRESENCE_UPDATE'
      | 'CHATS_SET'
      | 'CHATS_UPSERT'
      | 'CHATS_UPDATE'
      | 'CHATS_DELETE'
      | 'GROUPS_UPSERT'
      | 'GROUPS_UPDATE'
      | 'GROUP_PARTICIPANTS_UPDATE'
      | 'GROUP_JOIN_REQUEST'
      | 'ACCOUNT_LIMITS_UPDATE'
      | 'CONNECTION_UPDATE'
      | 'LABELS_EDIT'
      | 'LABELS_ASSOCIATION'
      | 'CALL'
      | 'TYPEBOT_START'
      | 'TYPEBOT_CHANGE_STATUS'
      | 'MESSAGING_HISTORY_SET'
      | 'REMOVE_INSTANCE'
      | 'LOGOUT_INSTANCE'
      | 'INSTANCE_CREATE'
      | 'INSTANCE_DELETE'
      | 'STATUS_INSTANCE'
      | 'GROUP_UPDATE'
    >;
  };
  chatwootAutoCreate?: boolean;
  chatwootOrganization?: string;
  chatwootLogo?: string;
}

export interface InstancesCreateAnswer {
  instance?: {
    instanceName?: string | null;
    instanceId?: string | null;
    integration?: string | null;
    webhookWaBusiness?: unknown;
    accessTokenWaBusiness?: string | null;
    status?: string | null;
    [field: string]: unknown;
  } | null;
  hash?: string | null;
  webhook?: {
    [field: string]: unknown;
  } | null;
  websocket?: {
    [field: string]: unknown;
  } | null;
  rabbitmq?: {
    [field: string]: unknown;
  } | null;
  nats?: {
    [field: string]: unknown;
  } | null;
  sqs?: {
    [field: string]: unknown;
  } | null;
  settings?: {
    rejectCall?: boolean | null;
    msgCall?: string | null;
    groupsIgnore?: boolean | null;
    alwaysOnline?: boolean | null;
    readMessages?: boolean | null;
    readStatus?: boolean | null;
    syncFullHistory?: boolean | null;
    wavoipToken?: string | null;
    [field: string]: unknown;
  } | null;
  qrcode?: {
    pairingCode?: unknown;
    code?: string | null;
    base64?: string | null;
    count?: number | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export type InstancesRestartAnswer = unknown;

export interface InstancesConnectData {
  /** Phone number of the account, to get a pairing code besides the QR code. */
  number?: string;
}

export interface InstancesConnectAnswer {
  pairingCode?: string | null;
  code?: string | null;
  base64?: string | null;
  count?: number | null;
  [field: string]: unknown;
}

export interface InstancesHistoryStatusAnswer {
  history?: {
    pending?: number | null;
    received?: number | null;
    saved?: number | null;
    discarded?: number | null;
    failed?: number | null;
    errors?: number | null;
    progress?: number | null;
    updatedAt?: string | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface InstancesConnectionStateAnswer {
  instance?: {
    instanceName?: string | null;
    state?: string | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface InstancesFetchInstancesData {
  instanceName?: string;
  instanceId?: string;
  /** Only with the global key. */
  number?: string;
}

export type InstancesFetchInstancesAnswer = Array<{
  sendLimits?: {
    perDay?: number | null;
    typingMs?: number | null;
    perMinute?: number | null;
    unknownPerDay?: number | null;
    [field: string]: unknown;
  } | null;
  sendWindow?: unknown;
  sendRevision?: number | null;
  sendStop?: unknown;
  id?: string | null;
  name?: string | null;
  connectionStatus?: string | null;
  ownerJid?: string | null;
  profileName?: string | null;
  profilePicUrl?: unknown;
  integration?: string | null;
  number?: unknown;
  businessId?: unknown;
  token?: string | null;
  clientName?: string | null;
  disconnectionReasonCode?: unknown;
  disconnectionObject?: unknown;
  disconnectionAt?: unknown;
  createdAt?: string | null;
  updatedAt?: string | null;
  Chatwoot?: unknown;
  Proxy?: unknown;
  Rabbitmq?: unknown;
  Nats?: unknown;
  Sqs?: unknown;
  Websocket?: unknown;
  Setting?: {
    id?: string | null;
    rejectCall?: boolean | null;
    msgCall?: string | null;
    groupsIgnore?: boolean | null;
    alwaysOnline?: boolean | null;
    readMessages?: boolean | null;
    readStatus?: boolean | null;
    syncFullHistory?: boolean | null;
    wavoipToken?: string | null;
    createdAt?: string | null;
    updatedAt?: string | null;
    instanceId?: string | null;
    [field: string]: unknown;
  } | null;
  _count?: {
    Message?: number | null;
    Contact?: number | null;
    Chat?: number | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}>;

export interface InstancesSetPresenceData {
  presence: 'unavailable' | 'available';
}

export interface InstancesSetPresenceAnswer {
  presence?: string | null;
  [field: string]: unknown;
}

export interface InstancesLogoutAnswer {
  status?: string | null;
  error?: boolean | null;
  response?: {
    message?: string | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface InstancesDeleteAnswer {
  status?: string | null;
  error?: boolean | null;
  response?: {
    message?: string | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface MessagesSendTemplateData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number: string;
  name: string;
  language: string;
  components?: unknown[];
  /** URL that gets the changes of state of this message. */
  webhookUrl?: string;
}

export type MessagesSendTemplateAnswer = unknown;

export interface MessagesSendTextData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number: string;
  text: string;
  /** Show a preview of the first link of the text. */
  linkPreview?: boolean;
  /** Enter a value in milliseconds */
  delay?: number;
  /** Message to reply to. Give its `key`, or the whole message if this server does not store messages. */
  quoted?: {
    key?: {
      id: string;
      /** Address of the chat. */
      remoteJid?: string;
      /** Whether the account of the instance sent it. */
      fromMe?: boolean;
    };
    message?: Record<string, unknown>;
  };
  /** Mention everyone in the group. */
  mentionsEveryOne?: boolean;
  /** Phone numbers to mention. */
  mentioned?: string[];
}

export interface MessagesSendTextAnswer {
  key?: {
    remoteJid?: string | null;
    fromMe?: boolean | null;
    id?: string | null;
    [field: string]: unknown;
  } | null;
  pushName?: string | null;
  message?: {
    conversation?: string | null;
    [field: string]: unknown;
  } | null;
  messageType?: string | null;
  messageTimestamp?: number | null;
  source?: string | null;
  instanceId?: string | null;
  status?: string | null;
  contextInfo?: {
    mentionedJid?: unknown[] | null;
    groupMentions?: unknown[] | null;
    ephemeralSettingTimestamp?: {
      low?: number | null;
      high?: number | null;
      unsigned?: boolean | null;
      [field: string]: unknown;
    } | null;
    disappearingMode?: {
      initiator?: number | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface MessagesSendMediaData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number: string;
  mediatype: 'image' | 'document' | 'video' | 'audio';
  /** Type of the file, for example `application/pdf`. Only used when the name has no extension that says it. */
  mimetype?: string;
  media?: string;
  /** Name of the file, with its extension, which decides its type. Without it, a document takes the name of the uploaded file or the last part of the URL. */
  fileName?: string;
  caption?: string;
  gifPlayback?: boolean | 'true' | 'false';
  gifAttribution?: 0 | 1 | 2 | '0' | '1' | '2';
  /** Enter a value in milliseconds */
  delay?: number;
  /** Message to reply to. Give its `key`, or the whole message if this server does not store messages. */
  quoted?: {
    key?: {
      id: string;
      /** Address of the chat. */
      remoteJid?: string;
      /** Whether the account of the instance sent it. */
      fromMe?: boolean;
    };
    message?: Record<string, unknown>;
  };
  /** Mention everyone in the group. */
  mentionsEveryOne?: boolean;
  /** Phone numbers to mention. */
  mentioned?: string[];
}

export interface MessagesSendMediaAnswer {
  key?: {
    remoteJid?: string | null;
    fromMe?: boolean | null;
    id?: string | null;
    [field: string]: unknown;
  } | null;
  pushName?: string | null;
  message?: {
    imageMessage?: {
      interactiveAnnotations?: unknown[] | null;
      scanLengths?: unknown[] | null;
      annotations?: unknown[] | null;
      url?: string | null;
      mimetype?: string | null;
      caption?: string | null;
      fileLength?: {
        low?: number | null;
        high?: number | null;
        unsigned?: boolean | null;
        [field: string]: unknown;
      } | null;
      height?: number | null;
      width?: number | null;
      directPath?: string | null;
      mediaKeyTimestamp?: {
        low?: number | null;
        high?: number | null;
        unsigned?: boolean | null;
        [field: string]: unknown;
      } | null;
      contextInfo?: {
        mentionedJid?: unknown[] | null;
        groupMentions?: unknown[] | null;
        ephemeralSettingTimestamp?: {
          low?: number | null;
          high?: number | null;
          unsigned?: boolean | null;
          [field: string]: unknown;
        } | null;
        disappearingMode?: {
          initiator?: number | null;
          [field: string]: unknown;
        } | null;
        [field: string]: unknown;
      } | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  messageType?: string | null;
  messageTimestamp?: number | null;
  source?: string | null;
  instanceId?: string | null;
  status?: string | null;
  contextInfo?: {
    mentionedJid?: unknown[] | null;
    groupMentions?: unknown[] | null;
    ephemeralSettingTimestamp?: {
      low?: number | null;
      high?: number | null;
      unsigned?: boolean | null;
      [field: string]: unknown;
    } | null;
    disappearingMode?: {
      initiator?: number | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface MessagesSendAlbumData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number: string;
  /** "medias" must have between 2 and 30 photos or videos */
  medias: Array<{
    mediatype: 'image' | 'video';
    media: string;
    caption?: string;
    /** Type of the file, for example `application/pdf`. */
    mimetype?: string;
  }>;
}

export interface MessagesSendAlbumAnswer {
  album?: {
    remoteJid?: string | null;
    fromMe?: boolean | null;
    id?: string | null;
    [field: string]: unknown;
  } | null;
  messages?: Array<{
    key?: {
      remoteJid?: string | null;
      fromMe?: boolean | null;
      id?: string | null;
      server_id?: string | null;
      [field: string]: unknown;
    } | null;
    pushName?: string | null;
    message?: {
      imageMessage?: {
        interactiveAnnotations?: unknown[] | null;
        scanLengths?: unknown[] | null;
        annotations?: unknown[] | null;
        url?: string | null;
        mimetype?: string | null;
        fileLength?: {
          low?: number | null;
          high?: number | null;
          unsigned?: boolean | null;
          [field: string]: unknown;
        } | null;
        height?: number | null;
        width?: number | null;
        directPath?: string | null;
        mediaKeyTimestamp?: {
          low?: number | null;
          high?: number | null;
          unsigned?: boolean | null;
          [field: string]: unknown;
        } | null;
        [field: string]: unknown;
      } | null;
      [field: string]: unknown;
    } | null;
    messageType?: string | null;
    messageTimestamp?: number | null;
    source?: string | null;
    instanceId?: string | null;
    status?: string | null;
    contextInfo?: {
      messageAssociation?: {
        associationType?: number | null;
        parentMessageKey?: {
          remoteJid?: string | null;
          fromMe?: boolean | null;
          id?: string | null;
          server_id?: string | null;
          [field: string]: unknown;
        } | null;
        [field: string]: unknown;
      } | null;
      [field: string]: unknown;
    } | null;
    confirmed?: boolean | null;
    [field: string]: unknown;
  }> | null;
  [field: string]: unknown;
}

export interface MessagesPinMessageData {
  key: {
    id: string;
    /** "key.remoteJid" must be the jid of a chat or group */
    remoteJid: string;
    /** Whether the account of the instance sent it. */
    fromMe: boolean;
    /** In a group, address of who wrote the message. */
    participant?: string;
  };
  action: 'pin' | 'unpin';
  duration?: '24h' | '7d' | '30d';
}

export interface MessagesPinMessageAnswer {
  key?: {
    remoteJid?: string | null;
    fromMe?: boolean | null;
    id?: string | null;
    [field: string]: unknown;
  } | null;
  action?: string | null;
  duration?: string | null;
  confirmed?: boolean | null;
  [field: string]: unknown;
}

export interface MessagesSendPtvData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number: string;
  video?: string;
  /** Enter a value in milliseconds */
  delay?: number;
  /** Message to reply to. Give its `key`, or the whole message if this server does not store messages. */
  quoted?: {
    key?: {
      id: string;
      /** Address of the chat. */
      remoteJid?: string;
      /** Whether the account of the instance sent it. */
      fromMe?: boolean;
    };
    message?: Record<string, unknown>;
  };
  /** Mention everyone in the group. */
  mentionsEveryOne?: boolean;
  /** Phone numbers to mention. */
  mentioned?: string[];
}

export type MessagesSendPtvAnswer = unknown;

export interface MessagesSendWhatsAppAudioData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number: string;
  audio?: string;
  /** Enter a value in milliseconds */
  delay?: number;
  /** Message to reply to. Give its `key`, or the whole message if this server does not store messages. */
  quoted?: {
    key?: {
      id: string;
      /** Address of the chat. */
      remoteJid?: string;
      /** Whether the account of the instance sent it. */
      fromMe?: boolean;
    };
    message?: Record<string, unknown>;
  };
  /** Mention everyone in the group. */
  mentionsEveryOne?: boolean;
  /** Phone numbers to mention. */
  mentioned?: string[];
}

export type MessagesSendWhatsAppAudioAnswer = unknown;

export interface MessagesSendStatusData {
  type: 'text' | 'image' | 'audio' | 'video';
  content: string;
  caption?: string;
  backgroundColor?: string;
  font?: number;
  /** People who can see it, by their full address or their phone number. */
  statusJidList?: string[];
  /** The contacts stored on this server that have a name can see it. */
  allContacts?: boolean;
}

export interface MessagesSendStatusAnswer {
  key?: {
    remoteJid?: string | null;
    fromMe?: boolean | null;
    id?: string | null;
    [field: string]: unknown;
  } | null;
  pushName?: string | null;
  message?: {
    conversation?: string | null;
    [field: string]: unknown;
  } | null;
  messageType?: string | null;
  messageTimestamp?: number | null;
  source?: string | null;
  instanceId?: string | null;
  status?: string | null;
  contextInfo?: {
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface MessagesSendStickerData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number: string;
  sticker?: string;
  /** Enter a value in milliseconds */
  delay?: number;
  /** Message to reply to. Give its `key`, or the whole message if this server does not store messages. */
  quoted?: {
    key?: {
      id: string;
      /** Address of the chat. */
      remoteJid?: string;
      /** Whether the account of the instance sent it. */
      fromMe?: boolean;
    };
    message?: Record<string, unknown>;
  };
  /** Mention everyone in the group. */
  mentionsEveryOne?: boolean;
  /** Phone numbers to mention. */
  mentioned?: string[];
  /** Send the file as it is, already a sticker. Not with a URL. */
  notConvertSticker?: boolean;
}

export interface MessagesSendStickerAnswer {
  key?: {
    remoteJid?: string | null;
    fromMe?: boolean | null;
    id?: string | null;
    [field: string]: unknown;
  } | null;
  pushName?: string | null;
  message?: {
    stickerMessage?: {
      url?: string | null;
      mimetype?: string | null;
      directPath?: string | null;
      fileLength?: {
        low?: number | null;
        high?: number | null;
        unsigned?: boolean | null;
        [field: string]: unknown;
      } | null;
      mediaKeyTimestamp?: {
        low?: number | null;
        high?: number | null;
        unsigned?: boolean | null;
        [field: string]: unknown;
      } | null;
      isAnimated?: boolean | null;
      contextInfo?: {
        mentionedJid?: unknown[] | null;
        groupMentions?: unknown[] | null;
        statusAttributions?: unknown[] | null;
        experienceIds?: unknown[] | null;
        sourceExperienceIds?: unknown[] | null;
        ephemeralSettingTimestamp?: {
          low?: number | null;
          high?: number | null;
          unsigned?: boolean | null;
          [field: string]: unknown;
        } | null;
        disappearingMode?: {
          initiator?: number | null;
          [field: string]: unknown;
        } | null;
        [field: string]: unknown;
      } | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  messageType?: string | null;
  messageTimestamp?: number | null;
  source?: string | null;
  instanceId?: string | null;
  status?: string | null;
  contextInfo?: {
    mentionedJid?: unknown[] | null;
    groupMentions?: unknown[] | null;
    statusAttributions?: unknown[] | null;
    experienceIds?: unknown[] | null;
    sourceExperienceIds?: unknown[] | null;
    ephemeralSettingTimestamp?: {
      low?: number | null;
      high?: number | null;
      unsigned?: boolean | null;
      [field: string]: unknown;
    } | null;
    disappearingMode?: {
      initiator?: number | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface MessagesSendLocationData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number: string;
  latitude: number;
  longitude: number;
  name: string;
  address: string;
  /** Enter a value in milliseconds */
  delay?: number;
  /** Message to reply to. Give its `key`, or the whole message if this server does not store messages. */
  quoted?: {
    key?: {
      id: string;
      /** Address of the chat. */
      remoteJid?: string;
      /** Whether the account of the instance sent it. */
      fromMe?: boolean;
    };
    message?: Record<string, unknown>;
  };
  /** Mention everyone in the group. */
  mentionsEveryOne?: boolean;
  /** Phone numbers to mention. */
  mentioned?: string[];
}

export interface MessagesSendLocationAnswer {
  key?: {
    remoteJid?: string | null;
    fromMe?: boolean | null;
    id?: string | null;
    [field: string]: unknown;
  } | null;
  pushName?: string | null;
  message?: {
    locationMessage?: {
      degreesLatitude?: number | null;
      degreesLongitude?: number | null;
      name?: string | null;
      address?: string | null;
      contextInfo?: {
        mentionedJid?: unknown[] | null;
        groupMentions?: unknown[] | null;
        ephemeralSettingTimestamp?: {
          low?: number | null;
          high?: number | null;
          unsigned?: boolean | null;
          [field: string]: unknown;
        } | null;
        disappearingMode?: {
          initiator?: number | null;
          [field: string]: unknown;
        } | null;
        [field: string]: unknown;
      } | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  messageType?: string | null;
  messageTimestamp?: number | null;
  source?: string | null;
  instanceId?: string | null;
  status?: string | null;
  contextInfo?: {
    mentionedJid?: unknown[] | null;
    groupMentions?: unknown[] | null;
    ephemeralSettingTimestamp?: {
      low?: number | null;
      high?: number | null;
      unsigned?: boolean | null;
      [field: string]: unknown;
    } | null;
    disappearingMode?: {
      initiator?: number | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface MessagesSendContactData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number: string;
  contact: Array<{
    fullName: string;
    /** "wuid" must be a numeric string */
    wuid?: string;
    phoneNumber: string;
    organization?: string;
    email?: string;
    url?: string;
  }>;
}

export interface MessagesSendContactAnswer {
  key?: {
    remoteJid?: string | null;
    fromMe?: boolean | null;
    id?: string | null;
    [field: string]: unknown;
  } | null;
  pushName?: string | null;
  message?: {
    contactMessage?: {
      displayName?: string | null;
      vcard?: string | null;
      contextInfo?: {
        mentionedJid?: unknown[] | null;
        groupMentions?: unknown[] | null;
        ephemeralSettingTimestamp?: {
          low?: number | null;
          high?: number | null;
          unsigned?: boolean | null;
          [field: string]: unknown;
        } | null;
        disappearingMode?: {
          initiator?: number | null;
          [field: string]: unknown;
        } | null;
        [field: string]: unknown;
      } | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  messageType?: string | null;
  messageTimestamp?: number | null;
  source?: string | null;
  instanceId?: string | null;
  status?: string | null;
  contextInfo?: {
    mentionedJid?: unknown[] | null;
    groupMentions?: unknown[] | null;
    ephemeralSettingTimestamp?: {
      low?: number | null;
      high?: number | null;
      unsigned?: boolean | null;
      [field: string]: unknown;
    } | null;
    disappearingMode?: {
      initiator?: number | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface MessagesSendReactionData {
  key: {
    id: string;
    /** Address of the chat. */
    remoteJid: string;
    /** Whether the account of the instance sent it. */
    fromMe: boolean;
  };
  reaction: string;
}

export interface MessagesSendReactionAnswer {
  key?: {
    remoteJid?: string | null;
    fromMe?: boolean | null;
    id?: string | null;
    [field: string]: unknown;
  } | null;
  pushName?: string | null;
  message?: {
    reactionMessage?: {
      text?: string | null;
      key?: {
        id?: string | null;
        remoteJid?: string | null;
        fromMe?: boolean | null;
        [field: string]: unknown;
      } | null;
      senderTimestampMs?: number | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  messageType?: string | null;
  messageTimestamp?: number | null;
  source?: string | null;
  instanceId?: string | null;
  status?: string | null;
  contextInfo?: unknown;
  [field: string]: unknown;
}

export interface MessagesSendPollVoteData {
  key: {
    id: string;
    /** Address of the chat. */
    remoteJid: string;
    /** Whether the account of the instance sent it. */
    fromMe?: boolean;
  };
  options: string[];
  /** Which address of the account answers: its number (`pn`), its private id (`lid`), or the right one for the chat (`auto`). */
  jidMode?: 'auto' | 'lid' | 'pn';
}

export interface MessagesSendPollVoteAnswer {
  status?: string | null;
  voteMessageId?: string | null;
  poll?: {
    id?: string | null;
    remoteJid?: string | null;
    [field: string]: unknown;
  } | null;
  options?: string[] | null;
  crypto?: {
    creator?: string | null;
    voter?: string | null;
    keyRemoteJid?: string | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface MessagesSendEventResponseData {
  key: {
    id: string;
    /** Address of the chat. */
    remoteJid: string;
    /** Whether the account of the instance sent it. */
    fromMe?: boolean;
  };
  response: 'going' | 'maybe' | 'not_going';
  /** How many more people come along. */
  extraGuestCount?: number;
  /** Which address of the account answers: its number (`pn`), its private id (`lid`), or the right one for the chat (`auto`). */
  jidMode?: 'auto' | 'lid' | 'pn';
}

export interface MessagesSendEventResponseAnswer {
  status?: string | null;
  responseMessageId?: string | null;
  event?: {
    id?: string | null;
    remoteJid?: string | null;
    [field: string]: unknown;
  } | null;
  response?: string | null;
  crypto?: {
    creator?: string | null;
    responder?: string | null;
    keyRemoteJid?: string | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface MessagesSendPollData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number: string;
  name: string;
  /** How many options each person can choose. `0` is any number. */
  selectableCount: number;
  values: string[];
  /** Enter a value in milliseconds */
  delay?: number;
  /** Message to reply to. Give its `key`, or the whole message if this server does not store messages. */
  quoted?: {
    key?: {
      id: string;
      /** Address of the chat. */
      remoteJid?: string;
      /** Whether the account of the instance sent it. */
      fromMe?: boolean;
    };
    message?: Record<string, unknown>;
  };
  /** Mention everyone in the group. */
  mentionsEveryOne?: boolean;
  /** Phone numbers to mention. */
  mentioned?: string[];
}

export interface MessagesSendPollAnswer {
  key?: {
    remoteJid?: string | null;
    fromMe?: boolean | null;
    id?: string | null;
    [field: string]: unknown;
  } | null;
  pushName?: string | null;
  message?: {
    pollCreationMessageV3?: {
      name?: string | null;
      selectableOptionsCount?: number | null;
      options?: Array<{
        optionName?: string | null;
        [field: string]: unknown;
      }> | null;
      contextInfo?: {
        mentionedJid?: unknown[] | null;
        groupMentions?: unknown[] | null;
        ephemeralSettingTimestamp?: {
          low?: number | null;
          high?: number | null;
          unsigned?: boolean | null;
          [field: string]: unknown;
        } | null;
        disappearingMode?: {
          initiator?: number | null;
          [field: string]: unknown;
        } | null;
        [field: string]: unknown;
      } | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  messageType?: string | null;
  messageTimestamp?: number | null;
  source?: string | null;
  instanceId?: string | null;
  status?: string | null;
  contextInfo?: {
    mentionedJid?: unknown[] | null;
    groupMentions?: unknown[] | null;
    ephemeralSettingTimestamp?: {
      low?: number | null;
      high?: number | null;
      unsigned?: boolean | null;
      [field: string]: unknown;
    } | null;
    disappearingMode?: {
      initiator?: number | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface MessagesSendProductData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number: string;
  productId: string;
  /** "businessOwnerJid" must look like "<phone>@s.whatsapp.net" */
  businessOwnerJid: string;
  productImage: string;
  retailerId?: string;
  title?: string;
  description?: string;
  /** Three-letter code, for example `EUR`. */
  currencyCode?: string;
  /** Price multiplied by 1000: `12500` is 12.50. */
  priceAmount1000?: number;
  url?: string;
  productImageCount?: number;
  caption?: string;
  /** Enter a value in milliseconds */
  delay?: number;
  /** Message to reply to. Give its `key`, or the whole message if this server does not store messages. */
  quoted?: {
    key?: {
      id: string;
      /** Address of the chat. */
      remoteJid?: string;
      /** Whether the account of the instance sent it. */
      fromMe?: boolean;
    };
    message?: Record<string, unknown>;
  };
  /** Mention everyone in the group. */
  mentionsEveryOne?: boolean;
  /** Phone numbers to mention. */
  mentioned?: string[];
}

export type MessagesSendProductAnswer = unknown;

export interface MessagesSendListData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number: string;
  title: string;
  description?: string;
  footerText: string;
  buttonText: string;
  sections: Array<{
    title: string;
    rows: Array<{
      title: string;
      description?: string;
      rowId: string;
    }>;
  }>;
  /** Enter a value in milliseconds */
  delay?: number;
  /** Message to reply to. Give its `key`, or the whole message if this server does not store messages. */
  quoted?: {
    key?: {
      id: string;
      /** Address of the chat. */
      remoteJid?: string;
      /** Whether the account of the instance sent it. */
      fromMe?: boolean;
    };
    message?: Record<string, unknown>;
  };
  /** Mention everyone in the group. */
  mentionsEveryOne?: boolean;
  /** Phone numbers to mention. */
  mentioned?: string[];
}

export interface MessagesSendListAnswer {
  key?: {
    id?: string | null;
    remoteJid?: string | null;
    participant?: string | null;
    fromMe?: boolean | null;
    [field: string]: unknown;
  } | null;
  pushName?: string | null;
  message?: {
    listMessage?: {
      title?: string | null;
      description?: string | null;
      buttonText?: string | null;
      footerText?: string | null;
      listType?: number | null;
      sections?: Array<{
        title?: string | null;
        rows?: Array<{
          title?: string | null;
          description?: string | null;
          rowId?: string | null;
          [field: string]: unknown;
        }> | null;
        [field: string]: unknown;
      }> | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  messageType?: string | null;
  messageTimestamp?: number | null;
  source?: string | null;
  instanceId?: string | null;
  status?: string | null;
  contextInfo?: unknown;
  [field: string]: unknown;
}

export interface MessagesSendButtonsData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number: string;
  thumbnailUrl?: string;
  title?: string;
  description?: string;
  footer?: string;
  buttons: Array<{
    id?: string;
    url?: string;
    phoneNumber?: string;
    type: 'reply' | 'copy' | 'url' | 'call' | 'pix';
    displayText?: string;
    currency?: string;
    name?: string;
    keyType?: 'phone' | 'email' | 'cpf' | 'cnpj' | 'random';
    key?: string;
    copyCode?: string;
  }>;
  /** Enter a value in milliseconds */
  delay?: number;
  /** Message to reply to. Give its `key`, or the whole message if this server does not store messages. */
  quoted?: {
    key?: {
      id: string;
      /** Address of the chat. */
      remoteJid?: string;
      /** Whether the account of the instance sent it. */
      fromMe?: boolean;
    };
    message?: Record<string, unknown>;
  };
  /** Mention everyone in the group. */
  mentionsEveryOne?: boolean;
  /** Phone numbers to mention. */
  mentioned?: string[];
}

export interface MessagesSendButtonsAnswer {
  key?: {
    id?: string | null;
    remoteJid?: string | null;
    participant?: string | null;
    fromMe?: boolean | null;
    [field: string]: unknown;
  } | null;
  pushName?: string | null;
  message?: {
    interactiveMessage?: {
      body?: {
        text?: string | null;
        [field: string]: unknown;
      } | null;
      footer?: {
        text?: string | null;
        [field: string]: unknown;
      } | null;
      nativeFlowMessage?: {
        buttons?: Array<{
          name?: string | null;
          buttonParamsJson?: string | null;
          [field: string]: unknown;
        }> | null;
        messageParamsJson?: string | null;
        [field: string]: unknown;
      } | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  messageType?: string | null;
  messageTimestamp?: number | null;
  source?: string | null;
  instanceId?: string | null;
  status?: string | null;
  contextInfo?: unknown;
  [field: string]: unknown;
}

export interface MessagesSendCarouselData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number: string;
  body: string;
  cards: Array<{
    title?: string;
    body: string;
    footer?: string;
    imageUrl?: string;
    buttons: Array<{
      id?: string;
      url?: string;
      phoneNumber?: string;
      type: 'reply' | 'copy' | 'url' | 'call' | 'pix';
      displayText?: string;
      copyCode?: string;
    }>;
  }>;
  /** Enter a value in milliseconds */
  delay?: number;
  /** Message to reply to. Give its `key`, or the whole message if this server does not store messages. */
  quoted?: {
    key?: {
      id: string;
      /** Address of the chat. */
      remoteJid?: string;
      /** Whether the account of the instance sent it. */
      fromMe?: boolean;
    };
    message?: Record<string, unknown>;
  };
  /** Mention everyone in the group. */
  mentionsEveryOne?: boolean;
  /** Phone numbers to mention. */
  mentioned?: string[];
}

export interface MessagesSendCarouselAnswer {
  key?: {
    id?: string | null;
    remoteJid?: string | null;
    participant?: string | null;
    fromMe?: boolean | null;
    [field: string]: unknown;
  } | null;
  pushName?: string | null;
  message?: {
    interactiveMessage?: {
      body?: {
        text?: string | null;
        [field: string]: unknown;
      } | null;
      carouselMessage?: {
        cards?: Array<{
          header?: {
            hasMediaAttachment?: boolean | null;
            imageMessage?: {
              interactiveAnnotations?: unknown[] | null;
              scanLengths?: unknown[] | null;
              annotations?: unknown[] | null;
              url?: string | null;
              mimetype?: string | null;
              fileLength?: {
                low?: number | null;
                high?: number | null;
                unsigned?: boolean | null;
                [field: string]: unknown;
              } | null;
              height?: number | null;
              width?: number | null;
              directPath?: string | null;
              mediaKeyTimestamp?: {
                low?: number | null;
                high?: number | null;
                unsigned?: boolean | null;
                [field: string]: unknown;
              } | null;
              fileName?: string | null;
              [field: string]: unknown;
            } | null;
            [field: string]: unknown;
          } | null;
          body?: {
            text?: string | null;
            [field: string]: unknown;
          } | null;
          nativeFlowMessage?: {
            buttons?: Array<{
              name?: string | null;
              buttonParamsJson?: string | null;
              [field: string]: unknown;
            }> | null;
            [field: string]: unknown;
          } | null;
          [field: string]: unknown;
        }> | null;
        messageVersion?: number | null;
        [field: string]: unknown;
      } | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  messageType?: string | null;
  messageTimestamp?: number | null;
  source?: string | null;
  instanceId?: string | null;
  status?: string | null;
  contextInfo?: unknown;
  [field: string]: unknown;
}

export interface CallsOfferData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number: string;
  isVideo?: boolean;
  /** How long it rings, in seconds. */
  callDuration: number;
}

export interface CallsOfferAnswer {
  callId?: string | null;
  jid?: string | null;
  encType?: string | null;
  raw?: string | null;
  [field: string]: unknown;
}

export interface CallsCreateLinkData {
  /** "startTime" must be a unix time in seconds */
  startTime?: number;
}

export interface CallsCreateLinkAnswer {
  token?: string | null;
  url?: string | null;
  [field: string]: unknown;
}

export interface CallsPlaceData {
  /** number must be a phone number or a jid */
  number: string;
  /** audio must be a base64 clip (or a data: URI), not a URL or a path */
  audio?: string;
  /** Record the call. */
  record?: boolean;
  /** Hang up after this long. It cannot go over `VOIP_MAX_CALL_SECONDS` of the server, 300 if nobody changed it. */
  maxDurationSeconds?: number;
  /** Hand the call to the voice connector. */
  bridge?: boolean;
}

export interface CallsPlaceAnswer {
  callId?: string | null;
  direction?: string | null;
  peer?: string | null;
  status?: string | null;
  createdAt?: string | null;
  played?: {
    clips?: number | null;
    [field: string]: unknown;
  } | null;
  relay?: {
    sentPackets?: number | null;
    sentBytes?: number | null;
    shedAll?: number | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface CallsAcceptData {
  /** callId must be the id of a call (letters, digits, "-" and "_") */
  callId: string;
  /** audio must be a base64 clip (or a data: URI), not a URL or a path */
  audio?: string;
  /** Record the call. */
  record?: boolean;
  /** Hang up after this long. It cannot go over `VOIP_MAX_CALL_SECONDS` of the server, 300 if nobody changed it. */
  maxDurationSeconds?: number;
  /** Hand the call to the voice connector. */
  bridge?: boolean;
}

export interface CallsAcceptAnswer {
  callId?: string | null;
  direction?: string | null;
  peer?: string | null;
  status?: string | null;
  createdAt?: string | null;
  played?: {
    clips?: number | null;
    [field: string]: unknown;
  } | null;
  relay?: {
    sentPackets?: number | null;
    sentBytes?: number | null;
    shedAll?: number | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface CallsRejectData {
  /** callId must be the id of a call (letters, digits, "-" and "_") */
  callId: string;
}

export interface CallsRejectAnswer {
  callId?: string | null;
  direction?: string | null;
  peer?: string | null;
  status?: string | null;
  createdAt?: string | null;
  played?: {
    clips?: number | null;
    [field: string]: unknown;
  } | null;
  relay?: {
    sentPackets?: number | null;
    sentBytes?: number | null;
    shedAll?: number | null;
    [field: string]: unknown;
  } | null;
  endedAt?: string | null;
  endReason?: {
    by?: string | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface CallsHangupData {
  /** callId must be the id of a call (letters, digits, "-" and "_") */
  callId: string;
}

export interface CallsHangupAnswer {
  callId?: string | null;
  direction?: string | null;
  peer?: string | null;
  status?: string | null;
  createdAt?: string | null;
  played?: {
    clips?: number | null;
    [field: string]: unknown;
  } | null;
  relay?: {
    sentPackets?: number | null;
    sentBytes?: number | null;
    shedAll?: number | null;
    [field: string]: unknown;
  } | null;
  activeAt?: string | null;
  endedAt?: string | null;
  endReason?: {
    by?: string | null;
    [field: string]: unknown;
  } | null;
  stats?: {
    codec?: string | null;
    rtpReceived?: number | null;
    audioFramesDecoded?: number | null;
    audioFramesDelivered?: number | null;
    audioFramesConcealed?: number | null;
    foreignFramesDecoded?: number | null;
    audioFramesWithoutDecoder?: number | null;
    srtpUnprotectFailed?: number | null;
    inboundDropped?: number | null;
    sinkDropped?: number | null;
    videoRtpReceived?: number | null;
    videoAccessUnitsCompleted?: number | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface CallsPlayData {
  /** callId must be the id of a call (letters, digits, "-" and "_") */
  callId: string;
  /** audio must be a base64 clip (or a data: URI), not a URL or a path */
  audio: string;
}

export interface CallsPlayAnswer {
  callId?: string | null;
  direction?: string | null;
  peer?: string | null;
  status?: string | null;
  createdAt?: string | null;
  played?: {
    clips?: number | null;
    [field: string]: unknown;
  } | null;
  relay?: {
    sentPackets?: number | null;
    sentBytes?: number | null;
    shedAll?: number | null;
    [field: string]: unknown;
  } | null;
  activeAt?: string | null;
  [field: string]: unknown;
}

export interface CallsTransferData {
  /** callId must be the id of a call (letters, digits, "-" and "_") */
  callId?: string;
  /** sessionId must be the id that the voice connector was given */
  sessionId?: string;
  /** Who takes the call: `whatsapp`, called from the instance, or `phone`, dialled by the voice connector. */
  target: {
    type: 'whatsapp' | 'phone';
    /** number must be a full number with its country code, digits only (15550100000) */
    number: string;
  };
}

export interface CallsTransferAnswer {
  callId?: string | null;
  transferId?: string | null;
  status?: string | null;
  [field: string]: unknown;
}

export interface CallsStatusData {
  /** callId must be the id of a call (letters, digits, "-" and "_") */
  callId?: string;
}

export interface CallsStatusAnswer {
  enabled?: boolean | null;
  connected?: boolean | null;
  settings?: {
    autoAnswer?: boolean | null;
    autoAnswerMode?: string | null;
    autoAnswerNumberCount?: number | null;
    autoAnswerDelayMs?: number | null;
    record?: boolean | null;
    audio?: boolean | null;
    bridge?: boolean | null;
    connector?: {
      source?: string | null;
      sharePeer?: boolean | null;
      [field: string]: unknown;
    } | null;
    limits?: {
      allowedDestinations?: string[] | null;
      maxConcurrentCalls?: number | null;
      maxCallsPerDay?: number | null;
      maxAnswersPerDay?: number | null;
      maxAnswersPerCaller?: number | null;
      maxCallSeconds?: number | null;
      transferDestinations?: unknown[] | null;
      maxTransfersPerDay?: number | null;
      maxTransfersPerCaller?: number | null;
      instanceCanChange?: boolean | null;
      instanceMaxConcurrentCalls?: number | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  bridgeConfigured?: boolean | null;
  callsLastDay?: {
    placed?: number | null;
    answered?: number | null;
    transferred?: number | null;
    [field: string]: unknown;
  } | null;
  calls?: unknown[] | null;
  [field: string]: unknown;
}

export interface CallsHistoryData {
  direction?: 'incoming' | 'outgoing';
  /** since must be a date like 2026-01-15T10:00:00Z */
  since?: string;
  /** until must be a date like 2026-01-15T10:00:00Z */
  until?: string;
  limit?: number;
  /** cursor must be the nextCursor of the page before */
  cursor?: string;
}

export interface CallsHistoryAnswer {
  calls?: Array<{
    id?: string | null;
    callId?: string | null;
    direction?: string | null;
    peer?: string | null;
    peerNumber?: string | null;
    ownNumber?: string | null;
    status?: string | null;
    createdAt?: string | null;
    activeAt?: string | null;
    endedAt?: string | null;
    durationMs?: number | null;
    endReason?: {
      by?: string | null;
      reason?: string | null;
      [field: string]: unknown;
    } | null;
    error?: unknown;
    recording?: {
      available?: boolean | null;
      bytes?: number | null;
      durationMs?: number | null;
      [field: string]: unknown;
    } | null;
    transfer?: unknown;
    transferOfId?: unknown;
    [field: string]: unknown;
  }> | null;
  nextCursor?: string | null;
  [field: string]: unknown;
}

export interface CallsRecordingData {
  /** callId must be the id of a call (letters, digits, "-" and "_") */
  callId?: string;
  /** id must be the id of a call of the history */
  id?: string;
}

export interface CallsRecordingAnswer {
  callId?: string | null;
  mimetype?: string | null;
  fileName?: string | null;
  durationMs?: number | null;
  base64?: string | null;
  [field: string]: unknown;
}

export interface CallsSettingsData {
  /** Answer calls without anyone doing it. */
  autoAnswer?: boolean;
  /** `list`: only the numbers of `autoAnswerNumbers`. `all`: anyone. */
  autoAnswerMode?: 'list' | 'all';
  autoAnswerNumbers?: string[];
  /** How long it rings before it is answered. */
  autoAnswerDelayMs?: number;
  /** Record the call. */
  record?: boolean;
  /** audio must be a base64 clip, or "" to clear it */
  audio?: string;
  /** Hand the call to the voice connector. */
  bridge?: boolean;
  connector?: {
    /** connector.url must be a ws:// or wss:// URL, or "" to use the connector of the server */
    url?: string;
    /** connector.token must be printable text without spaces, or "" to clear it */
    token?: string;
    /** Tell the connector the number and name of the other person. */
    sharePeer?: boolean;
  };
  limits?: {
    /** Who can be called: full numbers, beginnings such as `1555*`, or `*` for anyone. Empty is nobody. */
    allowedDestinations?: string[];
    /** Calls at the same time. */
    maxConcurrentCalls?: number;
    /** Calls placed in 24 hours. */
    maxCallsPerDay?: number;
    /** Calls answered in 24 hours. */
    maxAnswersPerDay?: number;
    /** Calls answered to the same person in 24 hours. */
    maxAnswersPerCaller?: number;
    /** Longest call, in seconds. It cannot go over `VOIP_MAX_CALL_SECONDS` of the server, 300 if nobody changed it. */
    maxCallSeconds?: number;
    /** Who a call can be transferred to: `type` (`whatsapp` or `phone`) and full `number`. Empty is nobody. */
    transferDestinations?: Array<{
      type: 'whatsapp' | 'phone';
      /** number must be a full number with its country code, digits only (15550100000) */
      number: string;
    }>;
    /** Transfers in 24 hours. They count neither as placed nor as answered. */
    maxTransfersPerDay?: number;
    /** Transfers of calls with the same person in 24 hours. */
    maxTransfersPerCaller?: number;
    /** Whether the key of the instance can change `allowedDestinations` and `maxConcurrentCalls`. Only the global key can say so. */
    instanceCanChange?: boolean;
    /** The most that the key of the instance can set `maxConcurrentCalls` to. If it is not sent when the instance is allowed, it is what there is then. With the global key, to lower it also lowers `maxConcurrentCalls`, and a `maxConcurrentCalls` below it becomes the most. */
    instanceMaxConcurrentCalls?: number;
  };
}

export interface CallsSettingsAnswer {
  enabled?: boolean | null;
  connected?: boolean | null;
  settings?: {
    autoAnswer?: boolean | null;
    autoAnswerMode?: string | null;
    autoAnswerNumberCount?: number | null;
    autoAnswerDelayMs?: number | null;
    record?: boolean | null;
    audio?: boolean | null;
    bridge?: boolean | null;
    connector?: {
      source?: string | null;
      sharePeer?: boolean | null;
      [field: string]: unknown;
    } | null;
    limits?: {
      allowedDestinations?: string[] | null;
      maxConcurrentCalls?: number | null;
      maxCallsPerDay?: number | null;
      maxAnswersPerDay?: number | null;
      maxAnswersPerCaller?: number | null;
      maxCallSeconds?: number | null;
      transferDestinations?: unknown[] | null;
      maxTransfersPerDay?: number | null;
      maxTransfersPerCaller?: number | null;
      instanceCanChange?: boolean | null;
      instanceMaxConcurrentCalls?: number | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  bridgeConfigured?: boolean | null;
  callsLastDay?: {
    placed?: number | null;
    answered?: number | null;
    transferred?: number | null;
    [field: string]: unknown;
  } | null;
  calls?: unknown[] | null;
  [field: string]: unknown;
}

export interface CallsLimitsData {
  add?: string[];
  remove?: string[];
  /** Calls at the same time. */
  maxConcurrentCalls?: number;
}

export interface CallsLimitsAnswer {
  enabled?: boolean | null;
  connected?: boolean | null;
  settings?: {
    autoAnswer?: boolean | null;
    autoAnswerMode?: string | null;
    autoAnswerNumberCount?: number | null;
    autoAnswerDelayMs?: number | null;
    record?: boolean | null;
    audio?: boolean | null;
    bridge?: boolean | null;
    connector?: {
      source?: string | null;
      sharePeer?: boolean | null;
      [field: string]: unknown;
    } | null;
    limits?: {
      allowedDestinations?: string[] | null;
      maxConcurrentCalls?: number | null;
      maxCallsPerDay?: number | null;
      maxAnswersPerDay?: number | null;
      maxAnswersPerCaller?: number | null;
      maxCallSeconds?: number | null;
      transferDestinations?: unknown[] | null;
      maxTransfersPerDay?: number | null;
      maxTransfersPerCaller?: number | null;
      instanceCanChange?: boolean | null;
      instanceMaxConcurrentCalls?: number | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  bridgeConfigured?: boolean | null;
  callsLastDay?: {
    placed?: number | null;
    answered?: number | null;
    transferred?: number | null;
    [field: string]: unknown;
  } | null;
  calls?: unknown[] | null;
  [field: string]: unknown;
}

export interface ChatsWhatsappNumbersData {
  /** Phone numbers with their country code, digits only. */
  numbers: string[];
}

export type ChatsWhatsappNumbersAnswer = Array<{
  jid?: string | null;
  exists?: boolean | null;
  number?: string | null;
  name?: string | null;
  [field: string]: unknown;
}>;

export interface ChatsMarkMessageAsReadData {
  readMessages: Array<{
    id: string;
    /** Address of the chat. */
    remoteJid: string;
    /** Whether the account of the instance sent it. */
    fromMe: boolean;
    /** In a group, address of who wrote the message. Needed if this server has not stored it. */
    participant?: string;
  }>;
}

export interface ChatsMarkMessageAsReadAnswer {
  message?: string | null;
  read?: string | null;
  [field: string]: unknown;
}

export interface ChatsMarkMessageAsPlayedData {
  playedMessages: Array<{
    id: string;
    /** Address of the chat. */
    remoteJid: string;
    /** Whether the account of the instance sent it. */
    fromMe: boolean;
    /** In a group, address of who wrote the message. Needed if this server has not stored it. */
    participant?: string;
  }>;
}

export interface ChatsMarkMessageAsPlayedAnswer {
  message?: string | null;
  played?: string | null;
  [field: string]: unknown;
}

export interface ChatsArchiveChatData {
  chat?: string;
  lastMessage?: {
    /** When it was sent, in unix seconds. */
    messageTimestamp?: number;
    key: {
      id: string;
      /** Address of the chat. */
      remoteJid: string;
      /** Whether the account of the instance sent it. */
      fromMe: boolean;
    };
  };
  archive: boolean;
}

export interface ChatsArchiveChatAnswer {
  chatId?: string | null;
  archived?: boolean | null;
  [field: string]: unknown;
}

export interface ChatsMarkChatUnreadData {
  chat?: string;
  lastMessage?: {
    /** When it was sent, in unix seconds. */
    messageTimestamp?: number;
    key: {
      id: string;
      /** Address of the chat. */
      remoteJid: string;
      /** Whether the account of the instance sent it. */
      fromMe: boolean;
    };
  };
}

export interface ChatsMarkChatUnreadAnswer {
  chatId?: string | null;
  markedChatUnread?: boolean | null;
  [field: string]: unknown;
}

export interface ChatsFetchHistoryOnDemandData {
  /** The chat JID or number */
  chat: string;
  /** "count" must be an integer from 1 to 50 */
  count?: number;
  /** A saved message of this chat to start from */
  messageId?: string;
}

export interface ChatsFetchHistoryOnDemandAnswer {
  chat?: string | null;
  anchor?: {
    id?: string | null;
    timestamp?: number | null;
    [field: string]: unknown;
  } | null;
  count?: number | null;
  requestId?: string | null;
  [field: string]: unknown;
}

export interface ChatsDeleteMessageForEveryoneData {
  id: string;
  /** Address of the chat. */
  remoteJid: string;
  /** In a group, address of who wrote the message. */
  participant?: string;
  /** Whether the account of the instance sent it. */
  fromMe: boolean;
}

export interface ChatsDeleteMessageForEveryoneAnswer {
  key?: {
    remoteJid?: string | null;
    fromMe?: boolean | null;
    id?: string | null;
    [field: string]: unknown;
  } | null;
  message?: {
    protocolMessage?: {
      key?: {
        remoteJid?: string | null;
        fromMe?: boolean | null;
        id?: string | null;
        [field: string]: unknown;
      } | null;
      type?: string | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  messageTimestamp?: string | null;
  status?: string | null;
  [field: string]: unknown;
}

export interface ChatsFetchProfilePictureUrlData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number?: string;
}

export interface ChatsFetchProfilePictureUrlAnswer {
  wuid?: string | null;
  [field: string]: unknown;
}

export interface ChatsGetBase64FromMediaMessageData {
  message: {
    key: {
      id: string;
    };
    /** The content, as it came in the event. */
    message?: Record<string, unknown>;
  };
  /** Convert a voice note to MP4. */
  convertToMp4?: boolean;
}

export interface ChatsGetBase64FromMediaMessageAnswer {
  mediaType?: string | null;
  fileName?: string | null;
  caption?: string | null;
  size?: {
    fileLength?: string | null;
    height?: number | null;
    width?: number | null;
    [field: string]: unknown;
  } | null;
  mimetype?: string | null;
  base64?: string | null;
  buffer?: unknown;
  [field: string]: unknown;
}

export interface ChatsUpdateMessageData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number: string;
  text: string;
  key: {
    id: string;
    /** Address of the chat. */
    remoteJid: string;
    /** Whether the account of the instance sent it. */
    fromMe: boolean;
  };
}

export interface ChatsUpdateMessageAnswer {
  key?: {
    remoteJid?: string | null;
    fromMe?: boolean | null;
    id?: string | null;
    [field: string]: unknown;
  } | null;
  message?: {
    protocolMessage?: {
      key?: {
        remoteJid?: string | null;
        fromMe?: boolean | null;
        id?: string | null;
        [field: string]: unknown;
      } | null;
      type?: string | null;
      editedMessage?: {
        extendedTextMessage?: {
          text?: string | null;
          [field: string]: unknown;
        } | null;
        [field: string]: unknown;
      } | null;
      timestampMs?: string | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  messageTimestamp?: string | null;
  status?: string | null;
  [field: string]: unknown;
}

export interface ChatsSendPresenceData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number: string;
  /** How long it lasts, in milliseconds. */
  delay: number;
  presence: 'unavailable' | 'available' | 'composing' | 'recording' | 'paused';
}

export interface ChatsSendPresenceAnswer {
  presence?: string | null;
  [field: string]: unknown;
}

export interface ChatsUpdateBlockStatusData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number: string;
  status: 'block' | 'unblock';
}

export interface ChatsUpdateBlockStatusAnswer {
  block?: string | null;
  [field: string]: unknown;
}

export interface ChatsFindContactsData {
  where?: {
    id?: string;
    pushName?: string;
    /** Address of the chat. */
    remoteJid?: string;
  };
  page?: number;
  /** Results per page. */
  offset?: number;
}

export type ChatsFindContactsAnswer = Array<{
  id?: string | null;
  remoteJid?: string | null;
  pushName?: string | null;
  profilePicUrl?: unknown;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  isGroup?: boolean | null;
  isSaved?: boolean | null;
  type?: string | null;
  [field: string]: unknown;
}>;

export interface ChatsFindMessagesData {
  where?: {
    key?: {
      /** Address of the chat. */
      remoteJid?: string;
      id?: string;
      /** Whether the account of the instance sent it. */
      fromMe?: boolean;
    };
    id?: string;
    /** Device it was sent from. */
    source?: string;
    messageType?: string;
    /** Range of dates. */
    messageTimestamp?: {
      gte: string;
      lte: string;
    };
  };
  page?: number;
  /** Results per page. */
  offset?: number;
}

export interface ChatsFindMessagesAnswer {
  messages?: {
    total?: number | null;
    pages?: number | null;
    currentPage?: number | null;
    records?: Array<{
      id?: string | null;
      key?: {
        id?: string | null;
        fromMe?: boolean | null;
        remoteJid?: string | null;
        [field: string]: unknown;
      } | null;
      pushName?: string | null;
      messageType?: string | null;
      message?: {
        conversation?: string | null;
        [field: string]: unknown;
      } | null;
      messageTimestamp?: number | null;
      instanceId?: string | null;
      source?: string | null;
      contextInfo?: unknown;
      MessageUpdate?: unknown[] | null;
      [field: string]: unknown;
    }> | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface ChatsFindStatusMessageData {
  where?: {
    /** Address of the chat. */
    remoteJid?: string;
    id?: string;
  };
  page?: number;
  /** Results per page. */
  offset?: number;
}

export type ChatsFindStatusMessageAnswer = Array<{
  id?: string | null;
  keyId?: string | null;
  remoteJid?: string | null;
  fromMe?: boolean | null;
  participant?: unknown;
  pollUpdates?: unknown;
  status?: string | null;
  messageId?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
}>;

export interface ChatsFindChatsData {
  where?: {
    /** Address of the chat. */
    remoteJid?: string;
  };
  /** How many to return. */
  take?: number;
  /** How many to skip. */
  skip?: number;
}

export type ChatsFindChatsAnswer = Array<{
  id?: string | null;
  remoteJid?: string | null;
  pushName?: string | null;
  profilePicUrl?: unknown;
  updatedAt?: string | null;
  windowStart?: string | null;
  windowExpires?: string | null;
  windowActive?: boolean | null;
  lastMessage?: {
    id?: string | null;
    key?: {
      id?: string | null;
      fromMe?: boolean | null;
      remoteJid?: string | null;
      [field: string]: unknown;
    } | null;
    pushName?: string | null;
    participant?: unknown;
    messageType?: string | null;
    message?: {
      conversation?: string | null;
      [field: string]: unknown;
    } | null;
    contextInfo?: unknown;
    source?: string | null;
    messageTimestamp?: number | null;
    instanceId?: string | null;
    sessionId?: unknown;
    status?: string | null;
    [field: string]: unknown;
  } | null;
  unreadCount?: number | null;
  isSaved?: boolean | null;
  [field: string]: unknown;
}>;

export interface ChatsFindChatByRemoteJidData {
  /** Address of the chat. */
  remoteJid: string;
}

export type ChatsFindChatByRemoteJidAnswer = {
  id?: string | null;
  remoteJid?: string | null;
  name?: string | null;
  labels?: unknown;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  unreadMessages?: number | null;
  [field: string]: unknown;
} | null;

export interface ChatsFetchBusinessProfileData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number?: string;
}

export interface ChatsFetchBusinessProfileAnswer {
  isBusiness?: boolean | null;
  message?: string | null;
  jid?: string | null;
  exists?: boolean | null;
  number?: string | null;
  name?: string | null;
  [field: string]: unknown;
}

export interface ChatsFetchProfileData {
  /** Phone number with its country code, digits only. */
  number?: string;
}

export interface ChatsFetchProfileAnswer {
  wuid?: string | null;
  name?: string | null;
  numberExists?: boolean | null;
  isBusiness?: boolean | null;
  [field: string]: unknown;
}

export interface ChatsFetchLidData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number: string;
}

export interface ChatsFetchLidAnswer {
  wuid?: string | null;
  lid?: unknown;
  [field: string]: unknown;
}

export interface ChatsUpdateProfileNameData {
  name: string;
}

export interface ChatsUpdateProfileNameAnswer {
  update?: string | null;
  [field: string]: unknown;
}

export interface ChatsUpdateContactData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number: string;
  fullName: string;
  firstName?: string;
  saveOnPrimaryAddressbook?: boolean;
}

export interface ChatsUpdateContactAnswer {
  update?: string | null;
  remoteJid?: string | null;
  lid?: unknown;
  fullName?: string | null;
  [field: string]: unknown;
}

export interface ChatsUpdateProfileStatusData {
  status: string;
}

export interface ChatsUpdateProfileStatusAnswer {
  update?: string | null;
  [field: string]: unknown;
}

export interface ChatsUpdateProfilePictureData {
  picture: string;
}

export interface ChatsUpdateProfilePictureAnswer {
  update?: string | null;
  [field: string]: unknown;
}

export interface ChatsRemoveProfilePictureAnswer {
  update?: string | null;
  [field: string]: unknown;
}

export interface ChatsFetchPrivacySettingsAnswer {
  readreceipts?: string | null;
  profile?: string | null;
  status?: string | null;
  online?: string | null;
  last?: string | null;
  groupadd?: string | null;
  [field: string]: unknown;
}

export interface ChatsUpdatePrivacySettingsData {
  readreceipts: 'all' | 'none';
  profile: 'all' | 'contacts' | 'contact_blacklist' | 'none';
  status: 'all' | 'contacts' | 'contact_blacklist' | 'none';
  online: 'all' | 'match_last_seen';
  last: 'all' | 'contacts' | 'contact_blacklist' | 'none';
  groupadd: 'all' | 'contacts' | 'contact_blacklist' | 'none';
}

export interface ChatsUpdatePrivacySettingsAnswer {
  update?: string | null;
  data?: {
    readreceipts?: string | null;
    profile?: string | null;
    status?: string | null;
    online?: string | null;
    last?: string | null;
    groupadd?: string | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface ChatsGetPollVoteData {
  message: {
    key: {
      id: string;
    };
  };
  /** Address of the chat. */
  remoteJid: string;
}

export interface ChatsGetPollVoteAnswer {
  poll?: {
    name?: string | null;
    totalVotes?: number | null;
    results?: {
      Monday?: {
        votes?: number | null;
        voters?: unknown[] | null;
        [field: string]: unknown;
      } | null;
      Tuesday?: {
        votes?: number | null;
        voters?: unknown[] | null;
        [field: string]: unknown;
      } | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface ChatsFindChannelsData {
  page?: number;
  /** Results per page. */
  limit?: number;
}

export interface ChatsFindChannelsAnswer {
  total?: number | null;
  pages?: number | null;
  currentPage?: number | null;
  limit?: number | null;
  records?: unknown[] | null;
  [field: string]: unknown;
}

export interface BusinessGetCatalogData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number?: string;
  /** Products per page. */
  limit?: number;
}

export interface BusinessGetCatalogAnswer {
  wuid?: string | null;
  numberExists?: boolean | null;
  isBusiness?: boolean | null;
  catalogLength?: number | null;
  catalog?: Array<{
    id?: string | null;
    imageUrls?: {
      requested?: string | null;
      original?: string | null;
      [field: string]: unknown;
    } | null;
    reviewStatus?: {
      whatsapp?: string | null;
      [field: string]: unknown;
    } | null;
    availability?: string | null;
    name?: string | null;
    retailerId?: string | null;
    url?: string | null;
    description?: string | null;
    price?: number | null;
    currency?: string | null;
    isHidden?: boolean | null;
    [field: string]: unknown;
  }> | null;
  [field: string]: unknown;
}

export interface BusinessGetCollectionsData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number?: string;
  limit?: number;
}

export interface BusinessGetCollectionsAnswer {
  wuid?: string | null;
  name?: string | null;
  numberExists?: boolean | null;
  isBusiness?: boolean | null;
  collectionsLength?: number | null;
  collections?: Array<{
    id?: string | null;
    name?: string | null;
    products?: Array<{
      id?: string | null;
      imageUrls?: {
        requested?: string | null;
        original?: string | null;
        [field: string]: unknown;
      } | null;
      reviewStatus?: {
        whatsapp?: string | null;
        [field: string]: unknown;
      } | null;
      availability?: string | null;
      name?: string | null;
      retailerId?: string | null;
      url?: string | null;
      description?: string | null;
      price?: number | null;
      currency?: string | null;
      isHidden?: boolean | null;
      [field: string]: unknown;
    }> | null;
    status?: {
      status?: string | null;
      canAppeal?: boolean | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  }> | null;
  [field: string]: unknown;
}

export interface GroupsCreateData {
  subject: string;
  description?: string;
  profilePicture?: string;
  /** Make them administrators. */
  promoteParticipants?: boolean;
  /** Phone numbers with their country code, digits only. */
  participants: string[];
}

export interface GroupsCreateAnswer {
  id?: string | null;
  addressingMode?: string | null;
  subject?: string | null;
  subjectTime?: number | null;
  size?: number | null;
  creation?: number | null;
  restrict?: boolean | null;
  announce?: boolean | null;
  allowAdminReports?: boolean | null;
  isCommunity?: boolean | null;
  isCommunityAnnounce?: boolean | null;
  suspended?: boolean | null;
  joinApprovalMode?: boolean | null;
  memberAddMode?: boolean | null;
  participants?: Array<{
    id?: string | null;
    admin?: string | null;
    [field: string]: unknown;
  }> | null;
  [field: string]: unknown;
}

export interface GroupsUpdateGroupSubjectData {
  /** Address of the group. */
  groupJid: string;
  subject: string;
}

export interface GroupsUpdateGroupSubjectAnswer {
  update?: string | null;
  [field: string]: unknown;
}

export interface GroupsUpdateGroupPictureData {
  /** Address of the group. */
  groupJid: string;
  image: string;
}

export interface GroupsUpdateGroupPictureAnswer {
  update?: string | null;
  [field: string]: unknown;
}

export interface GroupsUpdateGroupDescriptionData {
  /** Address of the group. */
  groupJid: string;
  description: string;
}

export interface GroupsUpdateGroupDescriptionAnswer {
  update?: string | null;
  [field: string]: unknown;
}

export interface GroupsFindGroupInfosData {
  /** Address of the group. */
  groupJid: string;
}

export interface GroupsFindGroupInfosAnswer {
  id?: string | null;
  subject?: string | null;
  subjectTime?: number | null;
  size?: number | null;
  creation?: number | null;
  restrict?: boolean | null;
  announce?: boolean | null;
  participants?: Array<{
    id?: string | null;
    admin?: string | null;
    [field: string]: unknown;
  }> | null;
  isCommunity?: boolean | null;
  isCommunityAnnounce?: boolean | null;
  [field: string]: unknown;
}

export interface GroupsFetchAllGroupsData {
  getParticipants: 'true' | 'false';
}

export type GroupsFetchAllGroupsAnswer = Array<{
  id?: string | null;
  subject?: string | null;
  subjectTime?: number | null;
  size?: number | null;
  creation?: number | null;
  restrict?: boolean | null;
  announce?: boolean | null;
  isCommunity?: boolean | null;
  isCommunityAnnounce?: boolean | null;
  [field: string]: unknown;
}>;

export interface GroupsParticipantsData {
  /** Address of the group. */
  groupJid: string;
}

export interface GroupsParticipantsAnswer {
  participants?: Array<{
    id?: string | null;
    admin?: string | null;
    name?: string | null;
    imgUrl?: unknown;
    [field: string]: unknown;
  }> | null;
  [field: string]: unknown;
}

export interface GroupsInviteCodeData {
  /** Address of the group. */
  groupJid: string;
}

export interface GroupsInviteCodeAnswer {
  inviteUrl?: string | null;
  inviteCode?: string | null;
  [field: string]: unknown;
}

export interface GroupsInviteInfoData {
  /** Last part of the invite link, without the link. */
  inviteCode: string;
}

export interface GroupsInviteInfoAnswer {
  id?: string | null;
  addressingMode?: string | null;
  subject?: string | null;
  subjectTime?: number | null;
  size?: number | null;
  creation?: number | null;
  restrict?: boolean | null;
  announce?: boolean | null;
  allowAdminReports?: boolean | null;
  isCommunity?: boolean | null;
  isCommunityAnnounce?: boolean | null;
  suspended?: boolean | null;
  joinApprovalMode?: boolean | null;
  memberAddMode?: boolean | null;
  participants?: Array<{
    id?: string | null;
    admin?: string | null;
    [field: string]: unknown;
  }> | null;
  [field: string]: unknown;
}

export interface GroupsAcceptInviteCodeByGetData {
  /** Last part of the invite link, without the link. */
  inviteCode: string;
}

export interface GroupsAcceptInviteCodeByGetAnswer {
  accepted?: boolean | null;
  groupJid?: string | null;
  [field: string]: unknown;
}

export interface GroupsAcceptInviteCodeData {
  /** Last part of the invite link, without the link. */
  inviteCode: string;
}

export interface GroupsAcceptInviteCodeAnswer {
  accepted?: boolean | null;
  groupJid?: string | null;
  [field: string]: unknown;
}

export interface GroupsSendInviteData {
  /** Address of the group. */
  groupJid: string;
  description: string;
  /** Phone numbers with their country code, digits only. */
  numbers: string[];
}

export interface GroupsSendInviteAnswer {
  send?: boolean | null;
  inviteUrl?: string | null;
  [field: string]: unknown;
}

export interface GroupsRevokeInviteCodeData {
  /** Address of the group. */
  groupJid: string;
}

export interface GroupsRevokeInviteCodeAnswer {
  revoked?: boolean | null;
  inviteCode?: string | null;
  [field: string]: unknown;
}

export interface GroupsUpdateParticipantData {
  /** Address of the group. */
  groupJid: string;
  action: 'add' | 'remove' | 'promote' | 'demote';
  /** Phone numbers with their country code, digits only. */
  participants: string[];
  /** When true and action is "add", send a private invite if WhatsApp blocks the add with an add_request response. */
  inviteOnAddFailure?: boolean;
  /** Optional caption for the private invite message sent when inviteOnAddFailure is enabled. */
  inviteCaption?: string;
}

export interface GroupsUpdateParticipantAnswer {
  updateParticipants?: Array<{
    status?: string | null;
    jid?: string | null;
    content?: {
      tag?: string | null;
      attrs?: {
        jid?: string | null;
        [field: string]: unknown;
      } | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  }> | null;
  [field: string]: unknown;
}

export interface GroupsUpdateSettingData {
  /** Address of the group. */
  groupJid: string;
  action: 'announcement' | 'not_announcement' | 'locked' | 'unlocked';
}

export interface GroupsUpdateSettingAnswer {
  [field: string]: unknown;
}

export interface GroupsUpdateMemberAddModeData {
  /** Address of the group. */
  groupJid: string;
  mode: 'admin_add' | 'all_member_add';
}

export interface GroupsUpdateMemberAddModeAnswer {
  update?: string | null;
  mode?: string | null;
  [field: string]: unknown;
}

export interface GroupsToggleEphemeralData {
  /** Address of the group. */
  groupJid: string;
  expiration: 0 | 86400 | 604800 | 7776000;
}

export interface GroupsToggleEphemeralAnswer {
  success?: boolean | null;
  [field: string]: unknown;
}

export interface GroupsJoinRequestsData {
  /** "groupJid" must look like "120363000000000000@g.us" */
  groupJid: string;
}

export interface GroupsJoinRequestsAnswer {
  requests?: Array<{
    jid?: string | null;
    phone_number?: string | null;
    request_method?: string | null;
    request_time?: string | null;
    [field: string]: unknown;
  }> | null;
  [field: string]: unknown;
}

export interface GroupsUpdateJoinRequestsData {
  /** "groupJid" must look like "120363000000000000@g.us" */
  groupJid: string;
  action: 'approve' | 'reject';
  /** Phone numbers with their country code, digits only. */
  participants: string[];
}

export interface GroupsUpdateJoinRequestsAnswer {
  allDone?: boolean | null;
  participants?: Array<{
    jid?: string | null;
    lid?: string | null;
    phoneNumber?: string | null;
    status?: string | null;
    done?: boolean | null;
    reason?: string | null;
    [field: string]: unknown;
  }> | null;
  [field: string]: unknown;
}

export interface GroupsGetJoinRulesAnswer {
  enabled?: boolean | null;
  perDay?: unknown;
  secondsBetween?: number | null;
  rules?: unknown[] | null;
  stopped?: unknown;
  lastDay?: unknown[] | null;
  [field: string]: unknown;
}

export interface GroupsSetJoinRulesData {
  enabled?: boolean;
  /** "perDay" must be from 1 to 100 */
  perDay?: number;
  /** "secondsBetween" must be from 5 to 3600 */
  secondsBetween?: number;
  rules?: Array<{
    /** "groupJid" must look like "120363000000000000@g.us" */
    groupJid: string;
    phones?: string[];
    phonePrefixes?: string[];
  }>;
}

export interface GroupsSetJoinRulesAnswer {
  enabled?: boolean | null;
  perDay?: number | null;
  secondsBetween?: number | null;
  rules?: Array<{
    phones?: string[] | null;
    groupJid?: string | null;
    phonePrefixes?: string[] | null;
    [field: string]: unknown;
  }> | null;
  stopped?: unknown;
  lastDay?: unknown[] | null;
  [field: string]: unknown;
}

export interface GroupsUpdateJoinApprovalData {
  /** "groupJid" must look like "120363000000000000@g.us" */
  groupJid: string;
  mode: 'on' | 'off';
}

export interface GroupsUpdateJoinApprovalAnswer {
  update?: string | null;
  [field: string]: unknown;
}

export interface GroupsLeaveGroupData {
  /** Address of the group. */
  groupJid: string;
}

export interface GroupsLeaveGroupAnswer {
  groupJid?: string | null;
  leave?: boolean | null;
  [field: string]: unknown;
}

export interface CommunitiesFindData {
  /** "communityJid" must look like "120363000000000000@g.us" */
  communityJid: string;
}

export interface CommunitiesFindAnswer {
  id?: string | null;
  addressingMode?: string | null;
  subject?: string | null;
  subjectTime?: number | null;
  size?: number | null;
  creation?: number | null;
  restrict?: boolean | null;
  announce?: boolean | null;
  allowAdminReports?: boolean | null;
  isCommunity?: boolean | null;
  isCommunityAnnounce?: boolean | null;
  suspended?: boolean | null;
  joinApprovalMode?: boolean | null;
  memberAddMode?: boolean | null;
  participants?: Array<{
    id?: string | null;
    admin?: string | null;
    [field: string]: unknown;
  }> | null;
  allowNonAdminSubGroupCreation?: boolean | null;
  [field: string]: unknown;
}

export type CommunitiesFetchAllAnswer = Array<{
  id?: string | null;
  addressingMode?: string | null;
  subject?: string | null;
  subjectTime?: number | null;
  size?: number | null;
  creation?: number | null;
  restrict?: boolean | null;
  announce?: boolean | null;
  allowAdminReports?: boolean | null;
  isCommunity?: boolean | null;
  isCommunityAnnounce?: boolean | null;
  suspended?: boolean | null;
  joinApprovalMode?: boolean | null;
  memberAddMode?: boolean | null;
  participants?: Array<{
    id?: string | null;
    admin?: string | null;
    [field: string]: unknown;
  }> | null;
  allowNonAdminSubGroupCreation?: boolean | null;
  [field: string]: unknown;
}>;

export interface CommunitiesLinkedGroupsData {
  /** "communityJid" must look like "120363000000000000@g.us" */
  communityJid: string;
}

export interface CommunitiesLinkedGroupsAnswer {
  communityJid?: string | null;
  isCommunity?: boolean | null;
  linkedGroups?: Array<{
    id?: string | null;
    subject?: string | null;
    creation?: number | null;
    size?: number | null;
    [field: string]: unknown;
  }> | null;
  [field: string]: unknown;
}

export interface CommunitiesParticipantsData {
  /** "communityJid" must look like "120363000000000000@g.us" */
  communityJid: string;
}

export interface CommunitiesParticipantsAnswer {
  participants?: Array<{
    id?: string | null;
    admin?: string | null;
    [field: string]: unknown;
  }> | null;
  [field: string]: unknown;
}

export interface CommunitiesInviteCodeData {
  /** "communityJid" must look like "120363000000000000@g.us" */
  communityJid: string;
}

export interface CommunitiesInviteCodeAnswer {
  inviteUrl?: string | null;
  inviteCode?: string | null;
  [field: string]: unknown;
}

export interface CommunitiesInviteInfoData {
  /** "inviteCode" must be the code of the invite link, without the link */
  inviteCode: string;
}

export interface CommunitiesInviteInfoAnswer {
  id?: string | null;
  addressingMode?: string | null;
  subject?: string | null;
  subjectTime?: number | null;
  size?: number | null;
  creation?: number | null;
  restrict?: boolean | null;
  announce?: boolean | null;
  allowAdminReports?: boolean | null;
  isCommunity?: boolean | null;
  isCommunityAnnounce?: boolean | null;
  suspended?: boolean | null;
  joinApprovalMode?: boolean | null;
  memberAddMode?: boolean | null;
  participants?: Array<{
    id?: string | null;
    admin?: string | null;
    [field: string]: unknown;
  }> | null;
  allowNonAdminSubGroupCreation?: unknown;
  [field: string]: unknown;
}

export interface CommunitiesJoinRequestsData {
  /** "communityJid" must look like "120363000000000000@g.us" */
  communityJid: string;
}

export interface CommunitiesJoinRequestsAnswer {
  requests?: Array<{
    jid?: string | null;
    phone_number?: string | null;
    request_method?: string | null;
    request_time?: string | null;
    [field: string]: unknown;
  }> | null;
  [field: string]: unknown;
}

export interface CommunitiesCreateData {
  /** "subject" must have between 1 and 100 characters */
  subject: string;
  /** "description" must have at most 2048 characters */
  description?: string;
}

export interface CommunitiesCreateAnswer {
  created?: boolean | null;
  community?: {
    id?: string | null;
    addressingMode?: string | null;
    subject?: string | null;
    subjectTime?: number | null;
    size?: number | null;
    creation?: number | null;
    restrict?: boolean | null;
    announce?: boolean | null;
    allowAdminReports?: boolean | null;
    isCommunity?: boolean | null;
    isCommunityAnnounce?: boolean | null;
    suspended?: boolean | null;
    joinApprovalMode?: boolean | null;
    memberAddMode?: boolean | null;
    participants?: Array<{
      id?: string | null;
      admin?: string | null;
      [field: string]: unknown;
    }> | null;
    allowNonAdminSubGroupCreation?: boolean | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface CommunitiesCreateGroupData {
  /** "communityJid" must look like "120363000000000000@g.us" */
  communityJid: string;
  /** "subject" must have between 1 and 100 characters */
  subject: string;
  /** Phone numbers with their country code, digits only. */
  participants?: string[];
}

export interface CommunitiesCreateGroupAnswer {
  created?: boolean | null;
  group?: {
    id?: string | null;
    addressingMode?: string | null;
    subject?: string | null;
    subjectTime?: number | null;
    size?: number | null;
    creation?: number | null;
    linkedParent?: string | null;
    restrict?: boolean | null;
    announce?: boolean | null;
    allowAdminReports?: boolean | null;
    isCommunity?: boolean | null;
    isCommunityAnnounce?: boolean | null;
    suspended?: boolean | null;
    joinApprovalMode?: boolean | null;
    memberAddMode?: boolean | null;
    participants?: Array<{
      id?: string | null;
      admin?: string | null;
      [field: string]: unknown;
    }> | null;
    [field: string]: unknown;
  } | null;
  notAdded?: unknown[] | null;
  [field: string]: unknown;
}

export interface CommunitiesLinkGroupData {
  /** "communityJid" must look like "120363000000000000@g.us" */
  communityJid: string;
  /** "groupJid" must look like "120363000000000000@g.us" */
  groupJid: string;
}

export interface CommunitiesLinkGroupAnswer {
  communityJid?: string | null;
  groupJid?: string | null;
  linked?: boolean | null;
  [field: string]: unknown;
}

export interface CommunitiesUnlinkGroupData {
  /** "communityJid" must look like "120363000000000000@g.us" */
  communityJid: string;
  /** "groupJid" must look like "120363000000000000@g.us" */
  groupJid: string;
}

export interface CommunitiesUnlinkGroupAnswer {
  communityJid?: string | null;
  groupJid?: string | null;
  linked?: boolean | null;
  [field: string]: unknown;
}

export interface CommunitiesRevokeInviteCodeData {
  /** "communityJid" must look like "120363000000000000@g.us" */
  communityJid: string;
}

export interface CommunitiesRevokeInviteCodeAnswer {
  inviteUrl?: string | null;
  inviteCode?: string | null;
  [field: string]: unknown;
}

export interface CommunitiesAcceptInviteCodeData {
  /** "inviteCode" must be the code of the invite link, without the link */
  inviteCode: string;
}

export interface CommunitiesAcceptInviteCodeAnswer {
  requested?: boolean | null;
  communityJid?: string | null;
  [field: string]: unknown;
}

export interface CommunitiesAcceptPrivateInviteData {
  /** "communityJid" must look like "120363000000000000@g.us" */
  communityJid: string;
  /** "inviteCode" must be the code of the invite link, without the link */
  inviteCode: string;
  inviteExpiration: number;
  /** Each participant must be a phone number with country code (digits only) or a jid */
  inviter: string;
}

export interface CommunitiesAcceptPrivateInviteAnswer {
  requested?: boolean | null;
  communityJid?: string | null;
  [field: string]: unknown;
}

export interface CommunitiesRevokePrivateInviteData {
  /** "communityJid" must look like "120363000000000000@g.us" */
  communityJid: string;
  /** Each participant must be a phone number with country code (digits only) or a jid */
  participant: string;
}

export interface CommunitiesRevokePrivateInviteAnswer {
  revoked?: boolean | null;
  [field: string]: unknown;
}

export interface CommunitiesUpdateParticipantData {
  /** "communityJid" must look like "120363000000000000@g.us" */
  communityJid: string;
  action: 'add' | 'remove' | 'promote' | 'demote';
  /** Phone numbers with their country code, digits only. */
  participants: string[];
}

export interface CommunitiesUpdateParticipantAnswer {
  participants?: Array<{
    jid?: string | null;
    status?: string | null;
    [field: string]: unknown;
  }> | null;
  [field: string]: unknown;
}

export interface CommunitiesUpdateJoinRequestsData {
  /** "communityJid" must look like "120363000000000000@g.us" */
  communityJid: string;
  action: 'approve' | 'reject';
  /** Phone numbers with their country code, digits only. */
  participants: string[];
}

export interface CommunitiesUpdateJoinRequestsAnswer {
  allDone?: boolean | null;
  participants?: Array<{
    jid?: string | null;
    lid?: string | null;
    phoneNumber?: string | null;
    status?: string | null;
    done?: boolean | null;
    reason?: string | null;
    [field: string]: unknown;
  }> | null;
  [field: string]: unknown;
}

export interface CommunitiesUpdateSubjectData {
  /** "communityJid" must look like "120363000000000000@g.us" */
  communityJid: string;
  /** "subject" must have between 1 and 100 characters */
  subject: string;
}

export interface CommunitiesUpdateSubjectAnswer {
  update?: string | null;
  [field: string]: unknown;
}

export interface CommunitiesUpdateDescriptionData {
  /** "communityJid" must look like "120363000000000000@g.us" */
  communityJid: string;
  /** "description" must have at most 2048 characters */
  description: string;
}

export interface CommunitiesUpdateDescriptionAnswer {
  update?: string | null;
  [field: string]: unknown;
}

export interface CommunitiesUpdateSettingData {
  /** "communityJid" must look like "120363000000000000@g.us" */
  communityJid: string;
  action:
    | 'allow_non_admin_sub_group_creation'
    | 'not_allow_non_admin_sub_group_creation'
    | 'announcement'
    | 'not_announcement'
    | 'locked'
    | 'unlocked';
}

export interface CommunitiesUpdateSettingAnswer {
  update?: string | null;
  [field: string]: unknown;
}

export interface CommunitiesUpdateMemberAddModeData {
  /** "communityJid" must look like "120363000000000000@g.us" */
  communityJid: string;
  mode: 'admin_add' | 'all_member_add';
}

export type CommunitiesUpdateMemberAddModeAnswer = never;

export interface CommunitiesUpdateJoinApprovalData {
  /** "communityJid" must look like "120363000000000000@g.us" */
  communityJid: string;
  mode: 'on' | 'off';
}

export type CommunitiesUpdateJoinApprovalAnswer = never;

export interface CommunitiesToggleEphemeralData {
  /** "communityJid" must look like "120363000000000000@g.us" */
  communityJid: string;
  expiration: 0 | 86400 | 604800 | 7776000;
}

export interface CommunitiesToggleEphemeralAnswer {
  update?: string | null;
  [field: string]: unknown;
}

export interface CommunitiesLeaveData {
  /** "communityJid" must look like "120363000000000000@g.us" */
  communityJid: string;
}

export interface CommunitiesLeaveAnswer {
  communityJid?: string | null;
  leave?: boolean | null;
  [field: string]: unknown;
}

export interface CommunitiesDeactivateData {
  /** "communityJid" must look like "120363000000000000@g.us" */
  communityJid: string;
}

export interface CommunitiesDeactivateAnswer {
  communityJid?: string | null;
  deactivated?: unknown;
  [field: string]: unknown;
}

export interface NewslettersFindData {
  /** "newsletterJid" must look like "120363000000000000@newsletter" */
  newsletterJid?: string;
  /** "inviteCode" must be the code of the invite link, without the link */
  inviteCode?: string;
}

export interface NewslettersFindAnswer {
  id?: string | null;
  thread_metadata?: {
    name?: {
      text?: string | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  viewer_metadata?: {
    role?: string | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface NewslettersMessagesData {
  /** "newsletterJid" must look like "120363000000000000@newsletter" */
  newsletterJid: string;
  count?: number;
  since?: number;
  after?: number;
}

export interface NewslettersMessagesAnswer {
  messages?: Array<{
    id?: string | null;
    serverId?: string | null;
    timestamp?: number | null;
    type?: string | null;
    views?: number | null;
    reactions?: Array<{
      code?: string | null;
      count?: number | null;
      [field: string]: unknown;
    }> | null;
    message?: {
      conversation?: string | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  }> | null;
  [field: string]: unknown;
}

export interface NewslettersCreateData {
  /** "name" must have between 1 and 100 characters */
  name: string;
  /** "description" must have at most 2048 characters */
  description?: string;
}

export interface NewslettersCreateAnswer {
  id?: string | null;
  name?: string | null;
  [field: string]: unknown;
}

export interface NewslettersFollowData {
  /** "newsletterJid" must look like "120363000000000000@newsletter" */
  newsletterJid: string;
}

export interface NewslettersFollowAnswer {
  newsletterJid?: string | null;
  following?: boolean | null;
  [field: string]: unknown;
}

export interface NewslettersUnfollowData {
  /** "newsletterJid" must look like "120363000000000000@newsletter" */
  newsletterJid: string;
}

export interface NewslettersUnfollowAnswer {
  newsletterJid?: string | null;
  following?: boolean | null;
  [field: string]: unknown;
}

export interface NewslettersPublishData {
  /** "newsletterJid" must look like "120363000000000000@newsletter" */
  newsletterJid: string;
  text?: string;
  mediatype?: 'image' | 'video';
  media?: string;
  caption?: string;
}

export interface NewslettersPublishAnswer {
  key?: {
    remoteJid?: string | null;
    fromMe?: boolean | null;
    id?: string | null;
    server_id?: string | null;
    [field: string]: unknown;
  } | null;
  pushName?: string | null;
  message?: {
    conversation?: string | null;
    [field: string]: unknown;
  } | null;
  messageType?: string | null;
  messageTimestamp?: number | null;
  source?: string | null;
  instanceId?: string | null;
  status?: string | null;
  contextInfo?: {
    [field: string]: unknown;
  } | null;
  confirmed?: boolean | null;
  [field: string]: unknown;
}

export interface NewslettersDeleteData {
  /** "newsletterJid" must look like "120363000000000000@newsletter" */
  newsletterJid: string;
}

export interface NewslettersDeleteAnswer {
  newsletterJid?: string | null;
  deleted?: unknown;
  [field: string]: unknown;
}

export interface TemplatesCreateData {
  name: string;
  category: 'AUTHENTICATION' | 'MARKETING' | 'UTILITY';
  language: string;
  components: unknown[];
  /** Let Meta change the category. */
  allowCategoryChange?: boolean;
  webhookUrl?: string;
}

export type TemplatesCreateAnswer = unknown;

export interface TemplatesEditData {
  templateId: string;
  category?: 'AUTHENTICATION' | 'MARKETING' | 'UTILITY';
  /** Let Meta change the category. */
  allowCategoryChange?: boolean;
  ttl?: number;
  components?: unknown[];
}

export type TemplatesEditAnswer = unknown;

export interface TemplatesDeleteData {
  name: string;
  /** Id of the template in Meta. */
  hsmId?: string;
}

export type TemplatesDeleteAnswer = unknown;

export type TemplatesFindAnswer = unknown;

export interface SettingsGetSendLimitsAnswer {
  sendLimits?: {
    perDay?: number | null;
    typingMs?: number | null;
    perMinute?: number | null;
    unknownPerDay?: number | null;
    [field: string]: unknown;
  } | null;
  sendStop?: unknown;
  [field: string]: unknown;
}

export interface SettingsSetSendLimitsData {
  /** Messages per minute. */
  perMinute: number;
  /** Messages in 24 hours. */
  perDay: number;
  /** Messages in 24 hours to people who have not written before. */
  unknownPerDay: number;
  /** How long "typing…" shows before each message, in milliseconds. */
  typingMs: number;
  pace?: {
    readMinMs?: number;
    readMaxMs?: number;
    charsPerSecond?: number;
    variationPct?: number;
    typingMinMs?: number;
    typingMaxMs?: number;
    shortMinMs?: number;
    shortMaxMs?: number;
    gapMinMs?: number;
    gapMaxMs?: number;
    maxQueueMs?: number;
  };
  /** Refuse with 429 what goes to people who have not written before, while WhatsApp says that the account cannot write to them. */
  stopNewChats?: boolean;
}

export interface SettingsSetSendLimitsAnswer {
  sendLimits?: {
    perDay?: number | null;
    typingMs?: number | null;
    perMinute?: number | null;
    unknownPerDay?: number | null;
    [field: string]: unknown;
  } | null;
  sendStop?: unknown;
  [field: string]: unknown;
}

export interface SettingsGetAccountLimitsAnswer {
  restriction?: {
    status?: string | null;
    type?: string | null;
    endsAt?: string | null;
    checkedAt?: string | null;
    reason?: unknown;
    [field: string]: unknown;
  } | null;
  newChats?: {
    status?: string | null;
    limit?: number | null;
    used?: number | null;
    left?: number | null;
    renewsAt?: string | null;
    checkedAt?: string | null;
    reason?: unknown;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface SettingsResumeSendingAnswer {
  sendLimits?: {
    perDay?: number | null;
    typingMs?: number | null;
    perMinute?: number | null;
    unknownPerDay?: number | null;
    [field: string]: unknown;
  } | null;
  sendStop?: unknown;
  [field: string]: unknown;
}

export interface SettingsSetData {
  /** Hang up on whoever calls. */
  rejectCall: boolean;
  /** Ignore what happens in groups. */
  groupsIgnore: boolean;
  /** Show the account as online all the time. */
  alwaysOnline: boolean;
  readMessages: boolean;
  /** Also receive the statuses of the contacts. */
  readStatus: boolean;
  /** Ask WhatsApp for the whole history when linking the account. */
  syncFullHistory: boolean;
  /** Message for whoever was hung up on. */
  msgCall?: string;
  /** Token of Wavoip, to call through its service. */
  wavoipToken?: string;
}

export interface SettingsSetAnswer {
  settings?: {
    instanceName?: string | null;
    settings?: {
      rejectCall?: boolean | null;
      msgCall?: string | null;
      groupsIgnore?: boolean | null;
      alwaysOnline?: boolean | null;
      readMessages?: boolean | null;
      readStatus?: boolean | null;
      syncFullHistory?: boolean | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export type SettingsFindAnswer = {
  rejectCall?: boolean | null;
  msgCall?: string | null;
  groupsIgnore?: boolean | null;
  alwaysOnline?: boolean | null;
  readMessages?: boolean | null;
  readStatus?: boolean | null;
  syncFullHistory?: boolean | null;
  [field: string]: unknown;
} | null;

export interface ProxySetData {
  enabled: boolean;
  host: string;
  port: string;
  protocol: string;
  username?: string;
  password?: string;
}

export interface ProxySetAnswer {
  proxy?: {
    instanceName?: string | null;
    proxy?: {
      enabled?: boolean | null;
      host?: string | null;
      port?: string | null;
      protocol?: string | null;
      username?: string | null;
      password?: string | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export type ProxyFindAnswer = unknown;

export type LabelsFindLabelsAnswer = Array<{
  color?: string | null;
  name?: string | null;
  id?: string | null;
  predefinedId?: unknown;
  [field: string]: unknown;
}>;

export type LabelsSyncLabelsAnswer = Array<{
  color?: string | null;
  name?: string | null;
  id?: string | null;
  predefinedId?: unknown;
  [field: string]: unknown;
}>;

export interface LabelsHandleLabelData {
  /** Phone number with its country code, digits only, or the full address of a chat. */
  number: string;
  labelId: string;
  action: 'add' | 'remove';
}

export interface LabelsHandleLabelAnswer {
  numberJid?: string | null;
  labelId?: string | null;
  add?: boolean | null;
  [field: string]: unknown;
}

export interface IncomingReceiveEvolutionData {
  /** The `number` of the instance. */
  numberId: string;
  key?: {
    id?: string;
    /** Address of the chat. */
    remoteJid?: string;
    /** Whether the account of the instance sent it. */
    fromMe?: boolean;
  };
  /** Name of the person who writes. */
  pushName?: string;
  message?: Record<string, unknown>;
  messageType?: string;
}

export type IncomingReceiveEvolutionAnswer =
  | {
      status?: string | null;
      [field: string]: unknown;
    }
  | undefined;

export interface IncomingCreateEvolutionSecretAnswer {
  webhookSecret?: string | null;
  header?: string | null;
  [field: string]: unknown;
}

export interface IncomingDeleteEvolutionSecretAnswer {
  webhookSecret?: unknown;
  [field: string]: unknown;
}

export interface IncomingVerifyMetaData {
  'hub.mode'?: string;
  'hub.verify_token'?: string;
  'hub.challenge'?: string;
}

export type IncomingVerifyMetaAnswer = string;

export interface IncomingReceiveMetaData {
  /** Always `whatsapp_business_account`: anything else is ignored. */
  object?: string;
  /** What happened, as Meta writes it. */
  entry?: Array<Record<string, unknown>>;
}

export type IncomingReceiveMetaAnswer = unknown;

export interface IncomingVerifyEvohubData {
  'hub.mode'?: string;
  'hub.verify_token'?: string;
  'hub.challenge'?: string;
}

export type IncomingVerifyEvohubAnswer = string;

export interface IncomingReceiveEvohubData {
  /** Always `whatsapp_business_account`: anything else is ignored. */
  object?: string;
  /** What happened, as Meta writes it. */
  entry?: Array<Record<string, unknown>>;
}

export type IncomingReceiveEvohubAnswer = unknown;

export interface IncomingReceiveChatwootData {
  event?: string;
  message_type?: string;
  content?: string;
  /** The secret of that address. */
  secret?: string;
}

export type IncomingReceiveChatwootAnswer = unknown;

export type EvohubPlanAnswer = unknown;

export type EvohubMetaAppOptionsAnswer = unknown;

export interface EvohubChannelsData {
  type?: 'whatsapp' | 'facebook' | 'instagram';
}

export type EvohubChannelsAnswer = unknown;

export type EvohubChannelAnswer = unknown;

export type EvohubAvailableChannelsAnswer = unknown;

export interface EvohubLinkExistingData {
  /** Id of the channel in the hub. */
  hub_channel_id: string;
  /** Without it, a name with the id of the number. */
  instanceName?: string;
}

export type EvohubLinkExistingAnswer = unknown;

export interface EvohubProvisionData {
  /** Name of the channel. */
  instanceName: string;
  /** `shared`, or the id of your own Meta app in the hub. */
  meta_app_mode?: string;
}

export type EvohubProvisionAnswer = unknown;

export interface EvohubChannelsMetaConnectData {
  phone_number_id: string;
  waba_id: string;
  business_id: string;
  auth_code: string;
  connection_mode: 'shared' | 'byo';
}

export type EvohubChannelsMetaConnectAnswer = unknown;

export interface BaileysOnWhatsappData {
  /** Address in WhatsApp. */
  jid: string;
}

export type BaileysOnWhatsappAnswer = unknown;

export type BaileysGenerateMessageIDAnswer = unknown;

export interface BaileysProfilePictureUrlData {
  /** Address in WhatsApp. */
  jid: string;
  type?: 'image' | 'preview';
  timeoutMs?: number;
}

export type BaileysProfilePictureUrlAnswer = unknown;

export interface BaileysAssertSessionsData {
  /** Addresses in WhatsApp. */
  jids: string[];
}

export type BaileysAssertSessionsAnswer = unknown;

export interface BaileysCreateParticipantNodesData {
  /** Addresses in WhatsApp. */
  jids: string[];
  message: Record<string, unknown>;
  extraAttrs?: Record<string, unknown>;
}

export type BaileysCreateParticipantNodesAnswer = unknown;

export interface BaileysGetUSyncDevicesData {
  /** Addresses in WhatsApp. */
  jids: string[];
  useCache?: boolean;
  ignoreZeroDevices?: boolean;
}

export type BaileysGetUSyncDevicesAnswer = unknown;

export type BaileysGenerateMessageTagAnswer = unknown;

export interface BaileysSendNodeData {
  /** The node: `tag`, `attrs` and `content`. */
  stanza: Record<string, unknown>;
}

export type BaileysSendNodeAnswer = unknown;

export interface BaileysSignalRepositoryDecryptMessageData {
  /** Address in WhatsApp. */
  jid: string;
  type: 'pkmsg' | 'msg';
  /** In base64. */
  ciphertext: string;
}

export type BaileysSignalRepositoryDecryptMessageAnswer = unknown;

export type BaileysGetAuthStateAnswer = unknown;

export interface EventsSetWebhookData {
  webhook: {
    enabled: boolean;
    url: string;
    /** Headers that go with every event. */
    headers?: Record<string, unknown>;
    /** Send each event to its own path after the URL. */
    byEvents?: boolean;
    /** Put the files inside the event. In instances of kind `EVOLUTION`, only the ones you send, when the server has no S3. */
    base64?: boolean;
    /** Which events to send. */
    events?: Array<
      | 'APPLICATION_STARTUP'
      | 'QRCODE_UPDATED'
      | 'MESSAGES_SET'
      | 'MESSAGES_UPSERT'
      | 'MESSAGES_EDITED'
      | 'MESSAGES_UPDATE'
      | 'MESSAGES_DELETE'
      | 'SEND_MESSAGE'
      | 'SEND_MESSAGE_UPDATE'
      | 'CONTACTS_SET'
      | 'CONTACTS_UPSERT'
      | 'CONTACTS_UPDATE'
      | 'PRESENCE_UPDATE'
      | 'CHATS_SET'
      | 'CHATS_UPSERT'
      | 'CHATS_UPDATE'
      | 'CHATS_DELETE'
      | 'GROUPS_UPSERT'
      | 'GROUPS_UPDATE'
      | 'GROUP_PARTICIPANTS_UPDATE'
      | 'GROUP_JOIN_REQUEST'
      | 'ACCOUNT_LIMITS_UPDATE'
      | 'CONNECTION_UPDATE'
      | 'LABELS_EDIT'
      | 'LABELS_ASSOCIATION'
      | 'CALL'
      | 'TYPEBOT_START'
      | 'TYPEBOT_CHANGE_STATUS'
      | 'MESSAGING_HISTORY_SET'
      | 'REMOVE_INSTANCE'
      | 'LOGOUT_INSTANCE'
      | 'INSTANCE_CREATE'
      | 'INSTANCE_DELETE'
      | 'STATUS_INSTANCE'
      | 'GROUP_UPDATE'
    >;
  };
}

export interface EventsSetWebhookAnswer {
  id?: string | null;
  url?: string | null;
  headers?: unknown;
  enabled?: boolean | null;
  events?: string[] | null;
  webhookByEvents?: boolean | null;
  webhookBase64?: boolean | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
}

export type EventsFindWebhookAnswer = {
  id?: string | null;
  url?: string | null;
  headers?: unknown;
  enabled?: boolean | null;
  events?: string[] | null;
  webhookByEvents?: boolean | null;
  webhookBase64?: boolean | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
} | null;

export interface EventsSetWebsocketData {
  websocket: {
    enabled: boolean;
    /** Which events to send. */
    events?: Array<
      | 'APPLICATION_STARTUP'
      | 'QRCODE_UPDATED'
      | 'MESSAGES_SET'
      | 'MESSAGES_UPSERT'
      | 'MESSAGES_EDITED'
      | 'MESSAGES_UPDATE'
      | 'MESSAGES_DELETE'
      | 'SEND_MESSAGE'
      | 'SEND_MESSAGE_UPDATE'
      | 'CONTACTS_SET'
      | 'CONTACTS_UPSERT'
      | 'CONTACTS_UPDATE'
      | 'PRESENCE_UPDATE'
      | 'CHATS_SET'
      | 'CHATS_UPSERT'
      | 'CHATS_UPDATE'
      | 'CHATS_DELETE'
      | 'GROUPS_UPSERT'
      | 'GROUPS_UPDATE'
      | 'GROUP_PARTICIPANTS_UPDATE'
      | 'GROUP_JOIN_REQUEST'
      | 'ACCOUNT_LIMITS_UPDATE'
      | 'CONNECTION_UPDATE'
      | 'LABELS_EDIT'
      | 'LABELS_ASSOCIATION'
      | 'CALL'
      | 'TYPEBOT_START'
      | 'TYPEBOT_CHANGE_STATUS'
      | 'MESSAGING_HISTORY_SET'
      | 'REMOVE_INSTANCE'
      | 'LOGOUT_INSTANCE'
      | 'INSTANCE_CREATE'
      | 'INSTANCE_DELETE'
      | 'STATUS_INSTANCE'
      | 'GROUP_UPDATE'
    >;
  };
}

export type EventsSetWebsocketAnswer =
  | {
      id?: string | null;
      enabled?: boolean | null;
      events?: string[] | null;
      createdAt?: string | null;
      updatedAt?: string | null;
      instanceId?: string | null;
      [field: string]: unknown;
    }
  | undefined;

export type EventsFindWebsocketAnswer =
  | {
      id?: string | null;
      enabled?: boolean | null;
      events?: string[] | null;
      createdAt?: string | null;
      updatedAt?: string | null;
      instanceId?: string | null;
      [field: string]: unknown;
    }
  | null
  | undefined;

export interface EventsSetRabbitmqData {
  rabbitmq: {
    enabled: boolean;
    /** Which events to send. */
    events?: Array<
      | 'APPLICATION_STARTUP'
      | 'QRCODE_UPDATED'
      | 'MESSAGES_SET'
      | 'MESSAGES_UPSERT'
      | 'MESSAGES_EDITED'
      | 'MESSAGES_UPDATE'
      | 'MESSAGES_DELETE'
      | 'SEND_MESSAGE'
      | 'SEND_MESSAGE_UPDATE'
      | 'CONTACTS_SET'
      | 'CONTACTS_UPSERT'
      | 'CONTACTS_UPDATE'
      | 'PRESENCE_UPDATE'
      | 'CHATS_SET'
      | 'CHATS_UPSERT'
      | 'CHATS_UPDATE'
      | 'CHATS_DELETE'
      | 'GROUPS_UPSERT'
      | 'GROUPS_UPDATE'
      | 'GROUP_PARTICIPANTS_UPDATE'
      | 'GROUP_JOIN_REQUEST'
      | 'ACCOUNT_LIMITS_UPDATE'
      | 'CONNECTION_UPDATE'
      | 'LABELS_EDIT'
      | 'LABELS_ASSOCIATION'
      | 'CALL'
      | 'TYPEBOT_START'
      | 'TYPEBOT_CHANGE_STATUS'
      | 'MESSAGING_HISTORY_SET'
      | 'REMOVE_INSTANCE'
      | 'LOGOUT_INSTANCE'
      | 'INSTANCE_CREATE'
      | 'INSTANCE_DELETE'
      | 'STATUS_INSTANCE'
      | 'GROUP_UPDATE'
    >;
  };
}

export type EventsSetRabbitmqAnswer = unknown;

export type EventsFindRabbitmqAnswer = unknown;

export interface EventsSetNatsData {
  nats: {
    enabled: boolean;
    /** Which events to send. */
    events?: Array<
      | 'APPLICATION_STARTUP'
      | 'QRCODE_UPDATED'
      | 'MESSAGES_SET'
      | 'MESSAGES_UPSERT'
      | 'MESSAGES_EDITED'
      | 'MESSAGES_UPDATE'
      | 'MESSAGES_DELETE'
      | 'SEND_MESSAGE'
      | 'SEND_MESSAGE_UPDATE'
      | 'CONTACTS_SET'
      | 'CONTACTS_UPSERT'
      | 'CONTACTS_UPDATE'
      | 'PRESENCE_UPDATE'
      | 'CHATS_SET'
      | 'CHATS_UPSERT'
      | 'CHATS_UPDATE'
      | 'CHATS_DELETE'
      | 'GROUPS_UPSERT'
      | 'GROUPS_UPDATE'
      | 'GROUP_PARTICIPANTS_UPDATE'
      | 'GROUP_JOIN_REQUEST'
      | 'ACCOUNT_LIMITS_UPDATE'
      | 'CONNECTION_UPDATE'
      | 'LABELS_EDIT'
      | 'LABELS_ASSOCIATION'
      | 'CALL'
      | 'TYPEBOT_START'
      | 'TYPEBOT_CHANGE_STATUS'
      | 'MESSAGING_HISTORY_SET'
      | 'REMOVE_INSTANCE'
      | 'LOGOUT_INSTANCE'
      | 'INSTANCE_CREATE'
      | 'INSTANCE_DELETE'
      | 'STATUS_INSTANCE'
      | 'GROUP_UPDATE'
    >;
  };
}

export type EventsSetNatsAnswer = unknown;

export type EventsFindNatsAnswer = unknown;

export interface EventsSetPusherData {
  pusher: {
    enabled: boolean;
    appId: string;
    key: string;
    secret: string;
    cluster: string;
    useTLS: boolean;
    /** Which events to send. */
    events?: Array<
      | 'APPLICATION_STARTUP'
      | 'QRCODE_UPDATED'
      | 'MESSAGES_SET'
      | 'MESSAGES_UPSERT'
      | 'MESSAGES_EDITED'
      | 'MESSAGES_UPDATE'
      | 'MESSAGES_DELETE'
      | 'SEND_MESSAGE'
      | 'SEND_MESSAGE_UPDATE'
      | 'CONTACTS_SET'
      | 'CONTACTS_UPSERT'
      | 'CONTACTS_UPDATE'
      | 'PRESENCE_UPDATE'
      | 'CHATS_SET'
      | 'CHATS_UPSERT'
      | 'CHATS_UPDATE'
      | 'CHATS_DELETE'
      | 'GROUPS_UPSERT'
      | 'GROUPS_UPDATE'
      | 'GROUP_PARTICIPANTS_UPDATE'
      | 'GROUP_JOIN_REQUEST'
      | 'ACCOUNT_LIMITS_UPDATE'
      | 'CONNECTION_UPDATE'
      | 'LABELS_EDIT'
      | 'LABELS_ASSOCIATION'
      | 'CALL'
      | 'TYPEBOT_START'
      | 'TYPEBOT_CHANGE_STATUS'
      | 'MESSAGING_HISTORY_SET'
      | 'REMOVE_INSTANCE'
      | 'LOGOUT_INSTANCE'
      | 'INSTANCE_CREATE'
      | 'INSTANCE_DELETE'
      | 'STATUS_INSTANCE'
      | 'GROUP_UPDATE'
    >;
  };
}

export interface EventsSetPusherAnswer {
  id?: string | null;
  enabled?: boolean | null;
  appId?: string | null;
  key?: string | null;
  secret?: string | null;
  cluster?: string | null;
  useTLS?: boolean | null;
  events?: string[] | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
}

export type EventsFindPusherAnswer = unknown;

export interface EventsSetSqsData {
  sqs: {
    enabled: boolean;
    /** Which events to send. */
    events?: Array<
      | 'APPLICATION_STARTUP'
      | 'QRCODE_UPDATED'
      | 'MESSAGES_SET'
      | 'MESSAGES_UPSERT'
      | 'MESSAGES_EDITED'
      | 'MESSAGES_UPDATE'
      | 'MESSAGES_DELETE'
      | 'SEND_MESSAGE'
      | 'SEND_MESSAGE_UPDATE'
      | 'CONTACTS_SET'
      | 'CONTACTS_UPSERT'
      | 'CONTACTS_UPDATE'
      | 'PRESENCE_UPDATE'
      | 'CHATS_SET'
      | 'CHATS_UPSERT'
      | 'CHATS_UPDATE'
      | 'CHATS_DELETE'
      | 'GROUPS_UPSERT'
      | 'GROUPS_UPDATE'
      | 'GROUP_PARTICIPANTS_UPDATE'
      | 'GROUP_JOIN_REQUEST'
      | 'ACCOUNT_LIMITS_UPDATE'
      | 'CONNECTION_UPDATE'
      | 'LABELS_EDIT'
      | 'LABELS_ASSOCIATION'
      | 'CALL'
      | 'TYPEBOT_START'
      | 'TYPEBOT_CHANGE_STATUS'
      | 'MESSAGING_HISTORY_SET'
      | 'REMOVE_INSTANCE'
      | 'LOGOUT_INSTANCE'
      | 'INSTANCE_CREATE'
      | 'INSTANCE_DELETE'
      | 'STATUS_INSTANCE'
      | 'GROUP_UPDATE'
    >;
  };
}

export type EventsSetSqsAnswer = unknown;

export type EventsFindSqsAnswer = unknown;

export interface EventsSetKafkaData {
  kafka: {
    enabled: boolean;
    /** Which events to send. */
    events?: Array<
      | 'APPLICATION_STARTUP'
      | 'QRCODE_UPDATED'
      | 'MESSAGES_SET'
      | 'MESSAGES_UPSERT'
      | 'MESSAGES_EDITED'
      | 'MESSAGES_UPDATE'
      | 'MESSAGES_DELETE'
      | 'SEND_MESSAGE'
      | 'SEND_MESSAGE_UPDATE'
      | 'CONTACTS_SET'
      | 'CONTACTS_UPSERT'
      | 'CONTACTS_UPDATE'
      | 'PRESENCE_UPDATE'
      | 'CHATS_SET'
      | 'CHATS_UPSERT'
      | 'CHATS_UPDATE'
      | 'CHATS_DELETE'
      | 'GROUPS_UPSERT'
      | 'GROUPS_UPDATE'
      | 'GROUP_PARTICIPANTS_UPDATE'
      | 'GROUP_JOIN_REQUEST'
      | 'ACCOUNT_LIMITS_UPDATE'
      | 'CONNECTION_UPDATE'
      | 'LABELS_EDIT'
      | 'LABELS_ASSOCIATION'
      | 'CALL'
      | 'TYPEBOT_START'
      | 'TYPEBOT_CHANGE_STATUS'
      | 'MESSAGING_HISTORY_SET'
      | 'REMOVE_INSTANCE'
      | 'LOGOUT_INSTANCE'
      | 'INSTANCE_CREATE'
      | 'INSTANCE_DELETE'
      | 'STATUS_INSTANCE'
      | 'GROUP_UPDATE'
    >;
  };
}

export type EventsSetKafkaAnswer = unknown;

export type EventsFindKafkaAnswer = unknown;

export interface EvolutionBotCreateData {
  enabled: boolean;
  apiUrl: string;
  /** `keyword`: the text matches. `advanced`: a condition. `all`: any message that no other trigger takes, and `none` does the same. */
  triggerType: 'all' | 'keyword' | 'none' | 'advanced';
  description?: string;
  apiKey?: string;
  /** How the text is compared with `triggerValue`. */
  triggerOperator?: 'equals' | 'contains' | 'startsWith' | 'endsWith' | 'regex';
  /** Text, or condition, that wakes the bot. Up to 10,000 characters, or 500 if `triggerOperator` is `regex`. */
  triggerValue?: string;
  /** Minutes without messages after which the conversation ends. `0` is never. */
  expire?: number;
  /** Text with which the person ends the conversation. */
  keywordFinish?: string;
  /** Pause before each message, in milliseconds. */
  delayMessage?: number;
  /** Messages sent from the account also wake the bot. */
  listeningFromMe?: boolean;
  /** Pause the bot when someone writes from the account. */
  stopBotFromMe?: boolean;
  /** Keep a conversation that expires or is closed, instead of deleting it. */
  keepOpen?: boolean;
  /** Seconds to wait for more messages, to answer them together. */
  debounceTime?: number;
  /** Chats that bots do not answer. `@g.us` is all groups and `@s.whatsapp.net` all people. */
  ignoreJids?: string[];
  /** Send each paragraph as a message. */
  splitMessages?: boolean;
  /** Pause per character between those messages, in milliseconds. */
  timePerChar?: number;
}

export interface EvolutionBotCreateAnswer {
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  apiUrl?: string | null;
  apiKey?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  ignoreJids?: unknown;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
}

export type EvolutionBotFindAnswer = Array<{
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  apiUrl?: string | null;
  apiKey?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  ignoreJids?: unknown;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
}>;

export type EvolutionBotFetchAnswer = {
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  apiUrl?: string | null;
  apiKey?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  ignoreJids?: unknown;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
} | null;

export interface EvolutionBotUpdateData {
  enabled: boolean;
  apiUrl: string;
  /** `keyword`: the text matches. `advanced`: a condition. `all`: any message that no other trigger takes, and `none` does the same. */
  triggerType: 'all' | 'keyword' | 'none' | 'advanced';
  description?: string;
  apiKey?: string;
  /** How the text is compared with `triggerValue`. */
  triggerOperator?: 'equals' | 'contains' | 'startsWith' | 'endsWith' | 'regex';
  /** Text, or condition, that wakes the bot. Up to 10,000 characters, or 500 if `triggerOperator` is `regex`. */
  triggerValue?: string;
  /** Minutes without messages after which the conversation ends. `0` is never. */
  expire?: number;
  /** Text with which the person ends the conversation. */
  keywordFinish?: string;
  /** Pause before each message, in milliseconds. */
  delayMessage?: number;
  /** Messages sent from the account also wake the bot. */
  listeningFromMe?: boolean;
  /** Pause the bot when someone writes from the account. */
  stopBotFromMe?: boolean;
  /** Keep a conversation that expires or is closed, instead of deleting it. */
  keepOpen?: boolean;
  /** Seconds to wait for more messages, to answer them together. */
  debounceTime?: number;
  /** Chats that bots do not answer. `@g.us` is all groups and `@s.whatsapp.net` all people. */
  ignoreJids?: string[];
  /** Send each paragraph as a message. */
  splitMessages?: boolean;
  /** Pause per character between those messages, in milliseconds. */
  timePerChar?: number;
}

export interface EvolutionBotUpdateAnswer {
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  apiUrl?: string | null;
  apiKey?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  ignoreJids?: unknown;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
}

export interface EvolutionBotDeleteAnswer {
  bot?: {
    id?: string | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface EvolutionBotSettingsData {
  /** Minutes without messages after which the conversation ends. `0` is never. */
  expire: number;
  /** Text with which the person ends the conversation. */
  keywordFinish: string;
  /** Pause before each message, in milliseconds. */
  delayMessage: number;
  /** Messages sent from the account also wake the bot. */
  listeningFromMe: boolean;
  /** Pause the bot when someone writes from the account. */
  stopBotFromMe: boolean;
  /** Keep a conversation that expires or is closed, instead of deleting it. */
  keepOpen: boolean;
  /** Seconds to wait for more messages, to answer them together. */
  debounceTime: number;
  /** Chats that bots do not answer. `@g.us` is all groups and `@s.whatsapp.net` all people. */
  ignoreJids: string[];
  /** Send each paragraph as a message. */
  splitMessages: boolean;
  /** Pause per character between those messages, in milliseconds. */
  timePerChar: number;
  /** Id of the bot that answers when no trigger matches. Empty, none does. */
  fallbackId?: string;
}

export interface EvolutionBotSettingsAnswer {
  id?: string | null;
  expire?: number | null;
  keywordFinish?: string | null;
  delayMessage?: number | null;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: number | null;
  ignoreJids?: string[] | null;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  botIdFallback?: unknown;
  instanceId?: string | null;
  fallbackId?: unknown;
  [field: string]: unknown;
}

export interface EvolutionBotFetchSettingsAnswer {
  id?: string | null;
  expire?: number | null;
  keywordFinish?: string | null;
  delayMessage?: number | null;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: number | null;
  ignoreJids?: string[] | null;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  botIdFallback?: unknown;
  instanceId?: string | null;
  Fallback?: unknown;
  fallbackId?: unknown;
  fallback?: unknown;
  [field: string]: unknown;
}

export interface EvolutionBotChangeStatusData {
  /** Address of the chat. */
  remoteJid: string;
  status: 'opened' | 'closed' | 'paused' | 'delete';
  /** Do not send an answer that was on its way. */
  stopReply?: boolean;
}

export interface EvolutionBotChangeStatusAnswer {
  bot?: {
    instanceName?: string | null;
    bot?: {
      remoteJid?: string | null;
      status?: string | null;
      session?: {
        count?: number | null;
        [field: string]: unknown;
      } | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface EvolutionBotFetchSessionsData {
  /** Only the ones of this chat, by its full address. */
  remoteJid?: string;
}

export type EvolutionBotFetchSessionsAnswer = unknown;

export interface EvolutionBotIgnoreJidData {
  /** Address of the chat. */
  remoteJid: string;
  action: 'add' | 'remove';
}

export interface EvolutionBotIgnoreJidAnswer {
  ignoreJids?: string[] | null;
  [field: string]: unknown;
}

export interface ChatwootSetData {
  enabled: boolean;
  accountId: string;
  token: string;
  url: string;
  /** Put the name of the agent before each message. */
  signMsg: boolean;
  /** Go on with the last conversation of the contact instead of opening another. */
  reopenConversation: boolean;
  /** New conversations start as pending. */
  conversationPending: boolean;
  /** What separates that name from the message. */
  signDelimiter?: string | null;
  /** Name of the inbox. Without it, the one of the instance. */
  nameInbox?: string | null;
  /** Create the inbox. */
  autoCreate?: boolean;
  /** Put a secret in the address that Chatwoot calls. */
  secureWebhook?: boolean;
  importContacts?: boolean;
  /** Treat Brazilian numbers with and without the ninth digit as the same person. */
  mergeBrazilContacts?: boolean;
  importMessages?: boolean;
  /** How many days back to bring messages from. */
  daysLimitImportMessages?: number;
  /** Chats that do not go to Chatwoot. `@g.us` is all groups and `@s.whatsapp.net` all people. */
  ignoreJids?: string[];
  /** Name of the contact that gives notices. */
  organization?: string;
  /** URL of its picture. */
  logo?: string;
}

export interface ChatwootSetAnswer {
  enabled?: boolean | null;
  accountId?: string | null;
  token?: string | null;
  url?: string | null;
  signMsg?: boolean | null;
  reopenConversation?: boolean | null;
  conversationPending?: boolean | null;
  nameInbox?: string | null;
  autoCreate?: boolean | null;
  webhook_url?: string | null;
  [field: string]: unknown;
}

export interface ChatwootFindAnswer {
  enabled?: boolean | null;
  accountId?: string | null;
  token?: string | null;
  url?: string | null;
  nameInbox?: string | null;
  signMsg?: boolean | null;
  signDelimiter?: unknown;
  reopenConversation?: boolean | null;
  conversationPending?: boolean | null;
  mergeBrazilContacts?: boolean | null;
  importContacts?: boolean | null;
  importMessages?: boolean | null;
  daysLimitImportMessages?: unknown;
  organization?: unknown;
  logo?: unknown;
  ignoreJids?: unknown[] | null;
  webhook_url?: string | null;
  [field: string]: unknown;
}

export interface TypebotCreateData {
  enabled: boolean;
  url: string;
  typebot: string;
  /** `keyword`: the text matches. `advanced`: a condition. `all`: any message that no other trigger takes, and `none` does the same. */
  triggerType: 'all' | 'keyword' | 'none' | 'advanced';
  description?: string;
  /** How the text is compared with `triggerValue`. */
  triggerOperator?: 'equals' | 'contains' | 'startsWith' | 'endsWith' | 'regex';
  /** Text, or condition, that wakes the bot. Up to 10,000 characters, or 500 if `triggerOperator` is `regex`. */
  triggerValue?: string;
  /** Minutes without messages after which the conversation ends. `0` is never. */
  expire?: number;
  /** Text with which the person ends the conversation. */
  keywordFinish?: string;
  /** Pause before each message, in milliseconds. */
  delayMessage?: number;
  /** Answer to a message the bot cannot read. Only Typebot uses it. */
  unknownMessage?: string;
  /** Messages sent from the account also wake the bot. */
  listeningFromMe?: boolean;
  /** Pause the bot when someone writes from the account. */
  stopBotFromMe?: boolean;
  /** Chats that bots do not answer. `@g.us` is all groups and `@s.whatsapp.net` all people. */
  ignoreJids?: string[];
  /** Keep a conversation that expires or is closed, instead of deleting it. */
  keepOpen?: boolean;
  /** Seconds to wait for more messages, to answer them together. */
  debounceTime?: number;
}

export interface TypebotCreateAnswer {
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  url?: string | null;
  typebot?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  createdAt?: string | null;
  updatedAt?: string | null;
  ignoreJids?: unknown;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  instanceId?: string | null;
  [field: string]: unknown;
}

export type TypebotFindAnswer = Array<{
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  url?: string | null;
  typebot?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  createdAt?: string | null;
  updatedAt?: string | null;
  ignoreJids?: unknown;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  instanceId?: string | null;
  [field: string]: unknown;
}>;

export type TypebotFetchAnswer = {
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  url?: string | null;
  typebot?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  createdAt?: string | null;
  updatedAt?: string | null;
  ignoreJids?: unknown;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  instanceId?: string | null;
  [field: string]: unknown;
} | null;

export interface TypebotUpdateData {
  enabled: boolean;
  url: string;
  typebot: string;
  /** `keyword`: the text matches. `advanced`: a condition. `all`: any message that no other trigger takes, and `none` does the same. */
  triggerType: 'all' | 'keyword' | 'none' | 'advanced';
  description?: string;
  /** How the text is compared with `triggerValue`. */
  triggerOperator?: 'equals' | 'contains' | 'startsWith' | 'endsWith' | 'regex';
  /** Text, or condition, that wakes the bot. Up to 10,000 characters, or 500 if `triggerOperator` is `regex`. */
  triggerValue?: string;
  /** Minutes without messages after which the conversation ends. `0` is never. */
  expire?: number;
  /** Text with which the person ends the conversation. */
  keywordFinish?: string;
  /** Pause before each message, in milliseconds. */
  delayMessage?: number;
  /** Answer to a message the bot cannot read. Only Typebot uses it. */
  unknownMessage?: string;
  /** Messages sent from the account also wake the bot. */
  listeningFromMe?: boolean;
  /** Pause the bot when someone writes from the account. */
  stopBotFromMe?: boolean;
  /** Chats that bots do not answer. `@g.us` is all groups and `@s.whatsapp.net` all people. */
  ignoreJids?: string[];
  /** Keep a conversation that expires or is closed, instead of deleting it. */
  keepOpen?: boolean;
  /** Seconds to wait for more messages, to answer them together. */
  debounceTime?: number;
}

export interface TypebotUpdateAnswer {
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  url?: string | null;
  typebot?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  createdAt?: string | null;
  updatedAt?: string | null;
  ignoreJids?: unknown;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  instanceId?: string | null;
  [field: string]: unknown;
}

export interface TypebotDeleteAnswer {
  bot?: {
    id?: string | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface TypebotSettingsData {
  /** Minutes without messages after which the conversation ends. `0` is never. */
  expire: number;
  /** Text with which the person ends the conversation. */
  keywordFinish: string;
  /** Pause before each message, in milliseconds. */
  delayMessage: number;
  /** Messages sent from the account also wake the bot. */
  listeningFromMe: boolean;
  /** Pause the bot when someone writes from the account. */
  stopBotFromMe: boolean;
  /** Answer to a message the bot cannot read. Only Typebot uses it. */
  unknownMessage?: string;
  /** Keep a conversation that expires or is closed, instead of deleting it. */
  keepOpen?: boolean;
  /** Seconds to wait for more messages, to answer them together. */
  debounceTime?: number;
  /** Chats that bots do not answer. `@g.us` is all groups and `@s.whatsapp.net` all people. */
  ignoreJids?: string[];
  /** Id of the bot that answers when no trigger matches. Empty, none does. */
  fallbackId?: string;
}

export interface TypebotSettingsAnswer {
  id?: string | null;
  expire?: number | null;
  keywordFinish?: string | null;
  delayMessage?: number | null;
  unknownMessage?: string | null;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: number | null;
  typebotIdFallback?: unknown;
  ignoreJids?: string[] | null;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  fallbackId?: unknown;
  [field: string]: unknown;
}

export interface TypebotFetchSettingsAnswer {
  id?: string | null;
  expire?: number | null;
  keywordFinish?: string | null;
  delayMessage?: number | null;
  unknownMessage?: string | null;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: number | null;
  typebotIdFallback?: unknown;
  ignoreJids?: string[] | null;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  Fallback?: unknown;
  fallbackId?: unknown;
  fallback?: unknown;
  [field: string]: unknown;
}

export interface TypebotStartData {
  /** Address of the chat. */
  remoteJid: string;
  url: string;
  typebot: string;
  startSession?: boolean;
  /** Values for the variables of the flow. */
  variables?: Array<{
    name?: string;
    value?: string;
  }>;
}

export type TypebotStartAnswer = unknown;

export interface TypebotChangeStatusData {
  /** Address of the chat. */
  remoteJid: string;
  status: 'opened' | 'closed' | 'paused' | 'delete';
  /** Do not send an answer that was on its way. */
  stopReply?: boolean;
}

export interface TypebotChangeStatusAnswer {
  bot?: {
    instanceName?: string | null;
    bot?: {
      remoteJid?: string | null;
      status?: string | null;
      session?: {
        count?: number | null;
        [field: string]: unknown;
      } | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface TypebotFetchSessionsData {
  /** Only the ones of this chat, by its full address. */
  remoteJid?: string;
}

export type TypebotFetchSessionsAnswer = unknown;

export interface TypebotIgnoreJidData {
  /** Address of the chat. */
  remoteJid: string;
  action: 'add' | 'remove';
}

export interface TypebotIgnoreJidAnswer {
  ignoreJids?: string[] | null;
  [field: string]: unknown;
}

export interface OpenaiCreateCredsData {
  name: string;
  apiKey: string;
}

export interface OpenaiCreateCredsAnswer {
  id?: string | null;
  name?: string | null;
  apiKey?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
}

export type OpenaiFindCredsAnswer = unknown;

export interface OpenaiDeleteCredsAnswer {
  openaiCreds?: {
    id?: string | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface OpenaiCreateData {
  enabled: boolean;
  /** Id of the saved key of OpenAI. */
  openaiCredsId: string;
  botType: 'assistant' | 'chatCompletion';
  /** `keyword`: the text matches. `advanced`: a condition. `all`: any message that no other trigger takes, and `none` does the same. */
  triggerType: 'all' | 'keyword' | 'none' | 'advanced';
  description?: string;
  assistantId?: string;
  /** URL that runs the functions the assistant asks for. */
  functionUrl?: string;
  model?: string;
  systemMessages?: string[];
  assistantMessages?: string[];
  userMessages?: string[];
  maxTokens?: number;
  /** How the text is compared with `triggerValue`. */
  triggerOperator?: 'equals' | 'contains' | 'startsWith' | 'endsWith' | 'regex';
  /** Text, or condition, that wakes the bot. Up to 10,000 characters, or 500 if `triggerOperator` is `regex`. */
  triggerValue?: string;
  /** Minutes without messages after which the conversation ends. `0` is never. */
  expire?: number;
  /** Text with which the person ends the conversation. */
  keywordFinish?: string;
  /** Pause before each message, in milliseconds. */
  delayMessage?: number;
  /** Messages sent from the account also wake the bot. */
  listeningFromMe?: boolean;
  /** Pause the bot when someone writes from the account. */
  stopBotFromMe?: boolean;
  /** Keep a conversation that expires or is closed, instead of deleting it. */
  keepOpen?: boolean;
  /** Seconds to wait for more messages, to answer them together. */
  debounceTime?: number;
  /** Chats that bots do not answer. `@g.us` is all groups and `@s.whatsapp.net` all people. */
  ignoreJids?: string[];
  /** Send each paragraph as a message. */
  splitMessages?: boolean;
  /** Pause per character between those messages, in milliseconds. */
  timePerChar?: number;
}

export interface OpenaiCreateAnswer {
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  botType?: string | null;
  assistantId?: unknown;
  functionUrl?: unknown;
  model?: string | null;
  systemMessages?: string[] | null;
  assistantMessages?: unknown;
  userMessages?: unknown;
  maxTokens?: number | null;
  expire?: number | null;
  keywordFinish?: string | null;
  delayMessage?: number | null;
  unknownMessage?: string | null;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: number | null;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  ignoreJids?: unknown;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  openaiCredsId?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
}

export type OpenaiFindAnswer = Array<{
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  botType?: string | null;
  assistantId?: unknown;
  functionUrl?: unknown;
  model?: string | null;
  systemMessages?: string[] | null;
  assistantMessages?: unknown;
  userMessages?: unknown;
  maxTokens?: number | null;
  expire?: number | null;
  keywordFinish?: string | null;
  delayMessage?: number | null;
  unknownMessage?: string | null;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: number | null;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  ignoreJids?: unknown;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  openaiCredsId?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
}>;

export type OpenaiFetchAnswer = {
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  botType?: string | null;
  assistantId?: unknown;
  functionUrl?: unknown;
  model?: string | null;
  systemMessages?: string[] | null;
  assistantMessages?: unknown;
  userMessages?: unknown;
  maxTokens?: number | null;
  expire?: number | null;
  keywordFinish?: string | null;
  delayMessage?: number | null;
  unknownMessage?: string | null;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: number | null;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  ignoreJids?: unknown;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  openaiCredsId?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
} | null;

export interface OpenaiUpdateData {
  enabled: boolean;
  /** Id of the saved key of OpenAI. */
  openaiCredsId: string;
  botType: 'assistant' | 'chatCompletion';
  /** `keyword`: the text matches. `advanced`: a condition. `all`: any message that no other trigger takes, and `none` does the same. */
  triggerType: 'all' | 'keyword' | 'none' | 'advanced';
  description?: string;
  assistantId?: string;
  /** URL that runs the functions the assistant asks for. */
  functionUrl?: string;
  model?: string;
  systemMessages?: string[];
  assistantMessages?: string[];
  userMessages?: string[];
  maxTokens?: number;
  /** How the text is compared with `triggerValue`. */
  triggerOperator?: 'equals' | 'contains' | 'startsWith' | 'endsWith' | 'regex';
  /** Text, or condition, that wakes the bot. Up to 10,000 characters, or 500 if `triggerOperator` is `regex`. */
  triggerValue?: string;
  /** Minutes without messages after which the conversation ends. `0` is never. */
  expire?: number;
  /** Text with which the person ends the conversation. */
  keywordFinish?: string;
  /** Pause before each message, in milliseconds. */
  delayMessage?: number;
  /** Messages sent from the account also wake the bot. */
  listeningFromMe?: boolean;
  /** Pause the bot when someone writes from the account. */
  stopBotFromMe?: boolean;
  /** Keep a conversation that expires or is closed, instead of deleting it. */
  keepOpen?: boolean;
  /** Seconds to wait for more messages, to answer them together. */
  debounceTime?: number;
  /** Chats that bots do not answer. `@g.us` is all groups and `@s.whatsapp.net` all people. */
  ignoreJids?: string[];
  /** Send each paragraph as a message. */
  splitMessages?: boolean;
  /** Pause per character between those messages, in milliseconds. */
  timePerChar?: number;
}

export interface OpenaiUpdateAnswer {
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  botType?: string | null;
  assistantId?: unknown;
  functionUrl?: unknown;
  model?: string | null;
  systemMessages?: string[] | null;
  assistantMessages?: unknown;
  userMessages?: unknown;
  maxTokens?: number | null;
  expire?: number | null;
  keywordFinish?: string | null;
  delayMessage?: number | null;
  unknownMessage?: string | null;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: number | null;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  ignoreJids?: unknown;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  openaiCredsId?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
}

export interface OpenaiDeleteAnswer {
  bot?: {
    id?: string | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface OpenaiSettingsData {
  /** Id of the saved key of OpenAI. */
  openaiCredsId: string;
  /** Minutes without messages after which the conversation ends. `0` is never. */
  expire: number;
  /** Text with which the person ends the conversation. */
  keywordFinish: string;
  /** Pause before each message, in milliseconds. */
  delayMessage: number;
  /** Messages sent from the account also wake the bot. */
  listeningFromMe: boolean;
  /** Pause the bot when someone writes from the account. */
  stopBotFromMe: boolean;
  /** Keep a conversation that expires or is closed, instead of deleting it. */
  keepOpen: boolean;
  /** Seconds to wait for more messages, to answer them together. */
  debounceTime: number;
  /** Chats that bots do not answer. `@g.us` is all groups and `@s.whatsapp.net` all people. */
  ignoreJids: string[];
  /** Turn voice notes into text. */
  speechToText?: boolean;
  /** Send each paragraph as a message. */
  splitMessages?: boolean;
  /** Pause per character between those messages, in milliseconds. */
  timePerChar?: number;
  /** Id of the bot that answers when no trigger matches. Empty, none does. */
  fallbackId?: string;
}

export interface OpenaiSettingsAnswer {
  id?: string | null;
  expire?: number | null;
  keywordFinish?: string | null;
  delayMessage?: number | null;
  unknownMessage?: string | null;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: number | null;
  ignoreJids?: string[] | null;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  speechToText?: boolean | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  openaiCredsId?: string | null;
  openaiIdFallback?: unknown;
  instanceId?: string | null;
  fallbackId?: unknown;
  [field: string]: unknown;
}

export interface OpenaiFetchSettingsAnswer {
  id?: string | null;
  expire?: number | null;
  keywordFinish?: string | null;
  delayMessage?: number | null;
  unknownMessage?: string | null;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: number | null;
  ignoreJids?: string[] | null;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  speechToText?: boolean | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  openaiCredsId?: string | null;
  openaiIdFallback?: unknown;
  instanceId?: string | null;
  Fallback?: unknown;
  fallbackId?: unknown;
  fallback?: unknown;
  [field: string]: unknown;
}

export interface OpenaiChangeStatusData {
  /** Address of the chat. */
  remoteJid: string;
  status: 'opened' | 'closed' | 'paused' | 'delete';
  /** Do not send an answer that was on its way. */
  stopReply?: boolean;
}

export interface OpenaiChangeStatusAnswer {
  bot?: {
    instanceName?: string | null;
    bot?: {
      remoteJid?: string | null;
      status?: string | null;
      session?: {
        count?: number | null;
        [field: string]: unknown;
      } | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface OpenaiFetchSessionsData {
  /** Only the ones of this chat, by its full address. */
  remoteJid?: string;
}

export type OpenaiFetchSessionsAnswer = unknown;

export interface OpenaiIgnoreJidData {
  /** Address of the chat. */
  remoteJid: string;
  action: 'add' | 'remove';
}

export interface OpenaiIgnoreJidAnswer {
  ignoreJids?: string[] | null;
  [field: string]: unknown;
}

export interface OpenaiGetModelsData {
  /** Which key to use. Without it, the one of the settings. */
  openaiCredsId?: string;
}

export type OpenaiGetModelsAnswer = unknown;

export interface DifyCreateData {
  enabled: boolean;
  botType: 'chatBot' | 'textGenerator' | 'agent' | 'workflow';
  /** `keyword`: the text matches. `advanced`: a condition. `all`: any message that no other trigger takes, and `none` does the same. */
  triggerType: 'all' | 'keyword' | 'none' | 'advanced';
  description?: string;
  apiUrl?: string;
  apiKey?: string;
  /** How the text is compared with `triggerValue`. */
  triggerOperator?: 'equals' | 'contains' | 'startsWith' | 'endsWith' | 'regex';
  /** Text, or condition, that wakes the bot. Up to 10,000 characters, or 500 if `triggerOperator` is `regex`. */
  triggerValue?: string;
  /** Minutes without messages after which the conversation ends. `0` is never. */
  expire?: number;
  /** Text with which the person ends the conversation. */
  keywordFinish?: string;
  /** Pause before each message, in milliseconds. */
  delayMessage?: number;
  /** Messages sent from the account also wake the bot. */
  listeningFromMe?: boolean;
  /** Pause the bot when someone writes from the account. */
  stopBotFromMe?: boolean;
  /** Keep a conversation that expires or is closed, instead of deleting it. */
  keepOpen?: boolean;
  /** Seconds to wait for more messages, to answer them together. */
  debounceTime?: number;
  /** Chats that bots do not answer. `@g.us` is all groups and `@s.whatsapp.net` all people. */
  ignoreJids?: string[];
  /** Send each paragraph as a message. */
  splitMessages?: boolean;
  /** Pause per character between those messages, in milliseconds. */
  timePerChar?: number;
}

export interface DifyCreateAnswer {
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  botType?: string | null;
  apiUrl?: string | null;
  apiKey?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  ignoreJids?: unknown;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
}

export type DifyFindAnswer = Array<{
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  botType?: string | null;
  apiUrl?: string | null;
  apiKey?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  ignoreJids?: unknown;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
}>;

export type DifyFetchAnswer = {
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  botType?: string | null;
  apiUrl?: string | null;
  apiKey?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  ignoreJids?: unknown;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
} | null;

export interface DifyUpdateData {
  enabled: boolean;
  botType: 'chatBot' | 'textGenerator' | 'agent' | 'workflow';
  /** `keyword`: the text matches. `advanced`: a condition. `all`: any message that no other trigger takes, and `none` does the same. */
  triggerType: 'all' | 'keyword' | 'none' | 'advanced';
  description?: string;
  apiUrl?: string;
  apiKey?: string;
  /** How the text is compared with `triggerValue`. */
  triggerOperator?: 'equals' | 'contains' | 'startsWith' | 'endsWith' | 'regex';
  /** Text, or condition, that wakes the bot. Up to 10,000 characters, or 500 if `triggerOperator` is `regex`. */
  triggerValue?: string;
  /** Minutes without messages after which the conversation ends. `0` is never. */
  expire?: number;
  /** Text with which the person ends the conversation. */
  keywordFinish?: string;
  /** Pause before each message, in milliseconds. */
  delayMessage?: number;
  /** Messages sent from the account also wake the bot. */
  listeningFromMe?: boolean;
  /** Pause the bot when someone writes from the account. */
  stopBotFromMe?: boolean;
  /** Keep a conversation that expires or is closed, instead of deleting it. */
  keepOpen?: boolean;
  /** Seconds to wait for more messages, to answer them together. */
  debounceTime?: number;
  /** Chats that bots do not answer. `@g.us` is all groups and `@s.whatsapp.net` all people. */
  ignoreJids?: string[];
  /** Send each paragraph as a message. */
  splitMessages?: boolean;
  /** Pause per character between those messages, in milliseconds. */
  timePerChar?: number;
}

export interface DifyUpdateAnswer {
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  botType?: string | null;
  apiUrl?: string | null;
  apiKey?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  ignoreJids?: unknown;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
}

export interface DifyDeleteAnswer {
  bot?: {
    id?: string | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface DifySettingsData {
  /** Minutes without messages after which the conversation ends. `0` is never. */
  expire: number;
  /** Text with which the person ends the conversation. */
  keywordFinish: string;
  /** Pause before each message, in milliseconds. */
  delayMessage: number;
  /** Messages sent from the account also wake the bot. */
  listeningFromMe: boolean;
  /** Pause the bot when someone writes from the account. */
  stopBotFromMe: boolean;
  /** Keep a conversation that expires or is closed, instead of deleting it. */
  keepOpen: boolean;
  /** Seconds to wait for more messages, to answer them together. */
  debounceTime: number;
  /** Chats that bots do not answer. `@g.us` is all groups and `@s.whatsapp.net` all people. */
  ignoreJids: string[];
  /** Send each paragraph as a message. */
  splitMessages: boolean;
  /** Pause per character between those messages, in milliseconds. */
  timePerChar: number;
  /** Id of the bot that answers when no trigger matches. Empty, none does. */
  fallbackId?: string;
}

export interface DifySettingsAnswer {
  id?: string | null;
  expire?: number | null;
  keywordFinish?: string | null;
  delayMessage?: number | null;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: number | null;
  ignoreJids?: string[] | null;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  difyIdFallback?: unknown;
  instanceId?: string | null;
  fallbackId?: unknown;
  [field: string]: unknown;
}

export interface DifyFetchSettingsAnswer {
  id?: string | null;
  expire?: number | null;
  keywordFinish?: string | null;
  delayMessage?: number | null;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: number | null;
  ignoreJids?: string[] | null;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  difyIdFallback?: unknown;
  instanceId?: string | null;
  Fallback?: unknown;
  fallbackId?: unknown;
  fallback?: unknown;
  [field: string]: unknown;
}

export interface DifyChangeStatusData {
  /** Address of the chat. */
  remoteJid: string;
  status: 'opened' | 'closed' | 'paused' | 'delete';
  /** Do not send an answer that was on its way. */
  stopReply?: boolean;
}

export interface DifyChangeStatusAnswer {
  bot?: {
    instanceName?: string | null;
    bot?: {
      remoteJid?: string | null;
      status?: string | null;
      session?: {
        count?: number | null;
        [field: string]: unknown;
      } | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface DifyFetchSessionsData {
  /** Only the ones of this chat, by its full address. */
  remoteJid?: string;
}

export type DifyFetchSessionsAnswer = unknown;

export interface DifyIgnoreJidData {
  /** Address of the chat. */
  remoteJid: string;
  action: 'add' | 'remove';
}

export interface DifyIgnoreJidAnswer {
  ignoreJids?: string[] | null;
  [field: string]: unknown;
}

export interface FlowiseCreateData {
  enabled: boolean;
  apiUrl: string;
  /** `keyword`: the text matches. `advanced`: a condition. `all`: any message that no other trigger takes, and `none` does the same. */
  triggerType: 'all' | 'keyword' | 'none' | 'advanced';
  description?: string;
  apiKey?: string;
  /** How the text is compared with `triggerValue`. */
  triggerOperator?: 'equals' | 'contains' | 'startsWith' | 'endsWith' | 'regex';
  /** Text, or condition, that wakes the bot. Up to 10,000 characters, or 500 if `triggerOperator` is `regex`. */
  triggerValue?: string;
  /** Minutes without messages after which the conversation ends. `0` is never. */
  expire?: number;
  /** Text with which the person ends the conversation. */
  keywordFinish?: string;
  /** Pause before each message, in milliseconds. */
  delayMessage?: number;
  /** Messages sent from the account also wake the bot. */
  listeningFromMe?: boolean;
  /** Pause the bot when someone writes from the account. */
  stopBotFromMe?: boolean;
  /** Keep a conversation that expires or is closed, instead of deleting it. */
  keepOpen?: boolean;
  /** Seconds to wait for more messages, to answer them together. */
  debounceTime?: number;
  /** Chats that bots do not answer. `@g.us` is all groups and `@s.whatsapp.net` all people. */
  ignoreJids?: string[];
  /** Send each paragraph as a message. */
  splitMessages?: boolean;
  /** Pause per character between those messages, in milliseconds. */
  timePerChar?: number;
}

export interface FlowiseCreateAnswer {
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  apiUrl?: string | null;
  apiKey?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  ignoreJids?: unknown;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
}

export type FlowiseFindAnswer = Array<{
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  apiUrl?: string | null;
  apiKey?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  ignoreJids?: unknown;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
}>;

export type FlowiseFetchAnswer = {
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  apiUrl?: string | null;
  apiKey?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  ignoreJids?: unknown;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
} | null;

export interface FlowiseUpdateData {
  enabled: boolean;
  apiUrl: string;
  /** `keyword`: the text matches. `advanced`: a condition. `all`: any message that no other trigger takes, and `none` does the same. */
  triggerType: 'all' | 'keyword' | 'none' | 'advanced';
  description?: string;
  apiKey?: string;
  /** How the text is compared with `triggerValue`. */
  triggerOperator?: 'equals' | 'contains' | 'startsWith' | 'endsWith' | 'regex';
  /** Text, or condition, that wakes the bot. Up to 10,000 characters, or 500 if `triggerOperator` is `regex`. */
  triggerValue?: string;
  /** Minutes without messages after which the conversation ends. `0` is never. */
  expire?: number;
  /** Text with which the person ends the conversation. */
  keywordFinish?: string;
  /** Pause before each message, in milliseconds. */
  delayMessage?: number;
  /** Messages sent from the account also wake the bot. */
  listeningFromMe?: boolean;
  /** Pause the bot when someone writes from the account. */
  stopBotFromMe?: boolean;
  /** Keep a conversation that expires or is closed, instead of deleting it. */
  keepOpen?: boolean;
  /** Seconds to wait for more messages, to answer them together. */
  debounceTime?: number;
  /** Chats that bots do not answer. `@g.us` is all groups and `@s.whatsapp.net` all people. */
  ignoreJids?: string[];
  /** Send each paragraph as a message. */
  splitMessages?: boolean;
  /** Pause per character between those messages, in milliseconds. */
  timePerChar?: number;
}

export interface FlowiseUpdateAnswer {
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  apiUrl?: string | null;
  apiKey?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  ignoreJids?: unknown;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
}

export interface FlowiseDeleteAnswer {
  bot?: {
    id?: string | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface FlowiseSettingsData {
  /** Minutes without messages after which the conversation ends. `0` is never. */
  expire: number;
  /** Text with which the person ends the conversation. */
  keywordFinish: string;
  /** Pause before each message, in milliseconds. */
  delayMessage: number;
  /** Messages sent from the account also wake the bot. */
  listeningFromMe: boolean;
  /** Pause the bot when someone writes from the account. */
  stopBotFromMe: boolean;
  /** Keep a conversation that expires or is closed, instead of deleting it. */
  keepOpen: boolean;
  /** Seconds to wait for more messages, to answer them together. */
  debounceTime: number;
  /** Chats that bots do not answer. `@g.us` is all groups and `@s.whatsapp.net` all people. */
  ignoreJids: string[];
  /** Send each paragraph as a message. */
  splitMessages?: boolean;
  /** Pause per character between those messages, in milliseconds. */
  timePerChar?: number;
  /** Id of the bot that answers when no trigger matches. Empty, none does. */
  fallbackId?: string;
}

export interface FlowiseSettingsAnswer {
  id?: string | null;
  expire?: number | null;
  keywordFinish?: string | null;
  delayMessage?: number | null;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: number | null;
  ignoreJids?: string[] | null;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  flowiseIdFallback?: unknown;
  instanceId?: string | null;
  fallbackId?: unknown;
  [field: string]: unknown;
}

export interface FlowiseFetchSettingsAnswer {
  id?: string | null;
  expire?: number | null;
  keywordFinish?: string | null;
  delayMessage?: number | null;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: number | null;
  ignoreJids?: string[] | null;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  flowiseIdFallback?: unknown;
  instanceId?: string | null;
  Fallback?: unknown;
  fallbackId?: unknown;
  fallback?: unknown;
  [field: string]: unknown;
}

export interface FlowiseChangeStatusData {
  /** Address of the chat. */
  remoteJid: string;
  status: 'opened' | 'closed' | 'paused' | 'delete';
  /** Do not send an answer that was on its way. */
  stopReply?: boolean;
}

export interface FlowiseChangeStatusAnswer {
  bot?: {
    instanceName?: string | null;
    bot?: {
      remoteJid?: string | null;
      status?: string | null;
      session?: {
        count?: number | null;
        [field: string]: unknown;
      } | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface FlowiseFetchSessionsData {
  /** Only the ones of this chat, by its full address. */
  remoteJid?: string;
}

export type FlowiseFetchSessionsAnswer = unknown;

export interface FlowiseIgnoreJidData {
  /** Address of the chat. */
  remoteJid: string;
  action: 'add' | 'remove';
}

export interface FlowiseIgnoreJidAnswer {
  ignoreJids?: string[] | null;
  [field: string]: unknown;
}

export interface N8nCreateData {
  enabled: boolean;
  webhookUrl: string;
  /** `keyword`: the text matches. `advanced`: a condition. `all`: any message that no other trigger takes, and `none` does the same. */
  triggerType: 'all' | 'keyword' | 'none' | 'advanced';
  description?: string;
  basicAuthUser?: string;
  basicAuthPass?: string | null;
  /** How the text is compared with `triggerValue`. */
  triggerOperator?: 'equals' | 'contains' | 'startsWith' | 'endsWith' | 'regex';
  /** Text, or condition, that wakes the bot. Up to 10,000 characters, or 500 if `triggerOperator` is `regex`. */
  triggerValue?: string;
  /** Minutes without messages after which the conversation ends. `0` is never. */
  expire?: number;
  /** Text with which the person ends the conversation. */
  keywordFinish?: string;
  /** Pause before each message, in milliseconds. */
  delayMessage?: number;
  /** Messages sent from the account also wake the bot. */
  listeningFromMe?: boolean;
  /** Pause the bot when someone writes from the account. */
  stopBotFromMe?: boolean;
  /** Keep a conversation that expires or is closed, instead of deleting it. */
  keepOpen?: boolean;
  /** Seconds to wait for more messages, to answer them together. */
  debounceTime?: number;
  /** Chats that bots do not answer. `@g.us` is all groups and `@s.whatsapp.net` all people. */
  ignoreJids?: string[];
  /** Send each paragraph as a message. */
  splitMessages?: boolean;
  /** Pause per character between those messages, in milliseconds. */
  timePerChar?: number;
}

export interface N8nCreateAnswer {
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  webhookUrl?: string | null;
  basicAuthUser?: string | null;
  basicAuthPass?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  ignoreJids?: unknown;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
}

export type N8nFindAnswer = Array<{
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  webhookUrl?: string | null;
  basicAuthUser?: string | null;
  basicAuthPass?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  ignoreJids?: unknown;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
}>;

export type N8nFetchAnswer = {
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  webhookUrl?: string | null;
  basicAuthUser?: string | null;
  basicAuthPass?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  ignoreJids?: unknown;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
} | null;

export interface N8nUpdateData {
  enabled: boolean;
  webhookUrl: string;
  /** `keyword`: the text matches. `advanced`: a condition. `all`: any message that no other trigger takes, and `none` does the same. */
  triggerType: 'all' | 'keyword' | 'none' | 'advanced';
  description?: string;
  basicAuthUser?: string;
  basicAuthPass?: string | null;
  /** How the text is compared with `triggerValue`. */
  triggerOperator?: 'equals' | 'contains' | 'startsWith' | 'endsWith' | 'regex';
  /** Text, or condition, that wakes the bot. Up to 10,000 characters, or 500 if `triggerOperator` is `regex`. */
  triggerValue?: string;
  /** Minutes without messages after which the conversation ends. `0` is never. */
  expire?: number;
  /** Text with which the person ends the conversation. */
  keywordFinish?: string;
  /** Pause before each message, in milliseconds. */
  delayMessage?: number;
  /** Messages sent from the account also wake the bot. */
  listeningFromMe?: boolean;
  /** Pause the bot when someone writes from the account. */
  stopBotFromMe?: boolean;
  /** Keep a conversation that expires or is closed, instead of deleting it. */
  keepOpen?: boolean;
  /** Seconds to wait for more messages, to answer them together. */
  debounceTime?: number;
  /** Chats that bots do not answer. `@g.us` is all groups and `@s.whatsapp.net` all people. */
  ignoreJids?: string[];
  /** Send each paragraph as a message. */
  splitMessages?: boolean;
  /** Pause per character between those messages, in milliseconds. */
  timePerChar?: number;
}

export interface N8nUpdateAnswer {
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  webhookUrl?: string | null;
  basicAuthUser?: string | null;
  basicAuthPass?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  ignoreJids?: unknown;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
}

export interface N8nDeleteAnswer {
  bot?: {
    id?: string | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface N8nSettingsData {
  /** Minutes without messages after which the conversation ends. `0` is never. */
  expire: number;
  /** Text with which the person ends the conversation. */
  keywordFinish: string;
  /** Pause before each message, in milliseconds. */
  delayMessage: number;
  /** Messages sent from the account also wake the bot. */
  listeningFromMe: boolean;
  /** Pause the bot when someone writes from the account. */
  stopBotFromMe: boolean;
  /** Keep a conversation that expires or is closed, instead of deleting it. */
  keepOpen: boolean;
  /** Seconds to wait for more messages, to answer them together. */
  debounceTime: number;
  /** Chats that bots do not answer. `@g.us` is all groups and `@s.whatsapp.net` all people. */
  ignoreJids: string[];
  /** Send each paragraph as a message. */
  splitMessages: boolean;
  /** Pause per character between those messages, in milliseconds. */
  timePerChar: number;
  /** Id of the bot that answers when no trigger matches. Empty, none does. */
  fallbackId?: string;
}

export interface N8nSettingsAnswer {
  id?: string | null;
  expire?: number | null;
  keywordFinish?: string | null;
  delayMessage?: number | null;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: number | null;
  ignoreJids?: string[] | null;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  n8nIdFallback?: unknown;
  instanceId?: string | null;
  fallbackId?: unknown;
  [field: string]: unknown;
}

export interface N8nFetchSettingsAnswer {
  id?: string | null;
  expire?: number | null;
  keywordFinish?: string | null;
  delayMessage?: number | null;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: number | null;
  ignoreJids?: string[] | null;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  n8nIdFallback?: unknown;
  instanceId?: string | null;
  Fallback?: unknown;
  fallbackId?: unknown;
  fallback?: unknown;
  [field: string]: unknown;
}

export interface N8nChangeStatusData {
  /** Address of the chat. */
  remoteJid: string;
  status: 'opened' | 'closed' | 'paused' | 'delete';
  /** Do not send an answer that was on its way. */
  stopReply?: boolean;
}

export interface N8nChangeStatusAnswer {
  bot?: {
    instanceName?: string | null;
    bot?: {
      remoteJid?: string | null;
      status?: string | null;
      session?: {
        count?: number | null;
        [field: string]: unknown;
      } | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface N8nFetchSessionsData {
  /** Only the ones of this chat, by its full address. */
  remoteJid?: string;
}

export type N8nFetchSessionsAnswer = unknown;

export interface N8nIgnoreJidData {
  /** Address of the chat. */
  remoteJid: string;
  action: 'add' | 'remove';
}

export interface N8nIgnoreJidAnswer {
  ignoreJids?: string[] | null;
  [field: string]: unknown;
}

export interface EvoaiCreateData {
  enabled: boolean;
  agentUrl: string;
  /** `keyword`: the text matches. `advanced`: a condition. `all`: any message that no other trigger takes, and `none` does the same. */
  triggerType: 'all' | 'keyword' | 'none' | 'advanced';
  description?: string;
  apiKey?: string;
  /** How the text is compared with `triggerValue`. */
  triggerOperator?: 'equals' | 'contains' | 'startsWith' | 'endsWith' | 'regex';
  /** Text, or condition, that wakes the bot. Up to 10,000 characters, or 500 if `triggerOperator` is `regex`. */
  triggerValue?: string;
  /** Minutes without messages after which the conversation ends. `0` is never. */
  expire?: number;
  /** Text with which the person ends the conversation. */
  keywordFinish?: string;
  /** Pause before each message, in milliseconds. */
  delayMessage?: number;
  /** Messages sent from the account also wake the bot. */
  listeningFromMe?: boolean;
  /** Pause the bot when someone writes from the account. */
  stopBotFromMe?: boolean;
  /** Keep a conversation that expires or is closed, instead of deleting it. */
  keepOpen?: boolean;
  /** Seconds to wait for more messages, to answer them together. */
  debounceTime?: number;
  /** Chats that bots do not answer. `@g.us` is all groups and `@s.whatsapp.net` all people. */
  ignoreJids?: string[];
  /** Send each paragraph as a message. */
  splitMessages?: boolean;
  /** Pause per character between those messages, in milliseconds. */
  timePerChar?: number;
}

export interface EvoaiCreateAnswer {
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  agentUrl?: string | null;
  apiKey?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  ignoreJids?: unknown;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
}

export type EvoaiFindAnswer = Array<{
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  agentUrl?: string | null;
  apiKey?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  ignoreJids?: unknown;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
}>;

export type EvoaiFetchAnswer = {
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  agentUrl?: string | null;
  apiKey?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  ignoreJids?: unknown;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
} | null;

export interface EvoaiUpdateData {
  enabled: boolean;
  agentUrl: string;
  /** `keyword`: the text matches. `advanced`: a condition. `all`: any message that no other trigger takes, and `none` does the same. */
  triggerType: 'all' | 'keyword' | 'none' | 'advanced';
  description?: string;
  apiKey?: string;
  /** How the text is compared with `triggerValue`. */
  triggerOperator?: 'equals' | 'contains' | 'startsWith' | 'endsWith' | 'regex';
  /** Text, or condition, that wakes the bot. Up to 10,000 characters, or 500 if `triggerOperator` is `regex`. */
  triggerValue?: string;
  /** Minutes without messages after which the conversation ends. `0` is never. */
  expire?: number;
  /** Text with which the person ends the conversation. */
  keywordFinish?: string;
  /** Pause before each message, in milliseconds. */
  delayMessage?: number;
  /** Messages sent from the account also wake the bot. */
  listeningFromMe?: boolean;
  /** Pause the bot when someone writes from the account. */
  stopBotFromMe?: boolean;
  /** Keep a conversation that expires or is closed, instead of deleting it. */
  keepOpen?: boolean;
  /** Seconds to wait for more messages, to answer them together. */
  debounceTime?: number;
  /** Chats that bots do not answer. `@g.us` is all groups and `@s.whatsapp.net` all people. */
  ignoreJids?: string[];
  /** Send each paragraph as a message. */
  splitMessages?: boolean;
  /** Pause per character between those messages, in milliseconds. */
  timePerChar?: number;
}

export interface EvoaiUpdateAnswer {
  id?: string | null;
  enabled?: boolean | null;
  description?: unknown;
  agentUrl?: string | null;
  apiKey?: string | null;
  expire?: number | null;
  keywordFinish?: unknown;
  delayMessage?: unknown;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: unknown;
  ignoreJids?: unknown;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  triggerType?: string | null;
  triggerOperator?: string | null;
  triggerValue?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  instanceId?: string | null;
  [field: string]: unknown;
}

export interface EvoaiDeleteAnswer {
  bot?: {
    id?: string | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface EvoaiSettingsData {
  /** Minutes without messages after which the conversation ends. `0` is never. */
  expire: number;
  /** Text with which the person ends the conversation. */
  keywordFinish: string;
  /** Pause before each message, in milliseconds. */
  delayMessage: number;
  /** Messages sent from the account also wake the bot. */
  listeningFromMe: boolean;
  /** Pause the bot when someone writes from the account. */
  stopBotFromMe: boolean;
  /** Keep a conversation that expires or is closed, instead of deleting it. */
  keepOpen: boolean;
  /** Seconds to wait for more messages, to answer them together. */
  debounceTime: number;
  /** Chats that bots do not answer. `@g.us` is all groups and `@s.whatsapp.net` all people. */
  ignoreJids: string[];
  /** Send each paragraph as a message. */
  splitMessages: boolean;
  /** Pause per character between those messages, in milliseconds. */
  timePerChar: number;
  /** Id of the bot that answers when no trigger matches. Empty, none does. */
  fallbackId?: string;
}

export interface EvoaiSettingsAnswer {
  id?: string | null;
  expire?: number | null;
  keywordFinish?: string | null;
  delayMessage?: number | null;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: number | null;
  ignoreJids?: string[] | null;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  evoaiIdFallback?: unknown;
  instanceId?: string | null;
  fallbackId?: unknown;
  [field: string]: unknown;
}

export interface EvoaiFetchSettingsAnswer {
  id?: string | null;
  expire?: number | null;
  keywordFinish?: string | null;
  delayMessage?: number | null;
  unknownMessage?: unknown;
  listeningFromMe?: boolean | null;
  stopBotFromMe?: boolean | null;
  keepOpen?: boolean | null;
  debounceTime?: number | null;
  ignoreJids?: string[] | null;
  splitMessages?: boolean | null;
  timePerChar?: number | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  evoaiIdFallback?: unknown;
  instanceId?: string | null;
  Fallback?: unknown;
  fallbackId?: unknown;
  fallback?: unknown;
  [field: string]: unknown;
}

export interface EvoaiChangeStatusData {
  /** Address of the chat. */
  remoteJid: string;
  status: 'opened' | 'closed' | 'paused' | 'delete';
  /** Do not send an answer that was on its way. */
  stopReply?: boolean;
}

export interface EvoaiChangeStatusAnswer {
  bot?: {
    instanceName?: string | null;
    bot?: {
      remoteJid?: string | null;
      status?: string | null;
      session?: {
        count?: number | null;
        [field: string]: unknown;
      } | null;
      [field: string]: unknown;
    } | null;
    [field: string]: unknown;
  } | null;
  [field: string]: unknown;
}

export interface EvoaiFetchSessionsData {
  /** Only the ones of this chat, by its full address. */
  remoteJid?: string;
}

export type EvoaiFetchSessionsAnswer = unknown;

export interface EvoaiIgnoreJidData {
  /** Address of the chat. */
  remoteJid: string;
  action: 'add' | 'remove';
}

export interface EvoaiIgnoreJidAnswer {
  ignoreJids?: string[] | null;
  [field: string]: unknown;
}

export interface StorageGetMediaData {
  id?: string;
  type?: string;
  /** Id that the database gave to the message. */
  messageId?: string | number;
}

export type StorageGetMediaAnswer = unknown;

export interface StorageGetMediaUrlData {
  id: string;
  /** Seconds, from 1 to 604800. */
  expiry?: number | string;
}

export type StorageGetMediaUrlAnswer = unknown;

/** The methods of the client, by area. */
export interface Api {
  readonly server: {
    /**
     * Metrics for Prometheus.
     *
     * Only there with `PROMETHEUS_METRICS=true`.
     *
     * **Who can call it:** Does not take the `apikey` header. It asks for the user and password of `METRICS_USER` and `METRICS_PASSWORD` (HTTP Basic) unless `METRICS_AUTH_REQUIRED` is `false`, and only answers to the addresses of `METRICS_ALLOWED_IPS`, if set.
     *
     * `GET /metrics`
     *
     * @returns Plain text in the Prometheus format: instances and their state.
     */
    metrics(options?: RequestOptions): Promise<ServerMetricsAnswer>;
    /**
     * Check that the server answers.
     *
     * **Who can call it:** Open to anyone.
     *
     * `GET /`
     *
     * @returns A welcome message, the version of the server and the version of WhatsApp Web it uses.
     */
    info(options?: RequestOptions): Promise<ServerInfoAnswer>;
    /**
     * Check the global key.
     *
     * **Who can call it:** Only with the global key.
     *
     * `POST /verify-creds`
     *
     * @returns The key is valid. Also gives the settings of the Meta app, if the server has one.
     */
    verifyKey(options?: RequestOptions): Promise<ServerVerifyKeyAnswer>;
  };
  readonly instances: {
    /**
     * Create an instance.
     *
     * With `qrcode: true` a WhatsApp Web instance starts connecting at once and the answer brings the QR code in `qrcode.base64`, an image that the address bar of a browser opens. If you connect it to Chatwoot here, the answer has no QR code: ask for it with `GET /instance/connect/{instanceName}`. Ask for it there too if `qrcode` has no `base64`: the code did not arrive in time, or the connection failed, and that answer says which. The `hash` of the answer is the key of the instance: use it in the `apikey` header of its routes.
     *
     * **Who can call it:** Only with the global key.
     *
     * `POST /instance/create`
     *
     * @returns The new instance, its key in `hash`, its settings and, if asked for, the QR code.
     */
    create(data: InstancesCreateData, options?: RequestOptions): Promise<InstancesCreateAnswer>;
    /**
     * Restart the connection.
     *
     * If the answer has `waitingForCode`, the code has not arrived yet: ask for it with `GET /instance/connect/{instanceName}`.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /instance/restart/{instanceName}`
     *
     * @returns The QR code to scan or, if none is expected, the name and the state in `instance`.
     */
    restart(instanceName: string, options?: RequestOptions): Promise<InstancesRestartAnswer>;
    /**
     * Connect, and get the QR code or the pairing code.
     *
     * If it is already waiting to be linked, it gives the codes it has, and `number` changes nothing. If the answer has `waitingForCode`, the code has not arrived yet: call again after a few seconds.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /instance/connect/{instanceName}`
     *
     * @returns The codes to link the account. If none is expected, because it is already linked or it is not of WhatsApp Web, its state in `instance`.
     */
    connect(
      instanceName: string,
      data?: InstancesConnectData,
      options?: RequestOptions,
    ): Promise<InstancesConnectAnswer>;
    /**
     * Progress of the history that WhatsApp sends.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /instance/historyStatus/{instanceName}`
     *
     * @returns How many messages arrived and were saved. `history` is `null` if the instance is not of WhatsApp Web.
     */
    historyStatus(instanceName: string, options?: RequestOptions): Promise<InstancesHistoryStatusAnswer>;
    /**
     * State of the connection.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /instance/connectionState/{instanceName}`
     *
     * @returns `open` is connected, `connecting` is waiting for the QR code to be scanned, and `close` is disconnected.
     */
    connectionState(instanceName: string, options?: RequestOptions): Promise<InstancesConnectionStateAnswer>;
    /**
     * List the instances.
     *
     * With the global key, all of them or the ones that match. With the key of an instance, only that one.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /instance/fetchInstances`
     *
     * @returns The instances with their settings and counters. The keys come too, unless the server has `AUTHENTICATION_EXPOSE_IN_FETCH_INSTANCES=false`.
     */
    fetchInstances(
      data?: InstancesFetchInstancesData,
      options?: RequestOptions,
    ): Promise<InstancesFetchInstancesAnswer>;
    /**
     * Show the account as online or offline.
     *
     * It lasts until the next connection, and wins over the `alwaysOnline` setting. For "typing…" in a chat, use `POST /chat/sendPresence/{instanceName}`.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /instance/setPresence/{instanceName}`
     *
     * @returns The presence that was set.
     */
    setPresence(
      instanceName: string,
      data: InstancesSetPresenceData,
      options?: RequestOptions,
    ): Promise<InstancesSetPresenceAnswer>;
    /**
     * Log out of WhatsApp.
     *
     * The instance stays, and connecting it again needs a new QR code.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `DELETE /instance/logout/{instanceName}`
     *
     * @returns It is disconnected, also if it already was.
     */
    logout(instanceName: string, options?: RequestOptions): Promise<InstancesLogoutAnswer>;
    /**
     * Delete an instance.
     *
     * Logs out and deletes the instance with its data and stored files. There is no way back.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `DELETE /instance/delete/{instanceName}`
     *
     * @returns The deletion has started.
     */
    delete(instanceName: string, options?: RequestOptions): Promise<InstancesDeleteAnswer>;
  };
  readonly messages: {
    /**
     * Send an approved template.
     *
     * **Where it works:** Instances of the official API only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /message/sendTemplate/{instanceName}`
     *
     * @returns The message as it was stored. Keep `key`: it is how other routes name this message.
     */
    sendTemplate(
      instanceName: string,
      data: MessagesSendTemplateData,
      options?: RequestOptions,
    ): Promise<MessagesSendTemplateAnswer>;
    /**
     * Send a text.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /message/sendText/{instanceName}`
     *
     * @returns The message as it was stored. Keep `key`: it is how other routes name this message.
     */
    sendText(
      instanceName: string,
      data: MessagesSendTextData,
      options?: RequestOptions,
    ): Promise<MessagesSendTextAnswer>;
    /**
     * Send a photo, a video, an audio file or a document.
     *
     * Give the file in `media`, as a public URL or in base64, or upload it. A document in base64 needs `fileName`, with its extension.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /message/sendMedia/{instanceName}`
     *
     * @returns The message as it was stored. Keep `key`: it is how other routes name this message.
     */
    sendMedia(
      instanceName: string,
      data: MessagesSendMediaData,
      options?: RequestOptions,
    ): Promise<MessagesSendMediaAnswer>;
    /**
     * Send several photos and videos together.
     *
     * It stops at the first file WhatsApp refuses: check `failure` and do not repeat the whole album. Counts as one message.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /message/sendAlbum/{instanceName}`
     *
     * @returns The messages that left and, if one was refused, `failure` with its position and the reason.
     */
    sendAlbum(
      instanceName: string,
      data: MessagesSendAlbumData,
      options?: RequestOptions,
    ): Promise<MessagesSendAlbumAnswer>;
    /**
     * Pin or unpin a message.
     *
     * `duration` is 7 days if you leave it out. In a group, a message of someone else also needs `key.participant`.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /message/pinMessage/{instanceName}`
     *
     * @returns `confirmed: false` means that WhatsApp did not answer in time: check before repeating it.
     */
    pinMessage(
      instanceName: string,
      data: MessagesPinMessageData,
      options?: RequestOptions,
    ): Promise<MessagesPinMessageAnswer>;
    /**
     * Send a round video note.
     *
     * Give the video in `video`, as a public URL or in base64, or upload it.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /message/sendPtv/{instanceName}`
     *
     * @returns The message as it was stored. Keep `key`: it is how other routes name this message.
     */
    sendPtv(instanceName: string, data: MessagesSendPtvData, options?: RequestOptions): Promise<MessagesSendPtvAnswer>;
    /**
     * Send a voice note.
     *
     * Give the audio in `audio`, as a public URL or in base64, or upload it.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /message/sendWhatsAppAudio/{instanceName}`
     *
     * @returns The message as it was stored. Keep `key`: it is how other routes name this message.
     */
    sendWhatsAppAudio(
      instanceName: string,
      data: MessagesSendWhatsAppAudioData,
      options?: RequestOptions,
    ): Promise<MessagesSendWhatsAppAudioAnswer>;
    /**
     * Publish a status.
     *
     * `content` is the text, or the file as a public URL or in base64. A file can also be uploaded, without `content`. Say who can see it: `statusJidList`, or `allContacts: true`. A text also needs `backgroundColor` and a `font` from 1 to 5.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /message/sendStatus/{instanceName}`
     *
     * @returns The status that was published. With more than 10 people, `failedStatusJidList` has the ones it could not be sent to.
     */
    sendStatus(
      instanceName: string,
      data: MessagesSendStatusData,
      options?: RequestOptions,
    ): Promise<MessagesSendStatusAnswer>;
    /**
     * Send a sticker.
     *
     * Give the image in `sticker`, as a public URL or in base64, or upload it.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /message/sendSticker/{instanceName}`
     *
     * @returns The message as it was stored. Keep `key`: it is how other routes name this message.
     */
    sendSticker(
      instanceName: string,
      data: MessagesSendStickerData,
      options?: RequestOptions,
    ): Promise<MessagesSendStickerAnswer>;
    /**
     * Send a location.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /message/sendLocation/{instanceName}`
     *
     * @returns The message as it was stored. Keep `key`: it is how other routes name this message.
     */
    sendLocation(
      instanceName: string,
      data: MessagesSendLocationData,
      options?: RequestOptions,
    ): Promise<MessagesSendLocationAnswer>;
    /**
     * Send one or more contact cards.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /message/sendContact/{instanceName}`
     *
     * @returns The message as it was stored. Keep `key`: it is how other routes name this message.
     */
    sendContact(
      instanceName: string,
      data: MessagesSendContactData,
      options?: RequestOptions,
    ): Promise<MessagesSendContactAnswer>;
    /**
     * React to a message.
     *
     * One emoji. An empty text removes the reaction.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /message/sendReaction/{instanceName}`
     *
     * @returns The message as it was stored. Keep `key`: it is how other routes name this message.
     */
    sendReaction(
      instanceName: string,
      data: MessagesSendReactionData,
      options?: RequestOptions,
    ): Promise<MessagesSendReactionAnswer>;
    /**
     * Vote in a poll.
     *
     * The poll must be stored on this server. An empty list removes the vote.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /message/sendPollVote/{instanceName}`
     *
     * @returns The vote that was sent, and its id in `voteMessageId`.
     */
    sendPollVote(
      instanceName: string,
      data: MessagesSendPollVoteData,
      options?: RequestOptions,
    ): Promise<MessagesSendPollVoteAnswer>;
    /**
     * Answer an event invitation.
     *
     * The event must be stored on this server.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /message/sendEventResponse/{instanceName}`
     *
     * @returns The answer that was sent, and its id in `responseMessageId`.
     */
    sendEventResponse(
      instanceName: string,
      data: MessagesSendEventResponseData,
      options?: RequestOptions,
    ): Promise<MessagesSendEventResponseAnswer>;
    /**
     * Send a poll.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /message/sendPoll/{instanceName}`
     *
     * @returns The message as it was stored. Keep `key`: it is how other routes name this message.
     */
    sendPoll(
      instanceName: string,
      data: MessagesSendPollData,
      options?: RequestOptions,
    ): Promise<MessagesSendPollAnswer>;
    /**
     * Send a product of a catalog.
     *
     * `productId` is the `id` that `POST /business/getCatalog/{instanceName}` gives.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /message/sendProduct/{instanceName}`
     *
     * @returns The message as it was stored. Keep `key`: it is how other routes name this message.
     */
    sendProduct(
      instanceName: string,
      data: MessagesSendProductData,
      options?: RequestOptions,
    ): Promise<MessagesSendProductAnswer>;
    /**
     * Send a list to choose from.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /message/sendList/{instanceName}`
     *
     * @returns The message as it was stored. Keep `key`: it is how other routes name this message.
     */
    sendList(
      instanceName: string,
      data: MessagesSendListData,
      options?: RequestOptions,
    ): Promise<MessagesSendListAnswer>;
    /**
     * Send buttons.
     *
     * Up to three `reply` buttons, or up to two of `url`, `call` and `copy`, or a single `pix`: they cannot be mixed. All but `pix` show `displayText`, and each type needs its own fields:
     *
     * - `reply`: `id`, which comes back when it is pressed.
     * - `url`: `url`.
     * - `call`: `phoneNumber`.
     * - `copy`: `copyCode`, the text that is copied.
     * - `pix`: `currency`, `name`, `keyType` and `key`. The rest of the message is not shown.
     *
     * In the official API, only `reply` buttons, or a single `url` with a `displayText` of up to 20 characters. The texts are cut at 1024 characters, and `footer` at 60. When one is pressed, its `id` comes in `message.interactiveReply`.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /message/sendButtons/{instanceName}`
     *
     * @returns The message as it was stored. Keep `key`: it is how other routes name this message.
     */
    sendButtons(
      instanceName: string,
      data: MessagesSendButtonsData,
      options?: RequestOptions,
    ): Promise<MessagesSendButtonsAnswer>;
    /**
     * Send cards with buttons.
     *
     * Up to 10 cards, with one to three buttons each. The buttons are the ones of `POST /message/sendButtons/{instanceName}`, mixed as you like and without `pix`. A single card without `imageUrl` is sent as a message with buttons, with both texts.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /message/sendCarousel/{instanceName}`
     *
     * @returns The message as it was stored. Keep `key`: it is how other routes name this message.
     */
    sendCarousel(
      instanceName: string,
      data: MessagesSendCarouselData,
      options?: RequestOptions,
    ): Promise<MessagesSendCarouselAnswer>;
  };
  readonly calls: {
    /**
     * Ring a contact and hang up.
     *
     * Only makes the phone ring for `callDuration` seconds: no voice. To talk, use `POST /voip/place`.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /call/offer/{instanceName}`
     *
     * @returns The id of the call. `raw` is the answer of WhatsApp.
     */
    offer(instanceName: string, data: CallsOfferData, options?: RequestOptions): Promise<CallsOfferAnswer>;
    /**
     * Create a link for a voice call.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /call/createLink/{instanceName}`
     *
     * @returns The link to share.
     */
    createLink(
      instanceName: string,
      data?: CallsCreateLinkData,
      options?: RequestOptions,
    ): Promise<CallsCreateLinkAnswer>;
    /**
     * Place a call.
     *
     * The settings of the instance limit who can be called and how often. `audio`, in base64, is played when the person answers. Without `audio` or `bridge` they hear nothing until you call `POST /voip/play/{instanceName}`.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /voip/place/{instanceName}`
     *
     * @returns The call that started. Its `callId` names it in the other routes.
     */
    place(instanceName: string, data: CallsPlaceData, options?: RequestOptions): Promise<CallsPlaceAnswer>;
    /**
     * Answer a call that is ringing.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /voip/accept/{instanceName}`
     *
     * @returns The call: its state, when it was answered (`activeAt`) and ended (`endedAt`), and whether there is a recording.
     */
    accept(instanceName: string, data: CallsAcceptData, options?: RequestOptions): Promise<CallsAcceptAnswer>;
    /**
     * Reject a call that is ringing.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /voip/reject/{instanceName}`
     *
     * @returns The call: its state, when it was answered (`activeAt`) and ended (`endedAt`), and whether there is a recording.
     */
    reject(instanceName: string, data: CallsRejectData, options?: RequestOptions): Promise<CallsRejectAnswer>;
    /**
     * Hang up.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /voip/hangup/{instanceName}`
     *
     * @returns The call: its state, when it was answered (`activeAt`) and ended (`endedAt`), and whether there is a recording.
     */
    hangup(instanceName: string, data: CallsHangupData, options?: RequestOptions): Promise<CallsHangupAnswer>;
    /**
     * Play audio in a call.
     *
     * `audio` goes in base64, not as a URL. It replaces what was playing. Not available while a voice connector is on the call.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /voip/play/{instanceName}`
     *
     * @returns The call: its state, when it was answered (`activeAt`) and ended (`endedAt`), and whether there is a recording.
     */
    play(instanceName: string, data: CallsPlayData, options?: RequestOptions): Promise<CallsPlayAnswer>;
    /**
     * Transfer a call to somebody else.
     *
     * Nobody can take a transfer until you add them, with the global key: `{ "limits": { "transferDestinations": [{ "type": "phone", "number": "15550100001" }] } }`. Until they answer, the person goes on with whoever was speaking to them. Another WhatsApp is called from the instance; a phone is dialled by the voice connector of the call, if it can. Send `sessionId`, the id the connector knows the call by, if you do not have the `callId`.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /voip/transfer/{instanceName}`
     *
     * @returns That the transfer is allowed and under way. How it goes is in `transfer` of `POST /voip/status/{instanceName}` and in the `CALL` event, as `voip.transfer`.
     */
    transfer(instanceName: string, data: CallsTransferData, options?: RequestOptions): Promise<CallsTransferAnswer>;
    /**
     * See the calls and the voice settings.
     *
     * With `callId`, only that call.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /voip/status/{instanceName}`
     *
     * @returns The settings, the calls of the last day and the calls the server remembers; or the call you asked for.
     */
    status(instanceName: string, data?: CallsStatusData, options?: RequestOptions): Promise<CallsStatusAnswer>;
    /**
     * See the calls, also from before a restart.
     *
     * The newest first, with the ones in progress. For the next page, send the `nextCursor` of this one as `cursor`, with the same filters. `since` and `until` look at when each call started or, if it was missed or taken elsewhere while the server was off, at when it stopped ringing: WhatsApp gives no other time, and `createdAt` and `endedAt` are the same. Not here: the calls of `POST /call/offer/{instanceName}` and of Wavoip.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /voip/history/{instanceName}`
     *
     * @returns The calls, and `nextCursor`: `null` on the last page. `peer` is the other person as WhatsApp names them, and `peerNumber` their phone number if WhatsApp confirmed it. The ones in progress have no `endedAt`. `status` is `interrupted` if the call is not in progress and its end was never saved, because the server stopped at once. `transferOfId` is the `id` of the call that this one was placed to take. With `recording.available`, send the `id` to `POST /voip/recording/{instanceName}`.
     */
    history(instanceName: string, data?: CallsHistoryData, options?: RequestOptions): Promise<CallsHistoryAnswer>;
    /**
     * Get the recording of a call.
     *
     * Only after the call has ended. Send its `callId` or, better, its `id` in `POST /voip/history/{instanceName}`: whoever calls chooses the `callId` and can repeat it, and then it gives the last one.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /voip/recording/{instanceName}`
     *
     * @returns The audio, as a WAV file in base64.
     */
    recording(instanceName: string, data?: CallsRecordingData, options?: RequestOptions): Promise<CallsRecordingAnswer>;
    /**
     * Change the voice settings.
     *
     * Only changes the fields you send. `limits` can only be changed with the global key: `{ "limits": { "allowedDestinations": ["1555*"] } }` lets the instance call the numbers that begin with 1555. With `{ "limits": { "instanceCanChange": true } }`, the key of the instance can then change who can be called and how many calls there are at the same time, in `POST /voip/limits/{instanceName}`. Recording keeps the voices of people: check that you may do it.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /voip/settings/{instanceName}`
     *
     * @returns The settings as they are now, and the calls. The audio and the token are never shown.
     */
    settings(instanceName: string, data?: CallsSettingsData, options?: RequestOptions): Promise<CallsSettingsAnswer>;
    /**
     * Change who can be called, with the key of the instance.
     *
     * Only if the global key allowed it, with `limits.instanceCanChange` in `POST /voip/settings/{instanceName}`. `add` and `remove` change `allowedDestinations` one by one, and leave the rest of the list as it is. **`{ "add": ["*"] }` lets the instance call anyone**, and `{ "remove": ["*"] }` goes back to the list, which is kept meanwhile. `maxConcurrentCalls` cannot go over `instanceMaxConcurrentCalls`. The change counts from the next call.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /voip/limits/{instanceName}`
     *
     * @returns The settings as they are now, and the calls.
     */
    limits(instanceName: string, data?: CallsLimitsData, options?: RequestOptions): Promise<CallsLimitsAnswer>;
  };
  readonly chats: {
    /**
     * Check which numbers have WhatsApp.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/whatsappNumbers/{instanceName}`
     *
     * @returns One entry per number: `exists`, its address in `jid` and, if it is known, its name.
     */
    whatsappNumbers(
      instanceName: string,
      data: ChatsWhatsappNumbersData,
      options?: RequestOptions,
    ): Promise<ChatsWhatsappNumbersAnswer>;
    /**
     * Mark messages as read.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/markMessageAsRead/{instanceName}`
     *
     * @returns They were marked. `ignored` has the ids of the ones that could not be, if any.
     */
    markMessageAsRead(
      instanceName: string,
      data: ChatsMarkMessageAsReadData,
      options?: RequestOptions,
    ): Promise<ChatsMarkMessageAsReadAnswer>;
    /**
     * Mark voice notes as played.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/markMessageAsPlayed/{instanceName}`
     *
     * @returns They were marked. `ignored` has the ids of the ones that could not be, if any.
     */
    markMessageAsPlayed(
      instanceName: string,
      data: ChatsMarkMessageAsPlayedData,
      options?: RequestOptions,
    ): Promise<ChatsMarkMessageAsPlayedAnswer>;
    /**
     * Archive a chat, or bring it back.
     *
     * Give `chat`, and it uses the last message stored for it, or `lastMessage`.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/archiveChat/{instanceName}`
     *
     * @returns The chat, and in `archived` if it is archived now.
     */
    archiveChat(
      instanceName: string,
      data: ChatsArchiveChatData,
      options?: RequestOptions,
    ): Promise<ChatsArchiveChatAnswer>;
    /**
     * Mark a chat as unread.
     *
     * Give `chat`, and it uses the last message stored for it, or `lastMessage`.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/markChatUnread/{instanceName}`
     *
     * @returns The chat that was marked.
     */
    markChatUnread(
      instanceName: string,
      data?: ChatsMarkChatUnreadData,
      options?: RequestOptions,
    ): Promise<ChatsMarkChatUnreadAnswer>;
    /**
     * Ask the phone for older messages.
     *
     * The answer only says that it was asked. The messages arrive later, as events, if the phone is online.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/fetchHistoryOnDemand/{instanceName}`
     *
     * @returns The request that was sent and the message it starts from.
     */
    fetchHistoryOnDemand(
      instanceName: string,
      data: ChatsFetchHistoryOnDemandData,
      options?: RequestOptions,
    ): Promise<ChatsFetchHistoryOnDemandAnswer>;
    /**
     * Delete a message for everyone.
     *
     * In a group, `participant` is who wrote the message.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `DELETE /chat/deleteMessageForEveryone/{instanceName}`
     *
     * @returns The deletion as it was sent.
     */
    deleteMessageForEveryone(
      instanceName: string,
      data: ChatsDeleteMessageForEveryoneData,
      options?: RequestOptions,
    ): Promise<ChatsDeleteMessageForEveryoneAnswer>;
    /**
     * Get the profile picture of a contact or group.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/fetchProfilePictureUrl/{instanceName}`
     *
     * @returns The link to the picture, or `null` if there is none or it cannot be seen.
     */
    fetchProfilePictureUrl(
      instanceName: string,
      data?: ChatsFetchProfilePictureUrlData,
      options?: RequestOptions,
    ): Promise<ChatsFetchProfilePictureUrlAnswer>;
    /**
     * Download the file of a message.
     *
     * Give the whole message, or only its key if this server stores messages.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/getBase64FromMediaMessage/{instanceName}`
     *
     * @returns The file in `base64`, with its name, type and size.
     */
    getBase64FromMediaMessage(
      instanceName: string,
      data: ChatsGetBase64FromMediaMessageData,
      options?: RequestOptions,
    ): Promise<ChatsGetBase64FromMediaMessageAnswer>;
    /**
     * Edit a message you sent.
     *
     * WhatsApp only allows it for a short time after sending.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/updateMessage/{instanceName}`
     *
     * @returns The edit as it was sent.
     */
    updateMessage(
      instanceName: string,
      data: ChatsUpdateMessageData,
      options?: RequestOptions,
    ): Promise<ChatsUpdateMessageAnswer>;
    /**
     * Show "typing…" or "recording…" in a chat.
     *
     * `delay` is how long it lasts, in milliseconds. The answer comes when it ends. With `pace` on in the send limits, nothing is shown.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/sendPresence/{instanceName}`
     *
     * @returns The presence that was shown.
     */
    sendPresence(
      instanceName: string,
      data: ChatsSendPresenceData,
      options?: RequestOptions,
    ): Promise<ChatsSendPresenceAnswer>;
    /**
     * Block or unblock a contact.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/updateBlockStatus/{instanceName}`
     *
     * @returns It was done.
     */
    updateBlockStatus(
      instanceName: string,
      data: ChatsUpdateBlockStatusData,
      options?: RequestOptions,
    ): Promise<ChatsUpdateBlockStatusAnswer>;
    /**
     * Find contacts.
     *
     * Without `where`, all of them.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/findContacts/{instanceName}`
     *
     * @returns The contacts stored on this server.
     */
    findContacts(
      instanceName: string,
      data?: ChatsFindContactsData,
      options?: RequestOptions,
    ): Promise<ChatsFindContactsAnswer>;
    /**
     * Find messages.
     *
     * `where.key` filters by `id`, `fromMe` and `remoteJid`. For a range of dates, send both ends in `where.messageTimestamp`.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/findMessages/{instanceName}`
     *
     * @returns One page of messages, newest first, with the total.
     */
    findMessages(
      instanceName: string,
      data?: ChatsFindMessagesData,
      options?: RequestOptions,
    ): Promise<ChatsFindMessagesAnswer>;
    /**
     * See whether messages were delivered and read.
     *
     * `where.id` is the id of the message.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/findStatusMessage/{instanceName}`
     *
     * @returns The changes of state that are stored.
     */
    findStatusMessage(
      instanceName: string,
      data?: ChatsFindStatusMessageData,
      options?: RequestOptions,
    ): Promise<ChatsFindStatusMessageAnswer>;
    /**
     * Find chats.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/findChats/{instanceName}`
     *
     * @returns The chats with their last message and unread count.
     */
    findChats(instanceName: string, data?: ChatsFindChatsData, options?: RequestOptions): Promise<ChatsFindChatsAnswer>;
    /**
     * Get one chat.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /chat/findChatByRemoteJid/{instanceName}`
     *
     * @returns The chat, or `null` if it is not stored.
     */
    findChatByRemoteJid(
      instanceName: string,
      data: ChatsFindChatByRemoteJidData,
      options?: RequestOptions,
    ): Promise<ChatsFindChatByRemoteJidAnswer>;
    /**
     * Get the business profile of a contact.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/fetchBusinessProfile/{instanceName}`
     *
     * @returns Its description, website, email and address. `isBusiness: false` if it is not a business account.
     */
    fetchBusinessProfile(
      instanceName: string,
      data?: ChatsFetchBusinessProfileData,
      options?: RequestOptions,
    ): Promise<ChatsFetchBusinessProfileAnswer>;
    /**
     * Get the profile of a contact.
     *
     * Without `number`, the one of the account itself.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/fetchProfile/{instanceName}`
     *
     * @returns Its name, picture and status and, for a business, its details. With `number`, `status` is an object, with the text in `status` and its date in `setAt`; without it, the text.
     */
    fetchProfile(
      instanceName: string,
      data?: ChatsFetchProfileData,
      options?: RequestOptions,
    ): Promise<ChatsFetchProfileAnswer>;
    /**
     * Get the private id (LID) of a contact.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/fetchLid/{instanceName}`
     *
     * @returns The LID that WhatsApp uses for this contact, or `null` if it is not known.
     */
    fetchLid(instanceName: string, data: ChatsFetchLidData, options?: RequestOptions): Promise<ChatsFetchLidAnswer>;
    /**
     * Change the name of the account.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/updateProfileName/{instanceName}`
     *
     * @returns It was changed.
     */
    updateProfileName(
      instanceName: string,
      data: ChatsUpdateProfileNameData,
      options?: RequestOptions,
    ): Promise<ChatsUpdateProfileNameAnswer>;
    /**
     * Save a contact in the address book.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/updateContact/{instanceName}`
     *
     * @returns The contact as it was saved.
     */
    updateContact(
      instanceName: string,
      data: ChatsUpdateContactData,
      options?: RequestOptions,
    ): Promise<ChatsUpdateContactAnswer>;
    /**
     * Change the status text of the account.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/updateProfileStatus/{instanceName}`
     *
     * @returns It was changed.
     */
    updateProfileStatus(
      instanceName: string,
      data: ChatsUpdateProfileStatusData,
      options?: RequestOptions,
    ): Promise<ChatsUpdateProfileStatusAnswer>;
    /**
     * Change the picture of the account.
     *
     * Give `picture` as a public URL or in base64.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/updateProfilePicture/{instanceName}`
     *
     * @returns It was changed.
     */
    updateProfilePicture(
      instanceName: string,
      data: ChatsUpdateProfilePictureData,
      options?: RequestOptions,
    ): Promise<ChatsUpdateProfilePictureAnswer>;
    /**
     * Remove the picture of the account.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `DELETE /chat/removeProfilePicture/{instanceName}`
     *
     * @returns It was removed.
     */
    removeProfilePicture(instanceName: string, options?: RequestOptions): Promise<ChatsRemoveProfilePictureAnswer>;
    /**
     * Get the privacy settings of the account.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /chat/fetchPrivacySettings/{instanceName}`
     *
     * @returns Who can see each thing.
     */
    fetchPrivacySettings(instanceName: string, options?: RequestOptions): Promise<ChatsFetchPrivacySettingsAnswer>;
    /**
     * Change the privacy settings of the account.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/updatePrivacySettings/{instanceName}`
     *
     * @returns The settings that were sent.
     */
    updatePrivacySettings(
      instanceName: string,
      data: ChatsUpdatePrivacySettingsData,
      options?: RequestOptions,
    ): Promise<ChatsUpdatePrivacySettingsAnswer>;
    /**
     * Count the votes of a poll.
     *
     * The poll and its votes must be stored on this server.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/getPollVote/{instanceName}`
     *
     * @returns The poll with who voted for each option.
     */
    getPollVote(
      instanceName: string,
      data: ChatsGetPollVoteData,
      options?: RequestOptions,
    ): Promise<ChatsGetPollVoteAnswer>;
    /**
     * Find the channels this server has seen.
     *
     * To read a channel from WhatsApp, use the channel routes.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chat/findChannels/{instanceName}`
     *
     * @returns One page of channels, with the total.
     */
    findChannels(
      instanceName: string,
      data?: ChatsFindChannelsData,
      options?: RequestOptions,
    ): Promise<ChatsFindChannelsAnswer>;
  };
  readonly business: {
    /**
     * List the products of a business.
     *
     * `limit` is the size of each page asked to WhatsApp, and at most 5 pages are read: with `limit: 10`, up to 50 products. With `hasMore: true` there are more: raise `limit`.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /business/getCatalog/{instanceName}`
     *
     * @returns The products. If WhatsApp fails halfway, the ones that arrived and the reason in `catalogError`.
     */
    getCatalog(
      instanceName: string,
      data?: BusinessGetCatalogData,
      options?: RequestOptions,
    ): Promise<BusinessGetCatalogAnswer>;
    /**
     * List the collections of a business.
     *
     * At most 20.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /business/getCollections/{instanceName}`
     *
     * @returns The collections. If WhatsApp fails, the reason comes in `collectionsError`.
     */
    getCollections(
      instanceName: string,
      data?: BusinessGetCollectionsData,
      options?: RequestOptions,
    ): Promise<BusinessGetCollectionsAnswer>;
  };
  readonly groups: {
    /**
     * Create a group.
     *
     * Give `profilePicture` as a public URL or in base64.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /group/create/{instanceName}`
     *
     * @returns The new group and its participants. With `warnings`, the group exists and something was left undone: do not create it again.
     */
    create(instanceName: string, data: GroupsCreateData, options?: RequestOptions): Promise<GroupsCreateAnswer>;
    /**
     * Change the name of a group.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /group/updateGroupSubject/{instanceName}`
     *
     * @returns It was changed.
     */
    updateGroupSubject(
      instanceName: string,
      data: GroupsUpdateGroupSubjectData,
      options?: RequestOptions,
    ): Promise<GroupsUpdateGroupSubjectAnswer>;
    /**
     * Change the picture of a group.
     *
     * Give `image` as a public URL or in base64.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /group/updateGroupPicture/{instanceName}`
     *
     * @returns It was changed.
     */
    updateGroupPicture(
      instanceName: string,
      data: GroupsUpdateGroupPictureData,
      options?: RequestOptions,
    ): Promise<GroupsUpdateGroupPictureAnswer>;
    /**
     * Change the description of a group.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /group/updateGroupDescription/{instanceName}`
     *
     * @returns It was changed.
     */
    updateGroupDescription(
      instanceName: string,
      data: GroupsUpdateGroupDescriptionData,
      options?: RequestOptions,
    ): Promise<GroupsUpdateGroupDescriptionAnswer>;
    /**
     * Get a group.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /group/findGroupInfos/{instanceName}`
     *
     * @returns The group, its settings and its participants.
     */
    findGroupInfos(
      instanceName: string,
      data: GroupsFindGroupInfosData,
      options?: RequestOptions,
    ): Promise<GroupsFindGroupInfosAnswer>;
    /**
     * List the groups of the account.
     *
     * Asking for the participants makes the answer much larger.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /group/fetchAllGroups/{instanceName}`
     *
     * @returns The groups, with their participants if asked for.
     */
    fetchAllGroups(
      instanceName: string,
      data: GroupsFetchAllGroupsData,
      options?: RequestOptions,
    ): Promise<GroupsFetchAllGroupsAnswer>;
    /**
     * List the participants of a group.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /group/participants/{instanceName}`
     *
     * @returns The participants and which ones are administrators.
     */
    participants(
      instanceName: string,
      data: GroupsParticipantsData,
      options?: RequestOptions,
    ): Promise<GroupsParticipantsAnswer>;
    /**
     * Get the invite link of a group.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /group/inviteCode/{instanceName}`
     *
     * @returns The link and its code.
     */
    inviteCode(
      instanceName: string,
      data: GroupsInviteCodeData,
      options?: RequestOptions,
    ): Promise<GroupsInviteCodeAnswer>;
    /**
     * See the group behind an invite link.
     *
     * For the invite of a community, use `GET /community/inviteInfo/{instanceName}`.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /group/inviteInfo/{instanceName}`
     *
     * @returns The group. The account does not join it.
     */
    inviteInfo(
      instanceName: string,
      data: GroupsInviteInfoData,
      options?: RequestOptions,
    ): Promise<GroupsInviteInfoAnswer>;
    /**
     * Join a group with an invite link (old).
     *
     * **Old:** use `POST /group/acceptInviteCode/{instanceName}`. This one still works, and it changes things although it is a GET: opening it joins the group.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /group/acceptInviteCode/{instanceName}`
     *
     * @returns The group it joined. If the group asks for approval there is no `groupJid`, and `waitingForApproval: true` says that an administrator has to accept the account.
     * @deprecated
     */
    acceptInviteCodeByGet(
      instanceName: string,
      data: GroupsAcceptInviteCodeByGetData,
      options?: RequestOptions,
    ): Promise<GroupsAcceptInviteCodeByGetAnswer>;
    /**
     * Join a group with an invite link.
     *
     * For the invite of a community, use `POST /community/acceptInviteCode/{instanceName}`.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /group/acceptInviteCode/{instanceName}`
     *
     * @returns The group it joined. If the group asks for approval there is no `groupJid`, and `waitingForApproval: true` says that an administrator has to accept the account.
     */
    acceptInviteCode(
      instanceName: string,
      data: GroupsAcceptInviteCodeData,
      options?: RequestOptions,
    ): Promise<GroupsAcceptInviteCodeAnswer>;
    /**
     * Send the invite link of a group to several people.
     *
     * Each person counts as a message for the send limits.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /group/sendInvite/{instanceName}`
     *
     * @returns The link that was sent and, in `refused`, the numbers that did not get it and why.
     */
    sendInvite(
      instanceName: string,
      data: GroupsSendInviteData,
      options?: RequestOptions,
    ): Promise<GroupsSendInviteAnswer>;
    /**
     * Replace the invite link of a group.
     *
     * The old link stops working.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /group/revokeInviteCode/{instanceName}`
     *
     * @returns The code of the new link.
     */
    revokeInviteCode(
      instanceName: string,
      data: GroupsRevokeInviteCodeData,
      options?: RequestOptions,
    ): Promise<GroupsRevokeInviteCodeAnswer>;
    /**
     * Add, remove, promote or demote participants.
     *
     * With `inviteOnAddFailure`, people whose privacy settings do not let you add them get a private invite.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /group/updateParticipant/{instanceName}`
     *
     * @returns One result per person. `status: "200"` is done; any other value is the reason WhatsApp gives.
     */
    updateParticipant(
      instanceName: string,
      data: GroupsUpdateParticipantData,
      options?: RequestOptions,
    ): Promise<GroupsUpdateParticipantAnswer>;
    /**
     * Change who can write and who can edit the group.
     *
     * `announcement`: only administrators write. `not_announcement`: everyone writes. `locked`: only administrators edit the group. `unlocked`: everyone edits it.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /group/updateSetting/{instanceName}`
     *
     * @returns It was changed.
     */
    updateSetting(
      instanceName: string,
      data: GroupsUpdateSettingData,
      options?: RequestOptions,
    ): Promise<GroupsUpdateSettingAnswer>;
    /**
     * Change who can add participants.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /group/updateMemberAddMode/{instanceName}`
     *
     * @returns It was changed.
     */
    updateMemberAddMode(
      instanceName: string,
      data: GroupsUpdateMemberAddModeData,
      options?: RequestOptions,
    ): Promise<GroupsUpdateMemberAddModeAnswer>;
    /**
     * Turn disappearing messages on or off.
     *
     * `expiration` is in seconds: 24 hours, 7 days or 90 days. `0` turns them off.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /group/toggleEphemeral/{instanceName}`
     *
     * @returns It was changed.
     */
    toggleEphemeral(
      instanceName: string,
      data: GroupsToggleEphemeralData,
      options?: RequestOptions,
    ): Promise<GroupsToggleEphemeralAnswer>;
    /**
     * List the requests to join a group.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /group/joinRequests/{instanceName}`
     *
     * @returns Who is waiting to be approved. `jid` is the address to answer them with, `phone_number` their phone, when WhatsApp says it, and `request_method` how they came: `invite_link`, `non_admin_add` or `linked_group_join`. To know at once when somebody asks, use the event `GROUP_JOIN_REQUEST`.
     */
    joinRequests(
      instanceName: string,
      data: GroupsJoinRequestsData,
      options?: RequestOptions,
    ): Promise<GroupsJoinRequestsAnswer>;
    /**
     * Approve or reject requests to join.
     *
     * Use the `participant` of the event `GROUP_JOIN_REQUEST`, the `jid` of the list of requests, or a phone. It is sent once and never repeated. **The answer is `201` also when WhatsApp refuses somebody**: look at `allDone`, or at `done` for each person.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /group/updateJoinRequests/{instanceName}`
     *
     * @returns One result per person. `done` is `true` when it is so: with `approve`, the person is in, also if they already were (`409`). `false`: it refused, and `reason` says why. `null`: it did not say, so read the requests again before repeating it. `status` is `"200"`, the code of WhatsApp or `"unknown"`.
     */
    updateJoinRequests(
      instanceName: string,
      data: GroupsUpdateJoinRequestsData,
      options?: RequestOptions,
    ): Promise<GroupsUpdateJoinRequestsAnswer>;
    /**
     * Get the rules that accept the requests to join.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /group/joinRules/{instanceName}`
     *
     * @returns The rules, as they are now. `stopped` says why they stopped on their own, or is `null`. `lastDay` has whom they asked WhatsApp to accept in the last 24 hours, in `person`, and how it ended, in `decision`: `approved`, `refused`, or `asked` when WhatsApp did not say it or refused the whole order.
     */
    getJoinRules(instanceName: string, options?: RequestOptions): Promise<GroupsGetJoinRulesAnswer>;
    /**
     * Accept with rules the requests to join.
     *
     * Off until you turn it on. Each rule is for one group, and accepts the phones of `phones`, those that begin with one of `phonePrefixes`, or, with both, those that meet both. `perDay` is the most people that WhatsApp is asked to accept in 24 hours, in all the groups together, and there is no default. `secondsBetween` is the time between one person and the next, 60 if you do not say it.
     *
     * **In doubt, nobody is accepted**: the event `GROUP_JOIN_REQUEST` arrives again, with `data.action` in `needs_review` and the reason in `data.reason`. When WhatsApp does not answer an order, asks to go slower or refuses something that is not about the person, such as a full group, the rules stop until you send `"enabled": true` again.
     *
     * What you do not send stays as it was: `{"enabled": false}` turns them off and keeps them.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /group/joinRules/{instanceName}`
     *
     * @returns The rules, as they are now. `stopped` says why they stopped on their own, or is `null`. `lastDay` has whom they asked WhatsApp to accept in the last 24 hours, in `person`, and how it ended, in `decision`: `approved`, `refused`, or `asked` when WhatsApp did not say it or refused the whole order.
     */
    setJoinRules(
      instanceName: string,
      data?: GroupsSetJoinRulesData,
      options?: RequestOptions,
    ): Promise<GroupsSetJoinRulesAnswer>;
    /**
     * Choose whether joining needs approval.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /group/updateJoinApproval/{instanceName}`
     *
     * @returns It was changed.
     */
    updateJoinApproval(
      instanceName: string,
      data: GroupsUpdateJoinApprovalData,
      options?: RequestOptions,
    ): Promise<GroupsUpdateJoinApprovalAnswer>;
    /**
     * Leave a group.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `DELETE /group/leaveGroup/{instanceName}`
     *
     * @returns The group it left.
     */
    leaveGroup(
      instanceName: string,
      data: GroupsLeaveGroupData,
      options?: RequestOptions,
    ): Promise<GroupsLeaveGroupAnswer>;
  };
  readonly communities: {
    /**
     * Get a community.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /community/find/{instanceName}`
     *
     * @returns The community, its settings and its participants. `joinApprovalMode` says whether joining needs approval, and `allowNonAdminSubGroupCreation` whether everyone can add groups or only the administrators. `null` means that WhatsApp did not say it.
     */
    find(instanceName: string, data: CommunitiesFindData, options?: RequestOptions): Promise<CommunitiesFindAnswer>;
    /**
     * List the communities of the account.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /community/fetchAll/{instanceName}`
     *
     * @returns The communities. `joinApprovalMode` says whether joining needs approval, and `allowNonAdminSubGroupCreation` whether everyone can add groups or only the administrators. `null` means that WhatsApp did not say it.
     */
    fetchAll(instanceName: string, options?: RequestOptions): Promise<CommunitiesFetchAllAnswer>;
    /**
     * List the groups of a community.
     *
     * Also takes the address of one of its groups.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /community/linkedGroups/{instanceName}`
     *
     * @returns The groups.
     */
    linkedGroups(
      instanceName: string,
      data: CommunitiesLinkedGroupsData,
      options?: RequestOptions,
    ): Promise<CommunitiesLinkedGroupsAnswer>;
    /**
     * List the participants of a community.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /community/participants/{instanceName}`
     *
     * @returns The participants and which ones are administrators.
     */
    participants(
      instanceName: string,
      data: CommunitiesParticipantsData,
      options?: RequestOptions,
    ): Promise<CommunitiesParticipantsAnswer>;
    /**
     * Get the invite link of a community.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /community/inviteCode/{instanceName}`
     *
     * @returns The link and its code.
     */
    inviteCode(
      instanceName: string,
      data: CommunitiesInviteCodeData,
      options?: RequestOptions,
    ): Promise<CommunitiesInviteCodeAnswer>;
    /**
     * See the community behind an invite link.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /community/inviteInfo/{instanceName}`
     *
     * @returns The community. The account does not join it. An invite says less: `joinApprovalMode` and `allowNonAdminSubGroupCreation` can be `null`.
     */
    inviteInfo(
      instanceName: string,
      data: CommunitiesInviteInfoData,
      options?: RequestOptions,
    ): Promise<CommunitiesInviteInfoAnswer>;
    /**
     * List the requests to join a community.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /community/joinRequests/{instanceName}`
     *
     * @returns Who is waiting to be approved. `jid` is the address to answer them with, `phone_number` their phone, when WhatsApp says it, and `request_method` how they came: `invite_link`, `non_admin_add` or `linked_group_join`. To know at once when somebody asks, use the event `GROUP_JOIN_REQUEST`.
     */
    joinRequests(
      instanceName: string,
      data: CommunitiesJoinRequestsData,
      options?: RequestOptions,
    ): Promise<CommunitiesJoinRequestsAnswer>;
    /**
     * Create a community.
     *
     * Joining it will need approval, and that cannot be changed later. Everyone in it can add groups: to leave that to the administrators, use `POST /community/updateSetting/{instanceName}`.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /community/create/{instanceName}`
     *
     * @returns The new community. With `warning`, it was created but could not be read: look for it before creating another.
     */
    create(
      instanceName: string,
      data: CommunitiesCreateData,
      options?: RequestOptions,
    ): Promise<CommunitiesCreateAnswer>;
    /**
     * Create a group inside a community.
     *
     * If a number does not have WhatsApp, it answers 400 and creates nothing.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /community/createGroup/{instanceName}`
     *
     * @returns The new group and, in `notAdded`, the people who could not be added. With `warning`, the group was created and could not be read.
     */
    createGroup(
      instanceName: string,
      data: CommunitiesCreateGroupData,
      options?: RequestOptions,
    ): Promise<CommunitiesCreateGroupAnswer>;
    /**
     * Add an existing group to a community.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /community/linkGroup/{instanceName}`
     *
     * @returns `linked` is read from the group afterwards. `null` means that it could not be read.
     */
    linkGroup(
      instanceName: string,
      data: CommunitiesLinkGroupData,
      options?: RequestOptions,
    ): Promise<CommunitiesLinkGroupAnswer>;
    /**
     * Take a group out of a community.
     *
     * The group goes on existing.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /community/unlinkGroup/{instanceName}`
     *
     * @returns `linked` is read from the group afterwards. `null` means that it could not be read.
     */
    unlinkGroup(
      instanceName: string,
      data: CommunitiesUnlinkGroupData,
      options?: RequestOptions,
    ): Promise<CommunitiesUnlinkGroupAnswer>;
    /**
     * Replace the invite link of a community.
     *
     * The old link stops working.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /community/revokeInviteCode/{instanceName}`
     *
     * @returns The new link and its code.
     */
    revokeInviteCode(
      instanceName: string,
      data: CommunitiesRevokeInviteCodeData,
      options?: RequestOptions,
    ): Promise<CommunitiesRevokeInviteCodeAnswer>;
    /**
     * Join a community with an invite link.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /community/acceptInviteCode/{instanceName}`
     *
     * @returns It was requested. An administrator may still have to approve it.
     */
    acceptInviteCode(
      instanceName: string,
      data: CommunitiesAcceptInviteCodeData,
      options?: RequestOptions,
    ): Promise<CommunitiesAcceptInviteCodeAnswer>;
    /**
     * Join a community with a private invite.
     *
     * The data comes in the invite message.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /community/acceptPrivateInvite/{instanceName}`
     *
     * @returns It was requested. An administrator may still have to approve it.
     */
    acceptPrivateInvite(
      instanceName: string,
      data: CommunitiesAcceptPrivateInviteData,
      options?: RequestOptions,
    ): Promise<CommunitiesAcceptPrivateInviteAnswer>;
    /**
     * Cancel a private invite.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /community/revokePrivateInvite/{instanceName}`
     *
     * @returns It was cancelled.
     */
    revokePrivateInvite(
      instanceName: string,
      data: CommunitiesRevokePrivateInviteData,
      options?: RequestOptions,
    ): Promise<CommunitiesRevokePrivateInviteAnswer>;
    /**
     * Add, remove, promote or demote participants.
     *
     * `remove` also takes the person out of the groups of the community.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /community/updateParticipant/{instanceName}`
     *
     * @returns One result per person. `status: "200"` is done; any other value is the reason WhatsApp gives.
     */
    updateParticipant(
      instanceName: string,
      data: CommunitiesUpdateParticipantData,
      options?: RequestOptions,
    ): Promise<CommunitiesUpdateParticipantAnswer>;
    /**
     * Approve or reject requests to join.
     *
     * Use the `participant` of the event `GROUP_JOIN_REQUEST`, the `jid` of the list of requests, or a phone. It is sent once and never repeated. **The answer is `201` also when WhatsApp refuses somebody**: look at `allDone`, or at `done` for each person.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /community/updateJoinRequests/{instanceName}`
     *
     * @returns One result per person. `done` is `true` when it is so: with `approve`, the person is in, also if they already were (`409`). `false`: it refused, and `reason` says why. `null`: it did not say, so read the requests again before repeating it. `status` is `"200"`, the code of WhatsApp or `"unknown"`.
     */
    updateJoinRequests(
      instanceName: string,
      data: CommunitiesUpdateJoinRequestsData,
      options?: RequestOptions,
    ): Promise<CommunitiesUpdateJoinRequestsAnswer>;
    /**
     * Change the name of a community.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /community/updateSubject/{instanceName}`
     *
     * @returns It was changed.
     */
    updateSubject(
      instanceName: string,
      data: CommunitiesUpdateSubjectData,
      options?: RequestOptions,
    ): Promise<CommunitiesUpdateSubjectAnswer>;
    /**
     * Change the description of a community.
     *
     * An empty text removes it.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /community/updateDescription/{instanceName}`
     *
     * @returns It was changed.
     */
    updateDescription(
      instanceName: string,
      data: CommunitiesUpdateDescriptionData,
      options?: RequestOptions,
    ): Promise<CommunitiesUpdateDescriptionAnswer>;
    /**
     * Choose who can add groups to a community.
     *
     * `not_allow_non_admin_sub_group_creation` is only the administrators, and `allow_non_admin_sub_group_creation` everyone. The other values are settings of plain groups: a community does not have them, and the answer is 400.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /community/updateSetting/{instanceName}`
     *
     * @returns WhatsApp did not refuse it. `GET /community/find/{instanceName}` says how it is now.
     */
    updateSetting(
      instanceName: string,
      data: CommunitiesUpdateSettingData,
      options?: RequestOptions,
    ): Promise<CommunitiesUpdateSettingAnswer>;
    /**
     * Not available: who can add participants.
     *
     * A community does not have this setting, so the answer is always 400. For one of its groups, use `POST /group/updateMemberAddMode/{instanceName}`.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /community/updateMemberAddMode/{instanceName}`
     *
     * @returns Nothing: it always refuses.
     */
    updateMemberAddMode(
      instanceName: string,
      data: CommunitiesUpdateMemberAddModeData,
      options?: RequestOptions,
    ): Promise<CommunitiesUpdateMemberAddModeAnswer>;
    /**
     * Not available: whether joining needs approval.
     *
     * It is set when the community is created and cannot be changed, so the answer is always 400. For one of its groups, use `POST /group/updateJoinApproval/{instanceName}`.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /community/updateJoinApproval/{instanceName}`
     *
     * @returns Nothing: it always refuses.
     */
    updateJoinApproval(
      instanceName: string,
      data: CommunitiesUpdateJoinApprovalData,
      options?: RequestOptions,
    ): Promise<CommunitiesUpdateJoinApprovalAnswer>;
    /**
     * Turn disappearing messages on or off.
     *
     * `expiration` is in seconds: 24 hours, 7 days or 90 days. `0` turns them off.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /community/toggleEphemeral/{instanceName}`
     *
     * @returns It was changed.
     */
    toggleEphemeral(
      instanceName: string,
      data: CommunitiesToggleEphemeralData,
      options?: RequestOptions,
    ): Promise<CommunitiesToggleEphemeralAnswer>;
    /**
     * Leave a community.
     *
     * The owner cannot leave: use `DELETE /community/deactivate/{instanceName}`.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `DELETE /community/leave/{instanceName}`
     *
     * @returns The community it left.
     */
    leave(instanceName: string, data: CommunitiesLeaveData, options?: RequestOptions): Promise<CommunitiesLeaveAnswer>;
    /**
     * Close a community for good.
     *
     * Only its owner can. There is no way back.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `DELETE /community/deactivate/{instanceName}`
     *
     * @returns `deactivated: true` means that WhatsApp no longer finds it, and `null` that it could not be confirmed.
     */
    deactivate(
      instanceName: string,
      data: CommunitiesDeactivateData,
      options?: RequestOptions,
    ): Promise<CommunitiesDeactivateAnswer>;
  };
  readonly newsletters: {
    /**
     * Get a channel.
     *
     * Give `newsletterJid` or `inviteCode`, not both.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /newsletter/find/{instanceName}`
     *
     * @returns The channel.
     */
    find(instanceName: string, data?: NewslettersFindData, options?: RequestOptions): Promise<NewslettersFindAnswer>;
    /**
     * Read the posts of a channel.
     *
     * `count` is up to 100, and 20 if you leave it out. To know how the views and reactions of older posts changed, give `since`, in unix seconds, and in `after` the `serverId` of a post.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /newsletter/messages/{instanceName}`
     *
     * @returns The posts, with their views and reactions.
     */
    messages(
      instanceName: string,
      data: NewslettersMessagesData,
      options?: RequestOptions,
    ): Promise<NewslettersMessagesAnswer>;
    /**
     * Create a channel.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /newsletter/create/{instanceName}`
     *
     * @returns The new channel.
     */
    create(
      instanceName: string,
      data: NewslettersCreateData,
      options?: RequestOptions,
    ): Promise<NewslettersCreateAnswer>;
    /**
     * Follow a channel.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /newsletter/follow/{instanceName}`
     *
     * @returns The channel it follows now.
     */
    follow(
      instanceName: string,
      data: NewslettersFollowData,
      options?: RequestOptions,
    ): Promise<NewslettersFollowAnswer>;
    /**
     * Stop following a channel.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /newsletter/unfollow/{instanceName}`
     *
     * @returns The channel it no longer follows.
     */
    unfollow(
      instanceName: string,
      data: NewslettersUnfollowData,
      options?: RequestOptions,
    ): Promise<NewslettersUnfollowAnswer>;
    /**
     * Publish a post.
     *
     * Send `text`, or `mediatype` (`image` or `video`) with `media` (a public URL, or base64) and, if you like, `caption`. It counts for the send limits.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /newsletter/publish/{instanceName}`
     *
     * @returns The post. `confirmed: false` means that WhatsApp did not answer in time: check before repeating it.
     */
    publish(
      instanceName: string,
      data: NewslettersPublishData,
      options?: RequestOptions,
    ): Promise<NewslettersPublishAnswer>;
    /**
     * Delete a channel.
     *
     * Only its owner can. There is no way back.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `DELETE /newsletter/delete/{instanceName}`
     *
     * @returns The channel. `deleted` is `null` if WhatsApp accepted it and it could not be checked.
     */
    delete(
      instanceName: string,
      data: NewslettersDeleteData,
      options?: RequestOptions,
    ): Promise<NewslettersDeleteAnswer>;
  };
  readonly templates: {
    /**
     * Create a template.
     *
     * `components` has the format of the WhatsApp Business API. Meta reviews the template before it can be used, and `webhookUrl` gets what it decides.
     *
     * **Where it works:** Instances of the official API only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /template/create/{instanceName}`
     *
     * @returns The template and what Meta answered.
     */
    create(instanceName: string, data: TemplatesCreateData, options?: RequestOptions): Promise<TemplatesCreateAnswer>;
    /**
     * Change a template.
     *
     * **Where it works:** Instances of the official API only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /template/edit/{instanceName}`
     *
     * @returns What Meta answered.
     */
    edit(instanceName: string, data: TemplatesEditData, options?: RequestOptions): Promise<TemplatesEditAnswer>;
    /**
     * Delete a template.
     *
     * By name, it deletes all its languages. Add `hsmId`, its id in Meta, to delete only one.
     *
     * **Where it works:** Instances of the official API only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `DELETE /template/delete/{instanceName}`
     *
     * @returns What Meta answered.
     */
    delete(instanceName: string, data: TemplatesDeleteData, options?: RequestOptions): Promise<TemplatesDeleteAnswer>;
    /**
     * List the templates.
     *
     * **Where it works:** Instances of the official API only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /template/find/{instanceName}`
     *
     * @returns All the templates of the account in Meta.
     */
    find(instanceName: string, options?: RequestOptions): Promise<TemplatesFindAnswer>;
  };
  readonly settings: {
    /**
     * Get the send limits.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /settings/sendLimits/{instanceName}`
     *
     * @returns The limits in `sendLimits` and, in `sendStop`, why sending is stopped. `null` if it is not.
     */
    getSendLimits(instanceName: string, options?: RequestOptions): Promise<SettingsGetSendLimitsAnswer>;
    /**
     * Change the send limits.
     *
     * Replaces all the limits, so send the four of them. With `pace`, messages leave at a human pace: `{}` uses the default values, and leaving it out turns it off. With `stopNewChats`, nothing goes to people who have not written before while WhatsApp restricts the account or it has no new chats left; leaving it out turns it off.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /settings/sendLimits/{instanceName}`
     *
     * @returns The limits that were saved.
     */
    setSendLimits(
      instanceName: string,
      data: SettingsSetSendLimitsData,
      options?: RequestOptions,
    ): Promise<SettingsSetSendLimitsAnswer>;
    /**
     * Ask whether WhatsApp has limited the account.
     *
     * Whether WhatsApp has restricted the account, until when, and how many new chats it has left. What WhatsApp does not say is `unknown`, with the reason: **it never means that there is no limit**. WhatsApp is asked at most every six hours, or after one if there is a sign of a change, so calling it often gives the same answer. To know when it changes, use the event `ACCOUNT_LIMITS_UPDATE`. Not tested with the real WhatsApp.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /settings/accountLimits/{instanceName}`
     *
     * @returns `restriction` and `newChats`, each with its `status`. `left` is how many people who have not written to the account it can still write to, until `renewsAt`. `checkedAt` is when WhatsApp said it.
     */
    getAccountLimits(instanceName: string, options?: RequestOptions): Promise<SettingsGetAccountLimitsAnswer>;
    /**
     * Send again after a warning from WhatsApp.
     *
     * Find out first why it stopped. It does not reset the counters or connect the instance.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /settings/resumeSending/{instanceName}`
     *
     * @returns The limits, with `sendStop: null`.
     */
    resumeSending(instanceName: string, options?: RequestOptions): Promise<SettingsResumeSendingAnswer>;
    /**
     * Change the settings of an instance.
     *
     * A new `wavoipToken` needs the global key. With the key of the instance it can only be left as it is, or removed.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /settings/set/{instanceName}`
     *
     * @returns The settings that were saved.
     */
    set(instanceName: string, data: SettingsSetData, options?: RequestOptions): Promise<SettingsSetAnswer>;
    /**
     * Get the settings of an instance.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /settings/find/{instanceName}`
     *
     * @returns The settings, or `null` if they were never saved.
     */
    find(instanceName: string, options?: RequestOptions): Promise<SettingsFindAnswer>;
  };
  readonly proxy: {
    /**
     * Set the proxy of an instance.
     *
     * The server tests the proxy first, by asking an outside service for its address. If it fails, nothing is saved. `protocol` is `http`, `https`, `socks4` or `socks5`. An instance that is already connected uses it from its next connection: call `POST /instance/restart/{instanceName}`.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /proxy/set/{instanceName}`
     *
     * @returns The proxy that was saved.
     */
    set(instanceName: string, data: ProxySetData, options?: RequestOptions): Promise<ProxySetAnswer>;
    /**
     * Get the proxy of an instance.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /proxy/find/{instanceName}`
     *
     * @returns The proxy, or `null` if there is none.
     */
    find(instanceName: string, options?: RequestOptions): Promise<ProxyFindAnswer>;
  };
  readonly labels: {
    /**
     * List the labels.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /label/findLabels/{instanceName}`
     *
     * @returns The labels stored on this server.
     */
    findLabels(instanceName: string, options?: RequestOptions): Promise<LabelsFindLabelsAnswer>;
    /**
     * Read the labels from WhatsApp again.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /label/syncLabels/{instanceName}`
     *
     * @returns The labels, up to date.
     */
    syncLabels(instanceName: string, options?: RequestOptions): Promise<LabelsSyncLabelsAnswer>;
    /**
     * Put a label on a chat, or take it off.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /label/handleLabel/{instanceName}`
     *
     * @returns The chat and the label.
     */
    handleLabel(
      instanceName: string,
      data: LabelsHandleLabelData,
      options?: RequestOptions,
    ): Promise<LabelsHandleLabelAnswer>;
  };
  readonly incoming: {
    /**
     * Receive a message from your own channel.
     *
     * For instances that connect to your own service instead of WhatsApp.
     *
     * **Who can call it:** Does not take the `apikey` header. It checks the `x-webhook-secret` header: the secret of the instance or, if it has none, the common one of the server. With neither, anyone can write here.
     *
     * `POST /webhook/evolution`
     *
     * @returns It was received. Empty if no instance has that `numberId`.
     */
    receiveEvolution(
      data: IncomingReceiveEvolutionData,
      options?: RequestOptions,
    ): Promise<IncomingReceiveEvolutionAnswer>;
    /**
     * Create the secret of your own channel.
     *
     * It replaces the previous one, which stops working.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /webhook/evolution/secret/{instanceName}`
     *
     * @returns The secret. It is only shown here: keep it.
     */
    createEvolutionSecret(instanceName: string, options?: RequestOptions): Promise<IncomingCreateEvolutionSecretAnswer>;
    /**
     * Remove the secret of your own channel.
     *
     * The instance takes the common secret of the server again.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `DELETE /webhook/evolution/secret/{instanceName}`
     *
     * @returns It was removed.
     */
    deleteEvolutionSecret(instanceName: string, options?: RequestOptions): Promise<IncomingDeleteEvolutionSecretAnswer>;
    /**
     * Meta checks this address.
     *
     * **Who can call it:** Does not take the `apikey` header. Meta sends the token of `WA_BUSINESS_TOKEN_WEBHOOK`.
     *
     * `GET /webhook/meta`
     *
     * @returns The text Meta sent in `hub.challenge`.
     */
    verifyMeta(data?: IncomingVerifyMetaData, options?: RequestOptions): Promise<IncomingVerifyMetaAnswer>;
    /**
     * Receive the events of Meta.
     *
     * **Who can call it:** Does not take the `apikey` header. With `WA_BUSINESS_APP_SECRET` on the server, it checks the `X-Hub-Signature-256` signature. Without it, anyone can write here.
     *
     * `POST /webhook/meta`
     *
     * @returns It was received.
     */
    receiveMeta(data?: IncomingReceiveMetaData, options?: RequestOptions): Promise<IncomingReceiveMetaAnswer>;
    /**
     * The hub checks this address.
     *
     * **Who can call it:** Does not take the `apikey` header. The hub sends the token of `EVOLUTION_HUB_TOKEN_WEBHOOK`.
     *
     * `GET /webhook/evohub`
     *
     * @returns The text the hub sent in `hub.challenge`.
     */
    verifyEvohub(data?: IncomingVerifyEvohubData, options?: RequestOptions): Promise<IncomingVerifyEvohubAnswer>;
    /**
     * Receive the events of the hub.
     *
     * **Who can call it:** Does not take the `apikey` header. With `EVOLUTION_HUB_WEBHOOK_SECRET` on the server, it checks the `X-Hub-Signature-256` signature. Without it, anyone can write here.
     *
     * `POST /webhook/evohub`
     *
     * @returns It was received.
     */
    receiveEvohub(data?: IncomingReceiveEvohubData, options?: RequestOptions): Promise<IncomingReceiveEvohubAnswer>;
    /**
     * Receive the messages written in Chatwoot.
     *
     * **Who can call it:** Does not take the `apikey` header. The address that `POST /chatwoot/set/{instanceName}` gives to a new connection has a secret at the end. An older one without it accepts anyone: send `secureWebhook: true` to add it.
     *
     * `POST /chatwoot/webhook/{instanceName}`
     *
     * @returns It was received. It also answers 200, with `null`, if there is no instance with that name or it is not connected to Chatwoot.
     */
    receiveChatwoot(
      instanceName: string,
      data?: IncomingReceiveChatwootData,
      options?: RequestOptions,
    ): Promise<IncomingReceiveChatwootAnswer>;
  };
  readonly evohub: {
    /**
     * Get the plan of the account in the hub.
     *
     * **Who can call it:** Only with the global key.
     *
     * `GET /evohub/plan`
     *
     * @returns The plan, as the hub gives it.
     */
    plan(options?: RequestOptions): Promise<EvohubPlanAnswer>;
    /**
     * List the Meta apps that can be used.
     *
     * **Who can call it:** Only with the global key.
     *
     * `GET /evohub/meta-app-options`
     *
     * @returns The options, as the hub gives them.
     */
    metaAppOptions(options?: RequestOptions): Promise<EvohubMetaAppOptionsAnswer>;
    /**
     * List the channels of the hub.
     *
     * **Who can call it:** Only with the global key.
     *
     * `GET /evohub/channels`
     *
     * @returns The channels.
     */
    channels(data?: EvohubChannelsData, options?: RequestOptions): Promise<EvohubChannelsAnswer>;
    /**
     * Get a channel of the hub.
     *
     * **Who can call it:** Only with the global key.
     *
     * `GET /evohub/channels/{id}`
     *
     * @returns The channel. Careful: it brings its token.
     */
    channel(id: string, options?: RequestOptions): Promise<EvohubChannelAnswer>;
    /**
     * List the WhatsApp channels without an instance here.
     *
     * **Who can call it:** Only with the global key.
     *
     * `GET /evohub/available-channels`
     *
     * @returns The channels.
     */
    availableChannels(options?: RequestOptions): Promise<EvohubAvailableChannelsAnswer>;
    /**
     * Create an instance for a channel that already exists.
     *
     * **Who can call it:** Only with the global key.
     *
     * `POST /evohub/link-existing`
     *
     * @returns The new instance, as in `POST /instance/create`.
     */
    linkExisting(data: EvohubLinkExistingData, options?: RequestOptions): Promise<EvohubLinkExistingAnswer>;
    /**
     * Create a channel in the hub.
     *
     * **Who can call it:** Only with the global key.
     *
     * `POST /evohub/provision`
     *
     * @returns The token of the channel, its id, and the link to open to connect the number.
     */
    provision(data: EvohubProvisionData, options?: RequestOptions): Promise<EvohubProvisionAnswer>;
    /**
     * Connect a channel to its number in Meta.
     *
     * The data comes from the sign-up window of Meta.
     *
     * **Who can call it:** Only with the global key.
     *
     * `POST /evohub/channels/{id}/meta-connect`
     *
     * @returns What the hub answered.
     */
    channelsMetaConnect(
      id: string,
      data: EvohubChannelsMetaConnectData,
      options?: RequestOptions,
    ): Promise<EvohubChannelsMetaConnectAnswer>;
  };
  readonly baileys: {
    /**
     * Check an address.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /baileys/onWhatsapp/{instanceName}`
     *
     * @returns Whether it exists.
     */
    onWhatsapp(
      instanceName: string,
      data: BaileysOnWhatsappData,
      options?: RequestOptions,
    ): Promise<BaileysOnWhatsappAnswer>;
    /**
     * Create an id for a message.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /baileys/generateMessageID/{instanceName}`
     *
     * @returns The id.
     */
    generateMessageID(instanceName: string, options?: RequestOptions): Promise<BaileysGenerateMessageIDAnswer>;
    /**
     * Get the link to a profile picture.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /baileys/profilePictureUrl/{instanceName}`
     *
     * @returns The link.
     */
    profilePictureUrl(
      instanceName: string,
      data: BaileysProfilePictureUrlData,
      options?: RequestOptions,
    ): Promise<BaileysProfilePictureUrlAnswer>;
    /**
     * Prepare the encryption with some devices.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /baileys/assertSessions/{instanceName}`
     *
     * @returns Whether new sessions were asked for.
     */
    assertSessions(
      instanceName: string,
      data: BaileysAssertSessionsData,
      options?: RequestOptions,
    ): Promise<BaileysAssertSessionsAnswer>;
    /**
     * Encrypt a message for some devices.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /baileys/createParticipantNodes/{instanceName}`
     *
     * @returns The encrypted nodes, in base64.
     */
    createParticipantNodes(
      instanceName: string,
      data: BaileysCreateParticipantNodesData,
      options?: RequestOptions,
    ): Promise<BaileysCreateParticipantNodesAnswer>;
    /**
     * List the devices of some people.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /baileys/getUSyncDevices/{instanceName}`
     *
     * @returns The devices.
     */
    getUSyncDevices(
      instanceName: string,
      data: BaileysGetUSyncDevicesData,
      options?: RequestOptions,
    ): Promise<BaileysGetUSyncDevicesAnswer>;
    /**
     * Create a tag for a request.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /baileys/generateMessageTag/{instanceName}`
     *
     * @returns The tag.
     */
    generateMessageTag(instanceName: string, options?: RequestOptions): Promise<BaileysGenerateMessageTagAnswer>;
    /**
     * Send a raw node to WhatsApp.
     *
     * No send limit counts it.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** Only with the global key.
     *
     * `POST /baileys/sendNode/{instanceName}`
     *
     * @returns It left. The answer of WhatsApp, if any, does not come here.
     */
    sendNode(instanceName: string, data: BaileysSendNodeData, options?: RequestOptions): Promise<BaileysSendNodeAnswer>;
    /**
     * Decrypt a message.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /baileys/signalRepositoryDecryptMessage/{instanceName}`
     *
     * @returns The content, in base64.
     */
    signalRepositoryDecryptMessage(
      instanceName: string,
      data: BaileysSignalRepositoryDecryptMessageData,
      options?: RequestOptions,
    ): Promise<BaileysSignalRepositoryDecryptMessageAnswer>;
    /**
     * Get the account that is connected.
     *
     * **Where it works:** WhatsApp Web instances only.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /baileys/getAuthState/{instanceName}`
     *
     * @returns Its addresses, its name and the signed data of the linked device.
     */
    getAuthState(instanceName: string, options?: RequestOptions): Promise<BaileysGetAuthStateAnswer>;
  };
  readonly events: {
    /**
     * Send the events to a URL.
     *
     * What your URL receives is under **Webhooks**, at the end of the page. Without `events`, all of them. With `byEvents`, each event goes to its own path after the URL, such as `/messages-upsert`.
     *
     * With `base64`, the messages that arrive with a file bring it inside, in `message.base64`. It takes effect at once. In the official channels, not the stickers. In an instance of your own channel (`EVOLUTION`), it is for what you send, when the server has no S3: without either of them, the event does not carry the file.
     *
     * `headers` are sent with every event: use one to check that the events are yours. One called `jwt_key` is not sent: it signs a token (JWT, HS256) that lasts 10 minutes and goes in `Authorization: Bearer`. Each attempt has its own.
     *
     * An address of an internal network, such as `localhost`, gets nothing unless the server has `OUTBOUND_ALLOW_PRIVATE_NETWORK=true`. This route accepts it all the same, and says it in `warnings`.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /webhook/set/{instanceName}`
     *
     * @returns The settings that were saved. With `warnings`, something will not work.
     */
    setWebhook(
      instanceName: string,
      data: EventsSetWebhookData,
      options?: RequestOptions,
    ): Promise<EventsSetWebhookAnswer>;
    /**
     * Get the events sent by webhook.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /webhook/find/{instanceName}`
     *
     * @returns The settings, or `null` if there are none.
     */
    findWebhook(instanceName: string, options?: RequestOptions): Promise<EventsFindWebhookAnswer>;
    /**
     * Send the events by WebSocket.
     *
     * Only with `WEBSOCKET_ENABLED=true` on the server. Without `events`, all of them. Connect a Socket.IO client to the address of the server followed by `/` and the name of the instance, with its key as `apikey` in the query, in a header or in `auth`. Each event arrives with its name, such as `messages.upsert`. It brings the fields of the webhook, except `destination`.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /websocket/set/{instanceName}`
     *
     * @returns The settings that were saved. Empty if the server has it turned off.
     */
    setWebsocket(
      instanceName: string,
      data: EventsSetWebsocketData,
      options?: RequestOptions,
    ): Promise<EventsSetWebsocketAnswer>;
    /**
     * Get the events sent by WebSocket.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /websocket/find/{instanceName}`
     *
     * @returns The settings, or `null` if there are none. Empty if the server has it turned off.
     */
    findWebsocket(instanceName: string, options?: RequestOptions): Promise<EventsFindWebsocketAnswer>;
    /**
     * Send the events by RabbitMQ.
     *
     * Only with `RABBITMQ_ENABLED=true` on the server. Without `events`, all of them. Each event has a queue, such as `support.messages.upsert`, in an exchange with the name of the instance. With `RABBITMQ_GLOBAL_ENABLED=true`, the server also puts the events of all the instances in queues of its own. It brings the fields of the webhook, except `destination`.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /rabbitmq/set/{instanceName}`
     *
     * @returns The settings that were saved. Empty if the server has it turned off.
     */
    setRabbitmq(
      instanceName: string,
      data: EventsSetRabbitmqData,
      options?: RequestOptions,
    ): Promise<EventsSetRabbitmqAnswer>;
    /**
     * Get the events sent by RabbitMQ.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /rabbitmq/find/{instanceName}`
     *
     * @returns The settings, or `null` if there are none. Empty if the server has it turned off.
     */
    findRabbitmq(instanceName: string, options?: RequestOptions): Promise<EventsFindRabbitmqAnswer>;
    /**
     * Send the events by NATS.
     *
     * Only with `NATS_ENABLED=true` on the server. Without `events`, all of them. Each event has a subject, such as `support.messages.upsert`. It brings the fields of the webhook, except `destination`.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /nats/set/{instanceName}`
     *
     * @returns The settings that were saved. Empty if the server has it turned off.
     */
    setNats(instanceName: string, data: EventsSetNatsData, options?: RequestOptions): Promise<EventsSetNatsAnswer>;
    /**
     * Get the events sent by NATS.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /nats/find/{instanceName}`
     *
     * @returns The settings, or `null` if there are none. Empty if the server has it turned off.
     */
    findNats(instanceName: string, options?: RequestOptions): Promise<EventsFindNatsAnswer>;
    /**
     * Send the events by Pusher.
     *
     * Only with `PUSHER_ENABLED=true` on the server. Without `events`, all of them. The channel has the name of the instance or, with `PUSHER_PRIVATE_CHANNELS=true` on the server, `private-` and its id. An event of more than 10 KB is not sent, and only the log of the server says it: messages with a photo or a video can go over it. A QR code goes without its image.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /pusher/set/{instanceName}`
     *
     * @returns The settings that were saved.
     */
    setPusher(
      instanceName: string,
      data: EventsSetPusherData,
      options?: RequestOptions,
    ): Promise<EventsSetPusherAnswer>;
    /**
     * Get the events sent by Pusher.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /pusher/find/{instanceName}`
     *
     * @returns The settings, or `null` if there are none. Empty if the server has it turned off.
     */
    findPusher(instanceName: string, options?: RequestOptions): Promise<EventsFindPusherAnswer>;
    /**
     * Send the events by Amazon SQS.
     *
     * Only with `SQS_ENABLED=true` on the server. Without `events`, all of them. Each event has a queue, such as `support_messages_upsert.fifo`. If the server has `SQS_GLOBAL_ENABLED=true`, the queues and the events are the ones of the server and this route changes nothing. It brings the fields of the webhook, except `destination`.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /sqs/set/{instanceName}`
     *
     * @returns The settings that were saved. Empty if the server has it turned off.
     */
    setSqs(instanceName: string, data: EventsSetSqsData, options?: RequestOptions): Promise<EventsSetSqsAnswer>;
    /**
     * Get the events sent by Amazon SQS.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /sqs/find/{instanceName}`
     *
     * @returns The settings, or `null` if there are none. Empty if the server has it turned off.
     */
    findSqs(instanceName: string, options?: RequestOptions): Promise<EventsFindSqsAnswer>;
    /**
     * Send the events by Kafka.
     *
     * Only with `KAFKA_ENABLED=true` on the server. Without `events`, all of them. Each event has a topic, such as `evolution.support.messages.upsert`: the first part is `KAFKA_TOPIC_PREFIX`. It brings the fields of the webhook, except `destination`.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /kafka/set/{instanceName}`
     *
     * @returns The settings that were saved. Empty if the server has it turned off.
     */
    setKafka(instanceName: string, data: EventsSetKafkaData, options?: RequestOptions): Promise<EventsSetKafkaAnswer>;
    /**
     * Get the events sent by Kafka.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /kafka/find/{instanceName}`
     *
     * @returns The settings, or `null` if there are none. Empty if the server has it turned off.
     */
    findKafka(instanceName: string, options?: RequestOptions): Promise<EventsFindKafkaAnswer>;
  };
  readonly evolutionBot: {
    /**
     * Create a bot.
     *
     * It answers the messages that match its trigger: `keyword` needs `triggerOperator` and `triggerValue`, and `advanced` needs `triggerValue`. Fields you leave out take the value of the settings.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /evolutionBot/create/{instanceName}`
     *
     * @returns The new bot. Its `id` names it in the other routes.
     */
    create(
      instanceName: string,
      data: EvolutionBotCreateData,
      options?: RequestOptions,
    ): Promise<EvolutionBotCreateAnswer>;
    /**
     * List the bots.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /evolutionBot/find/{instanceName}`
     *
     * @returns The bots of the instance.
     */
    find(instanceName: string, options?: RequestOptions): Promise<EvolutionBotFindAnswer>;
    /**
     * Get a bot.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /evolutionBot/fetch/{evolutionBotId}/{instanceName}`
     *
     * @returns The bot, or `null` if the instance has none with that id.
     */
    fetch(instanceName: string, evolutionBotId: string, options?: RequestOptions): Promise<EvolutionBotFetchAnswer>;
    /**
     * Change a bot.
     *
     * Send the whole bot, not only what changes.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `PUT /evolutionBot/update/{evolutionBotId}/{instanceName}`
     *
     * @returns The bot as it is now.
     */
    update(
      instanceName: string,
      evolutionBotId: string,
      data: EvolutionBotUpdateData,
      options?: RequestOptions,
    ): Promise<EvolutionBotUpdateAnswer>;
    /**
     * Delete a bot.
     *
     * Its open conversations end too.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `DELETE /evolutionBot/delete/{evolutionBotId}/{instanceName}`
     *
     * @returns The id of the bot that was deleted.
     */
    delete(instanceName: string, evolutionBotId: string, options?: RequestOptions): Promise<EvolutionBotDeleteAnswer>;
    /**
     * Change the settings that bots share.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /evolutionBot/settings/{instanceName}`
     *
     * @returns The settings that were saved.
     */
    settings(
      instanceName: string,
      data: EvolutionBotSettingsData,
      options?: RequestOptions,
    ): Promise<EvolutionBotSettingsAnswer>;
    /**
     * Get the settings that bots share.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /evolutionBot/fetchSettings/{instanceName}`
     *
     * @returns The settings.
     */
    fetchSettings(instanceName: string, options?: RequestOptions): Promise<EvolutionBotFetchSettingsAnswer>;
    /**
     * Pause, resume or end the conversation of a bot.
     *
     * `paused` lets a person take over, `opened` gives the chat back to the bot, `closed` ends the conversation and `delete` deletes it. Without `keepOpen` in the settings, `closed` deletes it too. With `stopReply`, an answer that was on its way is not sent.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /evolutionBot/changeStatus/{instanceName}`
     *
     * @returns The chat and its state.
     */
    changeStatus(
      instanceName: string,
      data: EvolutionBotChangeStatusData,
      options?: RequestOptions,
    ): Promise<EvolutionBotChangeStatusAnswer>;
    /**
     * List the conversations of a bot.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /evolutionBot/fetchSessions/{evolutionBotId}/{instanceName}`
     *
     * @returns The conversations and their state.
     */
    fetchSessions(
      instanceName: string,
      evolutionBotId: string,
      data?: EvolutionBotFetchSessionsData,
      options?: RequestOptions,
    ): Promise<EvolutionBotFetchSessionsAnswer>;
    /**
     * Choose which chats bots do not answer.
     *
     * `@g.us` ignores all groups and `@s.whatsapp.net` all people.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /evolutionBot/ignoreJid/{instanceName}`
     *
     * @returns The chats that are ignored now.
     */
    ignoreJid(
      instanceName: string,
      data: EvolutionBotIgnoreJidData,
      options?: RequestOptions,
    ): Promise<EvolutionBotIgnoreJidAnswer>;
  };
  readonly chatwoot: {
    /**
     * Connect the instance to Chatwoot.
     *
     * With `autoCreate`, it creates the inbox. `signMsg` puts the name of the agent before each message.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /chatwoot/set/{instanceName}`
     *
     * @returns The settings that were saved and, in `webhook_url`, the address to give to Chatwoot.
     */
    set(instanceName: string, data: ChatwootSetData, options?: RequestOptions): Promise<ChatwootSetAnswer>;
    /**
     * Get the connection with Chatwoot.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /chatwoot/find/{instanceName}`
     *
     * @returns The settings and the address to give to Chatwoot. `enabled: false` if there are none.
     */
    find(instanceName: string, options?: RequestOptions): Promise<ChatwootFindAnswer>;
  };
  readonly typebot: {
    /**
     * Create a bot.
     *
     * It answers the messages that match its trigger: `keyword` needs `triggerOperator` and `triggerValue`, and `advanced` needs `triggerValue`. Fields you leave out take the value of the settings.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /typebot/create/{instanceName}`
     *
     * @returns The new bot. Its `id` names it in the other routes.
     */
    create(instanceName: string, data: TypebotCreateData, options?: RequestOptions): Promise<TypebotCreateAnswer>;
    /**
     * List the bots.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /typebot/find/{instanceName}`
     *
     * @returns The bots of the instance.
     */
    find(instanceName: string, options?: RequestOptions): Promise<TypebotFindAnswer>;
    /**
     * Get a bot.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /typebot/fetch/{typebotId}/{instanceName}`
     *
     * @returns The bot, or `null` if the instance has none with that id.
     */
    fetch(instanceName: string, typebotId: string, options?: RequestOptions): Promise<TypebotFetchAnswer>;
    /**
     * Change a bot.
     *
     * Send the whole bot, not only what changes.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `PUT /typebot/update/{typebotId}/{instanceName}`
     *
     * @returns The bot as it is now.
     */
    update(
      instanceName: string,
      typebotId: string,
      data: TypebotUpdateData,
      options?: RequestOptions,
    ): Promise<TypebotUpdateAnswer>;
    /**
     * Delete a bot.
     *
     * Its open conversations end too.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `DELETE /typebot/delete/{typebotId}/{instanceName}`
     *
     * @returns The id of the bot that was deleted.
     */
    delete(instanceName: string, typebotId: string, options?: RequestOptions): Promise<TypebotDeleteAnswer>;
    /**
     * Change the settings that bots share.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /typebot/settings/{instanceName}`
     *
     * @returns The settings that were saved.
     */
    settings(instanceName: string, data: TypebotSettingsData, options?: RequestOptions): Promise<TypebotSettingsAnswer>;
    /**
     * Get the settings that bots share.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /typebot/fetchSettings/{instanceName}`
     *
     * @returns The settings.
     */
    fetchSettings(instanceName: string, options?: RequestOptions): Promise<TypebotFetchSettingsAnswer>;
    /**
     * Start a flow in a chat.
     *
     * Without `startSession`, only the first messages of the flow are sent. With `startSession: true` the flow goes on with what the person answers, and more things change: the conversations that the chat had open with any bot end and, if the instance has no bot with that `url` and `typebot`, one is created **and stays on**. Look for it with `GET /typebot/find/{instanceName}`.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /typebot/start/{instanceName}`
     *
     * @returns The flow that was asked for.
     */
    start(instanceName: string, data: TypebotStartData, options?: RequestOptions): Promise<TypebotStartAnswer>;
    /**
     * Pause, resume or end the conversation of a bot.
     *
     * `paused` lets a person take over, `opened` gives the chat back to the bot, `closed` ends the conversation and `delete` deletes it. Without `keepOpen` in the settings, `closed` deletes it too. With `stopReply`, an answer that was on its way is not sent.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /typebot/changeStatus/{instanceName}`
     *
     * @returns The chat and its state.
     */
    changeStatus(
      instanceName: string,
      data: TypebotChangeStatusData,
      options?: RequestOptions,
    ): Promise<TypebotChangeStatusAnswer>;
    /**
     * List the conversations of a bot.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /typebot/fetchSessions/{typebotId}/{instanceName}`
     *
     * @returns The conversations and their state.
     */
    fetchSessions(
      instanceName: string,
      typebotId: string,
      data?: TypebotFetchSessionsData,
      options?: RequestOptions,
    ): Promise<TypebotFetchSessionsAnswer>;
    /**
     * Choose which chats bots do not answer.
     *
     * `@g.us` ignores all groups and `@s.whatsapp.net` all people.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /typebot/ignoreJid/{instanceName}`
     *
     * @returns The chats that are ignored now.
     */
    ignoreJid(
      instanceName: string,
      data: TypebotIgnoreJidData,
      options?: RequestOptions,
    ): Promise<TypebotIgnoreJidAnswer>;
  };
  readonly openai: {
    /**
     * Save a key of OpenAI.
     *
     * Bots and settings name it by its id, in `openaiCredsId`. An instance cannot have the same name or key twice.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /openai/creds/{instanceName}`
     *
     * @returns The key that was saved, with its id.
     */
    createCreds(
      instanceName: string,
      data: OpenaiCreateCredsData,
      options?: RequestOptions,
    ): Promise<OpenaiCreateCredsAnswer>;
    /**
     * List the keys of OpenAI.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /openai/creds/{instanceName}`
     *
     * @returns The keys, and the assistants of each one.
     */
    findCreds(instanceName: string, options?: RequestOptions): Promise<OpenaiFindCredsAnswer>;
    /**
     * Delete a key of OpenAI.
     *
     * The bots that use it are deleted too. It fails while it is the key of the settings: change it there first.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `DELETE /openai/creds/{openaiCredsId}/{instanceName}`
     *
     * @returns The id of the key that was deleted.
     */
    deleteCreds(
      instanceName: string,
      openaiCredsId: string,
      options?: RequestOptions,
    ): Promise<OpenaiDeleteCredsAnswer>;
    /**
     * Create a bot.
     *
     * An `assistant` needs `assistantId`, and `chatCompletion` needs `model` and `maxTokens`. It answers the messages that match its trigger: `keyword` needs `triggerOperator` and `triggerValue`, and `advanced` needs `triggerValue`. Fields you leave out take the value of the settings.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /openai/create/{instanceName}`
     *
     * @returns The new bot. Its `id` names it in the other routes.
     */
    create(instanceName: string, data: OpenaiCreateData, options?: RequestOptions): Promise<OpenaiCreateAnswer>;
    /**
     * List the bots.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /openai/find/{instanceName}`
     *
     * @returns The bots of the instance.
     */
    find(instanceName: string, options?: RequestOptions): Promise<OpenaiFindAnswer>;
    /**
     * Get a bot.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /openai/fetch/{openaiBotId}/{instanceName}`
     *
     * @returns The bot, or `null` if the instance has none with that id.
     */
    fetch(instanceName: string, openaiBotId: string, options?: RequestOptions): Promise<OpenaiFetchAnswer>;
    /**
     * Change a bot.
     *
     * Send the whole bot, not only what changes.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `PUT /openai/update/{openaiBotId}/{instanceName}`
     *
     * @returns The bot as it is now.
     */
    update(
      instanceName: string,
      openaiBotId: string,
      data: OpenaiUpdateData,
      options?: RequestOptions,
    ): Promise<OpenaiUpdateAnswer>;
    /**
     * Delete a bot.
     *
     * Its open conversations end too.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `DELETE /openai/delete/{openaiBotId}/{instanceName}`
     *
     * @returns The id of the bot that was deleted.
     */
    delete(instanceName: string, openaiBotId: string, options?: RequestOptions): Promise<OpenaiDeleteAnswer>;
    /**
     * Change the settings that bots share.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /openai/settings/{instanceName}`
     *
     * @returns The settings that were saved.
     */
    settings(instanceName: string, data: OpenaiSettingsData, options?: RequestOptions): Promise<OpenaiSettingsAnswer>;
    /**
     * Get the settings that bots share.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /openai/fetchSettings/{instanceName}`
     *
     * @returns The settings.
     */
    fetchSettings(instanceName: string, options?: RequestOptions): Promise<OpenaiFetchSettingsAnswer>;
    /**
     * Pause, resume or end the conversation of a bot.
     *
     * `paused` lets a person take over, `opened` gives the chat back to the bot, `closed` ends the conversation and `delete` deletes it. Without `keepOpen` in the settings, `closed` deletes it too. With `stopReply`, an answer that was on its way is not sent.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /openai/changeStatus/{instanceName}`
     *
     * @returns The chat and its state.
     */
    changeStatus(
      instanceName: string,
      data: OpenaiChangeStatusData,
      options?: RequestOptions,
    ): Promise<OpenaiChangeStatusAnswer>;
    /**
     * List the conversations of a bot.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /openai/fetchSessions/{openaiBotId}/{instanceName}`
     *
     * @returns The conversations and their state.
     */
    fetchSessions(
      instanceName: string,
      openaiBotId: string,
      data?: OpenaiFetchSessionsData,
      options?: RequestOptions,
    ): Promise<OpenaiFetchSessionsAnswer>;
    /**
     * Choose which chats bots do not answer.
     *
     * `@g.us` ignores all groups and `@s.whatsapp.net` all people. First save the settings or create a bot.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /openai/ignoreJid/{instanceName}`
     *
     * @returns The chats that are ignored now.
     */
    ignoreJid(
      instanceName: string,
      data: OpenaiIgnoreJidData,
      options?: RequestOptions,
    ): Promise<OpenaiIgnoreJidAnswer>;
    /**
     * List the models of OpenAI.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /openai/getModels/{instanceName}`
     *
     * @returns The models that the key can use.
     */
    getModels(
      instanceName: string,
      data?: OpenaiGetModelsData,
      options?: RequestOptions,
    ): Promise<OpenaiGetModelsAnswer>;
  };
  readonly dify: {
    /**
     * Create a bot.
     *
     * It answers the messages that match its trigger: `keyword` needs `triggerOperator` and `triggerValue`, and `advanced` needs `triggerValue`. Fields you leave out take the value of the settings.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /dify/create/{instanceName}`
     *
     * @returns The new bot. Its `id` names it in the other routes.
     */
    create(instanceName: string, data: DifyCreateData, options?: RequestOptions): Promise<DifyCreateAnswer>;
    /**
     * List the bots.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /dify/find/{instanceName}`
     *
     * @returns The bots of the instance.
     */
    find(instanceName: string, options?: RequestOptions): Promise<DifyFindAnswer>;
    /**
     * Get a bot.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /dify/fetch/{difyId}/{instanceName}`
     *
     * @returns The bot, or `null` if the instance has none with that id.
     */
    fetch(instanceName: string, difyId: string, options?: RequestOptions): Promise<DifyFetchAnswer>;
    /**
     * Change a bot.
     *
     * Send the whole bot, not only what changes.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `PUT /dify/update/{difyId}/{instanceName}`
     *
     * @returns The bot as it is now.
     */
    update(
      instanceName: string,
      difyId: string,
      data: DifyUpdateData,
      options?: RequestOptions,
    ): Promise<DifyUpdateAnswer>;
    /**
     * Delete a bot.
     *
     * Its open conversations end too.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `DELETE /dify/delete/{difyId}/{instanceName}`
     *
     * @returns The id of the bot that was deleted.
     */
    delete(instanceName: string, difyId: string, options?: RequestOptions): Promise<DifyDeleteAnswer>;
    /**
     * Change the settings that bots share.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /dify/settings/{instanceName}`
     *
     * @returns The settings that were saved.
     */
    settings(instanceName: string, data: DifySettingsData, options?: RequestOptions): Promise<DifySettingsAnswer>;
    /**
     * Get the settings that bots share.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /dify/fetchSettings/{instanceName}`
     *
     * @returns The settings.
     */
    fetchSettings(instanceName: string, options?: RequestOptions): Promise<DifyFetchSettingsAnswer>;
    /**
     * Pause, resume or end the conversation of a bot.
     *
     * `paused` lets a person take over, `opened` gives the chat back to the bot, `closed` ends the conversation and `delete` deletes it. Without `keepOpen` in the settings, `closed` deletes it too. With `stopReply`, an answer that was on its way is not sent.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /dify/changeStatus/{instanceName}`
     *
     * @returns The chat and its state.
     */
    changeStatus(
      instanceName: string,
      data: DifyChangeStatusData,
      options?: RequestOptions,
    ): Promise<DifyChangeStatusAnswer>;
    /**
     * List the conversations of a bot.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /dify/fetchSessions/{difyId}/{instanceName}`
     *
     * @returns The conversations and their state.
     */
    fetchSessions(
      instanceName: string,
      difyId: string,
      data?: DifyFetchSessionsData,
      options?: RequestOptions,
    ): Promise<DifyFetchSessionsAnswer>;
    /**
     * Choose which chats bots do not answer.
     *
     * `@g.us` ignores all groups and `@s.whatsapp.net` all people.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /dify/ignoreJid/{instanceName}`
     *
     * @returns The chats that are ignored now.
     */
    ignoreJid(instanceName: string, data: DifyIgnoreJidData, options?: RequestOptions): Promise<DifyIgnoreJidAnswer>;
  };
  readonly flowise: {
    /**
     * Create a bot.
     *
     * It answers the messages that match its trigger: `keyword` needs `triggerOperator` and `triggerValue`, and `advanced` needs `triggerValue`. Fields you leave out take the value of the settings.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /flowise/create/{instanceName}`
     *
     * @returns The new bot. Its `id` names it in the other routes.
     */
    create(instanceName: string, data: FlowiseCreateData, options?: RequestOptions): Promise<FlowiseCreateAnswer>;
    /**
     * List the bots.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /flowise/find/{instanceName}`
     *
     * @returns The bots of the instance.
     */
    find(instanceName: string, options?: RequestOptions): Promise<FlowiseFindAnswer>;
    /**
     * Get a bot.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /flowise/fetch/{flowiseId}/{instanceName}`
     *
     * @returns The bot, or `null` if the instance has none with that id.
     */
    fetch(instanceName: string, flowiseId: string, options?: RequestOptions): Promise<FlowiseFetchAnswer>;
    /**
     * Change a bot.
     *
     * Send the whole bot, not only what changes.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `PUT /flowise/update/{flowiseId}/{instanceName}`
     *
     * @returns The bot as it is now.
     */
    update(
      instanceName: string,
      flowiseId: string,
      data: FlowiseUpdateData,
      options?: RequestOptions,
    ): Promise<FlowiseUpdateAnswer>;
    /**
     * Delete a bot.
     *
     * Its open conversations end too.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `DELETE /flowise/delete/{flowiseId}/{instanceName}`
     *
     * @returns The id of the bot that was deleted.
     */
    delete(instanceName: string, flowiseId: string, options?: RequestOptions): Promise<FlowiseDeleteAnswer>;
    /**
     * Change the settings that bots share.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /flowise/settings/{instanceName}`
     *
     * @returns The settings that were saved.
     */
    settings(instanceName: string, data: FlowiseSettingsData, options?: RequestOptions): Promise<FlowiseSettingsAnswer>;
    /**
     * Get the settings that bots share.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /flowise/fetchSettings/{instanceName}`
     *
     * @returns The settings.
     */
    fetchSettings(instanceName: string, options?: RequestOptions): Promise<FlowiseFetchSettingsAnswer>;
    /**
     * Pause, resume or end the conversation of a bot.
     *
     * `paused` lets a person take over, `opened` gives the chat back to the bot, `closed` ends the conversation and `delete` deletes it. Without `keepOpen` in the settings, `closed` deletes it too. With `stopReply`, an answer that was on its way is not sent.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /flowise/changeStatus/{instanceName}`
     *
     * @returns The chat and its state.
     */
    changeStatus(
      instanceName: string,
      data: FlowiseChangeStatusData,
      options?: RequestOptions,
    ): Promise<FlowiseChangeStatusAnswer>;
    /**
     * List the conversations of a bot.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /flowise/fetchSessions/{flowiseId}/{instanceName}`
     *
     * @returns The conversations and their state.
     */
    fetchSessions(
      instanceName: string,
      flowiseId: string,
      data?: FlowiseFetchSessionsData,
      options?: RequestOptions,
    ): Promise<FlowiseFetchSessionsAnswer>;
    /**
     * Choose which chats bots do not answer.
     *
     * `@g.us` ignores all groups and `@s.whatsapp.net` all people.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /flowise/ignoreJid/{instanceName}`
     *
     * @returns The chats that are ignored now.
     */
    ignoreJid(
      instanceName: string,
      data: FlowiseIgnoreJidData,
      options?: RequestOptions,
    ): Promise<FlowiseIgnoreJidAnswer>;
  };
  readonly n8n: {
    /**
     * Create a bot.
     *
     * It answers the messages that match its trigger: `keyword` needs `triggerOperator` and `triggerValue`, and `advanced` needs `triggerValue`. Fields you leave out take the value of the settings.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /n8n/create/{instanceName}`
     *
     * @returns The new bot. Its `id` names it in the other routes.
     */
    create(instanceName: string, data: N8nCreateData, options?: RequestOptions): Promise<N8nCreateAnswer>;
    /**
     * List the bots.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /n8n/find/{instanceName}`
     *
     * @returns The bots of the instance.
     */
    find(instanceName: string, options?: RequestOptions): Promise<N8nFindAnswer>;
    /**
     * Get a bot.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /n8n/fetch/{n8nId}/{instanceName}`
     *
     * @returns The bot, or `null` if the instance has none with that id.
     */
    fetch(instanceName: string, n8nId: string, options?: RequestOptions): Promise<N8nFetchAnswer>;
    /**
     * Change a bot.
     *
     * Send the whole bot, not only what changes.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `PUT /n8n/update/{n8nId}/{instanceName}`
     *
     * @returns The bot as it is now.
     */
    update(
      instanceName: string,
      n8nId: string,
      data: N8nUpdateData,
      options?: RequestOptions,
    ): Promise<N8nUpdateAnswer>;
    /**
     * Delete a bot.
     *
     * Its open conversations end too.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `DELETE /n8n/delete/{n8nId}/{instanceName}`
     *
     * @returns The id of the bot that was deleted.
     */
    delete(instanceName: string, n8nId: string, options?: RequestOptions): Promise<N8nDeleteAnswer>;
    /**
     * Change the settings that bots share.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /n8n/settings/{instanceName}`
     *
     * @returns The settings that were saved.
     */
    settings(instanceName: string, data: N8nSettingsData, options?: RequestOptions): Promise<N8nSettingsAnswer>;
    /**
     * Get the settings that bots share.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /n8n/fetchSettings/{instanceName}`
     *
     * @returns The settings.
     */
    fetchSettings(instanceName: string, options?: RequestOptions): Promise<N8nFetchSettingsAnswer>;
    /**
     * Pause, resume or end the conversation of a bot.
     *
     * `paused` lets a person take over, `opened` gives the chat back to the bot, `closed` ends the conversation and `delete` deletes it. Without `keepOpen` in the settings, `closed` deletes it too. With `stopReply`, an answer that was on its way is not sent.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /n8n/changeStatus/{instanceName}`
     *
     * @returns The chat and its state.
     */
    changeStatus(
      instanceName: string,
      data: N8nChangeStatusData,
      options?: RequestOptions,
    ): Promise<N8nChangeStatusAnswer>;
    /**
     * List the conversations of a bot.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /n8n/fetchSessions/{n8nId}/{instanceName}`
     *
     * @returns The conversations and their state.
     */
    fetchSessions(
      instanceName: string,
      n8nId: string,
      data?: N8nFetchSessionsData,
      options?: RequestOptions,
    ): Promise<N8nFetchSessionsAnswer>;
    /**
     * Choose which chats bots do not answer.
     *
     * `@g.us` ignores all groups and `@s.whatsapp.net` all people.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /n8n/ignoreJid/{instanceName}`
     *
     * @returns The chats that are ignored now.
     */
    ignoreJid(instanceName: string, data: N8nIgnoreJidData, options?: RequestOptions): Promise<N8nIgnoreJidAnswer>;
  };
  readonly evoai: {
    /**
     * Create a bot.
     *
     * It answers the messages that match its trigger: `keyword` needs `triggerOperator` and `triggerValue`, and `advanced` needs `triggerValue`. Fields you leave out take the value of the settings.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /evoai/create/{instanceName}`
     *
     * @returns The new bot. Its `id` names it in the other routes.
     */
    create(instanceName: string, data: EvoaiCreateData, options?: RequestOptions): Promise<EvoaiCreateAnswer>;
    /**
     * List the bots.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /evoai/find/{instanceName}`
     *
     * @returns The bots of the instance.
     */
    find(instanceName: string, options?: RequestOptions): Promise<EvoaiFindAnswer>;
    /**
     * Get a bot.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /evoai/fetch/{evoaiId}/{instanceName}`
     *
     * @returns The bot, or `null` if the instance has none with that id.
     */
    fetch(instanceName: string, evoaiId: string, options?: RequestOptions): Promise<EvoaiFetchAnswer>;
    /**
     * Change a bot.
     *
     * Send the whole bot, not only what changes.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `PUT /evoai/update/{evoaiId}/{instanceName}`
     *
     * @returns The bot as it is now.
     */
    update(
      instanceName: string,
      evoaiId: string,
      data: EvoaiUpdateData,
      options?: RequestOptions,
    ): Promise<EvoaiUpdateAnswer>;
    /**
     * Delete a bot.
     *
     * Its open conversations end too.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `DELETE /evoai/delete/{evoaiId}/{instanceName}`
     *
     * @returns The id of the bot that was deleted.
     */
    delete(instanceName: string, evoaiId: string, options?: RequestOptions): Promise<EvoaiDeleteAnswer>;
    /**
     * Change the settings that bots share.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /evoai/settings/{instanceName}`
     *
     * @returns The settings that were saved.
     */
    settings(instanceName: string, data: EvoaiSettingsData, options?: RequestOptions): Promise<EvoaiSettingsAnswer>;
    /**
     * Get the settings that bots share.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /evoai/fetchSettings/{instanceName}`
     *
     * @returns The settings.
     */
    fetchSettings(instanceName: string, options?: RequestOptions): Promise<EvoaiFetchSettingsAnswer>;
    /**
     * Pause, resume or end the conversation of a bot.
     *
     * `paused` lets a person take over, `opened` gives the chat back to the bot, `closed` ends the conversation and `delete` deletes it. Without `keepOpen` in the settings, `closed` deletes it too. With `stopReply`, an answer that was on its way is not sent.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /evoai/changeStatus/{instanceName}`
     *
     * @returns The chat and its state.
     */
    changeStatus(
      instanceName: string,
      data: EvoaiChangeStatusData,
      options?: RequestOptions,
    ): Promise<EvoaiChangeStatusAnswer>;
    /**
     * List the conversations of a bot.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `GET /evoai/fetchSessions/{evoaiId}/{instanceName}`
     *
     * @returns The conversations and their state.
     */
    fetchSessions(
      instanceName: string,
      evoaiId: string,
      data?: EvoaiFetchSessionsData,
      options?: RequestOptions,
    ): Promise<EvoaiFetchSessionsAnswer>;
    /**
     * Choose which chats bots do not answer.
     *
     * `@g.us` ignores all groups and `@s.whatsapp.net` all people.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /evoai/ignoreJid/{instanceName}`
     *
     * @returns The chats that are ignored now.
     */
    ignoreJid(instanceName: string, data: EvoaiIgnoreJidData, options?: RequestOptions): Promise<EvoaiIgnoreJidAnswer>;
  };
  readonly storage: {
    /**
     * Find stored files.
     *
     * By `type`, `id`, `messageId` or several of them. In a WhatsApp Web instance the types are `imageMessage`, `videoMessage`, `audioMessage`, `documentMessage`, `stickerMessage` and `ptvMessage`. In the official API, `image`, `video`, `audio` and `document`: stickers are not stored.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /s3/getMedia/{instanceName}`
     *
     * @returns The files and the messages they came in.
     */
    getMedia(
      instanceName: string,
      data?: StorageGetMediaData,
      options?: RequestOptions,
    ): Promise<StorageGetMediaAnswer>;
    /**
     * Get a link to a stored file.
     *
     * The link works for 7 days, or for the seconds of `expiry`.
     *
     * **Who can call it:** With the key of the instance or the global key.
     *
     * `POST /s3/getMediaUrl/{instanceName}`
     *
     * @returns The link in `mediaUrl`, and the file.
     */
    getMediaUrl(
      instanceName: string,
      data: StorageGetMediaUrlData,
      options?: RequestOptions,
    ): Promise<StorageGetMediaUrlAnswer>;
  };
}

/** The name of an event, as it arrives. */
export type WebhookEventName =
  | 'application.startup'
  | 'qrcode.updated'
  | 'messages.set'
  | 'messages.upsert'
  | 'messages.edited'
  | 'messages.update'
  | 'messages.delete'
  | 'send.message'
  | 'send.message.update'
  | 'contacts.set'
  | 'contacts.upsert'
  | 'contacts.update'
  | 'presence.update'
  | 'chats.set'
  | 'chats.upsert'
  | 'chats.update'
  | 'chats.delete'
  | 'groups.upsert'
  | 'groups.update'
  | 'group-participants.update'
  | 'group.join.request'
  | 'account.limits.update'
  | 'connection.update'
  | 'labels.edit'
  | 'labels.association'
  | 'call'
  | 'typebot.start'
  | 'typebot.change-status'
  | 'messaging-history.set'
  | 'remove.instance'
  | 'logout.instance'
  | 'instance.create'
  | 'instance.delete'
  | 'status.instance';

/** A message that arrived. All the fields can be missing. */
export interface ReceivedMessage {
  key?: {
    id?: string | null;
    remoteJid?: string | null;
    fromMe?: boolean | null;
    [field: string]: unknown;
  } | null;
  pushName?: string | null;
  status?: string | null;
  message?: {
    conversation?: string | null;
    [field: string]: unknown;
  } | null;
  messageType?: string | null;
  messageTimestamp?: number | null;
  instanceId?: string | null;
  source?: string | null;
  [field: string]: unknown;
}

export const routes: { readonly [Area in keyof Api]: { readonly [Name in keyof Api[Area]]: Route } } = {
  server: {
    metrics: { route: 'GET /metrics', reads: true, text: true },
    info: { route: 'GET /', reads: true },
    verifyKey: { route: 'POST /verify-creds' },
  },
  instances: {
    create: { route: 'POST /instance/create', data: true },
    restart: { route: 'POST /instance/restart/{instanceName}' },
    connect: { route: 'GET /instance/connect/{instanceName}', data: true },
    historyStatus: { route: 'GET /instance/historyStatus/{instanceName}', reads: true },
    connectionState: { route: 'GET /instance/connectionState/{instanceName}', reads: true },
    fetchInstances: { route: 'GET /instance/fetchInstances', data: true, reads: true },
    setPresence: { route: 'POST /instance/setPresence/{instanceName}', data: true },
    logout: { route: 'DELETE /instance/logout/{instanceName}' },
    delete: { route: 'DELETE /instance/delete/{instanceName}' },
  },
  messages: {
    sendTemplate: { route: 'POST /message/sendTemplate/{instanceName}', data: true },
    sendText: { route: 'POST /message/sendText/{instanceName}', data: true },
    sendMedia: { route: 'POST /message/sendMedia/{instanceName}', data: true },
    sendAlbum: { route: 'POST /message/sendAlbum/{instanceName}', data: true },
    pinMessage: { route: 'POST /message/pinMessage/{instanceName}', data: true },
    sendPtv: { route: 'POST /message/sendPtv/{instanceName}', data: true },
    sendWhatsAppAudio: { route: 'POST /message/sendWhatsAppAudio/{instanceName}', data: true },
    sendStatus: { route: 'POST /message/sendStatus/{instanceName}', data: true },
    sendSticker: { route: 'POST /message/sendSticker/{instanceName}', data: true },
    sendLocation: { route: 'POST /message/sendLocation/{instanceName}', data: true },
    sendContact: { route: 'POST /message/sendContact/{instanceName}', data: true },
    sendReaction: { route: 'POST /message/sendReaction/{instanceName}', data: true },
    sendPollVote: { route: 'POST /message/sendPollVote/{instanceName}', data: true },
    sendEventResponse: { route: 'POST /message/sendEventResponse/{instanceName}', data: true },
    sendPoll: { route: 'POST /message/sendPoll/{instanceName}', data: true },
    sendProduct: { route: 'POST /message/sendProduct/{instanceName}', data: true },
    sendList: { route: 'POST /message/sendList/{instanceName}', data: true },
    sendButtons: { route: 'POST /message/sendButtons/{instanceName}', data: true },
    sendCarousel: { route: 'POST /message/sendCarousel/{instanceName}', data: true },
  },
  calls: {
    offer: { route: 'POST /call/offer/{instanceName}', data: true },
    createLink: { route: 'POST /call/createLink/{instanceName}', data: true },
    place: { route: 'POST /voip/place/{instanceName}', data: true },
    accept: { route: 'POST /voip/accept/{instanceName}', data: true },
    reject: { route: 'POST /voip/reject/{instanceName}', data: true },
    hangup: { route: 'POST /voip/hangup/{instanceName}', data: true },
    play: { route: 'POST /voip/play/{instanceName}', data: true },
    transfer: { route: 'POST /voip/transfer/{instanceName}', data: true },
    status: { route: 'POST /voip/status/{instanceName}', data: true, reads: true },
    history: { route: 'POST /voip/history/{instanceName}', data: true, reads: true },
    recording: { route: 'POST /voip/recording/{instanceName}', data: true, reads: true },
    settings: { route: 'POST /voip/settings/{instanceName}', data: true },
    limits: { route: 'POST /voip/limits/{instanceName}', data: true },
  },
  chats: {
    whatsappNumbers: { route: 'POST /chat/whatsappNumbers/{instanceName}', data: true },
    markMessageAsRead: { route: 'POST /chat/markMessageAsRead/{instanceName}', data: true },
    markMessageAsPlayed: { route: 'POST /chat/markMessageAsPlayed/{instanceName}', data: true },
    archiveChat: { route: 'POST /chat/archiveChat/{instanceName}', data: true },
    markChatUnread: { route: 'POST /chat/markChatUnread/{instanceName}', data: true },
    fetchHistoryOnDemand: { route: 'POST /chat/fetchHistoryOnDemand/{instanceName}', data: true },
    deleteMessageForEveryone: { route: 'DELETE /chat/deleteMessageForEveryone/{instanceName}', data: true },
    fetchProfilePictureUrl: { route: 'POST /chat/fetchProfilePictureUrl/{instanceName}', data: true },
    getBase64FromMediaMessage: { route: 'POST /chat/getBase64FromMediaMessage/{instanceName}', data: true },
    updateMessage: { route: 'POST /chat/updateMessage/{instanceName}', data: true },
    sendPresence: { route: 'POST /chat/sendPresence/{instanceName}', data: true },
    updateBlockStatus: { route: 'POST /chat/updateBlockStatus/{instanceName}', data: true },
    findContacts: { route: 'POST /chat/findContacts/{instanceName}', data: true, reads: true },
    findMessages: { route: 'POST /chat/findMessages/{instanceName}', data: true, reads: true },
    findStatusMessage: { route: 'POST /chat/findStatusMessage/{instanceName}', data: true, reads: true },
    findChats: { route: 'POST /chat/findChats/{instanceName}', data: true, reads: true },
    findChatByRemoteJid: { route: 'GET /chat/findChatByRemoteJid/{instanceName}', data: true, reads: true },
    fetchBusinessProfile: { route: 'POST /chat/fetchBusinessProfile/{instanceName}', data: true },
    fetchProfile: { route: 'POST /chat/fetchProfile/{instanceName}', data: true },
    fetchLid: { route: 'POST /chat/fetchLid/{instanceName}', data: true },
    updateProfileName: { route: 'POST /chat/updateProfileName/{instanceName}', data: true },
    updateContact: { route: 'POST /chat/updateContact/{instanceName}', data: true },
    updateProfileStatus: { route: 'POST /chat/updateProfileStatus/{instanceName}', data: true },
    updateProfilePicture: { route: 'POST /chat/updateProfilePicture/{instanceName}', data: true },
    removeProfilePicture: { route: 'DELETE /chat/removeProfilePicture/{instanceName}' },
    fetchPrivacySettings: { route: 'GET /chat/fetchPrivacySettings/{instanceName}', reads: true },
    updatePrivacySettings: { route: 'POST /chat/updatePrivacySettings/{instanceName}', data: true },
    getPollVote: { route: 'POST /chat/getPollVote/{instanceName}', data: true },
    findChannels: { route: 'POST /chat/findChannels/{instanceName}', data: true, reads: true },
  },
  business: {
    getCatalog: { route: 'POST /business/getCatalog/{instanceName}', data: true },
    getCollections: { route: 'POST /business/getCollections/{instanceName}', data: true },
  },
  groups: {
    create: { route: 'POST /group/create/{instanceName}', data: true },
    updateGroupSubject: { route: 'POST /group/updateGroupSubject/{instanceName}', data: true },
    updateGroupPicture: { route: 'POST /group/updateGroupPicture/{instanceName}', data: true },
    updateGroupDescription: { route: 'POST /group/updateGroupDescription/{instanceName}', data: true },
    findGroupInfos: { route: 'GET /group/findGroupInfos/{instanceName}', data: true, reads: true },
    fetchAllGroups: { route: 'GET /group/fetchAllGroups/{instanceName}', data: true, reads: true },
    participants: { route: 'GET /group/participants/{instanceName}', data: true, reads: true },
    inviteCode: { route: 'GET /group/inviteCode/{instanceName}', data: true, reads: true },
    inviteInfo: { route: 'GET /group/inviteInfo/{instanceName}', data: true, reads: true },
    acceptInviteCodeByGet: { route: 'GET /group/acceptInviteCode/{instanceName}', data: true },
    acceptInviteCode: { route: 'POST /group/acceptInviteCode/{instanceName}', data: true },
    sendInvite: { route: 'POST /group/sendInvite/{instanceName}', data: true },
    revokeInviteCode: { route: 'POST /group/revokeInviteCode/{instanceName}', data: true },
    updateParticipant: { route: 'POST /group/updateParticipant/{instanceName}', data: true },
    updateSetting: { route: 'POST /group/updateSetting/{instanceName}', data: true },
    updateMemberAddMode: { route: 'POST /group/updateMemberAddMode/{instanceName}', data: true },
    toggleEphemeral: { route: 'POST /group/toggleEphemeral/{instanceName}', data: true },
    joinRequests: { route: 'GET /group/joinRequests/{instanceName}', data: true, reads: true },
    updateJoinRequests: { route: 'POST /group/updateJoinRequests/{instanceName}', data: true },
    getJoinRules: { route: 'GET /group/joinRules/{instanceName}', reads: true },
    setJoinRules: { route: 'POST /group/joinRules/{instanceName}', data: true },
    updateJoinApproval: { route: 'POST /group/updateJoinApproval/{instanceName}', data: true },
    leaveGroup: { route: 'DELETE /group/leaveGroup/{instanceName}', data: true, query: ['groupJid'] },
  },
  communities: {
    find: { route: 'GET /community/find/{instanceName}', data: true, reads: true },
    fetchAll: { route: 'GET /community/fetchAll/{instanceName}', reads: true },
    linkedGroups: { route: 'GET /community/linkedGroups/{instanceName}', data: true, reads: true },
    participants: { route: 'GET /community/participants/{instanceName}', data: true, reads: true },
    inviteCode: { route: 'GET /community/inviteCode/{instanceName}', data: true, reads: true },
    inviteInfo: { route: 'GET /community/inviteInfo/{instanceName}', data: true, reads: true },
    joinRequests: { route: 'GET /community/joinRequests/{instanceName}', data: true, reads: true },
    create: { route: 'POST /community/create/{instanceName}', data: true },
    createGroup: { route: 'POST /community/createGroup/{instanceName}', data: true },
    linkGroup: { route: 'POST /community/linkGroup/{instanceName}', data: true },
    unlinkGroup: { route: 'POST /community/unlinkGroup/{instanceName}', data: true },
    revokeInviteCode: { route: 'POST /community/revokeInviteCode/{instanceName}', data: true },
    acceptInviteCode: { route: 'POST /community/acceptInviteCode/{instanceName}', data: true },
    acceptPrivateInvite: { route: 'POST /community/acceptPrivateInvite/{instanceName}', data: true },
    revokePrivateInvite: { route: 'POST /community/revokePrivateInvite/{instanceName}', data: true },
    updateParticipant: { route: 'POST /community/updateParticipant/{instanceName}', data: true },
    updateJoinRequests: { route: 'POST /community/updateJoinRequests/{instanceName}', data: true },
    updateSubject: { route: 'POST /community/updateSubject/{instanceName}', data: true },
    updateDescription: { route: 'POST /community/updateDescription/{instanceName}', data: true },
    updateSetting: { route: 'POST /community/updateSetting/{instanceName}', data: true },
    updateMemberAddMode: { route: 'POST /community/updateMemberAddMode/{instanceName}', data: true },
    updateJoinApproval: { route: 'POST /community/updateJoinApproval/{instanceName}', data: true },
    toggleEphemeral: { route: 'POST /community/toggleEphemeral/{instanceName}', data: true },
    leave: { route: 'DELETE /community/leave/{instanceName}', data: true },
    deactivate: { route: 'DELETE /community/deactivate/{instanceName}', data: true },
  },
  newsletters: {
    find: { route: 'GET /newsletter/find/{instanceName}', data: true, reads: true },
    messages: { route: 'GET /newsletter/messages/{instanceName}', data: true, reads: true },
    create: { route: 'POST /newsletter/create/{instanceName}', data: true },
    follow: { route: 'POST /newsletter/follow/{instanceName}', data: true },
    unfollow: { route: 'POST /newsletter/unfollow/{instanceName}', data: true },
    publish: { route: 'POST /newsletter/publish/{instanceName}', data: true },
    delete: { route: 'DELETE /newsletter/delete/{instanceName}', data: true },
  },
  templates: {
    create: { route: 'POST /template/create/{instanceName}', data: true },
    edit: { route: 'POST /template/edit/{instanceName}', data: true },
    delete: { route: 'DELETE /template/delete/{instanceName}', data: true },
    find: { route: 'GET /template/find/{instanceName}', reads: true },
  },
  settings: {
    getSendLimits: { route: 'GET /settings/sendLimits/{instanceName}', reads: true },
    setSendLimits: { route: 'POST /settings/sendLimits/{instanceName}', data: true },
    getAccountLimits: { route: 'GET /settings/accountLimits/{instanceName}', reads: true },
    resumeSending: { route: 'POST /settings/resumeSending/{instanceName}' },
    set: { route: 'POST /settings/set/{instanceName}', data: true },
    find: { route: 'GET /settings/find/{instanceName}', reads: true },
  },
  proxy: {
    set: { route: 'POST /proxy/set/{instanceName}', data: true },
    find: { route: 'GET /proxy/find/{instanceName}', reads: true },
  },
  labels: {
    findLabels: { route: 'GET /label/findLabels/{instanceName}', reads: true },
    syncLabels: { route: 'GET /label/syncLabels/{instanceName}' },
    handleLabel: { route: 'POST /label/handleLabel/{instanceName}', data: true },
  },
  incoming: {
    receiveEvolution: { route: 'POST /webhook/evolution', data: true },
    createEvolutionSecret: { route: 'POST /webhook/evolution/secret/{instanceName}' },
    deleteEvolutionSecret: { route: 'DELETE /webhook/evolution/secret/{instanceName}' },
    verifyMeta: { route: 'GET /webhook/meta', data: true, text: true },
    receiveMeta: { route: 'POST /webhook/meta', data: true },
    verifyEvohub: { route: 'GET /webhook/evohub', data: true, text: true },
    receiveEvohub: { route: 'POST /webhook/evohub', data: true },
    receiveChatwoot: { route: 'POST /chatwoot/webhook/{instanceName}', data: true, query: ['secret'] },
  },
  evohub: {
    plan: { route: 'GET /evohub/plan', reads: true },
    metaAppOptions: { route: 'GET /evohub/meta-app-options', reads: true },
    channels: { route: 'GET /evohub/channels', data: true, reads: true },
    channel: { route: 'GET /evohub/channels/{id}', reads: true },
    availableChannels: { route: 'GET /evohub/available-channels', reads: true },
    linkExisting: { route: 'POST /evohub/link-existing', data: true },
    provision: { route: 'POST /evohub/provision', data: true },
    channelsMetaConnect: { route: 'POST /evohub/channels/{id}/meta-connect', data: true },
  },
  baileys: {
    onWhatsapp: { route: 'POST /baileys/onWhatsapp/{instanceName}', data: true },
    generateMessageID: { route: 'GET /baileys/generateMessageID/{instanceName}' },
    profilePictureUrl: { route: 'POST /baileys/profilePictureUrl/{instanceName}', data: true },
    assertSessions: { route: 'POST /baileys/assertSessions/{instanceName}', data: true },
    createParticipantNodes: { route: 'POST /baileys/createParticipantNodes/{instanceName}', data: true },
    getUSyncDevices: { route: 'POST /baileys/getUSyncDevices/{instanceName}', data: true },
    generateMessageTag: { route: 'POST /baileys/generateMessageTag/{instanceName}' },
    sendNode: { route: 'POST /baileys/sendNode/{instanceName}', data: true },
    signalRepositoryDecryptMessage: {
      route: 'POST /baileys/signalRepositoryDecryptMessage/{instanceName}',
      data: true,
    },
    getAuthState: { route: 'POST /baileys/getAuthState/{instanceName}' },
  },
  events: {
    setWebhook: { route: 'POST /webhook/set/{instanceName}', data: true },
    findWebhook: { route: 'GET /webhook/find/{instanceName}', reads: true },
    setWebsocket: { route: 'POST /websocket/set/{instanceName}', data: true },
    findWebsocket: { route: 'GET /websocket/find/{instanceName}', reads: true },
    setRabbitmq: { route: 'POST /rabbitmq/set/{instanceName}', data: true },
    findRabbitmq: { route: 'GET /rabbitmq/find/{instanceName}', reads: true },
    setNats: { route: 'POST /nats/set/{instanceName}', data: true },
    findNats: { route: 'GET /nats/find/{instanceName}', reads: true },
    setPusher: { route: 'POST /pusher/set/{instanceName}', data: true },
    findPusher: { route: 'GET /pusher/find/{instanceName}', reads: true },
    setSqs: { route: 'POST /sqs/set/{instanceName}', data: true },
    findSqs: { route: 'GET /sqs/find/{instanceName}', reads: true },
    setKafka: { route: 'POST /kafka/set/{instanceName}', data: true },
    findKafka: { route: 'GET /kafka/find/{instanceName}', reads: true },
  },
  evolutionBot: {
    create: { route: 'POST /evolutionBot/create/{instanceName}', data: true },
    find: { route: 'GET /evolutionBot/find/{instanceName}', reads: true },
    fetch: { route: 'GET /evolutionBot/fetch/{evolutionBotId}/{instanceName}', reads: true },
    update: { route: 'PUT /evolutionBot/update/{evolutionBotId}/{instanceName}', data: true },
    delete: { route: 'DELETE /evolutionBot/delete/{evolutionBotId}/{instanceName}' },
    settings: { route: 'POST /evolutionBot/settings/{instanceName}', data: true },
    fetchSettings: { route: 'GET /evolutionBot/fetchSettings/{instanceName}', reads: true },
    changeStatus: { route: 'POST /evolutionBot/changeStatus/{instanceName}', data: true },
    fetchSessions: {
      route: 'GET /evolutionBot/fetchSessions/{evolutionBotId}/{instanceName}',
      data: true,
      reads: true,
    },
    ignoreJid: { route: 'POST /evolutionBot/ignoreJid/{instanceName}', data: true },
  },
  chatwoot: {
    set: { route: 'POST /chatwoot/set/{instanceName}', data: true },
    find: { route: 'GET /chatwoot/find/{instanceName}', reads: true },
  },
  typebot: {
    create: { route: 'POST /typebot/create/{instanceName}', data: true },
    find: { route: 'GET /typebot/find/{instanceName}', reads: true },
    fetch: { route: 'GET /typebot/fetch/{typebotId}/{instanceName}', reads: true },
    update: { route: 'PUT /typebot/update/{typebotId}/{instanceName}', data: true },
    delete: { route: 'DELETE /typebot/delete/{typebotId}/{instanceName}' },
    settings: { route: 'POST /typebot/settings/{instanceName}', data: true },
    fetchSettings: { route: 'GET /typebot/fetchSettings/{instanceName}', reads: true },
    start: { route: 'POST /typebot/start/{instanceName}', data: true },
    changeStatus: { route: 'POST /typebot/changeStatus/{instanceName}', data: true },
    fetchSessions: { route: 'GET /typebot/fetchSessions/{typebotId}/{instanceName}', data: true, reads: true },
    ignoreJid: { route: 'POST /typebot/ignoreJid/{instanceName}', data: true },
  },
  openai: {
    createCreds: { route: 'POST /openai/creds/{instanceName}', data: true },
    findCreds: { route: 'GET /openai/creds/{instanceName}', reads: true },
    deleteCreds: { route: 'DELETE /openai/creds/{openaiCredsId}/{instanceName}' },
    create: { route: 'POST /openai/create/{instanceName}', data: true },
    find: { route: 'GET /openai/find/{instanceName}', reads: true },
    fetch: { route: 'GET /openai/fetch/{openaiBotId}/{instanceName}', reads: true },
    update: { route: 'PUT /openai/update/{openaiBotId}/{instanceName}', data: true },
    delete: { route: 'DELETE /openai/delete/{openaiBotId}/{instanceName}' },
    settings: { route: 'POST /openai/settings/{instanceName}', data: true },
    fetchSettings: { route: 'GET /openai/fetchSettings/{instanceName}', reads: true },
    changeStatus: { route: 'POST /openai/changeStatus/{instanceName}', data: true },
    fetchSessions: { route: 'GET /openai/fetchSessions/{openaiBotId}/{instanceName}', data: true, reads: true },
    ignoreJid: { route: 'POST /openai/ignoreJid/{instanceName}', data: true },
    getModels: { route: 'GET /openai/getModels/{instanceName}', data: true, reads: true },
  },
  dify: {
    create: { route: 'POST /dify/create/{instanceName}', data: true },
    find: { route: 'GET /dify/find/{instanceName}', reads: true },
    fetch: { route: 'GET /dify/fetch/{difyId}/{instanceName}', reads: true },
    update: { route: 'PUT /dify/update/{difyId}/{instanceName}', data: true },
    delete: { route: 'DELETE /dify/delete/{difyId}/{instanceName}' },
    settings: { route: 'POST /dify/settings/{instanceName}', data: true },
    fetchSettings: { route: 'GET /dify/fetchSettings/{instanceName}', reads: true },
    changeStatus: { route: 'POST /dify/changeStatus/{instanceName}', data: true },
    fetchSessions: { route: 'GET /dify/fetchSessions/{difyId}/{instanceName}', data: true, reads: true },
    ignoreJid: { route: 'POST /dify/ignoreJid/{instanceName}', data: true },
  },
  flowise: {
    create: { route: 'POST /flowise/create/{instanceName}', data: true },
    find: { route: 'GET /flowise/find/{instanceName}', reads: true },
    fetch: { route: 'GET /flowise/fetch/{flowiseId}/{instanceName}', reads: true },
    update: { route: 'PUT /flowise/update/{flowiseId}/{instanceName}', data: true },
    delete: { route: 'DELETE /flowise/delete/{flowiseId}/{instanceName}' },
    settings: { route: 'POST /flowise/settings/{instanceName}', data: true },
    fetchSettings: { route: 'GET /flowise/fetchSettings/{instanceName}', reads: true },
    changeStatus: { route: 'POST /flowise/changeStatus/{instanceName}', data: true },
    fetchSessions: { route: 'GET /flowise/fetchSessions/{flowiseId}/{instanceName}', data: true, reads: true },
    ignoreJid: { route: 'POST /flowise/ignoreJid/{instanceName}', data: true },
  },
  n8n: {
    create: { route: 'POST /n8n/create/{instanceName}', data: true },
    find: { route: 'GET /n8n/find/{instanceName}', reads: true },
    fetch: { route: 'GET /n8n/fetch/{n8nId}/{instanceName}', reads: true },
    update: { route: 'PUT /n8n/update/{n8nId}/{instanceName}', data: true },
    delete: { route: 'DELETE /n8n/delete/{n8nId}/{instanceName}' },
    settings: { route: 'POST /n8n/settings/{instanceName}', data: true },
    fetchSettings: { route: 'GET /n8n/fetchSettings/{instanceName}', reads: true },
    changeStatus: { route: 'POST /n8n/changeStatus/{instanceName}', data: true },
    fetchSessions: { route: 'GET /n8n/fetchSessions/{n8nId}/{instanceName}', data: true, reads: true },
    ignoreJid: { route: 'POST /n8n/ignoreJid/{instanceName}', data: true },
  },
  evoai: {
    create: { route: 'POST /evoai/create/{instanceName}', data: true },
    find: { route: 'GET /evoai/find/{instanceName}', reads: true },
    fetch: { route: 'GET /evoai/fetch/{evoaiId}/{instanceName}', reads: true },
    update: { route: 'PUT /evoai/update/{evoaiId}/{instanceName}', data: true },
    delete: { route: 'DELETE /evoai/delete/{evoaiId}/{instanceName}' },
    settings: { route: 'POST /evoai/settings/{instanceName}', data: true },
    fetchSettings: { route: 'GET /evoai/fetchSettings/{instanceName}', reads: true },
    changeStatus: { route: 'POST /evoai/changeStatus/{instanceName}', data: true },
    fetchSessions: { route: 'GET /evoai/fetchSessions/{evoaiId}/{instanceName}', data: true, reads: true },
    ignoreJid: { route: 'POST /evoai/ignoreJid/{instanceName}', data: true },
  },
  storage: {
    getMedia: { route: 'POST /s3/getMedia/{instanceName}', data: true },
    getMediaUrl: { route: 'POST /s3/getMediaUrl/{instanceName}', data: true },
  },
};
