import { Boom } from '@hapi/boom';
import { throwWhatsAppError, whatsappFailure } from '@utils/whatsappError';
import { describe, expect, it } from 'vitest';

const thrown = (error: unknown) => {
  try {
    throwWhatsAppError('Error linking group', error);
  } catch (result) {
    return result as any;
  }
};

describe('whatsappFailure', () => {
  it('reads the code of a rejected query from data, not from the default 500', () => {
    expect(whatsappFailure(new Boom('not-allowed', { data: 405 }))).toEqual({ code: 405, reason: 'not-allowed' });
  });

  it('reads a GraphQL 500, which the default status would hide', () => {
    const error = new Boom('GraphQL server error', { statusCode: 500, data: { extensions: { error_code: 500 } } });
    expect(whatsappFailure(error)).toEqual({ code: 500, reason: 'GraphQL server error' });
  });

  it('reads the code of a metadata error from the status', () => {
    const error = new Boom('item-not-found', { statusCode: 404, data: { tag: 'error' } });
    expect(whatsappFailure(error)).toEqual({ code: 404, reason: 'item-not-found' });
  });

  it('gives no code when WhatsApp sent none', () => {
    expect(whatsappFailure(new Boom('Unknown error', { data: NaN }))).toEqual({ code: null, reason: 'Unknown error' });
  });

  it('masks phone numbers in an error that did not come from WhatsApp', () => {
    const error = new Error('Invalid query for 34600000000@s.whatsapp.net');
    expect(whatsappFailure(error)).toEqual({ code: null, reason: 'Error: Invalid query for <jid>' });
  });

  it.each([1006, Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })])(
    'reads a socket dropped with the query in flight as a closed connection (%s)',
    (error) => {
      expect(whatsappFailure(error)).toEqual({ code: 428, reason: 'Connection Closed', outcomeUnknown: true });
    },
  );

  it.each([408, 428])('warns that the outcome is unknown when the answer is lost (%s)', (statusCode) => {
    expect(whatsappFailure(new Boom('lost', { statusCode }))).toEqual({
      code: statusCode,
      reason: 'lost',
      outcomeUnknown: true,
    });
  });
});

describe('throwWhatsAppError', () => {
  it.each([
    ['a rejection', new Boom('not-authorized', { data: 401 }), 400],
    ['a missing target', new Boom('item-not-found', { data: 404 }), 404],
    ['a rate limit', new Boom('rate-overlimit', { data: 429 }), 429],
    ['a timeout', new Boom('Timed Out', { statusCode: 408 }), 504],
    ['a closed connection', new Boom('Connection Closed', { statusCode: 428 }), 503],
    ['a WhatsApp server error', new Boom('internal-server-error', { data: 500 }), 502],
    ['an error of this API', new TypeError('x is undefined'), 500],
  ])('answers %s with its own HTTP status', (_name, error, status) => {
    expect(thrown(error)).toEqual({
      status,
      error: 'WhatsApp Error',
      message: ['Error linking group', whatsappFailure(error)],
    });
  });

  it('leaves the exceptions of this API as they are', () => {
    const error = { status: 400, error: 'Bad Request', message: ['wrong number'] };
    expect(thrown(error)).toBe(error);
  });
});
