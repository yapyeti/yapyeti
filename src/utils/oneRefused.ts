import { Integration } from '@api/types/wa.types';

const OFFICIAL: string[] = [Integration.WHATSAPP_BUSINESS, Integration.EVOHUB];

/**
 * The official channels refuse one message at a time (a file that is too big, a text that is too long), and the ones
 * behind it can still be sent. In the others, what fails is the chat or the server.
 */
export function isOneRefused(instance: any, error: any): boolean {
  return error?.status === 400 && OFFICIAL.includes(instance?.integration);
}
