// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { downloadMessageMedia } from '@api/integrations/channel/whatsapp/helpers/incomingMedia.helper';
import { PrismaRepository } from '@api/repository/repository.service';
import { WAMonitoringService } from '@api/services/monitor.service';
import { ConfigService, HttpServer } from '@config/env.config';
import { Evoai, EvoaiSetting, IntegrationSession } from '@prisma/client';
import { botRequest, mediaRequest } from '@utils/outboundHttp';
import { storedMediaAgents } from '@utils/publicHttpAgents';
import axios from 'axios';
import { isURL } from 'class-validator';
import { v4 as uuidv4 } from 'uuid';

import { BaseChatbotService } from '../../base-chatbot.service';
import { OpenaiService } from '../../openai/services/openai.service';

export class EvoaiService extends BaseChatbotService<Evoai, EvoaiSetting> {
  private openaiService: OpenaiService;

  constructor(
    waMonitor: WAMonitoringService,
    prismaRepository: PrismaRepository,
    configService: ConfigService,
    openaiService: OpenaiService,
  ) {
    super(waMonitor, prismaRepository, 'EvoaiService', configService);
    this.openaiService = openaiService;
  }

  /**
   * Return the bot type for EvoAI
   */
  protected getBotType(): string {
    return 'evoai';
  }

  /**
   * Implement the abstract method to send message to EvoAI API
   * Handles audio transcription, image processing, and complex JSON-RPC payload
   */
  protected async sendMessageToBot(
    instance: any,
    session: IntegrationSession,
    settings: EvoaiSetting,
    evoai: Evoai,
    remoteJid: string,
    pushName: string,
    content: string,
    msg?: any,
  ): Promise<void> {
    try {
      this.logger.debug(`[EvoAI] Sending message to bot`);

      // Audio messages are transcribed using OpenAI Whisper
      const { text: processedContent } = await this.withTranscriptions(content, msg, (audio) =>
        this.openaiService.speechToText(audio, instance),
      );

      const endpoint: string = evoai.agentUrl;

      if (!endpoint) {
        this.logger.error('No EvoAI endpoint defined');
        return;
      }

      const callId = `req-${uuidv4().substring(0, 8)}`;
      const messageId = remoteJid.split('@')[0] || uuidv4(); // Use phone number as messageId

      // Prepare message parts
      const parts = [
        {
          type: 'text',
          text: processedContent,
        },
      ];

      // Handle image message if present
      const image = this.imageOf(msg);
      if (image) {
        parts[0].text = this.textWithImage(processedContent, image);

        try {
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
              parts.push({
                type: 'file',
                file: {
                  name: image.key.id + '.jpeg',
                  mimeType: 'image/jpeg',
                  bytes: mediaBase64,
                },
              } as any);
            }
          } else {
            // Download the image
            const mediaBuffer = await downloadMessageMedia(
              image,
              instance?.client?.updateMediaMessage,
              undefined,
              await instance?.mediaAgent?.(),
            );
            const fileContent = Buffer.from(mediaBuffer).toString('base64');
            const fileName = image.message.imageMessage.caption || `${image.key?.id || 'image'}.jpg`;

            parts.push({
              type: 'file',
              file: {
                name: fileName,
                mimeType: 'image/jpeg',
                bytes: fileContent,
              },
            } as any);
          }
        } catch (fileErr) {
          this.logger.error(`[EvoAI] Failed to process image: ${fileErr}`);
        }
      }

      const payload = {
        jsonrpc: '2.0',
        id: callId,
        method: 'message/send',
        params: {
          contextId: session.sessionId,
          message: {
            role: 'user',
            parts,
            messageId: messageId,
            metadata: {
              messageKey: msg?.key,
            },
          },
          metadata: {
            remoteJid: remoteJid,
            pushName: pushName,
            fromMe: msg?.key?.fromMe,
            instanceName: instance.instanceName,
            serverUrl: this.configService.get<HttpServer>('SERVER').URL,
            apiKey: this.tokenForBot(instance),
          },
        },
      };

      this.logger.debug(`[EvoAI] Sending request to: ${endpoint}`);
      const response = await this.whileTyping(instance, remoteJid, () =>
        axios.post(endpoint, payload, {
          ...botRequest(),
          headers: {
            'x-api-key': evoai.apiKey,
            'Content-Type': 'application/json',
          },
        }),
      );

      let message = undefined;
      const result = response?.data?.result;

      // Extract message from artifacts array
      if (result?.artifacts && Array.isArray(result.artifacts) && result.artifacts.length > 0) {
        const artifact = result.artifacts[0];
        if (artifact?.parts && Array.isArray(artifact.parts)) {
          const textPart = artifact.parts.find((p) => p.type === 'text' && p.text);
          if (textPart) message = textPart.text;
        }
      }

      this.logger.debug(`[EvoAI] Answer ${message ? 'received' : 'without text'}`);

      if (message) {
        await this.sendMessageWhatsApp(instance, remoteJid, message, settings, true, session);
      }
    } catch (error) {
      this.logger.error(['[EvoAI] Error sending message', error]);
      return;
    }
  }
}
