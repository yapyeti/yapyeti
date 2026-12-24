// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { InstanceDto } from '@api/dto/instance.dto';
import { PrismaRepository } from '@api/repository/repository.service';
import { WAMonitoringService } from '@api/services/monitor.service';
import { Integration } from '@api/types/wa.types';
import { Chatbot, ConfigService } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { IntegrationSession } from '@prisma/client';
import { getConversationMessage } from '@utils/getConversationMessage';
import { markdownLinks } from '@utils/markdownLinks';
import { isOneRefused } from '@utils/oneRefused';

import { lastReplies } from './last-replies';
import { isExpired } from './session-expiry';

// Each one is a paid transcription, and the contact chooses how many come before the bot answers.
const MAX_GROUPED_AUDIOS = 10;

/** An answer before there is a conversation: only its signal says that it was stopped. */
type WithoutSession = { stopped?: AbortSignal };
type Answered = IntegrationSession | WithoutSession | null;

/**
 * Base class for all chatbot service implementations
 * Contains common methods shared across different chatbot integrations
 */
export abstract class BaseChatbotService<BotType = any, SettingsType = any> {
  protected readonly logger: Logger;
  protected readonly waMonitor: WAMonitoringService;
  protected readonly prismaRepository: PrismaRepository;
  protected readonly configService?: ConfigService;

  constructor(
    waMonitor: WAMonitoringService,
    prismaRepository: PrismaRepository,
    loggerName: string,
    configService?: ConfigService,
  ) {
    this.waMonitor = waMonitor;
    this.prismaRepository = prismaRepository;
    this.logger = new Logger(loggerName);
    this.configService = configService;
  }

  /**
   * The message with the image: this one, or the one it was grouped with while the bot waited for more messages.
   * The message itself says it, never its text, which can say anything.
   */
  protected imageOf(msg: any): any {
    return msg?.message?.imageMessage ? msg : msg?.groupedImage;
  }

  /** What was written with the image: its caption and the texts it was grouped with. */
  protected textWithImage(content: string, image: any): string {
    const caption = image.message.imageMessage.caption ?? '';
    return content.replace(getConversationMessage(image), () => caption).trim() || content;
  }

  /**
   * The provider gets the id of the message when there is no stored image. The sender writes the id, so it only goes
   * when it can be nothing else.
   */
  protected imageId(image: any): string | undefined {
    const id = image?.key?.id;
    return typeof id === 'string' && /^([\w-]+|wamid\.[\w+/=-]+)$/.test(id) ? id : undefined;
  }

  /**
   * Check if a message is an audio that nobody transcribed yet
   */
  protected isAudioMessage(msg: any): boolean {
    return !!msg?.message?.audioMessage && !msg.message.speechToText;
  }

  /**
   * The text with what each audio says in its own place, so the texts and the audios it was grouped with stay. The
   * audios that could not be understood, or were too many, keep their mark, and are also given back.
   */
  protected async withTranscriptions(
    content: string,
    msg: any,
    hear: (audio: any) => Promise<string | null>,
    prefix = '[audio] ',
  ): Promise<{ text: string; unheard: string[] }> {
    const unheard: string[] = [];
    let text = content;
    let asked = 0;

    for (const { audio, mark } of msg?.groupedAudios ?? [{ audio: msg, mark: content }]) {
      if (!this.isAudioMessage(audio)) continue;
      let heard: string | null = null;
      try {
        if (++asked <= MAX_GROUPED_AUDIOS) heard = await hear(audio);
      } catch (error) {
        this.logger.error(`Failed to transcribe audio: ${error}`);
      }
      if (heard) {
        this.logger.log('Audio transcribed');
        text = text.replace(mark, () => prefix + heard);
      } else unheard.push(mark);
    }
    return { text, unheard };
  }

  /**
   * The token of the instance, with which the server of the bot can call this API back. Whoever has it reads and
   * writes as the instance, so CHATBOT_SEND_INSTANCE_TOKEN=false keeps it here.
   */
  protected tokenForBot(instance: { token?: string }): string | undefined {
    return this.configService?.get<Chatbot>('CHATBOT')?.SEND_INSTANCE_TOKEN === false ? undefined : instance.token;
  }

  /**
   * Check if a string is valid JSON
   */
  protected isJSON(str: string): boolean {
    try {
      JSON.parse(str);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Determine the media type from a URL based on its extension
   */
  protected getMediaType(url: string): string | null {
    const extension = url.split('.').pop()?.toLowerCase();
    const imageExtensions = ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp'];
    const audioExtensions = ['mp3', 'wav', 'aac', 'ogg'];
    const videoExtensions = ['mp4', 'avi', 'mkv', 'mov'];
    const documentExtensions = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt'];

    if (imageExtensions.includes(extension || '')) return 'image';
    if (audioExtensions.includes(extension || '')) return 'audio';
    if (videoExtensions.includes(extension || '')) return 'video';
    if (documentExtensions.includes(extension || '')) return 'document';
    return null;
  }

  /**
   * Create a new chatbot session
   */
  public async createNewSession(instance: InstanceDto | any, data: any, type: string) {
    try {
      // Extract pushName safely - if data.pushName is an object with a pushName property, use that
      const pushNameValue =
        typeof data.pushName === 'object' && data.pushName?.pushName
          ? data.pushName.pushName
          : typeof data.pushName === 'string'
            ? data.pushName
            : null;

      // Extract remoteJid safely
      const remoteJidValue =
        typeof data.remoteJid === 'object' && data.remoteJid?.remoteJid ? data.remoteJid.remoteJid : data.remoteJid;

      const session = await this.prismaRepository.integrationSession.create({
        data: {
          remoteJid: remoteJidValue,
          pushName: pushNameValue,
          sessionId: remoteJidValue,
          status: 'opened',
          awaitUser: false,
          botId: data.botId,
          instanceId: instance.instanceId,
          type: type,
        },
      });

      return { session };
    } catch (error) {
      this.logger.error(error);
      return;
    }
  }

  /**
   * Ends a conversation idle for longer than `expire` minutes, so that the message starts a new one.
   * A pause does not expire: only the owner ends it.
   */
  protected async endIfExpired(session: IntegrationSession | null, settings: any): Promise<IntegrationSession | null> {
    if (!session || !isExpired(session, settings?.expire)) return session;

    if (settings.keepOpen)
      await this.prismaRepository.integrationSession.updateMany({
        where: { id: session.id },
        data: { status: 'closed' },
      });
    else await this.prismaRepository.integrationSession.deleteMany({ where: { id: session.id } });

    return null;
  }

  /**
   * Notes something in the conversation after answering. It never writes the status: the owner may have paused or
   * ended the conversation meanwhile.
   */
  protected async keepSession(
    session: Pick<IntegrationSession, 'id'>,
    data: Partial<Pick<IntegrationSession, 'awaitUser' | 'sessionId'>>,
  ) {
    await this.prismaRepository.integrationSession.updateMany({ where: { id: session.id }, data });
  }

  /** The owner can pause or end the conversation while the bot thinks or types: see also LastReplies. */
  protected async canStillAnswer(session?: Pick<IntegrationSession, 'id'> | WithoutSession | null): Promise<boolean> {
    if (!session) return true;
    if (!('id' in session)) return !session.stopped?.aborted;
    const stored = await this.prismaRepository.integrationSession.findFirst({ where: { id: session.id } });
    return stored?.status === 'opened' || lastReplies.has(session.id);
  }

  /**
   * Standard implementation for processing incoming messages
   * This handles the common workflow across all chatbot types:
   * 1. Check for existing session or create new one
   * 2. Handle message based on session state
   */
  public async process(
    instance: any,
    remoteJid: string,
    bot: BotType,
    session: IntegrationSession,
    settings: SettingsType,
    content: string,
    pushName?: string,
    msg?: any,
  ): Promise<void> {
    try {
      session = await this.endIfExpired(session, settings);

      // For new sessions or sessions awaiting initialization
      if (!session) {
        await this.initNewSession(instance, remoteJid, bot, settings, session, content, pushName, msg);
        return;
      }

      // If session is paused, ignore the message
      if (session.status === 'paused') {
        return;
      }

      // For existing sessions, keywords might indicate the conversation should end
      const keywordFinish = (settings as any)?.keywordFinish || '';
      const normalizedContent = content.toLowerCase().trim();
      if (keywordFinish.length > 0 && normalizedContent === keywordFinish.toLowerCase()) {
        // Update session to closed and return
        await this.prismaRepository.integrationSession.update({
          where: {
            id: session.id,
          },
          data: {
            status: 'closed',
          },
        });
        return;
      }

      // Forward the message to the chatbot API
      await this.sendMessageToBot(instance, session, settings, bot, remoteJid, pushName || '', content, msg);

      await this.keepSession(session, { awaitUser: true });
    } catch (error) {
      this.logger.error(`Error in process: ${error}`);
      return;
    }
  }

  /**
   * Standard implementation for sending messages to WhatsApp
   * This handles common patterns like markdown links and formatting.
   * With the session, nothing leaves once the owner pauses or ends the conversation.
   */
  protected async sendMessageWhatsApp(
    instance: any,
    remoteJid: string,
    message: string,
    settings: SettingsType,
    linkPreview: boolean = true,
    session?: Answered,
  ): Promise<void> {
    // The provider can answer with anything.
    if (!message || typeof message !== 'string') return;

    let textBuffer = '';
    let lastIndex = 0;

    const splitMessages = (settings as any)?.splitMessages ?? false;

    for (const { start, end, altText, url } of markdownLinks(message)) {
      const mediaType = this.getMediaType(url);
      const beforeText = message.slice(lastIndex, start);

      if (beforeText) {
        textBuffer += beforeText;
      }

      if (mediaType) {
        // Send accumulated text before sending media
        if (textBuffer.trim()) {
          await this.sendFormattedText(
            instance,
            remoteJid,
            textBuffer.trim(),
            settings,
            splitMessages,
            linkPreview,
            session,
          );
          textBuffer = '';
        }

        if (!(await this.canStillAnswer(session))) return;

        // Handle sending the media
        try {
          if (mediaType === 'audio') {
            await instance.audioWhatsapp({
              number: remoteJid.includes('@lid') ? remoteJid : remoteJid.split('@')[0],
              delay: (settings as any)?.delayMessage || 1000,
              audio: url,
              caption: altText,
            });
          } else {
            await instance.mediaMessage(
              {
                number: remoteJid.includes('@lid') ? remoteJid : remoteJid.split('@')[0],
                delay: (settings as any)?.delayMessage || 1000,
                mediatype: mediaType,
                media: url,
                caption: altText,
                fileName: mediaType === 'document' ? altText || 'document' : undefined,
              },
              null,
              false,
            );
          }
        } catch (error) {
          this.logger.error(`Error sending media: ${error}`);
          // If media fails, at least send the alt text and URL
          textBuffer += `${altText}: ${url}`;
        }
      } else {
        // It's a regular link, keep it in the text
        textBuffer += message.slice(start, end);
      }

      lastIndex = end;
    }

    // Add any remaining text after the last match
    if (lastIndex < message.length) {
      const remainingText = message.slice(lastIndex);
      if (remainingText.trim()) {
        textBuffer += remainingText;
      }
    }

    // Send any remaining text
    if (textBuffer.trim()) {
      await this.sendFormattedText(
        instance,
        remoteJid,
        textBuffer.trim(),
        settings,
        splitMessages,
        linkPreview,
        session,
      );
    }
  }

  /**
   * Split message by double line breaks and return array of message parts
   */
  private splitMessageByDoubleLineBreaks(message: string): string[] {
    return message.split('\n\n').filter((part) => part.trim().length > 0);
  }

  /** Shows "typing…" in the chat until `run` ends, also when it fails. Only Baileys has this notice. */
  protected whileTyping<T>(instance: any, remoteJid: string, run: () => Promise<T>): Promise<T> {
    return instance.integration === Integration.WHATSAPP_BAILEYS ? instance.whileTyping(remoteJid, run) : run();
  }

  /** Goes on with the rest of the answer when only this message was refused. */
  protected async sendOrSkip(instance: any, send: () => Promise<unknown>): Promise<void> {
    try {
      await send();
    } catch (error) {
      if (!isOneRefused(instance, error)) throw error;
      this.logger.error(`WhatsApp refused a message of the bot: ${[error.message].flat().join(', ')}`);
    }
  }

  /**
   * Send a single message with proper typing indicators and delays
   */
  private async sendSingleMessage(
    instance: any,
    remoteJid: string,
    message: string,
    settings: any,
    linkPreview: boolean = true,
    session?: Answered,
  ): Promise<void> {
    const timePerChar = settings?.timePerChar ?? 0;
    const minDelay = 1000;
    const maxDelay = 20000;
    // With the human pace on, the send itself waits and types.
    const paced = await instance.isPaced?.();
    const delay = Math.min(Math.max(message.length * timePerChar, minDelay), maxDelay);

    this.logger.debug(`[BaseChatbot] Sending single message with linkPreview: ${linkPreview}`);

    const wait = () => new Promise<void>((resolve) => setTimeout(resolve, delay));
    // Only the wait: the message shows its own notice while it is sent.
    if (!paced) await this.whileTyping(instance, remoteJid, wait);
    if (!(await this.canStillAnswer(session))) return;

    // Awaited here, so a refused send reaches the caller instead of leaving it waiting forever.
    await this.sendOrSkip(instance, () =>
      instance.textMessage(
        {
          number: remoteJid.includes('@lid') ? remoteJid : remoteJid.split('@')[0],
          delay: settings?.delayMessage || 1000,
          text: message,
          linkPreview,
        },
        false,
      ),
    );
  }

  /**
   * Helper method to send formatted text with proper typing indicators and delays
   */
  private async sendFormattedText(
    instance: any,
    remoteJid: string,
    text: string,
    settings: any,
    splitMessages: boolean,
    linkPreview: boolean = true,
    session?: Answered,
  ): Promise<void> {
    if (splitMessages) {
      const messageParts = this.splitMessageByDoubleLineBreaks(text);

      this.logger.debug(`[BaseChatbot] Splitting message into ${messageParts.length} parts`);

      for (let index = 0; index < messageParts.length; index++) {
        const message = messageParts[index];

        this.logger.debug(`[BaseChatbot] Sending message part ${index + 1}/${messageParts.length}`);
        await this.sendSingleMessage(instance, remoteJid, message, settings, linkPreview, session);
      }

      this.logger.debug(`[BaseChatbot] All message parts sent successfully`);
    } else {
      this.logger.debug(`[BaseChatbot] Sending single message`);
      await this.sendSingleMessage(instance, remoteJid, text, settings, linkPreview, session);
    }
  }

  /**
   * Standard implementation for initializing a new session
   * This method should be overridden if a subclass needs specific initialization
   */
  protected async initNewSession(
    instance: any,
    remoteJid: string,
    bot: BotType,
    settings: SettingsType,
    session: IntegrationSession,
    content: string,
    pushName?: string | any,
    msg?: any,
  ): Promise<void> {
    // Create a session if none exists
    if (!session) {
      // Extract pushName properly - if it's an object with pushName property, use that
      const pushNameValue =
        typeof pushName === 'object' && pushName?.pushName
          ? pushName.pushName
          : typeof pushName === 'string'
            ? pushName
            : null;

      const sessionResult = await this.createNewSession(
        {
          instanceName: instance.instanceName,
          instanceId: instance.instanceId,
        },
        {
          remoteJid,
          pushName: pushNameValue,
          botId: (bot as any).id,
        },
        this.getBotType(),
      );

      if (!sessionResult || !sessionResult.session) {
        this.logger.error('Failed to create new session');
        return;
      }

      session = sessionResult.session;
    }

    // Forward the message to the chatbot
    await this.sendMessageToBot(instance, session, settings, bot, remoteJid, pushName || '', content, msg);
  }

  /**
   * Get the bot type identifier (e.g., 'dify', 'n8n', 'evoai')
   * This should match the type field used in the IntegrationSession
   */
  protected abstract getBotType(): string;

  /**
   * Send a message to the chatbot API
   * This is specific to each chatbot integration
   */
  protected abstract sendMessageToBot(
    instance: any,
    session: IntegrationSession,
    settings: SettingsType,
    bot: BotType,
    remoteJid: string,
    pushName: string,
    content: string,
    msg?: any,
  ): Promise<void>;
}
