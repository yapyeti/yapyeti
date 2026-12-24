// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { PrismaRepository } from '@api/repository/repository.service';
import { WAMonitoringService } from '@api/services/monitor.service';
import { ConfigService, HttpServer } from '@config/env.config';
import { Dify, DifySetting, IntegrationSession } from '@prisma/client';
import { botRequest, mediaRequest } from '@utils/outboundHttp';
import { storedMediaAgents } from '@utils/publicHttpAgents';
import axios from 'axios';
import { isURL } from 'class-validator';

import { BaseChatbotService } from '../../base-chatbot.service';
import { OpenaiService } from '../../openai/services/openai.service';

export class DifyService extends BaseChatbotService<Dify, DifySetting> {
  private openaiService: OpenaiService;

  constructor(
    waMonitor: WAMonitoringService,
    prismaRepository: PrismaRepository,
    configService: ConfigService,
    openaiService: OpenaiService,
  ) {
    super(waMonitor, prismaRepository, 'DifyService', configService);
    this.openaiService = openaiService;
  }

  /**
   * Return the bot type for Dify
   */
  protected getBotType(): string {
    return 'dify';
  }

  protected async sendMessageToBot(
    instance: any,
    session: IntegrationSession,
    settings: DifySetting,
    dify: Dify,
    remoteJid: string,
    pushName: string,
    content: string,
    msg?: any,
  ): Promise<void> {
    try {
      let endpoint: string = dify.apiUrl;

      if (!endpoint) {
        this.logger.error('No Dify endpoint defined');
        return;
      }

      // Handle audio messages - transcribe using OpenAI Whisper
      const { text: processedContent } = await this.withTranscriptions(content, msg, (audio) =>
        this.openaiService.speechToText(audio, instance),
      );

      if (dify.botType === 'chatBot') {
        endpoint += '/chat-messages';
        const payload: any = {
          inputs: {
            remoteJid: remoteJid,
            pushName: pushName,
            instanceName: instance.instanceName,
            serverUrl: this.configService.get<HttpServer>('SERVER').URL,
            apiKey: this.tokenForBot(instance),
          },
          query: processedContent,
          response_mode: 'blocking',
          conversation_id: session.sessionId === remoteJid ? undefined : session.sessionId,
          user: remoteJid,
        };

        // Handle image messages
        const image = this.imageOf(msg);
        if (image) {
          if (image.message.mediaUrl || image.message.base64) {
            let mediaBase64 = image.message.base64 || null;

            if (image.message.mediaUrl && isURL(image.message.mediaUrl)) {
              const result = await axios.get(image.message.mediaUrl, {
                responseType: 'arraybuffer',
                ...mediaRequest(storedMediaAgents(image.message.mediaUrl)),
              });
              mediaBase64 = Buffer.from(result.data).toString('base64');
            }

            if (mediaBase64) {
              payload.files = [
                {
                  type: 'image',
                  transfer_method: 'remote_url',
                  url: mediaBase64,
                },
              ];
            }
          } else {
            const id = this.imageId(image);
            if (id)
              payload.files = [
                {
                  type: 'image',
                  transfer_method: 'remote_url',
                  url: id,
                },
              ];
          }
          payload.query = this.textWithImage(processedContent, image);
        }

        const response = await this.whileTyping(instance, remoteJid, () =>
          axios.post(endpoint, payload, {
            ...botRequest(),
            headers: {
              Authorization: `Bearer ${dify.apiKey}`,
            },
          }),
        );

        const message = response?.data?.answer;
        const conversationId = response?.data?.conversation_id;

        if (message) {
          await this.sendMessageWhatsApp(instance, remoteJid, message, settings, true, session);
        }

        await this.keepSession(session, {
          awaitUser: true,
          sessionId: session.sessionId === remoteJid ? conversationId : session.sessionId,
        });
      }

      if (dify.botType === 'textGenerator') {
        endpoint += '/completion-messages';
        const payload: any = {
          inputs: {
            query: processedContent,
            pushName: pushName,
            remoteJid: remoteJid,
            instanceName: instance.instanceName,
            serverUrl: this.configService.get<HttpServer>('SERVER').URL,
            apiKey: this.tokenForBot(instance),
          },
          response_mode: 'blocking',
          conversation_id: session.sessionId === remoteJid ? undefined : session.sessionId,
          user: remoteJid,
        };

        // Handle image messages
        const image = this.imageOf(msg);
        if (image) {
          if (image.message.mediaUrl || image.message.base64) {
            let mediaBase64 = image.message.base64 || null;

            if (image.message.mediaUrl && isURL(image.message.mediaUrl)) {
              const result = await axios.get(image.message.mediaUrl, {
                responseType: 'arraybuffer',
                ...mediaRequest(storedMediaAgents(image.message.mediaUrl)),
              });
              mediaBase64 = Buffer.from(result.data).toString('base64');
            }

            if (mediaBase64) {
              payload.files = [
                {
                  type: 'image',
                  transfer_method: 'remote_url',
                  url: mediaBase64,
                },
              ];
            }
          } else {
            const id = this.imageId(image);
            if (id)
              payload.files = [
                {
                  type: 'image',
                  transfer_method: 'remote_url',
                  url: id,
                },
              ];
            payload.inputs.query = this.textWithImage(processedContent, image);
          }
        }

        const response = await this.whileTyping(instance, remoteJid, () =>
          axios.post(endpoint, payload, {
            ...botRequest(),
            headers: {
              Authorization: `Bearer ${dify.apiKey}`,
            },
          }),
        );

        const message = response?.data?.answer;
        const conversationId = response?.data?.conversation_id;

        if (message) {
          await this.sendMessageWhatsApp(instance, remoteJid, message, settings, true, session);
        }

        await this.keepSession(session, {
          awaitUser: true,
          sessionId: session.sessionId === remoteJid ? conversationId : session.sessionId,
        });
      }

      if (dify.botType === 'agent') {
        endpoint += '/chat-messages';
        const payload: any = {
          inputs: {
            remoteJid: remoteJid,
            pushName: pushName,
            instanceName: instance.instanceName,
            serverUrl: this.configService.get<HttpServer>('SERVER').URL,
            apiKey: this.tokenForBot(instance),
          },
          query: processedContent,
          response_mode: 'streaming',
          conversation_id: session.sessionId === remoteJid ? undefined : session.sessionId,
          user: remoteJid,
        };

        // Handle image messages
        const image = this.imageOf(msg);
        if (image) {
          if (image.message.mediaUrl || image.message.base64) {
            payload.files = [
              {
                type: 'image',
                transfer_method: 'remote_url',
                url: image.message.mediaUrl || image.message.base64,
              },
            ];
          } else {
            const id = this.imageId(image);
            if (id)
              payload.files = [
                {
                  type: 'image',
                  transfer_method: 'remote_url',
                  url: id,
                },
              ];
            payload.query = this.textWithImage(processedContent, image);
          }
        }

        const response = await this.whileTyping(instance, remoteJid, () =>
          axios.post(endpoint, payload, {
            ...botRequest(),
            headers: {
              Authorization: `Bearer ${dify.apiKey}`,
            },
          }),
        );

        let conversationId;
        let answer = '';

        const data = response.data.replaceAll('data: ', '');
        const events = data.split('\n').filter((line) => line.trim() !== '');

        for (const eventString of events) {
          if (eventString.trim().startsWith('{')) {
            const event = JSON.parse(eventString);

            if (event?.event === 'agent_message') {
              conversationId = conversationId ?? event?.conversation_id;
              answer += event?.answer;
            }
          }
        }

        if (answer) {
          await this.sendMessageWhatsApp(instance, remoteJid, answer, settings, true, session);
        }

        await this.keepSession(session, {
          awaitUser: true,
          sessionId: session.sessionId === remoteJid ? conversationId : session.sessionId,
        });
      }
    } catch (error) {
      this.logger.error(error);
      return;
    }
  }
}
