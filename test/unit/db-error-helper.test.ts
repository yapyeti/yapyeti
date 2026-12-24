import { describe, expect, it } from 'vitest';

import {
  isDatabaseDown,
  isDatabaseUnavailable,
  shortErrorReason,
} from '@api/integrations/channel/whatsapp/helpers/dbError.helper';

describe('isDatabaseUnavailable', () => {
  it('tells a database that is down from a row that is refused', () => {
    expect(isDatabaseUnavailable(Object.assign(new Error('x'), { code: 'P1001' }))).toBe(true);
    expect(isDatabaseUnavailable(Object.assign(new Error('x'), { code: 'P2024' }))).toBe(true);
    expect(isDatabaseUnavailable(Object.assign(new Error('x'), { name: 'PrismaClientInitializationError' }))).toBe(
      true,
    );
    expect(isDatabaseUnavailable(Object.assign(new Error('x'), { code: 'P2002' }))).toBe(false);
    expect(isDatabaseUnavailable(new Error('Argument `messageType` is missing.'))).toBe(false);
    expect(isDatabaseUnavailable(undefined)).toBe(false);
  });

  it('does not call a batch that ran out of time or connections a database that is down', () => {
    expect(isDatabaseDown(Object.assign(new Error('x'), { code: 'P1001' }))).toBe(true);
    expect(isDatabaseDown(Object.assign(new Error('x'), { name: 'PrismaClientInitializationError' }))).toBe(true);
    expect(isDatabaseDown(Object.assign(new Error('x'), { code: 'P2024' }))).toBe(false);
    expect(isDatabaseDown(Object.assign(new Error('x'), { code: 'P1008' }))).toBe(false);
    expect(isDatabaseUnavailable(Object.assign(new Error('x'), { code: 'P1008' }))).toBe(true);
  });
});

describe('isDatabaseDown with the errors of the Postgres driver', () => {
  const rawQuery = (cause: object) =>
    Object.assign(new Error('Raw query failed'), { code: 'P2010', meta: { driverAdapterError: { cause } } });

  it('recognises a connection closed during a query and a raw query that found no server', () => {
    expect(isDatabaseDown(new Error('Connection terminated unexpectedly'))).toBe(true);
    expect(isDatabaseDown(rawQuery({ kind: 'ConnectionClosed' }))).toBe(true);
    expect(isDatabaseDown(rawQuery({ kind: 'postgres', originalCode: '57P01' }))).toBe(true);
  });

  it('does not take a raw query that is wrong for a database that is down', () => {
    expect(isDatabaseDown(rawQuery({ kind: 'postgres', originalCode: '42601' }))).toBe(false);
  });
});

describe('shortErrorReason', () => {
  it('keeps the name, the code and the last line, and masks numbers and addresses', () => {
    const error = Object.assign(
      new Error(
        'Invalid invocation:\n{ remoteJid: "34600000000@s.whatsapp.net", text: "hola" }\nUnique constraint failed on 34600000000@s.whatsapp.net',
      ),
      { name: 'PrismaClientKnownRequestError', code: 'P2002' },
    );
    expect(shortErrorReason(error)).toBe('PrismaClientKnownRequestError P2002: Unique constraint failed on <jid>');
    expect(shortErrorReason(new Error('row 1234567 refused'))).toBe('Error: row <number> refused');
    expect(shortErrorReason('plain text')).toBe('Error: plain text');
    expect(shortErrorReason(new Error('x'.repeat(500)))).toBe('Error: ' + 'x'.repeat(160));
  });

  it('reads the last line that says something', () => {
    expect(shortErrorReason(new Error('first\n\n  the last one \r\n \n'))).toBe('Error: the last one');
    expect(shortErrorReason(new Error(' \n '))).toBe('Error');
  });

  it('masks what is inside a very long text', () => {
    const long = `34600000000@s.whatsapp.net:1, 34600000000 @ a@ @b ${'word '.repeat(20_000)}`;

    expect(shortErrorReason(new Error(long))).toBe(
      `Error: ${`<jid> <number> @ a@ @b ${'word '.repeat(40)}`.slice(0, 160)}`,
    );
  });

  it('leaves out what is cut in a very long text, because it could not be masked', () => {
    const address = `{"text":"private${'x'.repeat(10_000)}","jid":"34600000000@s.whatsapp.net"}`;
    expect(shortErrorReason(new Error(`refused ${address}`))).toBe('Error: refused …');
    expect(shortErrorReason(new Error(address))).toBe('Error: …');
    expect(shortErrorReason(new Error(`${'9'.repeat(9_994)} 34600000000 end`))).toBe('Error: <number> …');
  });
});

it.each([45009, 45012, 45013, 45026, 45028])('takes the MySQL driver error %i for a database that is down', (code) => {
  const error = { code: 'P2010', meta: { driverAdapterError: { cause: { kind: 'mysql', code } } } };
  expect(isDatabaseDown(error)).toBe(true);
});
