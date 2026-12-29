/** The bots are only in the database, except for what talks to somebody now. */
const BOTS = /^\/(evolutionBot|typebot|openai|dify|flowise|n8n|evoai)\/(?!start\/|changeStatus\/)/i;
/** These say by themselves what happens while it is not loaded, and the files are in the storage. */
const OTHERS = /^\/(instance\/(?!setPresence\/|historyStatus\/)|s3\/)/i;
/** Limits, the stop of the sends and the secret of a channel are read and written in the row of the instance. */
const IN_ITS_ROW = /^\/(settings\/(sendLimits|resumeSending)|webhook\/evolution\/secret)\//i;
const SENDS =
  /^\/(message\/|call\/|voip\/place\/|group\/sendInvite\/|typebot\/start\/|newsletter\/publish\/|chat\/(updateMessage|deleteMessageForEveryone)\/)/i;

/** Whether a route needs its instance in memory, and not only in the database. */
export const needsLoaded = (path: string) => ![BOTS, OTHERS, IN_ITS_ROW].some((routes) => routes.test(path));

/** Whether a route sends something to somebody, and needs WhatsApp connected. */
export const sends = (path: string) => SENDS.test(path);

/** Before anything is done, so whoever asked can repeat it: `nothingSent` says so to the programs. */
export const notReady = (reason: string) => ({
  status: 503,
  error: 'Service Unavailable',
  message: [`${reason}, and nothing was done. Repeat it in a moment`, { nothingSent: true }],
  retryAfter: 5,
});
