import { getConversationMessage } from '@utils/getConversationMessage';
import { describe, expect, it } from 'vitest';

const contextInfo = { externalAdReply: { body: 'Promo' } };

describe('getConversationMessage with an externalAdReply', () => {
  it('adds the ad when the Evolution channel carries it in both places, as it does when sending', () => {
    expect(getConversationMessage({ message: { conversation: 'hola', contextInfo }, contextInfo })).toBe(
      'hola\nexternalAdReplyBody|Promo',
    );
  });

  it.each([
    ['a Baileys text', { message: { conversation: 'hola' }, contextInfo }],
    ['a text received by the Evolution channel', { message: { conversation: 'hola', contextInfo } }],
  ])('leaves %s as it is, so an exact trigger still matches', (_name, message) => {
    expect(getConversationMessage(message)).toBe('hola');
  });
});
