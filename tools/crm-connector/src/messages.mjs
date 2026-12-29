import { cleanName } from './names.mjs';
import { readAddress, variantsOf } from './phones.mjs';

/** From a message of YapYeti to what is logged of it. */

const MAX_TEXT = 4000;

/** They are not something that somebody says. */
const IGNORED = new Set([
  'reactionMessage',
  'encReactionMessage',
  'protocolMessage',
  'pollUpdateMessage',
  'pollCreationMessageKey',
  'senderKeyDistributionMessage',
  'keepInChatMessage',
  'pinInChatMessage',
  'messageContextInfo',
  'associatedChildMessage',
  'albumMessage',
  'call',
]);

const captioned = (label) => (content) => [`[${label}]`, content?.caption].filter(Boolean).join(' ');

/** What is read of each type. A file is only named: it is never asked for. */
const READERS = {
  conversation: (content) => content,
  extendedTextMessage: (content) => content?.text,
  imageMessage: captioned('Photo'),
  videoMessage: captioned('Video'),
  ptvMessage: () => '[Video note]',
  audioMessage: (content) => (content?.ptt ? '[Voice note]' : '[Audio]'),
  documentMessage: (content) => `[File] ${[content?.fileName, content?.caption].filter(Boolean).join(' · ')}`,
  documentWithCaptionMessage: (content) => READERS.documentMessage(content?.message?.documentMessage),
  stickerMessage: () => '[Sticker]',
  locationMessage: (content) => ['[Location]', content?.name, content?.address].filter(Boolean).join(' '),
  liveLocationMessage: () => '[Live location]',
  contactMessage: () => '[Contact]',
  contactsArrayMessage: () => '[Contacts]',
  viewOnceMessage: () => '[View-once message]',
  viewOnceMessageV2: () => '[View-once message]',
  viewOnceMessageV2Extension: () => '[View-once message]',
  ephemeralMessage: (content) => readContent(content?.message),
  buttonsResponseMessage: (content) => content?.selectedDisplayText,
  templateButtonReplyMessage: (content) => content?.selectedDisplayText,
  listResponseMessage: (content) => content?.title,
  buttonsMessage: (content) => content?.contentText,
  listMessage: (content) => content?.description ?? content?.title,
  interactiveMessage: (content) => content?.body?.text,
  interactiveResponseMessage: (content) => content?.body?.text,
  pollCreationMessage: (content) => `[Poll] ${content?.name ?? ''}`,
  pollCreationMessageV3: (content) => `[Poll] ${content?.name ?? ''}`,
  orderMessage: () => '[Order]',
  productMessage: () => '[Product]',
  eventMessage: (content) => `[Event] ${content?.name ?? ''}`,
};

function readContent(message, type) {
  const key = type && message?.[type] !== undefined ? type : Object.keys(message ?? {}).find((one) => READERS[one]);
  const text = key && READERS[key]?.(message[key]);
  return typeof text === 'string' && text.trim() ? text.trim() : '[Message that is not shown here]';
}

const shortened = (text) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}… [cut]` : text);

const idOf = (value) => (typeof value === 'string' && /^\w[\w.:=/+-]{0,999}$/.test(value) ? value : undefined);

/** Only a real ad: a link with a preview also has `externalAdReply`. */
function adOf(contextInfo) {
  const reply = contextInfo?.externalAdReply;
  if (!reply?.ctwaClid && !reply?.sourceId) return undefined;
  // Whoever writes with a program of their own puts here what they want.
  const ad = { id: idOf(reply.sourceId), title: cleanName(reply.title), clickId: idOf(reply.ctwaClid) };
  return Object.values(ad).some(Boolean) ? ad : undefined;
}

/**
 * Who is on the other side. In a chat that WhatsApp hides behind a LID, the number comes beside it; in what the account
 * sends, the one beside can be its own.
 */
function personOf({ remoteJid, remoteJidAlt, fromMe }, ownNumber) {
  const main = readAddress(remoteJid);
  const beside = readAddress(remoteJidAlt);
  if (!fromMe) return { ...beside, ...main };
  const isKnown = ownNumber && beside.phone && !variantsOf(ownNumber).includes(beside.phone);
  return isKnown ? { phone: beside.phone, ...main } : main;
}

/**
 * @typedef {object} ReadMessage
 * @property {string} waId The id that WhatsApp gives it.
 * @property {boolean} fromMe
 * @property {number} at
 * @property {string} text
 * @property {{ phone?: string, lid?: string, name?: string }} person
 * @property {import('./contract.mjs').Ad} [ad]
 *
 * @param {any} row A message of `chats.findMessages`.
 * @param {string} [ownNumber] The one of the account.
 * @returns {ReadMessage | undefined} Nothing for a group, a status, a channel or what nobody said.
 */
export function readMessage(row, ownNumber) {
  const { key = {}, message, messageType, messageTimestamp, pushName, contextInfo } = row ?? {};
  const at = Number(messageTimestamp) * 1000;
  if (!key.id || !(at > 0) || IGNORED.has(messageType)) return undefined;
  const { phone, lid } = personOf(key, ownNumber);
  if (!phone && !lid) return undefined;

  const isDeleted = key.deleted === true || row.MessageUpdate?.some(({ status }) => status === 'DELETED');
  const fromMe = key.fromMe === true;
  return {
    waId: String(key.id),
    fromMe,
    at,
    text: isDeleted ? '[Deleted message]' : shortened(readContent(message, messageType)),
    // In what the account sends, the name is its own.
    person: { phone, lid, name: fromMe ? undefined : cleanName(pushName) },
    ad: fromMe ? undefined : adOf(contextInfo),
  };
}
