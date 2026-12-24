/** Who a chat is with: a phone number, a LID, or both when WhatsApp has told that they are the same person. */
export type ChatAddress = { phone: string | null; lid: string | null };

export const isLidJid = (jid?: string | null): boolean => !!jid?.endsWith('@lid');

export const isPhoneJid = (jid?: string | null): boolean => !!jid?.endsWith('@s.whatsapp.net') && !jid.startsWith('0@');

/** The same address without the device that it can carry. */
export const withoutDevice = (jid: string): string => jid.replace(/:\d+(?=@)/, '');

/** A phone number, and the other way to write it in Brazil: with the ninth digit, or without it. */
export function phoneVariants(phone: string): string[] {
  if (phone.startsWith('+55') && phone.length === 14) return [phone, phone.slice(0, 5) + phone.slice(6)];
  if (phone.startsWith('+55') && phone.length === 13) return [phone, phone.slice(0, 5) + '9' + phone.slice(5)];
  return [phone];
}

/**
 * Whether the contact that has this phone can be the one of the number. Not when its address is another number, or
 * another LID, and an agent wrote the phone there. The last digits are the same in the two ways that some countries
 * write a number.
 */
export function canBe(identifier: string | null | undefined, phone: string, lid?: string | null): boolean {
  if (isLidJid(identifier)) return !lid || identifier === lid;
  const last = (jid: string) => jid.split('@')[0].slice(-8);
  return !isPhoneJid(identifier) || last(identifier) === last(phone);
}

/** The only rule for `ignoreJids`: every way into Chatwoot asks it with all the addresses it knows of the chat. */
export function isIgnoredJid(ignoreJids: unknown, ...jids: Array<string | null | undefined>): boolean {
  if (!Array.isArray(ignoreJids) || !ignoreJids.length) return false;

  return jids.some((jid) => {
    if (!jid) return false;
    if (ignoreJids.includes(jid)) return true;
    if (jid.endsWith('@g.us')) return ignoreJids.includes('@g.us');
    // Who writes from a LID is a contact too.
    return (jid.endsWith('@s.whatsapp.net') || isLidJid(jid)) && ignoreJids.includes('@s.whatsapp.net');
  });
}
