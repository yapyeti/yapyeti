// Keys published in the example files and defaults of this project, past and present: anyone can know them.
const PUBLIC_KEYS = new Set([
  'BQYHJGJHJ',
  '429683C4C977415CAAFCCE10F7D57E11',
  'B6D711FCDE4D4FD5936544120E713976',
  'B6D711FC-DE4D-4FD5-9365-44120E713976',
  'T8OOEEISKZPMC3JJCMQBWYSAJSAFDEFER',
]);

export function globalKeyProblem(key: string | undefined): string | null {
  const value = key?.trim();
  if (!value) return 'AUTHENTICATION_API_KEY is not set';
  if (PUBLIC_KEYS.has(value.toUpperCase())) return 'AUTHENTICATION_API_KEY is a public key from the example files';
  return null;
}
