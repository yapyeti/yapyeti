// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { RouterBroker } from '@api/abstract/abstract.router';
import { evoHubController } from '@api/server.module';
import { ConfigService, EvolutionHub } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { answerWebhookChallenge, isSameSecret } from '@utils/webhookSecret';
import { Router } from 'express';

/**
 * EvoHubRouter — espelha o MetaRouter: GET (verify challenge, paridade defensiva) +
 * POST (webhook). O POST valida o HMAC (`X-Hub-Signature-256` sobre o raw body) antes
 * de delegar ao parser do Meta reusado em `receiveWebhook`.
 */
export class EvoHubRouter extends RouterBroker {
  private readonly logger = new Logger('EvoHubRouter');

  constructor(readonly configService: ConfigService) {
    super();
    this.router
      .get(this.routerPath('webhook/evohub', false), (req, res) => {
        const token = configService.get<EvolutionHub>('EVOLUTION_HUB').TOKEN_WEBHOOK;
        if (!isSameSecret(req.query['hub.verify_token'], token)) {
          this.logger.error('Hub webhook not verified: its token is not the one in EVOLUTION_HUB_TOKEN_WEBHOOK');
          res.status(403);
        }
        return answerWebhookChallenge(req, res, token);
      })
      .post(this.routerPath('webhook/evohub', false), async (req, res) => {
        const signature = req.headers['x-hub-signature-256'] as string | undefined;
        const ok = evoHubController.verifyHmac((req as any).rawBody, signature);
        if (!ok) {
          return res.status(401).json({ error: 'invalid signature' });
        }

        const { body } = req;
        const response = await evoHubController.receiveWebhook(body);

        return res.status(200).json(response);
      });
  }

  public readonly router: Router = Router();
}
