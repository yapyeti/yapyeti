// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { downloadMessageMedia } from '@api/integrations/channel/whatsapp/helpers/incomingMedia.helper';
import { PrismaRepository } from '@api/repository/repository.service';
import { WAMonitoringService } from '@api/services/monitor.service';
import { ConfigService, Language, Openai as OpenaiConfig } from '@config/env.config';
import { IntegrationSession, OpenaiBot, OpenaiSetting } from '@prisma/client';
import { botRequest, mediaRequest } from '@utils/outboundHttp';
import { storedMediaAgents } from '@utils/publicHttpAgents';
import { sendTelemetry } from '@utils/sendTelemetry';
import axios from 'axios';
import { isURL } from 'class-validator';
import FormData from 'form-data';
import OpenAI from 'openai';

import { BaseChatbotService } from '../../base-chatbot.service';

/**
 * OpenAI service that extends the common BaseChatbotService
 * Handles both Assistant API and ChatCompletion API
 */
export class OpenaiService extends BaseChatbotService<OpenaiBot, OpenaiSetting> {
  protected client: OpenAI;

  constructor(waMonitor: WAMonitoringService, prismaRepository: PrismaRepository, configService: ConfigService) {
    super(waMonitor, prismaRepository, 'OpenaiService', configService);
  }

  /**
   * Return the bot type for OpenAI
   */
  protected getBotType(): string {
    return 'openai';
  }

  /**
   * Initialize the OpenAI client with the provided API key
   */
  protected initClient(apiKey: string) {
    this.client = new OpenAI({ apiKey });
    return this.client;
  }

  /**
   * Process a message based on the bot type (assistant or chat completion)
   */
  public async process(...args: Parameters<OpenaiService['processMessage']>): Promise<void> {
    // Two instances can be answered at once and each one brings its own key, so the client belongs to the call.
    const call: OpenaiService = Object.create(this);
    return call.processMessage(...args);
  }

  protected async processMessage(
    instance: any,
    remoteJid: string,
    openaiBot: OpenaiBot,
    session: IntegrationSession,
    settings: OpenaiSetting,
    content: string,
    pushName?: string,
    msg?: any,
  ): Promise<void> {
    try {
      if (session?.status === 'paused') return;

      session = await this.endIfExpired(session, settings);

      this.logger.log(`Starting process for remoteJid: ${remoteJid}, bot type: ${openaiBot.botType}`);

      const creds = await this.prismaRepository.openaiCreds.findFirst({
        where: { id: openaiBot.openaiCredsId, instanceId: openaiBot.instanceId },
      });

      if (!creds) {
        this.logger.error(`OpenAI credentials not found. CredsId: ${openaiBot.openaiCredsId}`);
        return;
      }

      this.initClient(creds.apiKey);

      const { text, unheard } = await this.withTranscriptions(
        content,
        msg,
        (audio) => this.speechToText(audio, instance),
        '',
      );
      content = text;

      // Without a conversation yet, nothing else tells that this answer was stopped meanwhile.
      if (msg?.stopped?.aborted) return;

      if (unheard.length) {
        await this.sendMessageWhatsApp(
          instance,
          remoteJid,
          "Sorry, I couldn't transcribe your audio message. Could you please type your message instead?",
          settings,
          true,
          session ?? { stopped: msg?.stopped },
        );
        for (const mark of unheard) content = content.replace(mark, '').trim();
        if (!content) return;
      }

      // Handle keyword finish
      const keywordFinish = settings?.keywordFinish || '';
      const normalizedContent = content.toLowerCase().trim();
      if (keywordFinish.length > 0 && normalizedContent === keywordFinish.toLowerCase()) {
        if (settings?.keepOpen) {
          await this.prismaRepository.integrationSession.update({
            where: {
              id: session.id,
            },
            data: {
              status: 'closed',
            },
          });
        } else {
          await this.prismaRepository.integrationSession.delete({
            where: {
              id: session.id,
            },
          });
        }

        await sendTelemetry('/openai/session/finish');
        return;
      }

      // If session is new or doesn't exist
      if (!session) {
        const data = {
          remoteJid,
          pushName,
          botId: openaiBot.id,
        };

        const createSession = await this.createNewSession(
          { instanceName: instance.instanceName, instanceId: instance.instanceId },
          data,
          this.getBotType(),
        );

        // Stopped while it was being opened, when there was nothing to close yet.
        if (msg?.stopped?.aborted) {
          await this.prismaRepository.integrationSession.deleteMany({ where: { id: createSession.session.id } });
          return;
        }

        await this.initNewSession(
          instance,
          remoteJid,
          openaiBot,
          settings,
          createSession.session,
          content,
          pushName,
          msg,
        );

        await sendTelemetry('/openai/session/start');
        return;
      }

      // Process with the appropriate API based on bot type
      await this.sendMessageToBot(instance, session, settings, openaiBot, remoteJid, pushName || '', content, msg);
    } catch (error) {
      this.logger.error(`Error in process: ${error.message}`);
      return;
    }
  }

  /**
   * Send message to OpenAI - this handles both Assistant API and ChatCompletion API
   */
  protected async sendMessageToBot(
    instance: any,
    session: IntegrationSession,
    settings: OpenaiSetting,
    openaiBot: OpenaiBot,
    remoteJid: string,
    pushName: string,
    content: string,
    msg?: any,
  ): Promise<void> {
    this.logger.log(`Sending message to bot for remoteJid: ${remoteJid}, bot type: ${openaiBot.botType}`);

    if (!this.client) {
      this.logger.log('Client not initialized, initializing now');
      const creds = await this.prismaRepository.openaiCreds.findFirst({
        where: { id: openaiBot.openaiCredsId, instanceId: openaiBot.instanceId },
      });

      if (!creds) {
        this.logger.error(`OpenAI credentials not found in sendMessageToBot. CredsId: ${openaiBot.openaiCredsId}`);
        return;
      }

      this.initClient(creds.apiKey);
    }

    try {
      let message: string;

      // Handle different bot types
      if (openaiBot.botType === 'assistant') {
        this.logger.log('Processing with Assistant API');
        message = await this.processAssistantMessage(
          instance,
          session,
          openaiBot,
          remoteJid,
          pushName,
          false, // Not fromMe
          content,
          msg,
        );
      } else {
        this.logger.log('Processing with ChatCompletion API');
        message = await this.processChatCompletionMessage(instance, openaiBot, remoteJid, content, msg);
      }

      this.logger.log('Got response from OpenAI');

      // Send the response
      if (message) {
        this.logger.log('Sending message to WhatsApp');
        await this.sendMessageWhatsApp(instance, remoteJid, message, settings, true, session);
      } else {
        this.logger.error('No message to send to WhatsApp');
      }

      await this.keepSession(session, { awaitUser: true });
    } catch (error) {
      this.logger.error(`Error in sendMessageToBot: ${error.message}`);
      return;
    }
  }

  /**
   * Process message using the OpenAI Assistant API
   */
  private async processAssistantMessage(
    instance: any,
    session: IntegrationSession,
    openaiBot: OpenaiBot,
    remoteJid: string,
    pushName: string,
    fromMe: boolean,
    content: string,
    msg?: any,
  ): Promise<string> {
    const messageData: any = {
      role: fromMe ? 'assistant' : 'user',
      content: [{ type: 'text', text: content }],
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
          messageData.content = [
            { type: 'text', text: this.textWithImage(content, image) },
            { type: 'image_url', image_url: { url: mediaBase64 } },
          ];
        }
      } else {
        const id = this.imageId(image);

        messageData.content = [
          { type: 'text', text: this.textWithImage(content, image) },
          ...(id ? [{ type: 'image_url', image_url: { url: id } }] : []),
        ];
      }
    }

    // Get thread ID from session or create new thread
    let threadId = session.sessionId;

    // Create a new thread if one doesn't exist or invalid format
    if (!threadId || threadId === remoteJid) {
      const newThread = await this.client.beta.threads.create();
      threadId = newThread.id;

      // Save the new thread ID to the session
      await this.prismaRepository.integrationSession.updateMany({
        where: {
          id: session.id,
        },
        data: {
          sessionId: threadId,
        },
      });
      this.logger.log(`Created new thread ID: ${threadId} for session: ${session.id}`);
    }

    // Add message to thread
    await this.client.beta.threads.messages.create(threadId, messageData);

    if (fromMe) {
      sendTelemetry('/message/sendText');
      return '';
    }

    // Run the assistant
    const runAssistant = await this.client.beta.threads.runs.create(threadId, {
      assistant_id: openaiBot.assistantId,
    });

    // Wait for the assistant to complete
    const response = await this.whileTyping(instance, remoteJid, () =>
      this.getAIResponse(threadId, runAssistant.id, openaiBot.functionUrl, remoteJid, pushName),
    );

    if (!response) {
      await this.keepSession(session, { awaitUser: true, sessionId: threadId });
      return '';
    }

    // Extract the response text safely with type checking
    let responseText = "I couldn't generate a proper response. Please try again.";
    try {
      const messages = response?.data || [];
      if (messages.length > 0) {
        const messageContent = messages[0]?.content || [];
        if (messageContent.length > 0) {
          const textContent = messageContent[0];
          if (textContent && 'text' in textContent && textContent.text && 'value' in textContent.text) {
            responseText = textContent.text.value;
          }
        }
      }
    } catch (error) {
      this.logger.error(`Error extracting response text: ${error}`);
    }

    // Update session with the thread ID to ensure continuity
    await this.keepSession(session, { awaitUser: true, sessionId: threadId });

    // Return fallback message if unable to extract text
    return responseText;
  }

  /**
   * Process message using the OpenAI ChatCompletion API
   */
  private async processChatCompletionMessage(
    instance: any,
    openaiBot: OpenaiBot,
    remoteJid: string,
    content: string,
    msg?: any,
  ): Promise<string> {
    this.logger.log('Starting processChatCompletionMessage');

    // Check if client is initialized
    if (!this.client) {
      this.logger.log('Client not initialized in processChatCompletionMessage, initializing now');
      const creds = await this.prismaRepository.openaiCreds.findFirst({
        where: { id: openaiBot.openaiCredsId, instanceId: openaiBot.instanceId },
      });

      if (!creds) {
        this.logger.error(`OpenAI credentials not found. CredsId: ${openaiBot.openaiCredsId}`);
        return '';
      }

      this.initClient(creds.apiKey);
    }

    // Check if model is defined
    if (!openaiBot.model) {
      this.logger.error('OpenAI model not defined');
      return '';
    }

    this.logger.log(`Using model: ${openaiBot.model}, max tokens: ${openaiBot.maxTokens || 500}`);

    // Get existing conversation history from the session
    const session = await this.prismaRepository.integrationSession.findFirst({
      where: {
        remoteJid,
        botId: openaiBot.id,
        status: 'opened',
      },
    });

    let conversationHistory = [];

    if (session && session.context) {
      try {
        const sessionData =
          typeof session.context === 'string' ? JSON.parse(session.context as string) : session.context;

        conversationHistory = sessionData.history || [];
        this.logger.log(`Retrieved conversation history from session, ${conversationHistory.length} messages`);
      } catch (error) {
        this.logger.error(`Error parsing session context: ${error.message}`);
        // Continue with empty history if we can't parse the session data
        conversationHistory = [];
      }
    }

    // Prepare system messages
    const systemMessages: any = openaiBot.systemMessages || [];
    const messagesSystem: any[] = systemMessages.map((message) => {
      return {
        role: 'system',
        content: message,
      };
    });

    // Prepare assistant messages
    const assistantMessages: any = openaiBot.assistantMessages || [];
    const messagesAssistant: any[] = assistantMessages.map((message) => {
      return {
        role: 'assistant',
        content: message,
      };
    });

    // Prepare user messages
    const userMessages: any = openaiBot.userMessages || [];
    const messagesUser: any[] = userMessages.map((message) => {
      return {
        role: 'user',
        content: message,
      };
    });

    // Prepare current message
    const messageData: any = {
      role: 'user',
      content: [{ type: 'text', text: content }],
    };

    // Handle image messages
    const image = this.imageOf(msg);
    if (image) {
      this.logger.log('Found image message');
      if (image.message.mediaUrl || image.message.base64) {
        messageData.content = [
          { type: 'text', text: this.textWithImage(content, image) },
          { type: 'image_url', image_url: { url: image.message.base64 || image.message.mediaUrl } },
        ];
      } else {
        const id = this.imageId(image);

        messageData.content = [
          { type: 'text', text: this.textWithImage(content, image) },
          ...(id ? [{ type: 'image_url', image_url: { url: id } }] : []),
        ];
      }
    }

    // Combine all messages: system messages, pre-defined messages, conversation history, and current message
    const messages: any[] = [
      ...messagesSystem,
      ...messagesAssistant,
      ...messagesUser,
      ...conversationHistory,
      messageData,
    ];

    // Send the request to OpenAI
    try {
      this.logger.log('Sending request to OpenAI API');
      const completions = await this.whileTyping(instance, remoteJid, () =>
        this.client.chat.completions.create({
          model: openaiBot.model,
          messages: messages,
          max_tokens: openaiBot.maxTokens || 500, // Add default if maxTokens is missing
        }),
      );

      const responseContent = completions.choices[0].message.content;
      this.logger.log('Received response from OpenAI');

      // Add the current exchange to the conversation history and update the session
      conversationHistory.push(messageData);
      conversationHistory.push({
        role: 'assistant',
        content: responseContent,
      });

      // Limit history length to avoid token limits (keep last 10 messages)
      if (conversationHistory.length > 10) {
        conversationHistory = conversationHistory.slice(conversationHistory.length - 10);
      }

      // Save the updated conversation history to the session, which can be gone by now
      if (session) {
        await this.prismaRepository.integrationSession.updateMany({
          where: { id: session.id },
          data: {
            context: JSON.stringify({
              history: conversationHistory,
            }),
          },
        });
        this.logger.log(`Updated session with conversation history, now ${conversationHistory.length} messages`);
      }

      return responseContent;
    } catch (error) {
      this.logger.error(`Error calling OpenAI: ${error.message}`);
      if (error.response) {
        this.logger.error(`API Response status: ${error.response.status}`);
      }
      // The contact gets nothing: the reason is about the account of the owner.
      return '';
    }
  }

  /**
   * Wait for and retrieve the AI response
   */
  private async getAIResponse(
    threadId: string,
    runId: string,
    functionUrl: string | null,
    remoteJid: string,
    pushName: string,
  ) {
    let status = await this.client.beta.threads.runs.retrieve(runId, { thread_id: threadId });

    let maxRetries = 60; // 1 minute with 1s intervals
    const checkInterval = 1000; // 1 second

    while (
      status.status !== 'completed' &&
      status.status !== 'failed' &&
      status.status !== 'cancelled' &&
      status.status !== 'expired' &&
      maxRetries > 0
    ) {
      await new Promise((resolve) => setTimeout(resolve, checkInterval));
      status = await this.client.beta.threads.runs.retrieve(runId, { thread_id: threadId });

      // Handle tool calls
      if (status.status === 'requires_action' && status.required_action?.type === 'submit_tool_outputs') {
        const toolCalls = status.required_action.submit_tool_outputs.tool_calls;
        const toolOutputs = [];

        for (const toolCall of toolCalls) {
          if (functionUrl) {
            try {
              const payloadData = JSON.parse(toolCall.function.arguments);

              // Add context
              payloadData.remoteJid = remoteJid;
              payloadData.pushName = pushName;

              const response = await axios.post(
                functionUrl,
                { functionName: toolCall.function.name, functionArguments: payloadData },
                botRequest(),
              );

              toolOutputs.push({
                tool_call_id: toolCall.id,
                output: JSON.stringify(response.data),
              });
            } catch (error) {
              this.logger.error(`Error calling function: ${error}`);
              toolOutputs.push({
                tool_call_id: toolCall.id,
                output: JSON.stringify({ error: 'Function call failed' }),
              });
            }
          } else {
            toolOutputs.push({
              tool_call_id: toolCall.id,
              output: JSON.stringify({ error: 'No function URL configured' }),
            });
          }
        }

        await this.client.beta.threads.runs.submitToolOutputs(runId, {
          thread_id: threadId,
          tool_outputs: toolOutputs,
        });
      }

      maxRetries--;
    }

    if (status.status === 'completed') {
      const messages = await this.client.beta.threads.messages.list(threadId);
      return messages;
    } else {
      this.logger.error(`Assistant run failed with status: ${status.status}`);
      return null;
    }
  }

  /**
   * Implementation of speech-to-text transcription for audio messages
   */
  public async speechToText(msg: any, instance: any): Promise<string | null> {
    // Typebot passes the database row, which has "id". Without an id Prisma would match the settings of any instance.
    const instanceId: string | undefined = instance?.instanceId ?? instance?.id;
    if (!instanceId) throw new Error('Audio transcription needs an instance');

    const settings = await this.prismaRepository.openaiSetting.findFirst({ where: { instanceId } });

    if (!settings) {
      this.logger.error(`OpenAI settings not found. InstanceId: ${instanceId}`);
      return null;
    }

    const creds = await this.prismaRepository.openaiCreds.findFirst({
      where: { id: settings.openaiCredsId, instanceId },
    });

    if (!creds) {
      this.logger.error(`OpenAI credentials not found. CredsId: ${settings.openaiCredsId}`);
      return null;
    }

    let audio: Buffer;

    if (msg.message.mediaUrl) {
      audio = await axios
        .get(msg.message.mediaUrl, {
          responseType: 'arraybuffer',
          ...mediaRequest(storedMediaAgents(msg.message.mediaUrl)),
        })
        .then((response) => {
          return Buffer.from(response.data, 'binary');
        });
    } else if (msg.message.base64) {
      audio = Buffer.from(msg.message.base64, 'base64');
    } else {
      const file = { key: msg.key, message: msg?.message };
      audio = await downloadMessageMedia(
        file,
        instance?.client?.updateMediaMessage,
        undefined,
        await instance?.mediaAgent?.(),
      );
    }

    // In many systems LANGUAGE already holds the list of the user, such as en_US:en. Without one, OpenAI finds it out.
    const [lang] = this.configService
      .get<Language>('LANGUAGE')
      .toLowerCase()
      .split(/[-_.:]/);

    const formData = new FormData();
    formData.append('file', audio, 'audio.ogg');
    formData.append('model', 'whisper-1');
    if (/^[a-z]{2,3}$/.test(lang)) formData.append('language', lang);

    const apiKey = creds?.apiKey || this.configService.get<OpenaiConfig>('OPENAI').API_KEY_GLOBAL;

    const response = await axios.post('https://api.openai.com/v1/audio/transcriptions', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
        Authorization: `Bearer ${apiKey}`,
      },
    });

    return response?.data?.text;
  }
}
