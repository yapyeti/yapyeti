import { RouterBroker } from '@api/abstract/abstract.router';
import type { LiveRoute } from '@api/openapi/route-list';
import { EventEmitter } from 'events';
import type { JSONSchema7 } from 'json-schema';

const validators = [
  'dataValidate',
  'groupNoValidate',
  'groupValidate',
  'inviteCodeValidate',
  'getParticipantsValidate',
] as const;

export type DryRun = { schemas: (JSONSchema7 | null)[]; statuses: number[] };

/**
 * Runs the last step of a route without touching anything, to see which schema it checks and which status it gives.
 * The modules of the server must be mocked: with `anything`, or with others and `goesOn`, which also runs what comes
 * after the validator.
 */
export async function dryRun({ method, handlers }: LiveRoute, data: Record<string, unknown> = {}, goesOn = false): Promise<DryRun> {
  const seen: DryRun = { schemas: [], statuses: [] };
  const originals = validators.map((name) => [name, RouterBroker.prototype[name]] as const);
  for (const name of validators) {
    (RouterBroker.prototype as any)[name] = async ({ schema, execute }: { schema: JSONSchema7 | null; execute: (instance: object, data: object) => unknown }) => {
      seen.schemas.push(schema);
      return goesOn ? execute({ instanceName: 'support' }, data) : {};
    };
  }

  const res: any = Object.assign(new EventEmitter(), { writableEnded: false });
  const answer = () => {
    if (!seen.statuses.length) seen.statuses.push(200);
    return res;
  };
  const chain = () => res;
  Object.assign(res, { json: answer, send: answer, end: answer, sendStatus: chain, set: chain, type: chain });
  Object.assign(res, { status: (status: number) => (seen.statuses.push(status), res) });
  const req: any = { method, params: { instanceName: 'support' }, query: method === 'GET' ? { ...data } : {}, body: { ...data }, headers: {}, res };
  Object.assign(req, { get: () => undefined, socket: {}, protocol: 'http' });

  try {
    await handlers.at(-1)(req, res, () => undefined);
  } finally {
    for (const [name, original] of originals) (RouterBroker.prototype as any)[name] = original;
  }
  return seen;
}
