// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { InstanceDto } from '@api/dto/instance.dto';
import {
  MediaMessage,
  Options,
  SendAudioDto,
  SendButtonsDto,
  SendMediaDto,
  SendTextDto,
} from '@api/dto/sendMessage.dto';
import * as s3Service from '@api/integrations/storage/s3/libs/minio.server';
import { PrismaRepository } from '@api/repository/repository.service';
import { chatbotController } from '@api/server.module';
import { CacheService } from '@api/services/cache.service';
import { ChannelStartupService } from '@api/services/channel.service';
import { Events, wa } from '@api/types/wa.types';
import { AudioConverter, Chatwoot, ConfigService, Openai, S3 } from '@config/env.config';
import { BadRequestException, InternalServerErrorException } from '@exceptions';
import { postToConverter } from '@utils/convertAudio';
import { createJid } from '@utils/createJid';
import { detectAudioType } from '@utils/detectAudioType';
import { jsonPath } from '@utils/jsonPath';
import { describeDocument, nameInUrl, nameOfType, typeOfMedia, typeOfName, withUpload } from '@utils/mediaFile';
import { mediaObjectName } from '@utils/mediaObjectName';
import { messageOfId } from '@utils/messageOfId';
import { sendTelemetry } from '@utils/sendTelemetry';
import { isBase64, isURL } from 'class-validator';
import EventEmitter2 from 'eventemitter2';
import FormData from 'form-data';
import mimeTypes from 'mime-types';
import { v4 } from 'uuid';

import { onlyOnce, storing, WebhookNotStoredError } from '../meta/webhook-store';

const MEDIA_KINDS = ['image', 'video', 'audio', 'document'];

export class EvolutionStartupService extends ChannelStartupService {
  constructor(
    public readonly configService: ConfigService,
    public readonly eventEmitter: EventEmitter2,
    public readonly prismaRepository: PrismaRepository,
    public readonly cache: CacheService,
    public readonly chatwootCache: CacheService,
  ) {
    super(configService, eventEmitter, prismaRepository, chatwootCache);

    this.client = null;
  }

  public client: any;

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

  public setInstance(instance: InstanceDto) {
    this.logger.setInstance(instance.instanceId);

    this.instance.name = instance.instanceName;
    this.instance.id = instance.instanceId;
    this.instance.integration = instance.integration;
    this.instance.number = instance.number;
    this.instance.token = instance.token;
    this.instance.businessId = instance.businessId;

    if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
      this.chatwootService.eventWhatsapp(
        Events.STATUS_INSTANCE,
        {
          instanceName: this.instance.name,
          instanceId: this.instance.id,
          integration: instance.integration,
        },
        {
          instance: this.instance.name,
          status: 'created',
        },
      );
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

  public async connectToWhatsapp(data?: any): Promise<any> {
    if (!data) {
      this.stateConnection = { state: 'open' };

      if (this.instanceId) {
        await this.prismaRepository.instance.update({
          where: { id: this.instanceId },
          data: { connectionStatus: 'open' },
        });
      }

      void this.chatwootLoaded().catch((error) => this.logger.error(['Chatwoot not loaded', error]));
      return;
    }

    try {
      if (data.message) await this.chatwootLoaded(storing);
      await this.eventHandler(data);
    } catch (error) {
      if (error instanceof WebhookNotStoredError) throw error;
      this.logger.error(error);
      throw new InternalServerErrorException(error?.toString());
    }
  }

  private chatwootLoad?: Promise<void>;

  /** The settings of Chatwoot, read once. If that failed, as when the database was down at the start, it reads again. */
  private async chatwootLoaded(read = (query: () => Promise<void>) => query()): Promise<void> {
    this.chatwootLoad ??= this.loadChatwoot();
    const load = this.chatwootLoad;
    try {
      await read(() => load);
    } catch (error) {
      if (this.chatwootLoad === load) this.chatwootLoad = undefined;
      throw error;
    }
  }

  protected async eventHandler(received: any) {
    try {
      let messageRaw: any;

      if (received.message) {
        const key = {
          id: received.key.id || v4(),
          remoteJid: received.key.remoteJid,
          fromMe: received.key.fromMe,
          profilePicUrl: received.profilePicUrl,
        };
        messageRaw = {
          key,
          pushName: received.pushName,
          message: received.message,
          messageType: received.messageType,
          messageTimestamp: Math.round(new Date().getTime() / 1000),
          source: 'unknown',
          instanceId: this.instanceId,
        };

        const { id } = received.key;
        if (typeof id !== 'string' || !id) await this.store(received, messageRaw);
        else {
          await onlyOnce(`${this.instanceId}:${key.remoteJid}:${id}`, async () => {
            if (await this.isStored(key)) {
              return this.logger.warn('Webhook ignored: this chat already has a message with that key.id');
            }
            await this.store(received, messageRaw);
          });
        }
      }
    } catch (error) {
      if (error instanceof WebhookNotStoredError) throw error;
      this.logger.error(error);
    }
  }

  private async isStored(key: { id: string; remoteJid: string }): Promise<boolean> {
    const stored = await storing(async () =>
      this.prismaRepository.message.findFirst({
        where: {
          instanceId: this.instanceId,
          AND: [
            await messageOfId(this.prismaRepository, this.instanceId, key.id),
            { key: { path: jsonPath('remoteJid'), equals: key.remoteJid } },
          ],
        },
        select: { id: true },
      }),
    );
    return !!stored;
  }

  /** The sender has its answer once the message is stored. What the database refuses is still announced, as before. */
  private async store(received: any, messageRaw: any) {
    let stored: { id: string } | undefined;
    try {
      stored = await storing(() => this.prismaRepository.message.create({ data: messageRaw }));
    } catch (error) {
      if (error instanceof WebhookNotStoredError) throw error;
      this.logger.error(['Message not stored', error]);
    }

    void this.announce(received, messageRaw, stored);
  }

  private async announce(received: any, messageRaw: any, stored?: { id: string }) {
    try {
      const isAudio = received?.message?.audioMessage;

      if (this.configService.get<Openai>('OPENAI').ENABLED && isAudio) {
        const openAiDefaultSettings = await this.prismaRepository.openaiSetting.findFirst({
          where: {
            instanceId: this.instanceId,
          },
          include: {
            OpenaiCreds: true,
          },
        });

        if (
          openAiDefaultSettings &&
          openAiDefaultSettings.openaiCredsId &&
          openAiDefaultSettings.speechToText &&
          received?.message?.audioMessage
        ) {
          try {
            messageRaw.message.speechToText = `[audio] ${await this.openaiService.speechToText(received, this)}`;
          } catch (error) {
            this.logger.error(`Error processing speech-to-text: ${error?.message}`);
          }
        }
      }

      this.logger.verbose({
        event: Events.MESSAGES_UPSERT,
        messageType: messageRaw.messageType,
        fromMe: messageRaw.key?.fromMe === true,
      });

      sendTelemetry(`received.message.${messageRaw.messageType ?? 'unknown'}`);

      this.sendDataWebhook(Events.MESSAGES_UPSERT, messageRaw);

      await chatbotController.emit({
        instance: { instanceName: this.instance.name, instanceId: this.instanceId },
        remoteJid: messageRaw.key.remoteJid,
        msg: messageRaw,
        pushName: messageRaw.pushName,
      });

      if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
        const chatwootSentMessage = await this.chatwootService.eventWhatsapp(
          Events.MESSAGES_UPSERT,
          { instanceName: this.instance.name, instanceId: this.instanceId },
          messageRaw,
        );

        if (chatwootSentMessage?.id) {
          messageRaw.chatwootMessageId = chatwootSentMessage.id;
          messageRaw.chatwootInboxId = chatwootSentMessage.inbox_id;
          messageRaw.chatwootConversationId = chatwootSentMessage.conversation_id;
        }
      }

      if (stored && (messageRaw.message.speechToText || messageRaw.chatwootMessageId)) {
        const { message, chatwootMessageId, chatwootInboxId, chatwootConversationId } = messageRaw;
        await this.prismaRepository.message.update({
          where: { id: stored.id },
          data: { message, chatwootMessageId, chatwootInboxId, chatwootConversationId },
        });
      }

      await this.upsertContact({
        remoteJid: messageRaw.key.remoteJid,
        pushName: messageRaw.pushName,
        profilePicUrl: received.profilePicUrl,
      });
    } catch (error) {
      this.logger.error(error);
    }
  }

  private async upsertContact(data: { remoteJid: string; pushName?: string; profilePicUrl?: string }) {
    const contactRaw: any = {
      remoteJid: data.remoteJid,
      pushName: data?.pushName,
      instanceId: this.instanceId,
      profilePicUrl: data?.profilePicUrl,
    };

    const existingContact = await this.prismaRepository.contact.findFirst({
      where: {
        remoteJid: data.remoteJid,
        instanceId: this.instanceId,
      },
    });

    if (existingContact) {
      await this.prismaRepository.contact.updateMany({
        where: {
          remoteJid: data.remoteJid,
          instanceId: this.instanceId,
        },
        data: contactRaw,
      });
    } else {
      await this.prismaRepository.contact.create({
        data: contactRaw,
      });
    }

    this.sendDataWebhook(Events.CONTACTS_UPSERT, contactRaw);

    if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
      await this.chatwootService.eventWhatsapp(
        Events.CONTACTS_UPDATE,
        {
          instanceName: this.instance.name,
          instanceId: this.instanceId,
          integration: this.instance.integration,
        },
        contactRaw,
      );
    }

    const chat = await this.prismaRepository.chat.findFirst({
      where: { instanceId: this.instanceId, remoteJid: data.remoteJid },
    });

    if (chat) {
      const chatRaw: any = {
        remoteJid: data.remoteJid,
        instanceId: this.instanceId,
      };

      this.sendDataWebhook(Events.CHATS_UPDATE, chatRaw);

      await this.prismaRepository.chat.updateMany({
        where: { instanceId: this.instanceId, remoteJid: chat.remoteJid },
        data: chatRaw,
      });
    }

    const chatRaw: any = {
      remoteJid: data.remoteJid,
      instanceId: this.instanceId,
    };

    this.sendDataWebhook(Events.CHATS_UPSERT, chatRaw);

    await this.prismaRepository.chat.create({
      data: chatRaw,
    });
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

      if (options.delay) {
        await new Promise((resolve) => setTimeout(resolve, options.delay));
      }

      if (options?.webhookUrl) {
        webhookUrl = options.webhookUrl;
      }

      const messageId = options?.messageId ?? v4();

      let messageRaw: any;

      if (MEDIA_KINDS.includes(message?.mediaType)) {
        messageRaw = {
          key: { fromMe: true, id: messageId, remoteJid: number },
          message: {
            mediaUrl: isURL(message.media) ? message.media : null,
            caption: message.caption,
            fileName: message.fileName,
            mimetype: message.mimetype,
            quoted,
          },
          messageType: `${message.mediaType}Message`,
          messageTimestamp: Math.round(new Date().getTime() / 1000),
          webhookUrl,
          source: 'unknown',
          instanceId: this.instanceId,
        };
      } else if (message.buttonMessage) {
        messageRaw = {
          key: { fromMe: true, id: messageId, remoteJid: number },
          message: {
            ...message.buttonMessage,
            buttons: message.buttonMessage.buttons,
            footer: message.buttonMessage.footer,
            body: message.buttonMessage.body,
            quoted,
          },
          messageType: 'buttonMessage',
          messageTimestamp: Math.round(new Date().getTime() / 1000),
          webhookUrl,
          source: 'unknown',
          instanceId: this.instanceId,
        };
      } else if (message.listMessage) {
        messageRaw = {
          key: { fromMe: true, id: messageId, remoteJid: number },
          message: {
            ...message.listMessage,
            quoted,
          },
          messageType: 'listMessage',
          messageTimestamp: Math.round(new Date().getTime() / 1000),
          webhookUrl,
          source: 'unknown',
          instanceId: this.instanceId,
        };
      } else {
        messageRaw = {
          key: { fromMe: true, id: messageId, remoteJid: number },
          message: {
            ...message,
            quoted,
          },
          messageType: 'conversation',
          messageTimestamp: Math.round(new Date().getTime() / 1000),
          webhookUrl,
          source: 'unknown',
          instanceId: this.instanceId,
        };
      }

      if (messageRaw.message.contextInfo) {
        messageRaw.contextInfo = {
          ...messageRaw.message.contextInfo,
        };
      }

      if (messageRaw.contextInfo?.stanzaId) {
        const key: any = {
          id: messageRaw.contextInfo.stanzaId,
        };

        const findMessage = await this.prismaRepository.message.findFirst({
          where: {
            instanceId: this.instanceId,
            key,
          },
        });

        if (findMessage) {
          messageRaw.contextInfo.quotedMessage = findMessage.message;
        }
      }

      // Whoever sends the message for us needs the file: its address or, if the webhook asks for it, the file itself.
      let base64 = messageRaw.message.mediaUrl === null && isBase64(message.media) ? message.media : undefined;

      if (base64 && this.configService.get<S3>('S3').ENABLE) {
        try {
          const buffer = Buffer.from(base64, 'base64');
          const { mimetype } = message;
          const fileName = `${messageId}.${mimeTypes.extension(mimetype) || 'bin'}`;
          const fullName = mediaObjectName(`${this.instance.id}`, number, message.mediaType, fileName);

          await s3Service.uploadFile(fullName, buffer, buffer.byteLength, { 'Content-Type': mimetype });

          messageRaw.message.mediaUrl = await s3Service.getObjectUrl(fullName);
          base64 = undefined;
        } catch (error) {
          this.logger.error(['Error on upload file to minio', error?.message, error?.stack]);
        }
      }

      this.logger.verbose({
        event: Events.SEND_MESSAGE,
        messageType: messageRaw.messageType,
        fromMe: messageRaw.key?.fromMe === true,
      });

      if (base64) await this.loadWebhook();
      const inside = base64 && this.localWebhook.enabled && this.localWebhook.webhookBase64;
      if (base64 && !inside)
        this.logger.warn('The event goes without its file: turn on S3, or "base64" in the webhook of the instance');

      // Only in the event: in the database it would take the size of the file.
      this.sendDataWebhook(
        Events.SEND_MESSAGE,
        inside ? { ...messageRaw, message: { ...messageRaw.message, base64 } } : messageRaw,
      );

      // The message is already sent: without Chatwoot it is still stored.
      await this.chatwootLoaded().catch((error) => this.logger.error(['Chatwoot not loaded', error]));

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
      this.logger.error(error);
      throw new BadRequestException(error.toString());
    }
  }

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
        messageId: data?.messageId,
      },
      isIntegration,
    );
    return res;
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

      const inUrl = isURL(mediaMessage.media) ? typeOfName(nameInUrl(mediaMessage.media)) : undefined;
      prepareMedia.mimetype = described?.mimetype ?? inUrl ?? typeOfMedia(mediaMessage);
      if (!prepareMedia.mimetype && !isURL(mediaMessage.media))
        prepareMedia.mimetype = detectAudioType(Buffer.from(mediaMessage.media.slice(0, 64), 'base64')).mimetype;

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
        messageId: data?.messageId,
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
      try {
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

        formData.append('format', 'mp4');

        const response = await postToConverter(audioConverterConfig, formData);

        if (!response?.data?.audio) {
          throw new InternalServerErrorException('Failed to convert audio');
        }

        const prepareMedia: any = {
          fileName: `${hash}.mp4`,
          mediaType: 'audio',
          media: response?.data?.audio,
          mimetype: 'audio/mp4',
        };

        return prepareMedia;
      } catch (error) {
        this.logger.error(error?.response?.data || error);
        throw new InternalServerErrorException(error?.response?.data?.message || error?.toString() || error);
      }
    } else {
      if (isURL(audio)) {
        const type = typeOfName(nameInUrl(audio)) ?? 'audio/mpeg';
        return { fileName: `${hash}.${mimeTypes.extension(type)}`, mediaType: 'audio', media: audio, mimetype: type };
      }

      const { mimetype, extension } = detectAudioType(Buffer.from(audio.slice(0, 64), 'base64'));
      return { fileName: `${hash}.${extension}`, mediaType: 'audio', media: audio, mimetype };
    }
  }

  public async audioWhatsapp(data: SendAudioDto, file?: any, isIntegration = false) {
    const audio = file?.buffer ? file.buffer.toString('base64') : data.audio;
    const message = await this.processAudio(audio, data.number, file);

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
        messageId: data?.messageId,
      },
      isIntegration,
    );

    return audioSent;
  }

  public async buttonMessage(data: SendButtonsDto, isIntegration = false) {
    return await this.sendMessageWithTyping(
      data.number,
      {
        buttonMessage: {
          title: data.title,
          description: data.description,
          footer: data.footer,
          buttons: data.buttons,
        },
      },
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        mentionsEveryOne: data?.mentionsEveryOne,
        mentioned: data?.mentioned,
        messageId: data?.messageId,
      },
      isIntegration,
    );
  }
  public async locationMessage() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async listMessage() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async templateMessage() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async contactMessage() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async reactionMessage() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async getBase64FromMediaMessage() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async deleteMessage() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async mediaSticker() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async pollMessage() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async pollVoteMessage() {
    throw new BadRequestException('Método não disponível no Evolution Channel');
  }
  public async productMessage() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async eventResponseMessage() {
    throw new BadRequestException('Método não disponível no Evolution Channel');
  }
  public async statusMessage() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async reloadConnection() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async whatsappNumber() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async markMessageAsRead() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async archiveChat() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async markChatUnread() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async fetchHistoryOnDemand() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async fetchProfile() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async offerCall() {
    throw new BadRequestException('Method not available on WhatsApp Business API');
  }
  public async sendPresence() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async setPresence() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async fetchPrivacySettings() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async updatePrivacySettings() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async fetchBusinessProfile() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async updateContact() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async updateProfileName() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async updateProfileStatus() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async updateProfilePicture() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async removeProfilePicture() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async blockUser() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async updateMessage() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async createGroup() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async updateGroupPicture() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async updateGroupSubject() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async updateGroupDescription() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async findGroup() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async fetchAllGroups() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async inviteCode() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async inviteInfo() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async sendInvite() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async acceptInviteCode() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async revokeInviteCode() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async findParticipants() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async updateGParticipant() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async updateGSetting() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async toggleEphemeral() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async leaveGroup() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async fetchLabels() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async syncLabels() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async handleLabel() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async receiveMobileCode() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
  public async fakeCall() {
    throw new BadRequestException('Method not available on Evolution Channel');
  }
}
