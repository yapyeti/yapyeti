import { jidNormalizedUser, type WASocket } from 'baileys';

// WhatsApp Web repeats the notice at this interval while it lasts (WAWebPresenceChatAction).
export const RESEND_MS = 10000;
// A long `delay` or a provider that never answers must not keep the phone of the owner silent.
export const MAX_ONLINE_MS = 120000;

/** Open notices per socket. The instance goes offline when the last one ends, not when the first one does. */
const open = new WeakMap<WASocket, number>();
const ignore = () => undefined;

/** WhatsApp Web subscribes to the person by LID. The lookup is local, so typing never costs a query. */
async function subscribe(socket: WASocket, jid: string) {
  if (!/@(s\.whatsapp\.net|lid)$/.test(jid)) return;
  const isLid = jid.endsWith('@lid');
  const lid = isLid ? jid : await socket.signalRepository?.lidMapping?.getLIDForPN?.(jid, { useUSync: false });
  await socket.presenceSubscribe(lid ? jidNormalizedUser(lid) : jid);
}

/**
 * "Typing…" or "recording…" in one chat, with the same steps as WhatsApp Web: online, subscription and notice.
 * Always call `end`, also after an error: while the instance is online, the phone of its owner does not notify.
 *
 * `socket.sendPresenceUpdate` must ignore `unavailable` when the instance has to stay online.
 */
export function typingNotice(socket: WASocket, jid: string) {
  let online = false;
  let shown = false;
  let timer: NodeJS.Timeout | undefined;
  let limit: NodeJS.Timeout | undefined;

  const pause = async () => {
    clearInterval(timer);
    if (!shown) return;
    shown = false;
    await socket.sendPresenceUpdate('paused', jid);
  };

  /** Never fails: it runs after a send that may already have an error of its own. */
  const end = async () => {
    clearTimeout(limit);
    if (shown) await pause().catch(ignore);
    if (!online) return;
    online = false;
    open.set(socket, open.get(socket) - 1);
    if (open.get(socket) === 0) await socket.sendPresenceUpdate('unavailable').catch(ignore);
  };

  /** Online and subscribed, without a notice. Neither can fail: the message still has to leave. */
  const goOnline = async () => {
    if (online) return;
    online = true;
    open.set(socket, (open.get(socket) ?? 0) + 1);
    limit = setTimeout(() => void end(), MAX_ONLINE_MS);
    limit.unref();
    await socket.sendPresenceUpdate('available').catch(ignore);
    await subscribe(socket, jid).catch(ignore);
  };

  return {
    goOnline,
    show: async (state: 'composing' | 'recording') => {
      clearInterval(timer);
      await goOnline();
      await socket.sendPresenceUpdate(state, jid);
      // `end` can arrive while the notice is on its way.
      if (!online) return;
      shown = true;
      timer = setInterval(() => void socket.sendPresenceUpdate(state, jid).catch(ignore), RESEND_MS);
      timer.unref();
    },
    pause,
    end,
  };
}
