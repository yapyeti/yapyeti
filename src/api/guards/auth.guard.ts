// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { FETCH_INSTANCES_ROUTE, matchedRoute } from '@api/abstract/abstract.router';
import { InstanceDto } from '@api/dto/instance.dto';
import { prismaRepository } from '@api/server.module';
import { Auth, configService, Database } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { UnauthorizedException } from '@exceptions';
import { createHash } from 'crypto';
import { NextFunction, Request, Response } from 'express';

const logger = new Logger('GUARD');

export function hasGlobalKey(req: Request): boolean {
  const key = req.get('apikey');
  return !!key && key === configService.get<Auth>('AUTHENTICATION').API_KEY.KEY;
}

async function ownsInstance(key: string, instanceName: string): Promise<boolean> {
  const instance = await prismaRepository.instance.findUnique({ where: { name: instanceName } });
  return instance?.token === key;
}

/** The secret that an instance of the Evolution channel made for its webhook. The database keeps its hash. */
export async function isSecretOfAnyInstance(secret: string): Promise<boolean> {
  const webhookSecret = createHash('sha256').update(secret).digest('hex');
  return !!(await prismaRepository.instance.findFirst({ where: { webhookSecret } }));
}

export async function belongsToAnyInstance(key: string): Promise<boolean> {
  return !!(await prismaRepository.instance.findFirst({ where: { token: key } }));
}

// Routes that act on the whole server. An instance token is never enough.
async function globalApikey(req: Request, _: Response, next: NextFunction) {
  if (!hasGlobalKey(req)) throw new UnauthorizedException();
  next();
}

async function apikey(req: Request, _: Response, next: NextFunction) {
  const key = req.get('apikey');
  if (!key) throw new UnauthorizedException();
  if (hasGlobalKey(req)) return next();

  const { instanceName } = req.params as unknown as InstanceDto;

  try {
    if (instanceName) {
      if (await ownsInstance(key, instanceName)) return next();
    } else if (
      // The only route without ":instanceName" open to a token: its controller scopes the result to the caller's key.
      matchedRoute(req) === FETCH_INSTANCES_ROUTE &&
      configService.get<Database>('DATABASE').SAVE_DATA.INSTANCE &&
      (await belongsToAnyInstance(key))
    ) {
      return next();
    }
  } catch (error) {
    logger.error(error);
  }

  throw new UnauthorizedException();
}

export const authGuard = { apikey, globalApikey };
