// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { RouterBroker } from '@api/abstract/abstract.router';
import { metaController } from '@api/server.module';
import { ConfigService, WaBusiness } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { answerWebhookChallenge, isSameSecret, isSignedBy } from '@utils/webhookSecret';
import { Request, Router } from 'express';

export class MetaRouter extends RouterBroker {
  private readonly logger = new Logger('MetaRouter');
  private isUnsignedWarned = false;

  constructor(readonly configService: ConfigService) {
    super();
    this.router
      .get(this.routerPath('webhook/meta', false), (req, res) => {
        const token = configService.get<WaBusiness>('WA_BUSINESS').TOKEN_WEBHOOK;
        if (!isSameSecret(req.query['hub.verify_token'], token)) {
          this.logger.error('Meta webhook not verified: its token is not the one in WA_BUSINESS_TOKEN_WEBHOOK');
          res.status(403);
        }
        return answerWebhookChallenge(req, res, token);
      })
      .post(this.routerPath('webhook/meta', false), async (req, res) => {
        if (!this.isSignatureAccepted(req)) return res.status(401).json({ error: 'invalid signature' });

        const { body } = req;
        const response = await metaController.receiveWebhook(body);

        return res.status(200).json(response);
      });
  }

  private isSignatureAccepted(req: Request): boolean {
    const secret = this.configService.get<WaBusiness>('WA_BUSINESS').APP_SECRET;

    if (!secret) {
      if (!this.isUnsignedWarned) {
        this.logger.warn(
          'WA_BUSINESS_APP_SECRET is not set: /webhook/meta accepts calls without checking who sends them',
        );
        this.isUnsignedWarned = true;
      }
      return true;
    }

    const isAccepted = isSignedBy(secret, (req as any).rawBody, req.headers['x-hub-signature-256']);
    if (!isAccepted)
      this.logger.error('Meta webhook rejected: X-Hub-Signature-256 does not match WA_BUSINESS_APP_SECRET');
    return isAccepted;
  }

  public readonly router: Router = Router();
}
