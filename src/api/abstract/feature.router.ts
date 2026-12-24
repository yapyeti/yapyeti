import { InstanceDto } from '@api/dto/instance.dto';
import { cancelWithCaller } from '@api/services/send-pace';
import { BadRequestException } from '@exceptions';
import { RequestHandler, Router } from 'express';
import { JSONSchema7 } from 'json-schema';

import { DataValidate, RouterBroker } from './abstract.router';

type Execute<T> = (instance: InstanceDto, data: T) => Promise<unknown>;

const OK = 200;
const CREATED = 201;

/** A query string only carries text: turns into numbers the fields the schema expects as such. */
function typedQuery(query: Record<string, unknown>, schema: JSONSchema7 | null) {
  return Object.fromEntries(
    Object.entries(query).map(([name, value]) => {
      const property = schema?.properties?.[name];
      const isInteger = typeof property === 'object' && property.type === 'integer';
      return [name, isInteger && /^\d{1,15}$/.test(String(value)) ? Number(value) : value];
    }),
  );
}

/** Routes that validate the same way: a GET reads its data from the query and the rest from a JSON body. */
export abstract class FeatureRouter extends RouterBroker {
  public readonly router: Router = Router();

  constructor(private readonly guards: RequestHandler[]) {
    super();
  }

  public async dataValidate<T>(args: DataValidate<T>) {
    return cancelWithCaller(args.request, () => super.dataValidate(args));
  }

  protected read<T>(path: string, schema: JSONSchema7 | null, ClassRef: new () => T, execute: Execute<T>) {
    this.router.get(this.routerPath(path), ...this.guards, async (request, res) => {
      request.body = typedQuery(request.query, schema);
      res.status(OK).json(await this.dataValidate<T>({ request, schema, ClassRef, execute }));
    });
  }

  protected write<T>(path: string, schema: JSONSchema7, ClassRef: new () => T, execute: Execute<T>) {
    this.router.post(this.routerPath(path), ...this.guards, async (request, res) => {
      res.status(CREATED).json(await this.dataValidate<T>({ request, schema, ClassRef, execute }));
    });
  }

  protected remove<T>(path: string, schema: JSONSchema7, ClassRef: new () => T, execute: Execute<T>) {
    this.router.delete(this.routerPath(path), ...this.guards, async (request, res) => {
      const query = typedQuery(request.query, schema);
      for (const [name, value] of Object.entries(request.body ?? {})) {
        // Two targets for a permanent change: neither is a guess worth making.
        if (name in query && query[name] !== value)
          throw new BadRequestException(`"${name}" differs in the URL and the body`);
      }
      request.body = { ...query, ...request.body };
      res.status(OK).json(await this.dataValidate<T>({ request, schema, ClassRef, execute }));
    });
  }
}
