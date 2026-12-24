// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { PrismaRepository } from '@api/repository/repository.service';
import { WAMonitoringService } from '@api/services/monitor.service';
import { Events } from '@api/types/wa.types';
import { ConfigService, HttpServer, Typebot } from '@config/env.config';
import { Instance, IntegrationSession, Message, Typebot as TypebotModel } from '@prisma/client';
import { between, field, pieces } from '@utils/markedText';
import { botRequest } from '@utils/outboundHttp';
import { sendTelemetry } from '@utils/sendTelemetry';
import axios from 'axios';

import { BaseChatbotService } from '../../base-chatbot.service';
import { OpenaiService } from '../../openai/services/openai.service';

const START_WAIT_MS = 30_000;

/** What starts a button, and ends the one before it. */
const BUTTON_START = /\[(?:reply|pix|copy|call|url)/;

/** The fields of each kind of button: how the API calls them, and how the text of the flow does. */
const BUTTON_FIELDS: Record<string, Record<string, string>> = {
  reply: { displayText: 'displayText', id: 'id' },
  pix: { currency: 'currency', name: 'name', keyType: 'keyType', key: 'key' },
  copy: { displayText: 'displayText', copyCode: 'copyCode' },
  call: { displayText: 'displayText', phoneNumber: 'phone' },
  url: { displayText: 'displayText', url: 'url' },
};

export class TypebotService extends BaseChatbotService<TypebotModel, any> {
  private openaiService: OpenaiService;

  // The flows that are starting, by the id of their conversation. Each one ends with whether nothing is left of it.
  private readonly starts = new Map<string, Promise<boolean>>();

  constructor(
    waMonitor: WAMonitoringService,
    configService: ConfigService,
    prismaRepository: PrismaRepository,
    openaiService: OpenaiService,
  ) {
    super(waMonitor, prismaRepository, 'TypebotService', configService);
    this.openaiService = openaiService;
  }

  /**
   * Get the bot type identifier
   */
  protected getBotType(): string {
    return 'typebot';
  }

  /**
   * Base class wrapper - calls the original processTypebot method
   */
  protected async sendMessageToBot(
    instance: any,
    session: IntegrationSession,
    settings: any,
    bot: TypebotModel,
    remoteJid: string,
    pushName: string,
    content: string,
    msg?: any,
  ): Promise<void> {
    // Map the base class call to the original processTypebot method
    await this.processTypebot(
      instance,
      remoteJid,
      msg,
      session,
      bot,
      bot.url,
      settings.expire,
      bot.typebot,
      settings.keywordFinish,
      settings.delayMessage,
      settings.unknownMessage,
      settings.listeningFromMe,
      settings.stopBotFromMe,
      settings.keepOpen,
      content,
    );
  }

  /**
   * Simplified wrapper for controller compatibility
   */
  public async processTypebotSimple(
    instance: any,
    remoteJid: string,
    bot: TypebotModel,
    session: IntegrationSession,
    settings: any,
    content: string,
    pushName?: string,
    msg?: any,
  ): Promise<void> {
    return this.process(instance, remoteJid, bot, session, settings, content, pushName, msg);
  }

  /**
   * Create a new TypeBot session with prefilled variables
   */
  public async createNewSession(instance: Instance, data: any) {
    if (data.remoteJid === 'status@broadcast') return;
    const id = Math.floor(Math.random() * 10000000000).toString();
    let session: IntegrationSession | null = null;
    let isOver = false;
    let endStart = () => {};

    try {
      const version = this.configService.get<Typebot>('TYPEBOT').API_VERSION;
      let url: string;
      let reqData: {};
      if (version === 'latest') {
        url = `${data.url}/api/v1/typebots/${data.typebot}/startChat`;

        reqData = {
          prefilledVariables: {
            ...data.prefilledVariables,
            remoteJid: data.remoteJid,
            pushName: data.pushName || data.prefilledVariables?.pushName || '',
            instanceName: instance.name,
            serverUrl: this.configService.get<HttpServer>('SERVER').URL,
            apiKey: this.tokenForBot(instance),
            ownerJid: instance.number,
          },
        };
      } else {
        url = `${data.url}/api/v1/sendMessage`;

        reqData = {
          startParams: {
            publicId: data.typebot,
            prefilledVariables: {
              ...data.prefilledVariables,
              remoteJid: data.remoteJid,
              pushName: data.pushName || data.prefilledVariables?.pushName || '',
              instanceName: instance.name,
              serverUrl: this.configService.get<HttpServer>('SERVER').URL,
              apiKey: this.tokenForBot(instance),
              ownerJid: instance.number,
            },
          },
        };
      }
      // Stored before asking, so that the owner can pause the conversation while the flow starts.
      session = await this.prismaRepository.integrationSession.create({
        data: {
          remoteJid: data.remoteJid,
          pushName: data.pushName || '',
          sessionId: `${id}-`,
          status: 'opened',
          parameters: {
            ...data.prefilledVariables,
            remoteJid: data.remoteJid,
            pushName: data.pushName || '',
            instanceName: instance.name,
            serverUrl: this.configService.get<HttpServer>('SERVER').URL,
            ownerJid: instance.number,
          },
          awaitUser: false,
          botId: data.botId,
          type: 'typebot',
          Instance: {
            connect: {
              id: instance.id,
            },
          },
        },
      });

      const { id: startId } = session;
      const start = new Promise<boolean>((resolve) => {
        endStart = () => {
          this.starts.delete(startId);
          resolve(isOver);
        };
      });
      this.starts.set(startId, start);

      const request = await axios.post(url, reqData, botRequest());

      if (request?.data?.sessionId) {
        const sessionId = `${id}-${request.data.sessionId}`;
        await this.keepSession(session, { sessionId });
        session.sessionId = sessionId;
      } else {
        // A paused one stays, and keeps the messages of the flow from being sent.
        isOver = await this.forgetStart(session);
        if (isOver) session = null;
      }

      const typebotData = {
        remoteJid: data.remoteJid,
        status: 'opened',
        session,
      };
      this.waMonitor.waInstances[instance.name].sendDataWebhook(Events.TYPEBOT_CHANGE_STATUS, typebotData);

      return { ...request.data, session };
    } catch (error) {
      this.logger.error(error);
      if (session) isOver = await this.forgetStart(session);
      return;
    } finally {
      endStart();
    }
  }

  /** Removes the conversation of a flow that did not start, unless the owner paused or ended it meanwhile. */
  private async forgetStart({ id, sessionId }: IntegrationSession): Promise<boolean> {
    const where = { id, sessionId, status: 'opened' as const };
    const { count } = await this.prismaRepository.integrationSession.deleteMany({ where });
    return count > 0;
  }

  /**
   * A message can arrive while the flow of the previous one starts: it goes on in that conversation. It is null when the
   * message has to start another one, and undefined when the owner ended it.
   */
  private async startedSession(session: IntegrationSession): Promise<IntegrationSession | null | undefined> {
    if (session.status !== 'opened' || !session.sessionId.endsWith('-')) return session;

    let timer: ReturnType<typeof setTimeout>;
    const late = new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), START_WAIT_MS)));
    // There is no start to wait for when the server stopped in the middle of it.
    const isOver = await Promise.race([this.starts.get(session.id), late]);
    clearTimeout(timer);

    if (isOver ?? (await this.forgetStart(session))) return null;
    return (await this.prismaRepository.integrationSession.findFirst({ where: { id: session.id } })) ?? undefined;
  }

  /**
   * Send WhatsApp message with complex TypeBot formatting
   */
  public async sendWAMessage(
    instanceDb: Instance,
    session: IntegrationSession | null,
    settings: {
      expire: number;
      keywordFinish: string;
      delayMessage: number;
      unknownMessage: string;
      listeningFromMe: boolean;
      stopBotFromMe: boolean;
      keepOpen: boolean;
    },
    remoteJid: string,
    messages: any,
    input: any,
    clientSideActions: any,
  ) {
    const waInstance = this.waMonitor.waInstances[instanceDb.name];
    await this.processMessages(
      waInstance,
      remoteJid,
      session,
      settings,
      messages,
      input,
      clientSideActions,
      this.applyFormatting.bind(this),
      this.prismaRepository,
    ).catch((err) => {
      this.logger.error(['Erro ao processar mensagens', err]);
    });
  }

  /**
   * Apply rich text formatting for TypeBot messages
   */
  private applyFormatting(element: any): string {
    let text = '';

    if (element.text) {
      text += element.text;
    }

    if (element.children && element.type !== 'a') {
      for (const child of element.children) {
        text += this.applyFormatting(child);
      }
    }

    if (element.type === 'p' && element.type !== 'inline-variable') {
      text = text.trim() + '\n';
    }

    if (element.type === 'inline-variable') {
      text = text.trim();
    }

    if (element.type === 'ol') {
      text =
        '\n' +
        text
          .split('\n')
          .map((line, index) => (line ? `${index + 1}. ${line}` : ''))
          .join('\n');
    }

    if (element.type === 'li') {
      text = text
        .split('\n')
        .map((line) => (line ? `  ${line}` : ''))
        .join('\n');
    }

    let formats = '';

    if (element.bold) {
      formats += '*';
    }

    if (element.italic) {
      formats += '_';
    }

    if (element.underline) {
      formats += '~';
    }

    let formattedText = `${formats}${text}${formats.split('').reverse().join('')}`;

    if (element.url) {
      formattedText = element.children[0]?.text ? `[${formattedText}]\n(${element.url})` : `${element.url}`;
    }

    return formattedText;
  }

  /**
   * Process TypeBot messages with full feature support
   */
  private async processMessages(
    instance: any,
    remoteJid: string,
    session: IntegrationSession | null,
    settings: {
      expire: number;
      keywordFinish: string;
      delayMessage: number;
      unknownMessage: string;
      listeningFromMe: boolean;
      stopBotFromMe: boolean;
      keepOpen: boolean;
    },
    messages: any,
    input: any,
    clientSideActions: any,
    applyFormatting: any,
    prismaRepository: PrismaRepository,
  ) {
    // Helper function to find wait time
    const findItemAndGetSecondsToWait = (array: any[], targetId: string) => {
      if (!array) return null;

      for (const item of array) {
        if (item.lastBubbleBlockId === targetId) {
          return item.wait?.secondsToWaitFor;
        }
      }
      return null;
    };

    for (const message of messages) {
      if (!(await this.canStillAnswer(session))) return;

      if (message.type === 'text') {
        let formattedText = '';

        for (const richText of message.content.richText) {
          for (const element of richText.children) {
            formattedText += applyFormatting(element);
          }
          formattedText += '\n';
        }

        formattedText = formattedText.replace(/\*\*/g, '').replace(/__/, '').replace(/~~/, '').replace(/\n$/, '');

        formattedText = formattedText.replace(/\n$/, '');

        if (formattedText.includes('[list]')) {
          await this.sendOrSkip(instance, () => this.processListMessage(instance, formattedText, remoteJid));
        } else if (formattedText.includes('[buttons]')) {
          await this.sendOrSkip(instance, () => this.processButtonMessage(instance, formattedText, remoteJid));
        } else {
          await this.sendMessageWhatsApp(instance, remoteJid, formattedText, settings, true, session);
        }

        sendTelemetry('/message/sendText');
      }

      if (message.type === 'image') {
        await this.sendOrSkip(instance, () =>
          instance.mediaMessage(
            {
              number: remoteJid,
              delay: settings?.delayMessage || 1000,
              mediatype: 'image',
              media: message.content.url,
            },
            null,
            false,
          ),
        );

        sendTelemetry('/message/sendMedia');
      }

      if (message.type === 'video') {
        await this.sendOrSkip(instance, () =>
          instance.mediaMessage(
            {
              number: remoteJid,
              delay: settings?.delayMessage || 1000,
              mediatype: 'video',
              media: message.content.url,
            },
            null,
            false,
          ),
        );

        sendTelemetry('/message/sendMedia');
      }

      if (message.type === 'audio') {
        await this.sendOrSkip(instance, () =>
          instance.audioWhatsapp(
            {
              number: remoteJid,
              delay: settings?.delayMessage || 1000,
              encoding: true,
              audio: message.content.url,
            },
            false,
          ),
        );

        sendTelemetry('/message/sendWhatsAppAudio');
      }

      if (message.type === 'file' || message.type === 'embed') {
        const content = message.content as { url?: string; name?: string } | undefined;
        if (!content?.url) {
          sendTelemetry('/message/sendMediaMissingUrl');
          return;
        }

        const mediaUrl = content.url;
        const mediaType = this.getMediaType(mediaUrl);

        let fileName = content.name;
        if (!fileName) {
          try {
            const urlObj = new URL(mediaUrl);
            const path = urlObj.pathname || '';
            const candidate = path.split('/').pop() || '';
            if (candidate && candidate.includes('.')) {
              fileName = candidate;
            }
          } catch {
            // Ignore URL parsing failures
          }

          if (!fileName) {
            fileName = mediaType && mediaType !== 'document' ? `media.${mediaType}` : 'attachment';
          }
        }

        if (mediaType === 'audio') {
          await this.sendOrSkip(instance, () =>
            instance.audioWhatsapp(
              {
                number: remoteJid,
                delay: settings?.delayMessage || 1000,
                encoding: true,
                audio: mediaUrl,
              },
              false,
            ),
          );
        } else {
          await this.sendOrSkip(instance, () =>
            instance.mediaMessage(
              {
                number: remoteJid,
                delay: settings?.delayMessage || 1000,
                mediatype: mediaType || 'document',
                media: mediaUrl,
                fileName,
              },
              null,
              false,
            ),
          );
        }
        sendTelemetry('/message/sendMedia');
      }

      const wait = findItemAndGetSecondsToWait(clientSideActions, message.id);

      if (wait) {
        await new Promise((resolve) => setTimeout(resolve, wait * 1000));
      }
    }

    if (!(await this.canStillAnswer(session))) return;

    // Process input choices
    if (input) {
      if (input.type === 'choice input') {
        let formattedText = '';

        const items = input.items;

        for (const item of items) {
          formattedText += `▶️ ${item.content}\n`;
        }

        formattedText = formattedText.replace(/\n$/, '');

        if (formattedText.includes('[list]')) {
          await this.sendOrSkip(instance, () => this.processListMessage(instance, formattedText, remoteJid));
        } else if (formattedText.includes('[buttons]')) {
          await this.sendOrSkip(instance, () => this.processButtonMessage(instance, formattedText, remoteJid));
        } else {
          await this.sendMessageWhatsApp(instance, remoteJid, formattedText, settings, true, session);
        }

        sendTelemetry('/message/sendText');
      }

      // Started without a session: there is no conversation to note anything in.
      if (session) await this.keepSession(session, { awaitUser: true });
    } else if (session) {
      const statusChange = settings?.keepOpen ? 'closed' : 'delete';
      // Paused or ended through the API while the flow gave its last messages: it stays so.
      const where = { id: session.id, status: 'opened' as const };
      const { count } = settings?.keepOpen
        ? await prismaRepository.integrationSession.updateMany({ where, data: { status: 'closed' } })
        : await prismaRepository.integrationSession.deleteMany({ where });
      if (!count) return;

      const typebotData = {
        remoteJid,
        status: statusChange,
        session,
      };
      instance.sendDataWebhook(Events.TYPEBOT_CHANGE_STATUS, typebotData);
    }
  }

  /**
   * Process list messages for WhatsApp
   */
  private async processListMessage(instance: any, formattedText: string, remoteJid: string) {
    const listJson = {
      number: remoteJid,
      title: '',
      description: '',
      buttonText: '',
      footerText: '',
      sections: [],
    };

    const part = (open: string, close: string) => between(formattedText, open, close)?.trim() ?? '';
    listJson.title = part('[title]', '[description]');
    listJson.description = part('[description]', '[buttonText]');
    listJson.buttonText = part('[buttonText]', '[footerText]');
    listJson.footerText = part('[footerText]', '[menu]');

    const menu = between(formattedText, '[menu]', '[/menu]') ?? '';
    for (const section of pieces(menu, '[section]', /\[\/?section\]/)) {
      listJson.sections.push({
        title: field(section, 'title'),
        rows: Array.from(pieces(section, '[row]', /\[\/?row\]/), (row) => ({
          title: field(row, 'title'),
          description: field(row, 'description'),
          rowId: field(row, 'rowId'),
        })),
      });
    }

    await instance.listMessage(listJson);
  }

  /**
   * Process button messages for WhatsApp
   */
  private async processButtonMessage(instance: any, formattedText: string, remoteJid: string) {
    const buttonJson = {
      number: remoteJid,
      thumbnailUrl: undefined,
      title: '',
      description: '',
      footer: '',
      buttons: [],
    };

    const part = (open: string, close: string | RegExp) => between(formattedText, open, close)?.trim();
    buttonJson.thumbnailUrl = part('[thumbnailUrl]', '[title]');
    buttonJson.title = part('[title]', '[description]') ?? '';
    buttonJson.description = part('[description]', '[footer]') ?? '';
    buttonJson.footer = part('[footer]', BUTTON_START) ?? '';

    for (const [type, fields] of Object.entries(BUTTON_FIELDS)) {
      for (const content of pieces(formattedText, `[${type}]`, BUTTON_START, true)) {
        const button: any = { type };
        for (const [name, mark] of Object.entries(fields)) button[name] = field(content.trim(), mark);
        buttonJson.buttons.push(button);
      }
    }

    await instance.buttonMessage(buttonJson);
  }

  /**
   * Original TypeBot processing method with full functionality
   */
  /** `false` if a new conversation could not start. Whoever wrote is not told. */
  public async processTypebot(
    waInstance: any,
    remoteJid: string,
    msg: Message,
    session: IntegrationSession,
    findTypebot: TypebotModel,
    url: string,
    expire: number,
    typebot: string,
    keywordFinish: string,
    delayMessage: number,
    unknownMessage: string,
    listeningFromMe: boolean,
    stopBotFromMe: boolean,
    keepOpen: boolean,
    content: string,
    prefilledVariables?: any,
  ): Promise<false | void> {
    // Get the database instance record
    const instance = await this.prismaRepository.instance.findFirst({
      where: {
        name: waInstance.instanceName,
      },
    });

    if (!instance) {
      this.logger.error('Instance not found in database');
      return;
    }

    // The audios are transcribed if OpenAI service is available. The account itself downloads them, through its proxy.
    const transcribed = async () =>
      (await this.withTranscriptions(content, msg, (audio) => this.openaiService.speechToText(audio, waInstance))).text;

    if (session) session = await this.startedSession(session);
    if (session === undefined || (session && session.status !== 'opened')) {
      return;
    }

    // Handle session expiration
    if (session && expire && expire > 0) {
      const now = Date.now();
      const sessionUpdatedAt = new Date(session.updatedAt).getTime();
      const diff = now - sessionUpdatedAt;
      const diffInMinutes = Math.floor(diff / 1000 / 60);

      if (diffInMinutes > expire) {
        if (keepOpen) {
          await this.prismaRepository.integrationSession.update({
            where: {
              id: session.id,
            },
            data: {
              status: 'closed',
            },
          });
        } else {
          await this.prismaRepository.integrationSession.deleteMany({
            where: {
              botId: findTypebot.id,
              remoteJid: remoteJid,
            },
          });
        }

        const data = await this.createNewSession(instance, {
          enabled: findTypebot?.enabled,
          url: url,
          typebot: typebot,
          expire: expire,
          keywordFinish: keywordFinish,
          delayMessage: delayMessage,
          unknownMessage: unknownMessage,
          listeningFromMe: listeningFromMe,
          remoteJid: remoteJid,
          pushName: msg.pushName,
          botId: findTypebot.id,
          prefilledVariables: prefilledVariables,
        });

        if (!data) return;
        if (data.session) {
          session = data.session;
        }

        if (!data?.messages || data.messages.length === 0) {
          if (!content) {
            if (unknownMessage) {
              await this.sendMessageWhatsApp(
                waInstance,
                remoteJid,
                unknownMessage,
                {
                  delayMessage,
                  expire,
                  keywordFinish,
                  listeningFromMe,
                  stopBotFromMe,
                  keepOpen,
                  unknownMessage,
                },
                true,
                session,
              );
              sendTelemetry('/message/sendText');
            }
            return;
          }

          if (keywordFinish && content.toLowerCase() === keywordFinish.toLowerCase()) {
            let statusChange = 'closed';
            if (keepOpen) {
              await this.prismaRepository.integrationSession.update({
                where: {
                  id: session.id,
                },
                data: {
                  status: 'closed',
                },
              });
            } else {
              statusChange = 'delete';
              await this.prismaRepository.integrationSession.deleteMany({
                where: {
                  botId: findTypebot.id,
                  remoteJid: remoteJid,
                },
              });
            }

            const typebotData = {
              remoteJid: remoteJid,
              status: statusChange,
              session,
            };
            waInstance.sendDataWebhook(Events.TYPEBOT_CHANGE_STATUS, typebotData);

            return;
          }

          try {
            const version = this.configService.get<Typebot>('TYPEBOT').API_VERSION;
            let urlTypebot: string;
            let reqData: {};
            if (version === 'latest') {
              urlTypebot = `${url}/api/v1/sessions/${data?.sessionId}/continueChat`;
              reqData = {
                message: await transcribed(),
              };
            } else {
              urlTypebot = `${url}/api/v1/sendMessage`;
              reqData = {
                message: await transcribed(),
                sessionId: data?.sessionId,
              };
            }

            const request = await axios.post(urlTypebot, reqData, botRequest());

            await this.sendWAMessage(
              instance,
              session,
              {
                expire: expire,
                keywordFinish: keywordFinish,
                delayMessage: delayMessage,
                unknownMessage: unknownMessage,
                listeningFromMe: listeningFromMe,
                stopBotFromMe: stopBotFromMe,
                keepOpen: keepOpen,
              },
              remoteJid,
              request?.data?.messages,
              request?.data?.input,
              request?.data?.clientSideActions,
            );
          } catch (error) {
            this.logger.error(error);
            return;
          }
        }

        if (data?.messages && data.messages.length > 0) {
          await this.sendWAMessage(
            instance,
            session,
            {
              expire: expire,
              keywordFinish: keywordFinish,
              delayMessage: delayMessage,
              unknownMessage: unknownMessage,
              listeningFromMe: listeningFromMe,
              stopBotFromMe: stopBotFromMe,
              keepOpen: keepOpen,
            },
            remoteJid,
            data.messages,
            data.input,
            data.clientSideActions,
          );
        }

        return;
      }
    }

    // Handle new sessions
    if (!session) {
      const data = await this.createNewSession(instance, {
        enabled: findTypebot?.enabled,
        url: url,
        typebot: typebot,
        expire: expire,
        keywordFinish: keywordFinish,
        delayMessage: delayMessage,
        unknownMessage: unknownMessage,
        listeningFromMe: listeningFromMe,
        remoteJid: remoteJid,
        pushName: msg?.pushName,
        botId: findTypebot.id,
        prefilledVariables: prefilledVariables,
      });

      if (!data) return false;
      if (data.session) {
        session = data.session;
      }

      if (data?.messages && data.messages.length > 0) {
        await this.sendWAMessage(
          instance,
          session,
          {
            expire: expire,
            keywordFinish: keywordFinish,
            delayMessage: delayMessage,
            unknownMessage: unknownMessage,
            listeningFromMe: listeningFromMe,
            stopBotFromMe: stopBotFromMe,
            keepOpen: keepOpen,
          },
          remoteJid,
          data.messages,
          data.input,
          data.clientSideActions,
        );
      }

      if (!data?.messages || data.messages.length === 0) {
        if (!content) {
          if (unknownMessage) {
            await this.sendMessageWhatsApp(
              waInstance,
              remoteJid,
              unknownMessage,
              {
                delayMessage,
                expire,
                keywordFinish,
                listeningFromMe,
                stopBotFromMe,
                keepOpen,
                unknownMessage,
              },
              true,
              session,
            );
            sendTelemetry('/message/sendText');
          }
          return;
        }

        if (keywordFinish && content.toLowerCase() === keywordFinish.toLowerCase()) {
          let statusChange = 'closed';
          if (keepOpen) {
            await this.prismaRepository.integrationSession.update({
              where: {
                id: session.id,
              },
              data: {
                status: 'closed',
              },
            });
          } else {
            statusChange = 'delete';
            await this.prismaRepository.integrationSession.deleteMany({
              where: {
                botId: findTypebot.id,
                remoteJid: remoteJid,
              },
            });
          }

          const typebotData = {
            remoteJid: remoteJid,
            status: statusChange,
            session,
          };
          waInstance.sendDataWebhook(Events.TYPEBOT_CHANGE_STATUS, typebotData);

          return;
        }

        let request: any;
        try {
          const version = this.configService.get<Typebot>('TYPEBOT').API_VERSION;
          let urlTypebot: string;
          let reqData: {};
          if (version === 'latest') {
            urlTypebot = `${url}/api/v1/sessions/${data?.sessionId}/continueChat`;
            reqData = {
              message: await transcribed(),
            };
          } else {
            urlTypebot = `${url}/api/v1/sendMessage`;
            reqData = {
              message: await transcribed(),
              sessionId: data?.sessionId,
            };
          }
          request = await axios.post(urlTypebot, reqData, botRequest());

          await this.sendWAMessage(
            instance,
            session,
            {
              expire: expire,
              keywordFinish: keywordFinish,
              delayMessage: delayMessage,
              unknownMessage: unknownMessage,
              listeningFromMe: listeningFromMe,
              stopBotFromMe: stopBotFromMe,
              keepOpen: keepOpen,
            },
            remoteJid,
            request?.data?.messages,
            request?.data?.input,
            request?.data?.clientSideActions,
          );
        } catch (error) {
          this.logger.error(error);
          return;
        }
      }
      return;
    }

    // Update existing session
    await this.prismaRepository.integrationSession.update({
      where: {
        id: session.id,
      },
      data: {
        awaitUser: false,
      },
    });

    if (!content) {
      if (unknownMessage) {
        await this.sendMessageWhatsApp(
          waInstance,
          remoteJid,
          unknownMessage,
          {
            delayMessage,
            expire,
            keywordFinish,
            listeningFromMe,
            stopBotFromMe,
            keepOpen,
            unknownMessage,
          },
          true,
          session,
        );
        sendTelemetry('/message/sendText');
      }
      return;
    }

    if (keywordFinish && content.toLowerCase() === keywordFinish.toLowerCase()) {
      let statusChange = 'closed';
      if (keepOpen) {
        await this.prismaRepository.integrationSession.update({
          where: {
            id: session.id,
          },
          data: {
            status: 'closed',
          },
        });
      } else {
        statusChange = 'delete';
        await this.prismaRepository.integrationSession.deleteMany({
          where: {
            botId: findTypebot.id,
            remoteJid: remoteJid,
          },
        });
      }

      const typebotData = {
        remoteJid: remoteJid,
        status: statusChange,
        session,
      };

      waInstance.sendDataWebhook(Events.TYPEBOT_CHANGE_STATUS, typebotData);

      return;
    }

    // Continue existing chat
    const version = this.configService.get<Typebot>('TYPEBOT').API_VERSION;
    let urlTypebot: string;
    let reqData: { message: string; sessionId?: string };
    if (version === 'latest') {
      urlTypebot = `${url}/api/v1/sessions/${session.sessionId.split('-')[1]}/continueChat`;
      reqData = {
        message: await transcribed(),
      };
    } else {
      urlTypebot = `${url}/api/v1/sendMessage`;
      reqData = {
        message: await transcribed(),
        sessionId: session.sessionId.split('-')[1],
      };
    }

    const request = await axios.post(urlTypebot, reqData, botRequest());

    await this.sendWAMessage(
      instance,
      session,
      {
        expire: expire,
        keywordFinish: keywordFinish,
        delayMessage: delayMessage,
        unknownMessage: unknownMessage,
        listeningFromMe: listeningFromMe,
        stopBotFromMe: stopBotFromMe,
        keepOpen: keepOpen,
      },
      remoteJid,
      request?.data?.messages,
      request?.data?.input,
      request?.data?.clientSideActions,
    );

    return;
  }
}
