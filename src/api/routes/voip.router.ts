import { RouterBroker } from '@api/abstract/abstract.router';
import {
  VoipAcceptDto,
  VoipCallIdDto,
  VoipHistoryDto,
  VoipLimitsDto,
  VoipPlaceDto,
  VoipPlayDto,
  VoipRecordingDto,
  VoipSettingsDto,
  VoipStatusDto,
  VoipTransferDto,
} from '@api/dto/voip.dto';
import { authGuard } from '@api/guards/auth.guard';
import { voipController } from '@api/server.module';
import {
  voipAcceptSchema,
  voipCallIdSchema,
  voipHistorySchema,
  voipLimitsChangeSchema,
  voipPlaceSchema,
  voipPlaySchema,
  voipRecordingSchema,
  voipSettingsSchema,
  voipStatusSchema,
  voipTransferSchema,
} from '@validate/voip.schema';
import { RequestHandler, Router } from 'express';

import { HttpStatus } from './index.router';

// The connector of the server is paid by its operator, so an instance token cannot raise its own limits.
// It looks at the body the same way `dataValidate` builds the settings, so both always see the same limits.
export const limitsNeedGlobalKey: RequestHandler = (req, res, next) => {
  const { limits } = Object.assign(new VoipSettingsDto(), req.body);
  return limits === undefined ? next() : authGuard.globalApikey(req, res, next);
};

/** /voip/*: real voice calls. Every route takes a JSON body and the instance in the path. */
export class VoipRouter extends RouterBroker {
  constructor(...guards: RequestHandler[]) {
    super();
    const route = <T>(
      path: string,
      schema: object,
      ClassRef: new () => T,
      execute: (instance: any, data: T) => Promise<any>,
      status = HttpStatus.OK,
      extraGuards: RequestHandler[] = [],
    ) =>
      this.router.post(this.routerPath(path), ...guards, ...extraGuards, async (req, res) => {
        const response = await this.dataValidate<T>({ request: req, schema, ClassRef, execute });
        return res.status(status).json(response);
      });

    route('place', voipPlaceSchema, VoipPlaceDto, (i, d) => voipController.place(i, d), HttpStatus.CREATED);
    route('accept', voipAcceptSchema, VoipAcceptDto, (i, d) => voipController.accept(i, d));
    route('reject', voipCallIdSchema, VoipCallIdDto, (i, d) => voipController.reject(i, d));
    route('hangup', voipCallIdSchema, VoipCallIdDto, (i, d) => voipController.hangup(i, d));
    route('play', voipPlaySchema, VoipPlayDto, (i, d) => voipController.play(i, d));
    route('transfer', voipTransferSchema, VoipTransferDto, (i, d) => voipController.transfer(i, d));
    route('status', voipStatusSchema, VoipStatusDto, (i, d) => voipController.status(i, d));
    route('history', voipHistorySchema, VoipHistoryDto, (i, d) => voipController.history(i, d));
    route('recording', voipRecordingSchema, VoipRecordingDto, (i, d) => voipController.recording(i, d));
    route('settings', voipSettingsSchema, VoipSettingsDto, (i, d) => voipController.settings(i, d), HttpStatus.OK, [
      limitsNeedGlobalKey,
    ]);
    // Open to the key of the instance: whether it may is in its settings, which only the global key changes.
    route('limits', voipLimitsChangeSchema, VoipLimitsDto, (i, d) => voipController.limits(i, d));
  }

  public readonly router: Router = Router();
}
