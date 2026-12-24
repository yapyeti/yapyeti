// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { NumberBusiness, ReadMessageDto } from '@api/dto/chat.dto';
import {
  ContactMessage,
  MediaMessage,
  Options,
  SendAudioDto,
  SendButtonsDto,
  SendContactDto,
  SendListDto,
  SendLocationDto,
  SendMediaDto,
  SendReactionDto,
  SendTemplateDto,
  SendTextDto,
} from '@api/dto/sendMessage.dto';
import * as s3Service from '@api/integrations/storage/s3/libs/minio.server';
import { ProviderFiles } from '@api/provider/sessions';
import { PrismaRepository } from '@api/repository/repository.service';
import { chatbotController } from '@api/server.module';
import { CacheService } from '@api/services/cache.service';
import { ChannelStartupService } from '@api/services/channel.service';
import { Events, wa } from '@api/types/wa.types';
import { AudioConverter, Chatwoot, ConfigService, Database, Openai, S3, WaBusiness } from '@config/env.config';
import { BadRequestException, InternalServerErrorException } from '@exceptions';
import { postToConverter } from '@utils/convertAudio';
import { createJid } from '@utils/createJid';
import { detectAudioType } from '@utils/detectAudioType';
import { describeDocument, nameInUrl, nameOfType, typeOfMedia, typeOfName, withUpload } from '@utils/mediaFile';
import { mediaObjectName } from '@utils/mediaObjectName';
import { messageOfId } from '@utils/messageOfId';
import { publicHttpAgents } from '@utils/outboundAddress';
import { status } from '@utils/renderStatus';
import { sendTelemetry } from '@utils/sendTelemetry';
import axios from 'axios';
import { arrayUnique, isURL } from 'class-validator';
import EventEmitter2 from 'eventemitter2';
import FormData from 'form-data';
import mimeTypes from 'mime-types';

import { buildCloudApiStatusUpdate, getCloudApiStatusAction } from './cloud-api-status';
import { mediaDownload, mediaId, mediaQuery, noticeLimits } from './request-limits';
import { Later, onlyOnce, storing, WebhookNotStoredError } from './webhook-store';

/** Meta refuses an empty one. */
const footerOf = (text?: string) => (text ? { footer: { text } } : {});

export class BusinessStartupService extends ChannelStartupService {
  constructor(
    public readonly configService: ConfigService,
    public readonly eventEmitter: EventEmitter2,
    public readonly prismaRepository: PrismaRepository,
    public readonly cache: CacheService,
    public readonly chatwootCache: CacheService,
    public readonly baileysCache: CacheService,
    private readonly providerFiles: ProviderFiles,
  ) {
    super(configService, eventEmitter, prismaRepository, chatwootCache);
  }

  public stateConnection: wa.StateConnection = { state: 'open' };

  public phoneNumber: string;
  public mobile: boolean;

  public get connectionStatus() {
    return this.stateConnection;
  }

  public async closeClient() {
    this.stateConnection = { state: 'close' };
  }

  public get qrCode(): wa.QrCode {
    return {
      pairingCode: this.instance.qrcode?.pairingCode,
      code: this.instance.qrcode?.code,
      base64: this.instance.qrcode?.base64,
      count: this.instance.qrcode?.count,
    };
  }

  public async logoutInstance() {
    await this.closeClient();
  }

  private isMediaMessage(message: any) {
    return message.document || message.image || message.audio || message.video;
  }

  protected async post(message: any, params: string) {
    try {
      let urlServer = this.configService.get<WaBusiness>('WA_BUSINESS').URL;
      const version = this.configService.get<WaBusiness>('WA_BUSINESS').VERSION;
      urlServer = `${urlServer}/${version}/${this.number}/${params}`;
      const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` };
      const result = await axios.post(urlServer, message, { headers });
      return result.data;
    } catch (e) {
      return e.response?.data?.error;
    }
  }

  public async profilePicture(number: string) {
    const jid = createJid(number);

    return {
      wuid: jid,
      profilePictureUrl: null,
    };
  }

  public async getProfileName() {
    return null;
  }

  public async profilePictureUrl() {
    return null;
  }

  public async getProfileStatus() {
    return null;
  }

  public async setWhatsappBusinessProfile(data: NumberBusiness): Promise<any> {
    const content = {
      messaging_product: 'whatsapp',
      about: data.about,
      address: data.address,
      description: data.description,
      vertical: data.vertical,
      email: data.email,
      websites: data.websites,
      profile_picture_handle: data.profilehandle,
    };
    return await this.post(content, 'whatsapp_business_profile');
  }

  public async connectToWhatsapp(data?: any, later: Later = (task) => task()): Promise<any> {
    if (!data) {
      this.stateConnection = { state: 'open' };
      return;
    }

    const content = data.entry[0].changes[0].value;
    const normalizedContent = this.normalizeWebhookContent(content);
    const remoteId = this.resolveRemoteId(normalizedContent);

    try {
      await storing(() => Promise.all([this.loadChatwoot(), this.loadWebhook()]));

      await this.eventHandler(normalizedContent, later);

      if (remoteId) {
        this.phoneNumber = createJid(remoteId);
      }
    } catch (error) {
      if (error instanceof WebhookNotStoredError) throw error;
      this.logger.error(error);
      throw new InternalServerErrorException(error?.toString());
    }
  }

  private normalizeWebhookContent(content: any) {
    if (!content || typeof content !== 'object') return content;

    const normalized = { ...content };
    const messageEchoes = Array.isArray(normalized?.message_echoes) ? normalized.message_echoes : undefined;
    const smbMessageEchoes = Array.isArray(normalized?.smb_message_echoes) ? normalized.smb_message_echoes : undefined;
    const echoes = messageEchoes?.length ? messageEchoes : smbMessageEchoes?.length ? smbMessageEchoes : undefined;

    if (!Array.isArray(normalized.messages) && Array.isArray(echoes) && echoes.length > 0) {
      normalized.messages = echoes;
    }

    return normalized;
  }

  private normalizePhoneNumber(value?: string) {
    return typeof value === 'string' ? value.replace(/\D/g, '') : '';
  }

  private resolveRemoteId(content: any) {
    const firstMessage = content?.messages?.[0];
    const recipient = content?.statuses?.[0]?.recipient_id;

    const candidates = [firstMessage?.from, firstMessage?.to, recipient].filter(Boolean) as string[];
    if (candidates.length === 0) return undefined;

    const businessNumbers = [
      this.normalizePhoneNumber(content?.metadata?.display_phone_number),
      this.normalizePhoneNumber(content?.metadata?.phone_number_id),
    ].filter(Boolean);

    const externalCounterpart = candidates.find((candidate) => {
      const normalizedCandidate = this.normalizePhoneNumber(candidate);
      return normalizedCandidate && !businessNumbers.includes(normalizedCandidate);
    });

    return externalCounterpart ?? candidates[0];
  }

  private isCloudApiEchoPayload(received: any) {
    return (
      (Array.isArray(received?.message_echoes) && received.message_echoes.length > 0) ||
      (Array.isArray(received?.smb_message_echoes) && received.smb_message_echoes.length > 0)
    );
  }

  private resolveMessageRemoteId(message: any, received: any) {
    if (this.isCloudApiEchoPayload(received)) {
      return message?.to ?? message?.from;
    }

    return message?.from ?? message?.to;
  }

  private isCloudApiFromMe(message: any, received: any) {
    if (this.isCloudApiEchoPayload(received)) return true;

    const from = this.normalizePhoneNumber(message?.from);
    const displayPhone = this.normalizePhoneNumber(received?.metadata?.display_phone_number);
    const phoneNumberId = this.normalizePhoneNumber(received?.metadata?.phone_number_id);

    if (!from) return false;

    return from === displayPhone || from === phoneNumberId;
  }

  private isCloudApiStatusFromMe(item: any, received: any) {
    const recipient = this.normalizePhoneNumber(item?.recipient_id);
    if (!recipient) return true;

    const displayPhone = this.normalizePhoneNumber(received?.metadata?.display_phone_number);
    const phoneNumberId = this.normalizePhoneNumber(received?.metadata?.phone_number_id);

    return recipient !== displayPhone && recipient !== phoneNumberId;
  }

  protected async downloadMediaMessage(message: any) {
    try {
      const id = message[message.type].id;
      let urlServer = this.configService.get<WaBusiness>('WA_BUSINESS').URL;
      const version = this.configService.get<WaBusiness>('WA_BUSINESS').VERSION;
      urlServer = `${urlServer}/${version}/${mediaId(id)}`;
      const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` };

      // Primeiro, obtenha a URL do arquivo
      let result = await axios.get(urlServer, { headers, ...mediaQuery() });

      // Depois, baixe o arquivo usando a URL retornada
      result = await axios.get(result.data.url, {
        headers: { Authorization: `Bearer ${this.token}` }, // Use apenas o token de autorização para download
        ...mediaDownload(),
      });

      return result.data;
    } catch (e) {
      this.logger.error(`Error downloading media: ${e}`);
      throw e;
    }
  }

  // Transporte de download de mídia (metadata + binário) isolado num único ponto.
  // A subclass EvoHub sobrescreve este helper para apontar a {HUB}/meta/${id}.
  // Retorna `result` (metadata/headers da 1ª chamada) e `buffer` (arraybuffer da 2ª).
  protected async fetchMediaFromGraph(id: string): Promise<{ result: any; buffer: any }> {
    let urlServer = this.configService.get<WaBusiness>('WA_BUSINESS').URL;
    const version = this.configService.get<WaBusiness>('WA_BUSINESS').VERSION;
    urlServer = `${urlServer}/${version}/${mediaId(id)}`;
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` };

    const result = await axios.get(urlServer, { headers, ...mediaQuery() });
    const buffer = await axios.get(result.data.url, {
      headers: { Authorization: `Bearer ${this.token}` },
      ...mediaDownload(),
    });

    return { result, buffer };
  }

  private messageMediaJson(received: any) {
    const message = received.messages[0];
    let content: any = message.type + 'Message';
    content = { [content]: message[message.type] };
    if (message.context) {
      content = { ...content, contextInfo: { stanzaId: message.context.id } };
    }
    return content;
  }

  private messageAudioJson(received: any) {
    const message = received.messages[0];
    let content: any = {
      audioMessage: {
        ...message.audio,
        ptt: message.audio.voice || false, // Define se é mensagem de voz
      },
    };
    if (message.context) {
      content = { ...content, contextInfo: { stanzaId: message.context.id } };
    }
    return content;
  }

  private messageInteractiveJson(received: any) {
    const message = received.messages[0];
    const reply = message.interactive[message.interactive.type];
    let content: any = { conversation: reply?.title };
    // The text can change or repeat. The id is what whoever sent the buttons or the list chose.
    if (reply?.id) content.interactiveReply = { id: reply.id, title: reply.title, description: reply.description };
    // The answer to a WhatsApp Flow. Not as text: the bots and Chatwoot would take its JSON for what the person wrote.
    if (reply?.response_json) {
      content.interactiveResponseMessage = {
        body: { text: reply.body },
        nativeFlowResponseMessage: { name: reply.name, paramsJson: reply.response_json },
      };
    }
    message.context ? (content = { ...content, contextInfo: { stanzaId: message.context.id } }) : content;
    return content;
  }

  private messageButtonJson(received: any) {
    const message = received.messages[0];
    let content: any = { conversation: received.messages[0].button?.text };
    message.context ? (content = { ...content, contextInfo: { stanzaId: message.context.id } }) : content;
    return content;
  }

  private messageReactionJson(received: any) {
    const message = received.messages[0];
    let content: any = {
      reactionMessage: {
        key: {
          id: message.reaction.message_id,
        },
        text: message.reaction.emoji,
      },
    };
    message.context ? (content = { ...content, contextInfo: { stanzaId: message.context.id } }) : content;
    return content;
  }

  private messageTextJson(received: any) {
    // Verificar que received y received.messages existen
    if (!received || !received.messages || received.messages.length === 0) {
      this.logger.error('Error: received object or messages array is undefined or empty');
      return null;
    }

    const message = received.messages[0];
    let content: any;

    // Verificar si es un mensaje de tipo sticker, location u otro tipo que no tiene text
    if (!message.text) {
      // Si no hay texto, manejamos diferente según el tipo de mensaje
      if (message.type === 'sticker') {
        content = { stickerMessage: {} };
      } else if (message.type === 'location') {
        content = {
          locationMessage: {
            degreesLatitude: message.location?.latitude,
            degreesLongitude: message.location?.longitude,
            name: message.location?.name,
            address: message.location?.address,
          },
        };
      } else {
        // Para otros tipos de mensajes sin texto, creamos un contenido genérico
        this.logger.log(`Mensaje de tipo ${message.type} sin campo text`);
        content = { [message.type + 'Message']: message[message.type] || {} };
      }

      // Añadir contexto si existe
      if (message.context) {
        content = { ...content, contextInfo: { stanzaId: message.context.id } };
      }

      return content;
    }

    // Si el mensaje tiene texto, procesamos normalmente
    if (!received.metadata || !received.metadata.phone_number_id) {
      this.logger.error('Error: metadata or phone_number_id is undefined');
      return null;
    }

    if (message.from === received.metadata.phone_number_id) {
      content = {
        extendedTextMessage: { text: message.text.body },
      };
      if (message.context) {
        content = { ...content, contextInfo: { stanzaId: message.context.id } };
      }
    } else {
      content = { conversation: message.text.body };
      if (message.context) {
        content = { ...content, contextInfo: { stanzaId: message.context.id } };
      }
    }

    return content;
  }

  private messageLocationJson(received: any) {
    const message = received.messages[0];
    let content: any = {
      locationMessage: {
        degreesLatitude: message.location.latitude,
        degreesLongitude: message.location.longitude,
        name: message.location?.name,
        address: message.location?.address,
      },
    };
    message.context ? (content = { ...content, contextInfo: { stanzaId: message.context.id } }) : content;
    return content;
  }

  private messageContactsJson(received: any) {
    const message = received.messages[0];
    let content: any = {};

    const nameOf = (contact: any) => contact.name?.formatted_name ?? '';
    const vcard = (contact: any) => {
      let result = 'BEGIN:VCARD\n' + 'VERSION:3.0\n' + `N:${nameOf(contact)}\n` + `FN:${nameOf(contact)}\n`;

      if (contact.org?.company) {
        result += `ORG:${contact.org.company};\n`;
      }

      if (contact.emails?.length) {
        result += `EMAIL:${contact.emails[0].email}\n`;
      }

      if (contact.urls?.length) {
        result += `URL:${contact.urls[0].url}\n`;
      }

      // A card can come without phones.
      const phone = contact.phones?.[0];
      if (phone?.phone || phone?.wa_id) {
        const number = phone.phone ?? phone.wa_id;
        result += `item1.TEL;waid=${phone.wa_id || createJid(number)}:${number}\n` + 'item1.X-ABLabel:Celular\n';
      }

      return result + 'END:VCARD';
    };

    if (message.contacts.length === 1) {
      content.contactMessage = {
        displayName: nameOf(message.contacts[0]),
        vcard: vcard(message.contacts[0]),
      };
    } else {
      content.contactsArrayMessage = {
        displayName: `${message.contacts.length} contacts`,
        contacts: message.contacts.map((contact: any) => {
          return {
            displayName: nameOf(contact),
            vcard: vcard(contact),
          };
        }),
      };
    }
    message.context ? (content = { ...content, contextInfo: { stanzaId: message.context.id } }) : content;
    return content;
  }

  private renderMessageType(type: string) {
    let messageType: string;

    switch (type) {
      case 'text':
        messageType = 'conversation';
        break;
      case 'image':
        messageType = 'imageMessage';
        break;
      case 'video':
        messageType = 'videoMessage';
        break;
      case 'audio':
        messageType = 'audioMessage';
        break;
      case 'document':
        messageType = 'documentMessage';
        break;
      case 'template':
        messageType = 'conversation';
        break;
      case 'location':
        messageType = 'locationMessage';
        break;
      case 'sticker':
        messageType = 'stickerMessage';
        break;
      default:
        messageType = 'conversation';
        break;
    }

    return messageType;
  }

  /** Uploads or downloads the file of a message that is already stored: a failure here does not lose the message. */
  private async addMedia(received: any, messageRaw: any, stored?: { id: string }) {
    const s3 = this.configService.get<S3>('S3');

    // A video that S3 does not keep goes on as if there was no S3.
    if (s3.ENABLE && (s3.SAVE_VIDEO || !received.messages[0].video)) {
      try {
        const message: any = received;

        // Verificação adicional para garantir que há conteúdo de mídia real
        const hasRealMedia = this.hasValidMediaContent(messageRaw);

        if (!hasRealMedia) {
          this.logger.warn('Message detected as media but contains no valid media content');
        } else {
          const id = message.messages[0][message.messages[0].type].id;
          const { result, buffer } = await this.fetchMediaFromGraph(id);

          let mediaType;

          if (message.messages[0].document) {
            mediaType = 'document';
          } else if (message.messages[0].image) {
            mediaType = 'image';
          } else if (message.messages[0].audio) {
            mediaType = 'audio';
          } else {
            mediaType = 'video';
          }

          const mimetype = result.data?.mime_type || result.headers['content-type'];

          const contentDisposition = result.headers['content-disposition'];
          let fileName = `${message.messages[0].id}.${mimetype.split('/')[1]}`;
          if (contentDisposition) {
            const match = contentDisposition.match(/filename="(.+?)"/);
            if (match) {
              fileName = match[1];
            }
          }

          // Para áudio, garantir extensão correta baseada no mimetype
          if (mediaType === 'audio') {
            if (mimetype.includes('ogg')) {
              fileName = `${message.messages[0].id}.ogg`;
            } else if (mimetype.includes('mp3')) {
              fileName = `${message.messages[0].id}.mp3`;
            } else if (mimetype.includes('m4a')) {
              fileName = `${message.messages[0].id}.m4a`;
            }
          }

          const size = result.headers['content-length'] || buffer.data.byteLength;

          const fullName = mediaObjectName(`${this.instance.id}`, messageRaw.key.remoteJid, mediaType, fileName);

          await s3Service.uploadFile(fullName, buffer.data, size, {
            'Content-Type': mimetype,
          });

          if (stored) {
            await this.prismaRepository.media.create({
              data: {
                messageId: stored.id,
                instanceId: this.instanceId,
                type: mediaType,
                fileName: fullName,
                mimetype,
              },
            });
          }

          const mediaUrl = await s3Service.getObjectUrl(fullName);

          messageRaw.message.mediaUrl = mediaUrl;
          if (this.localWebhook.enabled && this.localWebhook.webhookBase64) {
            messageRaw.message.base64 = buffer.data.toString('base64');
          }

          // Processar OpenAI speech-to-text para áudio após o mediaUrl estar disponível
          if (this.configService.get<Openai>('OPENAI').ENABLED && mediaType === 'audio') {
            const openAiDefaultSettings = await this.prismaRepository.openaiSetting.findFirst({
              where: {
                instanceId: this.instanceId,
              },
              include: {
                OpenaiCreds: true,
              },
            });

            if (openAiDefaultSettings && openAiDefaultSettings.openaiCredsId && openAiDefaultSettings.speechToText) {
              try {
                messageRaw.message.speechToText = `[audio] ${await this.openaiService.speechToText({ message: { mediaUrl: messageRaw.message.mediaUrl } }, this)}`;
              } catch (speechError) {
                this.logger.error(`Error processing speech-to-text: ${speechError}`);
              }
            }
          }
        }
      } catch (error) {
        this.logger.error(['Error on upload file to minio', error?.message, error?.stack]);
      }
    } else {
      if (this.localWebhook.enabled && this.localWebhook.webhookBase64) {
        const buffer = await this.downloadMediaMessage(received?.messages[0]);
        messageRaw.message.base64 = buffer.toString('base64');
      }

      // Processar OpenAI speech-to-text para áudio mesmo sem S3
      if (this.configService.get<Openai>('OPENAI').ENABLED && received.messages[0].type === 'audio') {
        let openAiBase64 = messageRaw.message.base64;
        if (!openAiBase64) {
          const buffer = await this.downloadMediaMessage(received?.messages[0]);
          openAiBase64 = buffer.toString('base64');
        }

        const openAiDefaultSettings = await this.prismaRepository.openaiSetting.findFirst({
          where: {
            instanceId: this.instanceId,
          },
          include: {
            OpenaiCreds: true,
          },
        });

        if (openAiDefaultSettings && openAiDefaultSettings.openaiCredsId && openAiDefaultSettings.speechToText) {
          try {
            messageRaw.message.speechToText = `[audio] ${await this.openaiService.speechToText({ message: { base64: openAiBase64 } }, this)}`;
          } catch (speechError) {
            this.logger.error(`Error processing speech-to-text: ${speechError}`);
          }
        }
      }
    }
  }

  /** Whoever does not see its answer sends the message again: it is stored and announced only once. */
  private storeOnce(id: unknown, store: () => Promise<void>): Promise<void> {
    // Without an id the filter would match any message.
    if (typeof id !== 'string' || !id) return store();

    return onlyOnce(`${this.instanceId}:${id}`, async () => {
      const stored = await storing(async () =>
        this.prismaRepository.message.findFirst({
          where: { instanceId: this.instanceId, ...(await this.ofId(id)) },
          select: { id: true },
        }),
      );
      if (stored) return this.logger.log('Webhook repeated: its message is already stored');

      await store();
    });
  }

  private ofId(id: string) {
    return messageOfId(this.prismaRepository, this.instanceId, id);
  }

  /** Every type, before anything else is done with it. What the database refuses is still announced, as before. */
  private async storeMessage(messageRaw: any): Promise<{ id: string } | undefined> {
    try {
      return await storing(() => this.prismaRepository.message.create({ data: messageRaw }));
    } catch (error) {
      if (error instanceof WebhookNotStoredError) throw error;
      this.logger.error(['Message not stored', error]);
    }
  }

  /** The message was stored before its file was looked for. In base64 it would take the size of the file. */
  private async keepMedia({ message }: any, stored?: { id: string }) {
    if (!stored || !(message.mediaUrl || message.speechToText)) return;

    try {
      const data = { message: { ...message, base64: undefined } };
      await this.prismaRepository.message.update({ where: { id: stored.id }, data });
    } catch (error) {
      this.logger.error(['Media not noted in the stored message', error]);
    }
  }

  private async linkToChatwoot(messageRaw: any, stored?: { id: string }) {
    if (!stored) return;

    const { chatwootMessageId, chatwootInboxId, chatwootConversationId } = messageRaw;
    try {
      await this.prismaRepository.message.update({
        where: { id: stored.id },
        data: { chatwootMessageId, chatwootInboxId, chatwootConversationId },
      });
    } catch (error) {
      this.logger.error(['Message not linked to Chatwoot', error]);
    }
  }

  /** One that the database refuses does not stop the ones behind it. */
  private async storeStatus(data: any): Promise<boolean> {
    try {
      await storing(() => this.prismaRepository.messageUpdate.create({ data }));
      return true;
    } catch (error) {
      if (error instanceof WebhookNotStoredError) throw error;
      this.logger.error(['Status not stored', error]);
      return false;
    }
  }

  private async notifyStatus(webhookUrl: string, data: object) {
    try {
      await axios.post(webhookUrl, data, { ...publicHttpAgents(), ...noticeLimits() });
    } catch (error) {
      this.logger.warn(`Status not delivered to the webhookUrl of the message: ${error?.message}`);
    }
  }

  protected async messageHandle(received: any, database: Database, settings: any, later: Later = (task) => task()) {
    try {
      let messageRaw: any;
      let pushName: any;
      const incomingContact = received?.contacts?.[0];

      if (incomingContact) {
        pushName = incomingContact?.profile?.name ?? incomingContact?.name ?? incomingContact?.wa_id ?? undefined;
      }

      if (received.messages) {
        const message = received.messages[0];
        const remoteId = this.resolveMessageRemoteId(message, received);
        if (!remoteId) return;

        const remoteJid = createJid(remoteId);
        const contact = await storing(() =>
          this.prismaRepository.contact.findFirst({
            where: { instanceId: this.instanceId, remoteJid },
          }),
        );

        if (!pushName) {
          pushName = contact?.pushName ?? incomingContact?.user_id ?? incomingContact?.wa_id ?? undefined;
        }

        const key = {
          id: message.id,
          remoteJid,
          fromMe: this.isCloudApiFromMe(message, received),
        };

        if (message.type === 'sticker') {
          this.logger.log('Procesando mensaje de tipo sticker');
          messageRaw = {
            key,
            pushName,
            message: {
              stickerMessage: message.sticker || {},
            },
            messageType: 'stickerMessage',
            messageTimestamp: parseInt(message.timestamp) as number,
            source: 'unknown',
            instanceId: this.instanceId,
          };
        } else if (this.isMediaMessage(message)) {
          const messageContent =
            message.type === 'audio' ? this.messageAudioJson(received) : this.messageMediaJson(received);

          messageRaw = {
            key,
            pushName,
            message: messageContent,
            contextInfo: messageContent?.contextInfo,
            messageType: this.renderMessageType(received.messages[0].type),
            messageTimestamp: parseInt(received.messages[0].timestamp) as number,
            source: 'unknown',
            instanceId: this.instanceId,
          };
        } else if (received?.messages[0].interactive) {
          messageRaw = {
            key,
            pushName,
            message: {
              ...this.messageInteractiveJson(received),
            },
            contextInfo: this.messageInteractiveJson(received)?.contextInfo,
            messageType: 'interactiveMessage',
            messageTimestamp: parseInt(received.messages[0].timestamp) as number,
            source: 'unknown',
            instanceId: this.instanceId,
          };
        } else if (received?.messages[0].button) {
          messageRaw = {
            key,
            pushName,
            message: {
              ...this.messageButtonJson(received),
            },
            contextInfo: this.messageButtonJson(received)?.contextInfo,
            messageType: 'buttonMessage',
            messageTimestamp: parseInt(received.messages[0].timestamp) as number,
            source: 'unknown',
            instanceId: this.instanceId,
          };
        } else if (received?.messages[0].reaction) {
          messageRaw = {
            key,
            pushName,
            message: {
              ...this.messageReactionJson(received),
            },
            contextInfo: this.messageReactionJson(received)?.contextInfo,
            messageType: 'reactionMessage',
            messageTimestamp: parseInt(received.messages[0].timestamp) as number,
            source: 'unknown',
            instanceId: this.instanceId,
          };
        } else if (received?.messages[0].contacts) {
          messageRaw = {
            key,
            pushName,
            message: {
              ...this.messageContactsJson(received),
            },
            contextInfo: this.messageContactsJson(received)?.contextInfo,
            messageType: received.messages[0].contacts.length === 1 ? 'contactMessage' : 'contactsArrayMessage',
            messageTimestamp: parseInt(received.messages[0].timestamp) as number,
            source: 'unknown',
            instanceId: this.instanceId,
          };
        } else {
          messageRaw = {
            key,
            pushName,
            message: this.messageTextJson(received),
            contextInfo: this.messageTextJson(received)?.contextInfo,
            messageType: this.renderMessageType(received.messages[0].type),
            messageTimestamp: parseInt(received.messages[0].timestamp) as number,
            source: 'unknown',
            instanceId: this.instanceId,
          };
        }

        const stored = await this.storeMessage(messageRaw);

        await later(async () => {
          if (this.isMediaMessage(message)) {
            try {
              await this.addMedia(received, messageRaw, stored);
            } catch (error) {
              this.logger.error(['Media not available, the message goes on without it', error?.message]);
            }
            await this.keepMedia(messageRaw, stored);
          }

          if (this.localSettings.readMessages) {
            // await this.client.readMessages([received.key]);
          }

          this.logger.verbose({
            event: Events.MESSAGES_UPSERT,
            messageType: messageRaw.messageType,
            fromMe: messageRaw.key?.fromMe === true,
          });

          sendTelemetry(`received.message.${messageRaw.messageType ?? 'unknown'}`);

          // Normalized order: Chatwoot first, then bot (consistent with Baileys channel)
          if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
            const chatwootSentMessage = await this.chatwootService.eventWhatsapp(
              Events.MESSAGES_UPSERT,
              { instanceName: this.instance.name, instanceId: this.instanceId },
              messageRaw,
            );

            if (chatwootSentMessage) {
              messageRaw.chatwootMessageId = chatwootSentMessage.id;
              messageRaw.chatwootInboxId = chatwootSentMessage.inbox_id;
              messageRaw.chatwootConversationId = chatwootSentMessage.conversation_id;

              await this.linkToChatwoot(messageRaw, stored);
            }
          }

          this.sendDataWebhook(Events.MESSAGES_UPSERT, messageRaw);

          await chatbotController.emit({
            instance: { instanceName: this.instance.name, instanceId: this.instanceId },
            remoteJid: messageRaw.key.remoteJid,
            msg: messageRaw,
            pushName: messageRaw.pushName,
          });

          const contactPhone = incomingContact?.profile?.phone ?? incomingContact?.wa_id ?? remoteId;
          if (!contactPhone) return;

          const contactRaw: any = {
            remoteJid: createJid(contactPhone),
            pushName,
            // profilePicUrl: '',
            instanceId: this.instanceId,
          };

          if (contactRaw.remoteJid === 'status@broadcast') {
            return;
          }

          // A message of the same batch may have stored it since the search above.
          const known =
            contact ??
            (await this.prismaRepository.contact.findFirst({
              where: { instanceId: this.instanceId, remoteJid: contactRaw.remoteJid },
            }));

          if (known) {
            const contactRaw: any = {
              remoteJid: createJid(contactPhone),
              pushName,
              // profilePicUrl: '',
              instanceId: this.instanceId,
            };

            this.sendDataWebhook(Events.CONTACTS_UPDATE, contactRaw);

            if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
              await this.chatwootService.eventWhatsapp(
                Events.CONTACTS_UPDATE,
                { instanceName: this.instance.name, instanceId: this.instanceId },
                contactRaw,
              );
            }

            await this.prismaRepository.contact.updateMany({
              where: { instanceId: this.instanceId, remoteJid: known.remoteJid },
              data: contactRaw,
            });
            return;
          }

          this.sendDataWebhook(Events.CONTACTS_UPSERT, contactRaw);

          // Two first messages can come at once, and the search above may have used another form of the number.
          await this.prismaRepository.contact.upsert({
            where: { remoteJid_instanceId: { remoteJid: contactRaw.remoteJid, instanceId: this.instanceId } },
            create: contactRaw,
            update: contactRaw,
          });
        });
      }
      if (received.statuses) {
        // The notices of a message keep their order.
        const notices = new Map<string, Promise<void>>();

        for await (const item of received.statuses) {
          const action = getCloudApiStatusAction(item);
          if (!action) {
            this.logger.verbose('Ignoring webhook status without a valid id, status, or deletion signal');
            continue;
          }

          const remoteId = item?.recipient_id ?? this.phoneNumber;
          if (!remoteId) continue;

          const key: any = {
            id: action.id,
            remoteJid: createJid(remoteId),
            fromMe: this.isCloudApiStatusFromMe(item, received),
          };
          if (settings?.groups_ignore && key.remoteJid.includes('@g.us')) {
            continue;
          }
          if (key.remoteJid !== 'status@broadcast' && !key?.remoteJid?.match(/(:\d+)/)) {
            const status = action.type === 'delete' ? 'DELETED' : action.status.toUpperCase();
            const findMessage = await storing(async () =>
              this.prismaRepository.message.findFirst({
                where: {
                  instanceId: this.instanceId,
                  ...(await this.ofId(key.id)),
                },
                include: { MessageUpdate: { where: { status }, select: { id: true }, take: 1 } },
              }),
            );

            // The second case is a status that came again with its batch.
            if (!findMessage || findMessage.MessageUpdate?.length) {
              continue;
            }

            const findMessageKey: any = findMessage?.key ?? {};
            if (findMessageKey?.remoteJid) {
              key.remoteJid = findMessageKey.remoteJid;
            }
            if (typeof findMessageKey?.fromMe === 'boolean') {
              key.fromMe = findMessageKey.fromMe;
            }

            if (action.type === 'delete') {
              const message: any = {
                messageId: findMessage.id,
                keyId: key.id,
                remoteJid: key.remoteJid,
                fromMe: key.fromMe,
                participant: key?.remoteJid,
                status: 'DELETED',
                instanceId: this.instanceId,
              };

              if (!(await this.storeStatus(message))) continue;

              await later(async () => {
                this.sendDataWebhook(Events.MESSAGES_DELETE, key);

                if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
                  await this.chatwootService.eventWhatsapp(
                    Events.MESSAGES_DELETE,
                    { instanceName: this.instance.name, instanceId: this.instanceId },
                    { key: key },
                  );
                }
              });

              continue;
            }

            const update = buildCloudApiStatusUpdate(action, findMessage.id, key, this.instanceId);
            if (!update) continue;

            if (!(await this.storeStatus(update.data))) continue;

            await later(async () => {
              this.sendDataWebhook(Events.MESSAGES_UPDATE, update.event);

              // Not awaited: the statuses behind this one do not depend on it.
              if (findMessage.webhookUrl) {
                const former = notices.get(findMessage.id) ?? Promise.resolve();
                notices.set(
                  findMessage.id,
                  former.then(() => this.notifyStatus(findMessage.webhookUrl, update.data)),
                );
              }
            });
          }
        }
      }
    } catch (error) {
      if (error instanceof WebhookNotStoredError) throw error;
      this.logger.error(error);
    }
  }

  private convertMessageToRaw(message: any, content: any) {
    let convertMessage: any;

    if (message?.conversation) {
      if (content?.context?.message_id) {
        convertMessage = {
          ...message,
          contextInfo: { stanzaId: content.context.message_id },
        };
        return convertMessage;
      }
      convertMessage = message;
      return convertMessage;
    }

    if (message?.mediaType === 'image') {
      if (content?.context?.message_id) {
        convertMessage = {
          imageMessage: message,
          contextInfo: { stanzaId: content.context.message_id },
        };
        return convertMessage;
      }
      return {
        imageMessage: message,
      };
    }

    if (message?.mediaType === 'video') {
      if (content?.context?.message_id) {
        convertMessage = {
          videoMessage: message,
          contextInfo: { stanzaId: content.context.message_id },
        };
        return convertMessage;
      }
      return {
        videoMessage: message,
      };
    }

    if (message?.mediaType === 'audio') {
      if (content?.context?.message_id) {
        convertMessage = {
          audioMessage: message,
          contextInfo: { stanzaId: content.context.message_id },
        };
        return convertMessage;
      }
      return {
        audioMessage: message,
      };
    }

    if (message?.mediaType === 'document') {
      if (content?.context?.message_id) {
        convertMessage = {
          documentMessage: message,
          contextInfo: { stanzaId: content.context.message_id },
        };
        return convertMessage;
      }
      return {
        documentMessage: message,
      };
    }

    return message;
  }

  protected async eventHandler(content: any, later: Later = (task) => task()) {
    try {
      const database = this.configService.get<Database>('DATABASE');
      const settings = await storing(() => this.findSettings());

      if (content.messages && content.messages.length > 0) {
        const message = content.messages[0];
        this.logger.log(`Tipo de mensaje recibido: ${message.type}`);

        if (
          message.type === 'text' ||
          message.type === 'image' ||
          message.type === 'video' ||
          message.type === 'audio' ||
          message.type === 'document' ||
          message.type === 'sticker' ||
          message.type === 'location' ||
          message.type === 'contacts' ||
          message.type === 'interactive' ||
          message.type === 'button' ||
          message.type === 'reaction'
        ) {
          await this.storeOnce(message.id, () =>
            this.messageHandle({ ...content, statuses: undefined }, database, settings, later),
          );
        } else {
          this.logger.warn(`Tipo de mensaje no reconocido: ${message.type}`);
        }
      } else if (!content.statuses) {
        this.logger.warn('No se encontraron mensajes ni estados en el contenido recibido');
      }

      if (content.statuses) {
        // The same delivery twice at once.
        await onlyOnce(`${this.instanceId}:${JSON.stringify(content.statuses)}`, () =>
          this.messageHandle({ ...content, messages: undefined }, database, settings, later),
        );
      }
    } catch (error) {
      if (error instanceof WebhookNotStoredError) throw error;
      this.logger.error('Error en eventHandler:');
      this.logger.error(error);
    }
  }

  protected async sendMessageWithTyping(number: string, message: any, options?: Options, isIntegration = false) {
    try {
      let quoted: any;
      let webhookUrl: any;
      if (options?.quoted) {
        const m = options?.quoted;

        const msg = m?.key;

        if (!msg) {
          throw 'Message not found';
        }

        quoted = msg;
      }
      if (options?.webhookUrl) {
        webhookUrl = options.webhookUrl;
      }

      let content: any;
      const messageSent = await (async () => {
        if (message['reactionMessage']) {
          content = {
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            type: 'reaction',
            to: number.replace(/\D/g, ''),
            reaction: {
              message_id: message['reactionMessage']['key']['id'],
              emoji: message['reactionMessage']['text'],
            },
          };
          quoted ? (content.context = { message_id: quoted.id }) : content;
          return await this.post(content, 'messages');
        }
        if (message['locationMessage']) {
          content = {
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            type: 'location',
            to: number.replace(/\D/g, ''),
            location: {
              longitude: message['locationMessage']['degreesLongitude'],
              latitude: message['locationMessage']['degreesLatitude'],
              name: message['locationMessage']['name'],
              address: message['locationMessage']['address'],
            },
          };
          quoted ? (content.context = { message_id: quoted.id }) : content;
          return await this.post(content, 'messages');
        }
        if (message['contacts']) {
          content = {
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            type: 'contacts',
            to: number.replace(/\D/g, ''),
            contacts: message['contacts'],
          };
          quoted ? (content.context = { message_id: quoted.id }) : content;
          message = message['message'];
          return await this.post(content, 'messages');
        }
        if (message['conversation']) {
          content = {
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            type: 'text',
            to: number.replace(/\D/g, ''),
            text: {
              body: message['conversation'],
              preview_url: Boolean(options?.linkPreview),
            },
          };
          quoted ? (content.context = { message_id: quoted.id }) : content;
          return await this.post(content, 'messages');
        }
        if (message['media']) {
          // `mimeTypes.lookup()` returns `false`, not `undefined`, when the URL has no file
          // extension, and optional chaining only guards `null` and `undefined`.
          const isImage = typeof message['mimetype'] === 'string' && message['mimetype'].startsWith('image/');

          content = {
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            type: message['mediaType'],
            to: number.replace(/\D/g, ''),
            [message['mediaType']]: {
              [message['type']]: message['id'],
              ...(message['mediaType'] !== 'audio' &&
                message['mediaType'] !== 'video' &&
                message['fileName'] &&
                !isImage && { filename: message['fileName'] }),
              ...(message['mediaType'] !== 'audio' && message['caption'] && { caption: message['caption'] }),
            },
          };
          quoted ? (content.context = { message_id: quoted.id }) : content;
          return await this.post(content, 'messages');
        }
        if (message['audio']) {
          content = {
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            type: 'audio',
            to: number.replace(/\D/g, ''),
            audio: {
              [message['type']]: message['id'],
            },
          };
          quoted ? (content.context = { message_id: quoted.id }) : content;
          return await this.post(content, 'messages');
        }
        if (message['buttons']) {
          const ctaUrlButton = message['buttons'].find((button) => button.type === 'cta_url');
          if (ctaUrlButton) {
            // WhatsApp Cloud API CTA URL button: a single tappable link button in a
            // free-form (session) message. It cannot be combined with reply buttons.
            content = {
              messaging_product: 'whatsapp',
              recipient_type: 'individual',
              to: number.replace(/\D/g, ''),
              type: 'interactive',
              interactive: {
                type: 'cta_url',
                body: {
                  text: message['text'] || 'Select',
                },
                ...footerOf(message['footer']),
                action: {
                  name: 'cta_url',
                  parameters: {
                    display_text: ctaUrlButton.displayText ?? ctaUrlButton.url,
                    url: ctaUrlButton.url,
                  },
                },
              },
            };
            if (quoted) {
              content.context = { message_id: quoted.id };
            }
            message = {
              conversation: `${message['text'] || 'Select'}\n▶️ ${ctaUrlButton.displayText ?? ctaUrlButton.url}: ${ctaUrlButton.url}\n`,
            };
            return await this.post(content, 'messages');
          }
          content = {
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            to: number.replace(/\D/g, ''),
            type: 'interactive',
            interactive: {
              type: 'button',
              body: {
                text: message['text'] || 'Select',
              },
              ...footerOf(message['footer']),
              action: {
                buttons: message['buttons'],
              },
            },
          };
          quoted ? (content.context = { message_id: quoted.id }) : content;
          let formattedText = '';
          for (const item of message['buttons']) {
            formattedText += `▶️ ${item.reply?.title ?? item.displayText}\n`;
          }
          message = { conversation: `${message['text'] || 'Select'}\n` + formattedText };
          return await this.post(content, 'messages');
        }
        if (message['listMessage']) {
          content = {
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            to: number.replace(/\D/g, ''),
            type: 'interactive',
            interactive: {
              type: 'list',
              header: {
                type: 'text',
                text: message['listMessage']['title'],
              },
              body: {
                text: message['listMessage']['description'],
              },
              ...footerOf(message['listMessage']['footerText']),
              action: {
                button: message['listMessage']['buttonText'],
                sections: message['listMessage']['sections'],
              },
            },
          };
          quoted ? (content.context = { message_id: quoted.id }) : content;
          let formattedText = '';
          for (const section of message['listMessage']['sections']) {
            formattedText += `${section?.title}\n`;
            for (const row of section.rows) {
              formattedText += `${row?.title}\n`;
            }
          }
          message = { conversation: `${message['listMessage']['title']}\n` + formattedText };
          return await this.post(content, 'messages');
        }
        if (message['template']) {
          content = {
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            to: number.replace(/\D/g, ''),
            type: 'template',
            template: {
              name: message['template']['name'],
              language: {
                code: message['template']['language'] || 'en_US',
              },
              components: message['template']['components'],
            },
          };
          quoted ? (content.context = { message_id: quoted.id }) : content;
          message = { conversation: `▶️${message['template']['name']}◀️` };
          return await this.post(content, 'messages');
        }
      })();

      // `post` gives the error of Meta as if it was the answer, and nothing when there was none.
      if (!messageSent?.messages) {
        this.logger.error(messageSent ?? 'Meta did not answer');
        const { message: reason, code, error_data } = messageSent ?? {};
        throw new BadRequestException(
          `Meta did not accept the message: ${reason ?? 'it did not answer'}`,
          ...(error_data?.details ? [error_data.details] : []),
          ...(code ? [`Code ${code}`] : []),
        );
      }

      const messageRaw: any = {
        key: { fromMe: true, id: messageSent?.messages[0]?.id, remoteJid: createJid(number) },
        message: this.convertMessageToRaw(message, content),
        messageType: this.renderMessageType(content.type),
        messageTimestamp: (messageSent?.messages[0]?.timestamp as number) || Math.round(new Date().getTime() / 1000),
        instanceId: this.instanceId,
        webhookUrl,
        status: status[1],
        source: 'unknown',
      };

      this.logger.verbose({
        event: Events.SEND_MESSAGE,
        messageType: messageRaw.messageType,
        fromMe: messageRaw.key?.fromMe === true,
      });

      this.sendDataWebhook(Events.SEND_MESSAGE, messageRaw);

      if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled && !isIntegration) {
        this.chatwootService.eventWhatsapp(
          Events.SEND_MESSAGE,
          { instanceName: this.instance.name, instanceId: this.instanceId },
          messageRaw,
        );
      }

      if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled && isIntegration)
        await chatbotController.emit({
          instance: { instanceName: this.instance.name, instanceId: this.instanceId },
          remoteJid: messageRaw.key.remoteJid,
          msg: messageRaw,
          pushName: messageRaw.pushName,
        });

      await this.prismaRepository.message.create({
        data: messageRaw,
      });

      return messageRaw;
    } catch (error) {
      if (error?.status === 400) throw error;
      this.logger.error(error);
      throw new BadRequestException(error.toString());
    }
  }

  // Send Message Controller
  public async textMessage(data: SendTextDto, isIntegration = false) {
    const res = await this.sendMessageWithTyping(
      data.number,
      {
        conversation: data.text,
      },
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        linkPreview: data?.linkPreview,
        mentionsEveryOne: data?.mentionsEveryOne,
        mentioned: data?.mentioned,
      },
      isIntegration,
    );
    return res;
  }

  protected async getIdMedia(mediaMessage: any, isFile = false) {
    try {
      const formData = new FormData();

      if (isFile === false) {
        if (isURL(mediaMessage.media)) {
          const response = await axios.get(mediaMessage.media, { ...mediaDownload(), ...publicHttpAgents() });
          const buffer = Buffer.from(response.data, 'base64');
          formData.append('file', buffer, {
            filename: mediaMessage.fileName || 'media',
            contentType: mediaMessage.mimetype,
          });
        } else {
          const buffer = Buffer.from(mediaMessage.media, 'base64');
          formData.append('file', buffer, {
            filename: mediaMessage.fileName || 'media',
            contentType: mediaMessage.mimetype,
          });
        }
      } else {
        formData.append('file', mediaMessage.media.buffer, {
          filename: mediaMessage.media.originalname,
          contentType: mediaMessage.media.mimetype,
        });
      }

      const mimetype = mediaMessage.mimetype || mediaMessage.media.mimetype;

      formData.append('typeFile', mimetype);
      formData.append('messaging_product', 'whatsapp');

      const token = this.token;

      const headers = { Authorization: `Bearer ${token}` };
      const url = `${this.configService.get<WaBusiness>('WA_BUSINESS').URL}/${
        this.configService.get<WaBusiness>('WA_BUSINESS').VERSION
      }/${this.number}/media`;

      const res = await axios.post(url, formData, { headers });
      return res.data.id;
    } catch (error) {
      this.logger.error(error.response?.data ?? error?.message);
      throw new InternalServerErrorException(error?.toString() || error);
    }
  }

  protected async prepareMediaMessage(mediaMessage: MediaMessage) {
    try {
      const described = mediaMessage.mediatype === 'document' ? await describeDocument(mediaMessage) : undefined;
      if (described) mediaMessage.fileName = described.fileName;

      if (mediaMessage.mediatype === 'image' || mediaMessage.mediatype === 'video') {
        mediaMessage.fileName ||= nameOfType(mediaMessage);
      }

      const prepareMedia: any = {
        caption: mediaMessage?.caption,
        fileName: mediaMessage.fileName,
        mediaType: mediaMessage.mediatype,
        media: mediaMessage.media,
        gifPlayback: false,
      };

      if (isURL(mediaMessage.media)) {
        prepareMedia.mimetype = described?.mimetype ?? typeOfName(nameInUrl(mediaMessage.media));
        prepareMedia.id = mediaMessage.media;
        prepareMedia.type = 'link';
      } else {
        prepareMedia.mimetype = described?.mimetype ?? typeOfMedia(mediaMessage);
        if (!prepareMedia.mimetype) {
          // Meta takes the name and the type from here, and refuses a file without them.
          const audio = detectAudioType(Buffer.from(mediaMessage.media.slice(0, 64), 'base64'));
          prepareMedia.mimetype = audio.mimetype;
          prepareMedia.fileName ||= `audio.${audio.extension}`;
        }
        prepareMedia.id = await this.getIdMedia(prepareMedia);
        prepareMedia.type = 'id';
      }

      return prepareMedia;
    } catch (error) {
      this.logger.error(error);
      throw new InternalServerErrorException(error?.toString() || error);
    }
  }

  public async mediaMessage(data: SendMediaDto, file?: any, isIntegration = false) {
    const message = await this.prepareMediaMessage(withUpload(data, file));

    const mediaSent = await this.sendMessageWithTyping(
      data.number,
      { ...message },
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        linkPreview: data?.linkPreview,
        mentionsEveryOne: data?.mentionsEveryOne,
        mentioned: data?.mentioned,
      },
      isIntegration,
    );

    return mediaSent;
  }

  public async processAudio(audio: string, number: string, file: any) {
    number = number.replace(/\D/g, '');
    const hash = `${number}-${new Date().getTime()}`;

    const audioConverterConfig = this.configService.get<AudioConverter>('AUDIO_CONVERTER');
    if (audioConverterConfig.API_URL) {
      this.logger.verbose('Using audio converter API');
      const formData = new FormData();

      if (file) {
        formData.append('file', file.buffer, {
          filename: file.originalname,
          contentType: file.mimetype,
        });
      } else if (isURL(audio)) {
        formData.append('url', audio);
      } else {
        formData.append('base64', audio);
      }

      formData.append('format', 'mp3');

      const response = await postToConverter(audioConverterConfig, formData);

      const audioConverter = response?.data?.audio || response?.data?.url;

      if (!audioConverter) {
        throw new InternalServerErrorException('Failed to convert audio');
      }

      const prepareMedia: any = {
        fileName: `${hash}.mp3`,
        mediaType: 'audio',
        media: audioConverter,
        mimetype: 'audio/mpeg',
      };

      const id = await this.getIdMedia(prepareMedia);
      prepareMedia.id = id;
      prepareMedia.type = 'id';

      this.logger.verbose('Audio converted');
      return prepareMedia;
    } else {
      let mimetype: string | false;

      const prepareMedia: any = {
        fileName: `${hash}.mp3`,
        mediaType: 'audio',
        media: audio,
      };

      if (isURL(audio)) {
        mimetype = mimeTypes.lookup(audio);
        prepareMedia.id = audio;
        prepareMedia.type = 'link';
      } else if (audio && !file) {
        // The base64 body carries no name or type, so use the real container instead of a fixed .mp3:
        // Ogg/Opus voice notes uploaded as audio/mpeg are accepted by Meta but never delivered.
        const audioType = detectAudioType(Buffer.from(audio.slice(0, 64), 'base64'));
        prepareMedia.fileName = `${hash}.${audioType.extension}`;
        prepareMedia.mimetype = audioType.mimetype;
        mimetype = audioType.mimetype;
        const id = await this.getIdMedia(prepareMedia);
        prepareMedia.id = id;
        prepareMedia.type = 'id';
      } else if (file) {
        prepareMedia.media = file;
        const id = await this.getIdMedia(prepareMedia, true);
        prepareMedia.id = id;
        prepareMedia.type = 'id';
        mimetype = file.mimetype;
      }

      prepareMedia.mimetype = mimetype;

      return prepareMedia;
    }
  }

  public async audioWhatsapp(data: SendAudioDto, file?: any, isIntegration = false) {
    const message = await this.processAudio(data.audio, data.number, file);

    const audioSent = await this.sendMessageWithTyping(
      data.number,
      { ...message },
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        linkPreview: data?.linkPreview,
        mentionsEveryOne: data?.mentionsEveryOne,
        mentioned: data?.mentioned,
      },
      isIntegration,
    );

    return audioSent;
  }

  public async buttonMessage(data: SendButtonsDto) {
    if (!data.buttons?.length) throw new BadRequestException('At least one button is required');

    const btnItems = {
      text: data.buttons.map((btn) => btn.displayText),
      ids: data.buttons.map((btn) => btn.id),
    };

    if (!arrayUnique(btnItems.text) || !arrayUnique(btnItems.ids)) {
      throw new BadRequestException('Button texts cannot be repeated', 'Button IDs cannot be repeated.');
    }

    // Meta limits the cta_url display text to 20 characters.
    const invalidUrlButton = data.buttons.find(
      (btn) => btn.type === 'url' && (!btn.displayText || btn.displayText.length > 20),
    );
    if (invalidUrlButton) {
      throw new BadRequestException('A url button needs a displayText of up to 20 characters');
    }

    return await this.sendMessageWithTyping(
      data.number,
      {
        // Meta refuses the message if it goes over these lengths.
        text: [data.title, data.description].filter(Boolean).join('\n\n').substring(0, 1024) || undefined,
        footer: data.footer?.substring(0, 60),
        buttons: data.buttons.map((button) => {
          if (button.type === 'url' && button.url) {
            return {
              type: 'cta_url',
              displayText: button.displayText,
              url: button.url,
            };
          }
          return {
            type: 'reply',
            reply: {
              title: button.displayText,
              id: button.id,
            },
          };
        }),
      },
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        linkPreview: data?.linkPreview,
        mentionsEveryOne: data?.mentionsEveryOne,
        mentioned: data?.mentioned,
      },
    );
  }

  public async locationMessage(data: SendLocationDto) {
    return await this.sendMessageWithTyping(
      data.number,
      {
        locationMessage: {
          degreesLatitude: data.latitude,
          degreesLongitude: data.longitude,
          name: data?.name,
          address: data?.address,
        },
      },
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        linkPreview: data?.linkPreview,
        mentionsEveryOne: data?.mentionsEveryOne,
        mentioned: data?.mentioned,
      },
    );
  }

  public async listMessage(data: SendListDto) {
    const sectionsItems = {
      title: data.sections.map((list) => list.title),
    };

    if (!arrayUnique(sectionsItems.title)) {
      throw new BadRequestException('Section tiles cannot be repeated');
    }

    const sendData: any = {
      listMessage: {
        title: data.title,
        description: data.description,
        footerText: data?.footerText,
        buttonText: data?.buttonText,
        sections: data.sections.map((section) => {
          return {
            title: section.title,
            rows: section.rows.map((row) => {
              return {
                title: row.title,
                description: row.description?.substring(0, 72),
                id: row.rowId,
              };
            }),
          };
        }),
      },
    };

    return await this.sendMessageWithTyping(data.number, sendData, {
      delay: data?.delay,
      presence: 'composing',
      quoted: data?.quoted,
      linkPreview: data?.linkPreview,
      mentionsEveryOne: data?.mentionsEveryOne,
      mentioned: data?.mentioned,
    });
  }

  public async templateMessage(data: SendTemplateDto, isIntegration = false) {
    const res = await this.sendMessageWithTyping(
      data.number,
      {
        template: {
          name: data.name,
          language: data.language,
          components: data.components,
        },
      },
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        linkPreview: data?.linkPreview,
        mentionsEveryOne: data?.mentionsEveryOne,
        mentioned: data?.mentioned,
        webhookUrl: data?.webhookUrl,
      },
      isIntegration,
    );
    return res;
  }

  public async contactMessage(data: SendContactDto) {
    const message: any = {};

    const vcard = (contact: ContactMessage) => {
      let result = 'BEGIN:VCARD\n' + 'VERSION:3.0\n' + `N:${contact.fullName}\n` + `FN:${contact.fullName}\n`;

      if (contact.organization) {
        result += `ORG:${contact.organization};\n`;
      }

      if (contact.email) {
        result += `EMAIL:${contact.email}\n`;
      }

      if (contact.url) {
        result += `URL:${contact.url}\n`;
      }

      if (!contact.wuid) {
        contact.wuid = createJid(contact.phoneNumber);
      }

      result += `item1.TEL;waid=${contact.wuid}:${contact.phoneNumber}\n` + 'item1.X-ABLabel:Celular\n' + 'END:VCARD';

      return result;
    };

    if (data.contact.length === 1) {
      message.contact = {
        displayName: data.contact[0].fullName,
        vcard: vcard(data.contact[0]),
      };
    } else {
      message.contactsArrayMessage = {
        displayName: `${data.contact.length} contacts`,
        contacts: data.contact.map((contact) => {
          return {
            displayName: contact.fullName,
            vcard: vcard(contact),
          };
        }),
      };
    }
    return await this.sendMessageWithTyping(
      data.number,
      {
        contacts: data.contact.map((contact) => {
          return {
            name: { formatted_name: contact.fullName, first_name: contact.fullName },
            phones: [{ phone: contact.phoneNumber }],
            urls: [{ url: contact.url }],
            emails: [{ email: contact.email }],
            org: { company: contact.organization },
          };
        }),
        message,
      },
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        linkPreview: data?.linkPreview,
        mentionsEveryOne: data?.mentionsEveryOne,
        mentioned: data?.mentioned,
      },
    );
  }

  public async reactionMessage(data: SendReactionDto) {
    return await this.sendMessageWithTyping(data.key.remoteJid, {
      reactionMessage: {
        key: data.key,
        text: data.reaction,
      },
    });
  }

  public async getBase64FromMediaMessage(data: any) {
    try {
      const msg = data.message;
      const messageType = msg.messageType.includes('Message') ? msg.messageType : msg.messageType + 'Message';
      const mediaMessage = msg.message[messageType];

      if (!msg.message?.base64) {
        const buffer = await this.downloadMediaMessage({ type: messageType, ...msg.message });
        msg.message.base64 = buffer.toString('base64');
      }

      return {
        mediaType: msg.messageType,
        fileName: mediaMessage?.fileName || mediaMessage?.filename,
        caption: mediaMessage?.caption,
        size: {
          fileLength: mediaMessage?.fileLength,
          height: mediaMessage?.fileLength,
          width: mediaMessage?.width,
        },
        mimetype: mediaMessage?.mime_type,
        base64: msg.message.base64,
      };
    } catch (error) {
      this.logger.error(error);
      throw new BadRequestException(error.toString());
    }
  }

  public async deleteMessage() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }

  // methods not available on WhatsApp Business API
  public async mediaSticker() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async pollMessage() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async pollVoteMessage() {
    throw new BadRequestException('Método não disponível na WhatsApp Business API');
  }
  public async productMessage() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async eventResponseMessage() {
    throw new BadRequestException('Método não disponível na WhatsApp Business API');
  }
  public async statusMessage() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async reloadConnection() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async whatsappNumber() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async markMessageAsRead(data: ReadMessageDto) {
    try {
      if (!data?.readMessages || data.readMessages.length === 0) {
        throw new BadRequestException('readMessages must contain at least one message');
      }

      if (!this.token || !this.number) {
        throw new BadRequestException('Instance token (Meta Access Token) or number (Phone Number ID) not configured');
      }

      for (const read of data.readMessages) {
        const messageId = read?.id;

        if (!messageId) {
          throw new BadRequestException('Each readMessages entry must contain an id (wamid)');
        }

        const content = {
          messaging_product: 'whatsapp',
          status: 'read',
          message_id: messageId,
        };

        const result = await this.post(content, 'messages');

        // Meta returns { success: true } for status updates, while post() resolves
        // with the Graph API error payload on failure — treat any error/message
        // shaped response as a failure.
        const isError =
          !result ||
          (result as any)?.error ||
          (result as any)?.error_data ||
          ((result as any)?.success !== true &&
            !(result as any)?.messages &&
            typeof (result as any)?.message === 'string');

        if (isError) {
          const metaMessage =
            (result as any)?.error?.message ||
            (result as any)?.message ||
            JSON.stringify(result ?? 'Unknown Meta API error');
          this.logger.error(`Meta markMessageAsRead failed for ${messageId}: ${metaMessage}`);
          throw new BadRequestException(`Failed to mark message as read: ${metaMessage}`);
        }
      }

      return { message: 'Messages marked as read', read: 'success' };
    } catch (error) {
      if (error?.status) {
        throw error;
      }

      this.logger.error(`Error marking message as read: ${error?.toString()}`);
      throw new BadRequestException('Failed to mark message as read', error?.toString());
    }
  }
  public async archiveChat() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async markChatUnread() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async fetchHistoryOnDemand() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async fetchProfile() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async offerCall() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async sendPresence() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async setPresence() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async fetchPrivacySettings() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async updatePrivacySettings() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async fetchBusinessProfile() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async updateContact() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async updateProfileName() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async updateProfileStatus() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async updateProfilePicture() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async removeProfilePicture() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async blockUser() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async updateMessage() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async createGroup() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async updateGroupPicture() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async updateGroupSubject() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async updateGroupDescription() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async findGroup() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async fetchAllGroups() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async inviteCode() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async inviteInfo() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async sendInvite() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async acceptInviteCode() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async revokeInviteCode() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async findParticipants() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async updateGParticipant() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async updateGSetting() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async toggleEphemeral() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async leaveGroup() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async fetchLabels() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async syncLabels() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async handleLabel() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async receiveMobileCode() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async fakeCall() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
}
