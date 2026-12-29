const HIDDEN = '[hidden]';

/** The ways in which a secret can come back: as it is, in an address and in base64. */
const formsOf = (secret) => [
  secret,
  encodeURIComponent(secret),
  Buffer.from(secret).toString('base64').replace(/=+$/, ''),
];

/**
 * Takes the secrets out of a text. A server can repeat in its answer what it was sent, and what it says ends in the
 * log, in `status` and in the memory of the connector.
 * @param {Array<string | undefined>} secrets
 * @returns {(text: string) => string}
 */
export function withoutSecrets(secrets) {
  const forms = secrets.filter(Boolean).flatMap(formsOf);
  // The longest first: one can be the beginning of another.
  forms.sort((a, b) => b.length - a.length);
  return (text) => forms.reduce((clean, form) => clean.replaceAll(form, HIDDEN), text);
}

/**
 * A code that a server gives, to be written: letters, digits and little more. Whatever else it says can have data of
 * the person.
 */
export const codeOf = (value) => (typeof value === 'string' && /^[\w.:-]{1,80}$/.test(value) ? value : undefined);
