// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { FETCH_INSTANCES_ROUTE, INSTANCE_CREATE_ROUTE, matchedRoute } from '@api/abstract/abstract.router';
import { InstanceDto } from '@api/dto/instance.dto';
import { prismaRepository, waMonitor } from '@api/server.module';
import { configService, Database } from '@config/env.config';
import { BadRequestException, ForbiddenException, InternalServerErrorException, NotFoundException } from '@exceptions';
import { NextFunction, Request, Response } from 'express';

import { needsLoaded, notReady, sends } from './readiness';

/** Loaded, or in the database, where one that still waits for its turn to load is, also with the sessions in Redis. */
async function getInstance(instanceName: string, clientName?: string) {
  try {
    if (waMonitor.waInstances[instanceName]) return true;

    return (await prismaRepository.instance.findMany({ where: { name: instanceName, clientName } })).length > 0;
  } catch (error) {
    throw new InternalServerErrorException(error?.toString());
  }
}

/** The server listens before the saved instances are loaded, and an instance is loaded before it connects. */
function assertReady(route: string, instanceName: string) {
  const instance = waMonitor.waInstances[instanceName];
  if (!instance && waMonitor.isLoading && needsLoaded(route)) {
    throw notReady(`The "${instanceName}" instance is not loaded yet`);
  }
  if (instance?.isStarting && sends(route)) {
    throw notReady(`The "${instanceName}" instance is not connected yet`);
  }
}

export async function instanceExistsGuard(req: Request, _: Response, next: NextFunction) {
  const route = matchedRoute(req);
  if (route === INSTANCE_CREATE_ROUTE || route === FETCH_INSTANCES_ROUTE) {
    return next();
  }

  const param = req.params as unknown as InstanceDto;
  if (!param?.instanceName) {
    throw new BadRequestException('"instanceName" not provided.');
  }

  // Another server can share the database: its instances are not of this one.
  const { CLIENT_NAME } = configService.get<Database>('DATABASE').CONNECTION;
  if (!(await getInstance(param.instanceName, CLIENT_NAME))) {
    throw new NotFoundException(`The "${param.instanceName}" instance does not exist`);
  }
  assertReady(route, param.instanceName);

  next();
}

export async function instanceLoggedGuard(req: Request, _: Response, next: NextFunction) {
  if (matchedRoute(req) === INSTANCE_CREATE_ROUTE) {
    const instance = (req.body ?? {}) as InstanceDto;
    // Before asking for it: the database would take an object for a filter, and nothing for any name.
    if (typeof instance.instanceName !== 'string') throw new BadRequestException('The "instanceName" must be a text');
    // Same normalization as createInstance: the duplicate check must see the name that will be stored.
    instance.instanceName = instance.instanceName.trim();

    // The name is unique in the whole database, whoever shares it.
    if (await getInstance(instance.instanceName)) {
      throw new ForbiddenException(`This name "${instance.instanceName}" is already in use.`);
    }
  }

  next();
}
