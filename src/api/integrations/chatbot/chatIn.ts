/** The chat that the query of a request asks for. Repeated or empty, it asks for none. */
export const chatIn = ({ remoteJid }: Record<string, unknown>): string | undefined =>
  typeof remoteJid === 'string' && remoteJid ? remoteJid : undefined;
