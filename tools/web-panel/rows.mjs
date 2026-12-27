// Reads what YapYeti stores. Whoever writes to the account chooses most of it, so nothing is taken as it comes: each field
// is looked at and copied by its name. What is not here does not reach the page, such as the keys that open a file, the
// secret of a message, its thumbnail or its signed address.
import { hideKeys } from './keys.mjs';

const MAX_TEXT = 65_536; // the longest text of WhatsApp
const MAX_NAME = 120;
const MAX_QUOTE = 300;
const MAX_CONTACTS = 20;

const ADDRESS = /^([\w-]{1,64})(?::\d+)?@(s\.whatsapp\.net|lid|g\.us)$/;
/** Turns the text around: with them, `exe.jpg` can be a program. */
const TURNS = /[\u202a-\u202e\u2066-\u2069]/g;

const string = (value, max) => (typeof value === 'string' ? hideKeys(value).slice(0, max) : '');
/** A name: one line, without characters that hide what it is. */
export const nameOf = (value) =>
  string(value, MAX_NAME * 4)
    .replace(TURNS, '')
    .replace(/[\p{Cc}\s]+/gu, ' ')
    .trim()
    .slice(0, MAX_NAME) || undefined;
/** The same, or nothing if it is only the address: YapYeti writes its digits where there is no name. */
function ownName(value, addresses) {
  const name = nameOf(value);
  return addresses.some((address) => address?.split('@')[0] === name) ? undefined : name;
}
const amount = (value) => (Number.isFinite(value) && value >= 0 ? value : undefined);

/** A person or a group, without the device. Channels and statuses are none of them. */
export function addressOf(value) {
  const [, user, server] = ADDRESS.exec(string(value, 200)) ?? [];
  return user && `${user}@${server}`;
}
export const isGroup = (address) => address.endsWith('@g.us');
export const isPhone = (address) => /^[1-9]\d{4,14}@s\.whatsapp\.net$/.test(address);
export const isHidden = (address) => address.endsWith('@lid');
export const numberOf = (address) => (address && isPhone(address) ? address.split('@')[0] : undefined);

/** Sizes come as a number, as a text, or in two halves. */
function sizeOf(value) {
  if (typeof value === 'string' && /^\d{1,15}$/.test(value)) return Number(value);
  if (value && typeof value === 'object') return amount((value.low >>> 0) + (value.high >>> 0) * 2 ** 32);
  return amount(value);
}

const file = (content, more) => ({
  text: string(content.caption, MAX_TEXT) || undefined,
  file: {
    name: nameOf(content.fileName ?? content.name),
    type: /^[\w.+-]{1,40}\/[\w.+-]{1,80}/.exec(string(content.mimetype, 200))?.[0],
    size: sizeOf(content.fileLength),
    ...more,
  },
});

function contactOf(content) {
  const card = string(content?.vcard, 10_000);
  const [, number] =
    /waid=(\d{5,15})\b/.exec(card) ?? /^(?:item\d+\.)?TEL[^:\n]{0,200}:([^\r\n]{5,40})/im.exec(card) ?? [];
  return { name: nameOf(content?.displayName), number: number?.replace(/[^\d+]/g, '') || undefined };
}

const place = (content) => ({
  location: {
    name: nameOf(content.name),
    address: nameOf(content.address),
    latitude: Number.isFinite(content.degreesLatitude) ? content.degreesLatitude : undefined,
    longitude: Number.isFinite(content.degreesLongitude) ? content.degreesLongitude : undefined,
  },
});

/** By the name of the content in WhatsApp. What is not here is told to be seen in the phone. */
const KINDS = {
  imageMessage: (content) => ({ type: 'photo', ...file(content) }),
  stickerMessage: (content) => ({ type: 'sticker', ...file(content) }),
  audioMessage: (content) => ({
    type: content.ptt === true ? 'voice' : 'audio',
    ...file(content, { seconds: amount(content.seconds) }),
  }),
  videoMessage: (content) => ({ type: 'video', ...file(content, { seconds: amount(content.seconds) }) }),
  ptvMessage: (content) => ({ type: 'video', ...file(content, { seconds: amount(content.seconds) }) }),
  documentMessage: (content) => ({ type: 'document', ...file(content) }),
  documentWithCaptionMessage: (content) => ({ type: 'document', ...file(content.message?.documentMessage ?? content) }),
  locationMessage: (content) => ({ type: 'location', ...place(content) }),
  liveLocationMessage: (content) => ({ type: 'location', ...place(content) }),
  contactMessage: (content) => ({ type: 'contact', contacts: [contactOf(content)] }),
  contactsArrayMessage: ({ contacts }) => ({
    type: 'contact',
    contacts: (Array.isArray(contacts) ? contacts : []).slice(0, MAX_CONTACTS).map(contactOf),
  }),
  reactionMessage: (content) => ({
    type: 'reaction',
    text: string(content.text, 32),
    to: string(content.key?.id, 128) || undefined,
  }),
};

function contentOf(message) {
  if (typeof message?.conversation === 'string') return { type: 'text', text: string(message.conversation, MAX_TEXT) };
  for (const [name, read] of Object.entries(KINDS)) {
    if (message?.[name] && typeof message[name] === 'object') return read(message[name]);
  }
  return { type: 'unsupported' };
}

function quoteOf(context) {
  const ref = string(context?.stanzaId, 128);
  if (!ref || !context.quotedMessage) return undefined;
  const { type, text } = contentOf(context.quotedMessage);
  return { ref, type, text: text?.slice(0, MAX_QUOTE) };
}

/** What is told of a message of ours, from the least to the most. They come without an order. */
const STATES = [
  ['read', ['READ', 'PLAYED']],
  ['delivered', ['DELIVERY_ACK']],
  ['failed', ['ERROR']],
];

/** A message as the panel keeps it. Nothing if it is not of a person or a group. */
export function messageRow(record) {
  const { id, key, message, messageTimestamp, pushName, contextInfo, MessageUpdate, status } = record ?? {};
  const address = addressOf(key?.remoteJid);
  const at = Number(messageTimestamp);
  if (!address || typeof id !== 'string' || typeof key.id !== 'string' || !(at > 0)) return undefined;

  const changes = [status, ...(Array.isArray(MessageUpdate) ? MessageUpdate : []).map((one) => one?.status)];
  const isMine = key.fromMe === true;
  const authors = [key.participant, key.participantAlt].map(addressOf).filter(Boolean);
  const other = addressOf(key.remoteJidAlt);
  const name = isMine ? undefined : ownName(pushName, [address, other, ...authors]);
  const row = {
    id,
    ref: string(key.id, 128),
    address,
    other,
    at,
    isMine,
    ...(isGroup(address) &&
      !isMine && {
        author: { address: authors[0], name, number: authors.map(numberOf).find(Boolean) },
      }),
    ...(!isGroup(address) && !isMine && { name }),
    ...(isMine && { state: STATES.find(([, names]) => names.some((name) => changes.includes(name)))?.[0] ?? 'sent' }),
  };
  // Whoever deleted it does not want it read. YapYeti still has what it said.
  if (key.deleted === true || changes.includes('DELETED')) return { ...row, type: 'deleted' };
  return {
    ...row,
    ...contentOf(message),
    quoted: quoteOf(contextInfo),
    isEdited: changes.includes('EDITED') || undefined,
  };
}

/** A line of the list of chats: one for each address, so a person can have two. Without `unread`, there are some. */
export function chatRow(record) {
  const address = addressOf(record?.remoteJid);
  const last = messageRow(record?.lastMessage);
  if (!address || !last) return undefined;
  // A chat can come without a count. Its last message says whether there is something to read.
  const isUnread = !last.isMine && record.lastMessage.status === 'DELIVERY_ACK';
  return {
    address,
    name: ownName(record.pushName, [address, last.other]),
    unread: amount(record.unreadCount) ?? (isUnread ? undefined : 0),
    last,
  };
}
