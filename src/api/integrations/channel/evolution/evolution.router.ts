// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { RouterBroker } from '@api/abstract/abstract.router';
import { InstanceDto } from '@api/dto/instance.dto';
import { evolutionController } from '@api/server.module';
import { ConfigService, EvolutionChannel } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { isSameSecret } from '@utils/webhookSecret';
import { Request, Router } from 'express';

export class EvolutionRouter extends RouterBroker {
  private readonly logger = new Logger('EvolutionRouter');
  private isUnprotectedWarned = false;

  constructor(
    readonly configService: ConfigService,
    ...guards: any[]
  ) {
    super();
    this.router
      .post(this.routerPath('webhook/evolution', false), async (req, res) => {
        const { body } = req;
        try {
          const response = await evolutionController.receiveWebhook(body, {
            received: req.headers['x-webhook-secret'],
            isCommonAccepted: this.isCommonSecretAccepted(req),
          });

          return res.status(200).json(response);
        } catch (error) {
          // Answered here: a refused sender is not an error of the server, and does not call the errors webhook.
          if (error?.status === 401) return res.status(401).json({ error: 'invalid secret' });
          throw error;
        }
      })
      .post(this.routerPath('webhook/evolution/secret'), ...guards, async (req, res) => {
        const response = await this.dataValidate<InstanceDto>({
          request: req,
          schema: null,
          ClassRef: InstanceDto,
          execute: (instance) => evolutionController.createSecret(instance),
        });

        return res.status(201).json(response);
      })
      .delete(this.routerPath('webhook/evolution/secret'), ...guards, async (req, res) => {
        const response = await this.dataValidate<InstanceDto>({
          request: req,
          schema: null,
          ClassRef: InstanceDto,
          execute: (instance) => evolutionController.removeSecret(instance),
        });

        return res.status(200).json(response);
      });
  }

  /** The one of the server. It only opens the instances that do not have their own. */
  private isCommonSecretAccepted(req: Request): boolean {
    const secret = this.configService.get<EvolutionChannel>('EVOLUTION_CHANNEL').WEBHOOK_SECRET;

    if (!secret) {
      if (!this.isUnprotectedWarned) {
        this.logger.warn(
          'EVOLUTION_WEBHOOK_SECRET is not set: /webhook/evolution accepts calls without checking the sender',
        );
        this.isUnprotectedWarned = true;
      }
      return true;
    }

    return isSameSecret(req.headers['x-webhook-secret'], secret);
  }

  public readonly router: Router = Router();
}
