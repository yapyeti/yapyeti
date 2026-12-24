// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { RouterBroker } from '@api/abstract/abstract.router';
import { CallLinkDto, OfferCallDto } from '@api/dto/call.dto';
import { callController } from '@api/server.module';
import { callLinkSchema, offerCallSchema } from '@validate/validate.schema';
import { RequestHandler, Router } from 'express';

import { HttpStatus } from './index.router';

export class CallRouter extends RouterBroker {
  constructor(...guards: RequestHandler[]) {
    super();
    this.router.post(this.routerPath('offer'), ...guards, async (req, res) => {
      const response = await this.dataValidate<OfferCallDto>({
        request: req,
        schema: offerCallSchema,
        ClassRef: OfferCallDto,
        execute: (instance, data) => callController.offerCall(instance, data),
      });

      return res.status(HttpStatus.CREATED).json(response);
    });
    this.router.post(this.routerPath('createLink'), ...guards, async (req, res) => {
      const response = await this.dataValidate<CallLinkDto>({
        request: req,
        schema: callLinkSchema,
        ClassRef: CallLinkDto,
        execute: (instance, data) => callController.createLink(instance, data),
      });

      return res.status(HttpStatus.CREATED).json(response);
    });
  }

  public readonly router: Router = Router();
}
