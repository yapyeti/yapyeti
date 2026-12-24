// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { describe, expect, it } from 'vitest';

import { createJid, isPersonJid, mayBeTwoPeople, otherWriting } from '@utils/createJid';

describe('createJid', () => {
  it('keeps JIDs that already carry a WhatsApp server suffix', () => {
    expect(createJid('5511999999999@s.whatsapp.net')).toBe('5511999999999@s.whatsapp.net');
    expect(createJid('120363012345678901@g.us')).toBe('120363012345678901@g.us');
    expect(createJid('123456789012345@lid')).toBe('123456789012345@lid');
    expect(createJid('120363012345678901@newsletter')).toBe('120363012345678901@newsletter');
    expect(createJid('status@broadcast')).toBe('status@broadcast');
  });

  it('strips the device suffix before normalizing', () => {
    expect(createJid('5511999999999:12@s.whatsapp.net')).toBe('5511999999999@s.whatsapp.net');
  });

  it('removes spaces, plus sign and parentheses from formatted numbers', () => {
    expect(createJid('+55 (11) 99999-9999')).toBe('5511999999999@s.whatsapp.net');
  });

  it('turns an 18+ digit number into a group JID', () => {
    expect(createJid('120363012345678901')).toBe('120363012345678901@g.us');
  });

  it('turns a dashed group id of 24+ characters into a group JID', () => {
    expect(createJid('5511999999999-1600000000')).toBe('5511999999999-1600000000@g.us');
  });

  it('keeps a Brazilian mobile number with the 9th digit when DDD is below 31', () => {
    expect(createJid('5511999999999')).toBe('5511999999999@s.whatsapp.net');
  });

  it('drops the 9th digit of a Brazilian mobile number when DDD is 31 or above and the digit is 7+', () => {
    expect(createJid('5585999999999')).toBe('558599999999@s.whatsapp.net');
  });

  it('drops the extra digit after the country code for Mexican numbers with 13 digits', () => {
    expect(createJid('5215512345678')).toBe('525512345678@s.whatsapp.net');
  });

  it('leaves Mexican numbers that are not 13 digits untouched', () => {
    expect(createJid('525512345678')).toBe('525512345678@s.whatsapp.net');
  });

  it('leaves numbers from other countries untouched', () => {
    expect(createJid('14155550100')).toBe('14155550100@s.whatsapp.net');
  });
});

describe('isPersonJid', () => {
  it.each(['34600000001@s.whatsapp.net', '123456789012345@lid'])('takes %s', (jid) => {
    expect(isPersonJid(jid)).toBe(true);
  });

  it.each([
    '',
    '@lid',
    '34600000001',
    '34600000001@g.us',
    '34600000001:2@s.whatsapp.net',
    'x34600000001@lid',
    '34600000001@lid ',
    '34600000001@lid\n',
    '34600000001,34600000002@s.whatsapp.net',
    '34600000001@s.whatsapp.net@lid',
  ])('refuses %j', (jid) => {
    expect(isPersonJid(jid)).toBe(false);
  });
});

describe('otherWriting', () => {
  it.each([
    ['5511990000001', '551190000001'],
    ['5215500000001', '525500000001'],
    ['5491100000001', '541100000001'],
  ])('pairs %s with %s', (withDigit, without) => {
    expect(otherWriting(`${withDigit}@s.whatsapp.net`)).toBe(`${without}@s.whatsapp.net`);
    expect(otherWriting(`${without}@s.whatsapp.net`)).toBe(`${withDigit}@s.whatsapp.net`);
  });

  it.each([
    '34600000001@s.whatsapp.net',
    '14155550100@s.whatsapp.net',
    // 13 digits whose optional position holds another digit: removing it would give the number of someone else.
    '5511890000001@s.whatsapp.net',
    '55119900001@s.whatsapp.net',
    '551190000001@lid',
  ])('leaves %s alone', (jid) => {
    expect(otherWriting(jid)).toBeUndefined();
  });
});

describe('mayBeTwoPeople', () => {
  it.each([
    ['551130000001', true],
    ['5511930000001', true],
    ['551190000001', false],
    ['5511990000001', false],
    ['551193000001', false],
    ['525530000001', false],
  ])('%s: %s', (number, expected) => {
    expect(mayBeTwoPeople(`${number}@s.whatsapp.net`)).toBe(expected);
  });
});
