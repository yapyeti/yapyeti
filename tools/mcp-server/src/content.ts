type Fields = Record<string, unknown>;

/** Messages that have another one inside. */
const WRAPPERS = [
  'ephemeralMessage',
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
  'documentWithCaptionMessage',
  'editedMessage',
];
/** Where each kind of message has what a person reads. The ones of companies have it deeper, with their buttons. */
const TEXTS = [
  'text',
  'caption',
  'fileName',
  'filename',
  'title',
  'displayName',
  'selectedDisplayText',
  'description',
  'address',
  'contentText',
  'footerText',
  'hydratedTitleText',
  'hydratedContentText',
  'hydratedFooterText',
  'displayText',
  'optionName',
];
const MOST_DEPTH = 6;

const fieldsOf = (value: unknown): Fields => (value && typeof value === 'object' ? (value as Fields) : {});

function textsIn(value: unknown, depth = 0): unknown[] {
  if (depth > MOST_DEPTH) return [];
  const fields = fieldsOf(value);
  const inside = Object.entries(fields)
    // What is around the message: who is mentioned, what it quotes…
    .filter(([name, one]) => one && typeof one === 'object' && !name.toLowerCase().endsWith('contextinfo'))
    .flatMap(([, one]) => textsIn(one, depth + 1));
  // The name of a poll or of a place. Deeper, it is one that programs use.
  return [...(depth === 1 ? [fields.name] : []), ...TEXTS.map((name) => fields[name]), ...inside];
}

/** What a person reads in a message, or an empty text if it has none. */
export function textOf(message: unknown): string {
  let content = fieldsOf(message);
  for (let depth = 0; depth < 5; depth++) {
    const wrapper = WRAPPERS.map((name) => fieldsOf(content[name]).message).find(Boolean);
    if (!wrapper) break;
    content = fieldsOf(wrapper);
  }
  return [content.conversation, content.speechToText, ...textsIn(content)]
    .filter((text) => text && typeof text === 'string')
    .join('\n');
}

/** `imageMessage` is an `image`. */
export const kindOf = (messageType: unknown) =>
  messageType === 'conversation' || messageType === 'extendedTextMessage'
    ? 'text'
    : String(messageType ?? 'unknown').replace(/Message(V\d)?$/, '');
