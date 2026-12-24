// Event payloads carry the instance token in `apikey` so their consumers can call back, and a chatbot
// session can carry the global key in `parameters.apiKey`. The log is not a consumer: anything that logs
// a payload must drop every such field first, at any depth.
const API_KEY_FIELD = /^api_?key$/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function omitApiKey<T>(payload: T): T {
  if (Array.isArray(payload)) return payload.map((item) => omitApiKey(item)) as T;
  if (!isPlainObject(payload)) return payload;

  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (!API_KEY_FIELD.test(key)) copy[key] = omitApiKey(value);
  }
  return copy as T;
}

/** Event bodies may contain QR codes, pairing credentials or private messages. */
export function eventLogMetadata(value: unknown) {
  if (!isPlainObject(value)) return {};
  const { event, instance } = value;
  return {
    event: typeof event === 'string' ? event : undefined,
    instance: typeof instance === 'string' ? instance : undefined,
  };
}
