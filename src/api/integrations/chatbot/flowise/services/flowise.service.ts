// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
/* eslint-disable @typescript-eslint/no-unused-vars */
import { PrismaRepository } from '@api/repository/repository.service';
import { WAMonitoringService } from '@api/services/monitor.service';
import { ConfigService, HttpServer } from '@config/env.config';
import { Flowise as FlowiseModel, IntegrationSession } from '@prisma/client';
import { botRequest } from '@utils/outboundHttp';
import axios from 'axios';
import { isURL } from 'class-validator';

import { BaseChatbotService } from '../../base-chatbot.service';
import { OpenaiService } from '../../openai/services/openai.service';

export class FlowiseService extends BaseChatbotService<FlowiseModel> {
  private openaiService: OpenaiService;

  constructor(
    waMonitor: WAMonitoringService,
    prismaRepository: PrismaRepository,
    configService: ConfigService,
    openaiService: OpenaiService,
  ) {
    super(waMonitor, prismaRepository, 'FlowiseService', configService);
    this.openaiService = openaiService;
  }

  // Return the bot type for Flowise
  protected getBotType(): string {
    return 'flowise';
  }

  // Process Flowise-specific bot logic
  public async processBot(
    instance: any,
    remoteJid: string,
    bot: FlowiseModel,
    session: IntegrationSession,
    settings: any,
    content: string,
    pushName?: string,
    msg?: any,
  ) {
    await this.process(instance, remoteJid, bot, session, settings, content, pushName, msg);
  }

  // Implement the abstract method to send message to Flowise API
  protected async sendMessageToBot(
    instance: any,
    session: IntegrationSession,
    settings: any,
    bot: FlowiseModel,
    remoteJid: string,
    pushName: string,
    content: string,
    msg?: any,
  ): Promise<void> {
    const payload: any = {
      question: content,
      overrideConfig: {
        sessionId: remoteJid,
        vars: {
          messageId: msg?.key?.id,
          fromMe: msg?.key?.fromMe,
          remoteJid: remoteJid,
          pushName: pushName,
          instanceName: instance.instanceName,
          serverUrl: this.configService.get<HttpServer>('SERVER').URL,
          apiKey: this.tokenForBot(instance),
        },
      },
    };

    payload.question = (
      await this.withTranscriptions(content, msg, (audio) => this.openaiService.speechToText(audio, instance))
    ).text;

    const image = this.imageOf(msg);
    if (image) {
      payload.question = this.textWithImage(payload.question, image);
      if (image.message.mediaUrl || image.message.base64) {
        payload.uploads = [
          {
            data: image.message.base64 || image.message.mediaUrl,
            type: 'url',
            name: 'Flowise.png',
            mime: 'image/png',
          },
        ];
      } else {
        const id = this.imageId(image);
        if (id)
          payload.uploads = [
            {
              data: id,
              type: 'url',
              name: 'Flowise.png',
              mime: 'image/png',
            },
          ];
      }
    }

    let headers: any = {
      'Content-Type': 'application/json',
    };

    if (bot.apiKey) {
      headers = {
        ...headers,
        Authorization: `Bearer ${bot.apiKey}`,
      };
    }

    const endpoint = bot.apiUrl;

    if (!endpoint) {
      this.logger.error('No Flowise endpoint defined');
      return;
    }

    const response = await this.whileTyping(instance, remoteJid, () =>
      axios.post(endpoint, payload, {
        ...botRequest(),
        headers,
      }),
    );

    const message = response?.data?.text;

    if (message) {
      // Use the base class method to send the message to WhatsApp
      await this.sendMessageWhatsApp(instance, remoteJid, message, settings, true, session);
    }
  }

  // The service is now complete with just the abstract method implementations
}
