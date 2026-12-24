import { errorForLog } from '@config/error.config';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

const phone = '15550100001';

describe('errorForLog', () => {
  it.each([
    ['a refusal', { status: 400, error: 'Bad Request', message: [`${phone} is not valid`] }, 400, 'Bad Request'],
    ['an error of the code', new TypeError(`no chat with ${phone}`), 500, 'TypeError'],
    [
      'one of the database',
      new Prisma.PrismaClientKnownRequestError(`where: { id: "${phone}" }`, { code: 'P2002', clientVersion: '7' }),
      500,
      'PrismaClientKnownRequestError',
    ],
    // As the ones of the library of OpenAI, whose `error` is what the service answered.
    ['one with an object inside', Object.assign(new Error('refused'), { status: 401, error: { message: phone } }), 401, 'Error'],
    ['nothing', undefined, 500, 'Internal Server Error'],
  ])('keeps the status and the kind of %s, not its message', (_, error, status, kind) => {
    expect(errorForLog(error)).toEqual({ status, error: kind });
  });
});
