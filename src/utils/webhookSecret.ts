import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import type { Request, Response } from 'express';

export const createWebhookSecret = () => randomBytes(32).toString('hex');

export function isSameSecret(received: unknown, expected: string): boolean {
  if (typeof received !== 'string' || !expected) return false;

  const a = Buffer.from(received);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Checks an X-Hub-Signature-256 header (`sha256=<hex>`) against the raw body, as Meta signs it. */
export function isSignedBy(secret: string, rawBody: Buffer | undefined, signature: unknown): boolean {
  if (!secret || !rawBody) return false;

  return isSameSecret(signature, `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`);
}

/** URL that Chatwoot calls for an instance. The secret goes in the query because Chatwoot sends no custom headers. */
export function chatwootWebhookUrl(serverUrl: string, instanceName: string, secret?: string | null): string {
  const url = `${serverUrl}/chatwoot/webhook/${encodeURIComponent(instanceName)}`;
  return secret ? `${url}?secret=${secret}` : url;
}

/** Answers the GET that Meta sends to verify a webhook: `hub.challenge` goes back as plain text. */
export function answerWebhookChallenge(req: Request, res: Response, verifyToken: string) {
  const { 'hub.verify_token': received, 'hub.challenge': challenge } = req.query;

  res.type('text/plain').set('X-Content-Type-Options', 'nosniff');
  if (!isSameSecret(received, verifyToken)) return res.send('Error, wrong validation token');
  return res.send(typeof challenge === 'string' ? challenge : '');
}
