// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { RouterBroker } from '@api/abstract/abstract.router';
import { InstanceDto } from '@api/dto/instance.dto';
import { SettingsDto } from '@api/dto/settings.dto';
import { authGuard } from '@api/guards/auth.guard';
import { prismaRepository, settingsController, waMonitor } from '@api/server.module';
import { validLimits, withFullPace } from '@api/services/send-limits';
import { settingsSchema } from '@validate/validate.schema';
import { RequestHandler, Router } from 'express';

import { HttpStatus } from './index.router';

/**
 * Wavoip places calls on its own, without the limits of `/voip`. So the key of an instance can keep it or turn it
 * off, but only the global key can turn it on.
 */
export const wavoipNeedsGlobalKey: RequestHandler = async (req, res, next) => {
  const { wavoipToken } = Object.assign(new SettingsDto(), req.body);
  if (!wavoipToken) return next();
  const current = await waMonitor.waInstances[String(req.params.instanceName)]?.findSettings();
  if (wavoipToken === current?.wavoipToken) {
    // Kept by not writing it: if it is turned off right now, this request must not bring it back.
    delete req.body.wavoipToken;
    if (!Object.assign(new SettingsDto(), req.body).wavoipToken) return next();
  }
  return authGuard.globalApikey(req, res, next);
};

export class SettingsRouter extends RouterBroker {
  constructor(...guards: RequestHandler[]) {
    super();
    const select = { sendLimits: true, sendStop: true };
    this.router
      .get(this.routerPath('sendLimits'), ...guards, async (req, res) => {
        res.json(
          await prismaRepository.instance.findUniqueOrThrow({
            where: { name: String(req.params.instanceName) },
            select,
          }),
        );
      })
      .post(this.routerPath('sendLimits'), ...guards, async (req, res) => {
        if (!validLimits(req.body)) {
          res.status(400).json({ error: 'Invalid send limits' });
          return;
        }
        res.json(
          await prismaRepository.instance.update({
            where: { name: String(req.params.instanceName), integration: 'WHATSAPP-BAILEYS' },
            data: { sendLimits: withFullPace(req.body), sendRevision: { increment: 1 } },
            select,
          }),
        );
      })
      .get(this.routerPath('accountLimits'), ...guards, async (req, res) => {
        const response = await this.dataValidate<InstanceDto>({
          request: req,
          schema: null,
          ClassRef: InstanceDto,
          execute: (instance) => settingsController.accountLimits(instance),
        });

        res.status(HttpStatus.OK).json(response);
      })
      .post(this.routerPath('resumeSending'), ...guards, async (req, res) => {
        res.json(
          await prismaRepository.instance.update({
            where: { name: String(req.params.instanceName) },
            data: { sendStop: null },
            select,
          }),
        );
      })
      .post(this.routerPath('set'), ...guards, wavoipNeedsGlobalKey, async (req, res) => {
        const response = await this.dataValidate<SettingsDto>({
          request: req,
          schema: settingsSchema,
          ClassRef: SettingsDto,
          execute: (instance, data) => settingsController.createSettings(instance, data),
        });

        res.status(HttpStatus.CREATED).json(response);
      })
      .get(this.routerPath('find'), ...guards, async (req, res) => {
        const response = await this.dataValidate<InstanceDto>({
          request: req,
          schema: null,
          ClassRef: InstanceDto,
          execute: (instance) => settingsController.findSettings(instance),
        });

        res.status(HttpStatus.OK).json(response);
      });
  }

  public readonly router: Router = Router();
}
