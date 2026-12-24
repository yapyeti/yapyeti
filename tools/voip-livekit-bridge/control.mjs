// Reads the control messages of the voice connector protocol (docs/voice/connector-protocol.md). No dependencies, so
// the unit tests can load it without LiveKit.

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The type of a version 1 message, or undefined for anything else, which must be ignored. */
export function messageType(text) {
  const message = parse(text);
  return message?.v === 1 && typeof message.type === 'string' ? message.type : undefined;
}

/**
 * The `transfer` message for what the agent sent to the room, `{ "id", "target": { "type", "number" } }`, or undefined
 * if it is not that. YapYeti checks the rest, and whether that number is allowed.
 */
export function transferMessage(text) {
  const { id, target } = parse(text) ?? {};
  if (typeof id !== 'string' || typeof target?.type !== 'string' || typeof target.number !== 'string') return undefined;
  return JSON.stringify({ v: 1, type: 'transfer', id, target: { type: target.type, number: target.number } });
}

/**
 * Calls `onAnswered` once, when somebody picks up. An API from before the protocol sends no messages, but
 * its first audio means the same.
 */
export function answeredOnce(onAnswered) {
  let answered = false;
  return (data, isBinary) => {
    if (answered || !(isBinary || messageType(data.toString()) === 'answered')) return;
    answered = true;
    onAnswered();
  };
}

/** What an error of LiveKit says, for the log: in one line, without addresses, tokens or the `secrets` of the bridge. */
export function reasonOf(error, secrets = []) {
  const text = secrets.reduce((said, secret) => said.replaceAll(secret, '***'), String(error?.message ?? error));
  return text
    .replace(/\b(?:wss?|https?):\/\/\S+/gi, '(address)')
    // What Node says when it does not connect: the code, and then a name or an address with its port.
    .replace(/\b(E[A-Z_]{4,}) \S+/g, '$1 (address)')
    .replace(/\[?(?<![\w.:])(?:\d{1,3}(?:\.\d{1,3}){3}|(?=[\da-f:]*::|(?:[\da-f]*:){4})[\da-f:]{3,}|[\w-]+(?:\.[\w-]+)+(?=:\d))\]?(?::\d+)?/gi, '(address)')
    .replace(/\beyJ[\w.-]+/g, '***')
    .replace(/\s+/g, ' ')
    .slice(0, 300);
}
