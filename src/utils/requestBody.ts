import { belongsToAnyInstance, hasGlobalKey, isSecretOfAnyInstance } from '@api/guards/auth.guard';
import { configService, EvolutionChannel } from '@config/env.config';
import { mediaMaxBytes } from '@utils/outboundHttp';
import { isSameSecret } from '@utils/webhookSecret';
import { json, NextFunction, Request, RequestHandler, Response, urlencoded } from 'express';
import multer, { MulterError } from 'multer';

const MB = 1024 * 1024;
/** Media travels inside the JSON, in base64. */
const LARGE_BODY = 136 * MB;
/** Without a credential. Meta sends up to 3 MB. */
const OPEN_BODY = 5 * MB;
/** One of this size is read for anyone, right away. */
const SMALL_BODY = 64 * 1024;
/** What all the larger ones without a credential can take while they arrive, and for how long each of them. */
const OPEN_MEMORY = 256 * MB;
/** The compressed ones apart: they count as whole from the start, and would cut the others with very few bytes. */
const OPEN_COMPRESSED_MEMORY = 128 * MB;
const OPEN_READ_MS = 60_000;
/** The Evolution channel gets its media in base64, and it can be used without a secret. */
const OPEN_MEDIA_BODY = 25 * MB;
/** A body of many tiny values takes many times its size once it is read. Media is one long value. */
const MAX_VALUES = 500_000;
/** Each recipient is a field: a status has up to 1000, and a mention up to 1024, the people of a group. */
const MAX_FIELDS = 2000;
/** All the fields of a form together, without its file. */
const MAX_TEXT = 8 * MB;
/** What the large bodies of one instance can take at once. The next ones wait, without being read. */
const MEMORY_PER_INSTANCE = 2 * LARGE_BODY;

const httpError = (status: number, error: string, message: string) => ({ status, error, message: [message] });
const tooLarge = (message: string) => httpError(413, 'Payload Too Large', message);

function hasTooManyValues(body: Buffer, encoding: string): boolean {
  if (body.length <= MAX_VALUES) return false;
  // In UTF-7 the marks are written in another way.
  if (encoding !== 'utf-8') return true;
  let values = 0;
  for (const mark of [',', '[', '{']) {
    for (let at = body.indexOf(mark); at >= 0; at = body.indexOf(mark, at + 1)) {
      if (++values > MAX_VALUES) return true;
    }
  }
  return false;
}

function bodyReader(limit: number, seen: (req: any, body: Buffer) => void): RequestHandler {
  const verify = (req: any, _res: unknown, body: Buffer, encoding: string) => {
    if (hasTooManyValues(body, encoding)) throw Object.assign(new Error(), { type: 'too.many.values' });
    seen(req, body);
  };
  const readJson = json({ limit, verify });
  const readForm = urlencoded({ extended: true, limit });

  return (req, res, next) =>
    readForm(req, res, (formError?: any) => {
      if (formError) return next(formError);
      readJson(req, res, (error?: any) =>
        next(error?.type === 'too.many.values' ? tooLarge('The body has too many values') : error),
      );
    });
}

// The signature of a webhook is made over the bytes that arrived, not over the JSON written again.
const keepRawBody = (req: any, body: Buffer) => void (req.rawBody = body);
const readOpenBody = bodyReader(OPEN_BODY, keepRawBody);
const readOpenMediaBody = bodyReader(OPEN_MEDIA_BODY, keepRawBody);
const readLargeBody = bodyReader(LARGE_BODY, (req, body) => req.memory?.resize(body.length));

type Share = { used: number; waiting: Array<() => void> };
const shares = new Map<string, Share>();

/** Waits until the instance has room for these bytes, and keeps them until the request is answered. */
async function takeMemory(owner: string, bytes: number, req: Request, res: Response): Promise<void> {
  const share = shares.get(owner) ?? { used: 0, waiting: [] };
  shares.set(owner, share);

  let held = 0;
  let isReleased = false;
  const wakeNext = () => share.waiting[0]?.();
  const release = () => {
    isReleased = true;
    share.used -= held;
    if (share.waiting.length) wakeNext();
    else if (!share.used) shares.delete(owner);
  };

  // One always fits, however large it is.
  while (share.used && share.used + bytes > MEMORY_PER_INSTANCE && !res.destroyed) {
    await new Promise<void>((resolve) => {
      const wake = () => {
        res.off('close', wake);
        share.waiting = share.waiting.filter((other) => other !== wake);
        resolve();
      };
      share.waiting.push(wake);
      res.once('close', wake);
    });
  }
  if (res.destroyed) return release();

  share.used += held = bytes;
  res.once('close', release);
  (req as any).memory = {
    resize: (size: number) => {
      if (isReleased) return;
      share.used += size - held;
      held = size;
      wakeNext();
    },
  };
  // There can be room for more than one.
  wakeNext();
}

/** The bodies without a credential that are arriving, the oldest first. */
type Arriving = { bodies: Map<Request, number>; bytes: number; max: number };
const plainBodies: Arriving = { bodies: new Map(), bytes: 0, max: OPEN_MEMORY };
const compressedBodies: Arriving = { bodies: new Map(), bytes: 0, max: OPEN_COMPRESSED_MEMORY };

/**
 * Counts what arrives of a body until it is whole. Past the limit the oldest is cut: an honest one ends in moments,
 * so it is one that has stopped, and it does not keep the others waiting.
 */
function countArriving(req: Request, limit: number): () => void {
  const isPlain = (req.get('content-encoding') ?? 'identity') === 'identity';
  const arriving = isPlain ? plainBodies : compressedBodies;
  const { bodies } = arriving;

  const add = (bytes: number) => {
    bodies.set(req, (bodies.get(req) ?? 0) + bytes);
    arriving.bytes += bytes;
    // Past its own limit nobody keeps it: what is left of it is read and thrown away.
    if (bodies.get(req) > limit) return forget(req);
    while (arriving.bytes > arriving.max && bodies.size > 1) {
      const [oldest] = bodies.keys();
      forget(oldest);
      oldest.destroy();
    }
  };
  const forget = (one: Request) => {
    arriving.bytes -= bodies.get(one) ?? 0;
    bodies.delete(one);
  };
  const count = (chunk: Buffer) => bodies.has(req) && add(chunk.length);
  const timer = setTimeout(() => req.destroy(), OPEN_READ_MS);
  const stop = () => {
    clearTimeout(timer);
    req.off('data', count).off('close', stop);
    forget(req);
  };

  add(isPlain ? 0 : limit);
  if (isPlain) req.on('data', count);
  req.on('close', stop);
  return stop;
}

const lengthOf = (req: Request) => {
  const isPlain = !req.get('transfer-encoding') && (req.get('content-encoding') ?? 'identity') === 'identity';
  return isPlain ? Number(req.get('content-length') ?? 0) : undefined;
};

const isEvolutionChannel = (req: Request) => /^\/webhook\/evolution\/*$/i.test(req.path);

/** Whoever can send a large body: the owner of the server, an instance or the Evolution channel. */
async function senderOf(req: Request): Promise<{ owner?: string } | null> {
  if (hasGlobalKey(req)) return {};

  const key = req.get('apikey');
  if (key && (await belongsToAnyInstance(key))) return { owner: key };

  const secret = req.get('x-webhook-secret');
  if (!secret || !isEvolutionChannel(req)) return null;
  if (isSameSecret(secret, configService.get<EvolutionChannel>('EVOLUTION_CHANNEL').WEBHOOK_SECRET)) return {};
  return (await isSecretOfAnyInstance(secret)) ? { owner: `secret ${secret}` } : null;
}

/** Reads the body before the route is known. A large one is only read for whoever shows a valid credential. */
export async function readBody(req: Request, res: Response, next: NextFunction) {
  if (!req.is(['application/json', 'application/x-www-form-urlencoded'])) return next();

  const length = lengthOf(req);
  if (length <= SMALL_BODY) return readOpenBody(req, res, next);

  let sender: { owner?: string } | null;
  try {
    sender = await senderOf(req);
  } catch {
    return next(httpError(503, 'Service Unavailable', 'The credential cannot be checked now. Try again later'));
  }
  if (sender) {
    if (sender.owner) await takeMemory(sender.owner, Math.min(length ?? LARGE_BODY, LARGE_BODY), req, res);
    if (res.destroyed) return;
    return (length <= OPEN_BODY ? readOpenBody : readLargeBody)(req, res, next);
  }

  const isOpenChannel =
    isEvolutionChannel(req) && !configService.get<EvolutionChannel>('EVOLUTION_CHANNEL').WEBHOOK_SECRET;
  const limit = isOpenChannel ? OPEN_MEDIA_BODY : OPEN_BODY;
  const stop = countArriving(req, limit);
  (isOpenChannel ? readOpenMediaBody : readOpenBody)(req, res, (error?: unknown) => {
    stop();
    next(error);
  });
}

/** Reads the file of a form, in memory. It goes after the guards. */
export async function readFile(req: Request, res: Response, next: NextFunction) {
  if (!req.is('multipart/form-data')) return next();

  const fileSize = mediaMaxBytes();
  const formSize = fileSize + MAX_TEXT;
  const tooMuch = () => tooLarge(`The file is over ${fileSize / MB} MB, or the text over ${MAX_TEXT / MB} MB`);
  if (lengthOf(req) > formSize) return next(tooMuch());

  if (!hasGlobalKey(req)) {
    await takeMemory(req.get('apikey') ?? '', lengthOf(req) ?? formSize, req, res);
    if (res.destroyed) return;
  }

  const upload = multer({
    storage: multer.memoryStorage(),
    // A field can say its place in a list: a very high one makes a list of that length.
    limits: { fileSize, files: 1, fields: MAX_FIELDS, parts: MAX_FIELDS + 1, fieldArrayIndexLimit: MAX_FIELDS },
  });
  // Without a length, the fields could go on for long: nobody else counts them all together.
  let received = 0;
  let isOver = false;
  req.on('data', (chunk: Buffer) => {
    received += chunk.length;
    if (received <= formSize || isOver) return;
    // The form stops growing here. What is left of the body is thrown away, so that the sender can read the answer.
    isOver = true;
    req.unpipe();
    req.resume();
    next(tooMuch());
  });
  upload.single('file')(req, res, (error: any) => {
    if (isOver) return;
    const text = received - (req.file?.size ?? 0);
    if (!error && text > MAX_TEXT) error = tooMuch();
    if (!error) (req as any).memory?.resize((req.file?.size ?? 0) + text);
    if (!(error instanceof MulterError)) return error ? next(error) : next();
    if (error.code === 'LIMIT_FILE_SIZE') return next(tooMuch());
    next(httpError(400, 'Bad Request', error.message));
  });
}

/** More people than a status takes. */
const TOO_MANY_PEOPLE = 1001;

/** The validator compares each one with the rest before it counts them, so the list reaches it already cut. */
export function cutPeople(body: Record<string, any>) {
  const people = body?.statusJidList;
  if (Array.isArray(people) && people.length > TOO_MANY_PEOPLE) body.statusJidList = people.slice(0, TOO_MANY_PEOPLE);
}

/** A form only has text: here the fields of a status take the type that its validator asks for. */
export function readStatusForm(form: Record<string, any>) {
  const { allContacts, font, statusJidList: people } = form;
  // The page of the API sends empty the ones that nobody fills in.
  for (const [name, value] of Object.entries(form)) if (value === '') delete form[name];

  if (allContacts === 'true' || allContacts === 'false') form.allContacts = allContacts === 'true';
  if (font && Number.isInteger(Number(font))) form.font = Number(font);
  // Repeated, it is already a list.
  if (people && typeof people === 'string') form.statusJidList = people.split(',').map((person) => person.trim());
}
