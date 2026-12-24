// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { InstanceDto } from '@api/dto/instance.dto';
import { Options, Quoted, SendAudioDto, SendMediaDto, SendTextDto } from '@api/dto/sendMessage.dto';
import { ChatwootDto } from '@api/integrations/chatbot/chatwoot/dto/chatwoot.dto';
import { postgresClient } from '@api/integrations/chatbot/chatwoot/libs/postgres.client';
import {
  canBe,
  ChatAddress,
  isIgnoredJid,
  isLidJid,
  isPhoneJid,
  phoneVariants,
  withoutDevice,
} from '@api/integrations/chatbot/chatwoot/utils/chat-address';
import { chatwootImport } from '@api/integrations/chatbot/chatwoot/utils/chatwoot-import-helper';
import { PrismaRepository } from '@api/repository/repository.service';
import { CacheService } from '@api/services/cache.service';
import { WAMonitoringService } from '@api/services/monitor.service';
import { Events, Integration } from '@api/types/wa.types';
import { Chatwoot, ConfigService, Database, HttpServer } from '@config/env.config';
import { PRODUCT } from '@config/product.config';
import { BadRequestException } from '@exceptions';
import ChatwootClient, {
  ChatwootAPIConfig,
  contact,
  contact_inboxes,
  conversation,
  conversation_show,
  generic_id,
  inbox,
} from '@figuro/chatwoot-sdk';
import { request as chatwootRequest } from '@figuro/chatwoot-sdk/dist/core/request';
import { Chatwoot as ChatwootModel, Contact as ContactModel, Message as MessageModel } from '@prisma/client';
import { protectChatwootSdk } from '@utils/chatwootSdkHttp';
import i18next from '@utils/i18n';
import { jsonPath } from '@utils/jsonPath';
import { singleStrike } from '@utils/markedText';
import { messageOfId } from '@utils/messageOfId';
import { mysqlKeyIs } from '@utils/mysqlMessageKey';
import { isOneRefused } from '@utils/oneRefused';
import { botRequest, discardBody, mediaRequest } from '@utils/outboundHttp';
import { postgresTable } from '@utils/postgresSchema';
import { publicGet } from '@utils/publicGet';
import { RedactedLogger } from '@utils/redactedLogger';
import { sendTelemetry } from '@utils/sendTelemetry';
import { chatwootWebhookUrl, createWebhookSecret, isSameSecret } from '@utils/webhookSecret';
import axios, { type AxiosRequestConfig } from 'axios';
import { WAMessageContent, WAMessageKey } from 'baileys';
import dayjs from 'dayjs';
import FormData from 'form-data';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import Long from 'long';
import mimeTypes from 'mime-types';
import path from 'path';
import sharp from 'sharp';
import { Readable } from 'stream';

// The sender of an ad message chooses the address of its thumbnail.
const MAX_THUMBNAIL_BYTES = 5 * 1024 * 1024;
const MAX_THUMBNAIL_PIXELS = 16_000_000;
/** How a JPEG, PNG, GIF, TIFF or WebP file starts. A drawing (SVG) is not a picture to resize. */
const PICTURE_START = /^(?:\xff\xd8\xff|\x89PNG|GIF8|II\*\0|MM\0\*|RIFF[^]{4}WEBP)/;
const THUMBNAIL_TIMEOUT_MS = 15_000;

interface ChatwootMessage {
  messageId?: number;
  inboxId?: number;
  conversationId?: number;
  contactInboxSourceId?: string;
  isRead?: boolean;
}

interface WhatsAppErrorStatus {
  code?: string;
  keyId?: string;
  remoteJid?: string;
  status?: string;
}

export class ChatwootService {
  private readonly logger = new RedactedLogger('ChatwootService');

  // Lock polling delay
  private readonly LOCK_POLLING_DELAY_MS = 300; // Delay between lock status checks

  private provider: any;

  // Cache para deduplicação de orderMessage (evita mensagens duplicadas)
  private processedOrderIds: Map<string, number> = new Map();
  private readonly ORDER_CACHE_TTL_MS = 30000; // 30 segundos

  // The phone numbers WhatsApp gave for each LID, by instance: what one of them learns says nothing to the others.
  private lidToPhoneMap: Map<string, { phone: string; timestamp: number }> = new Map();
  // The numbers that the contacts of its own Chatwoot had for a LID: they only choose a conversation in that Chatwoot.
  private readonly lidToContactMap: Map<string, { phone: string; timestamp: number }> = new Map();
  private readonly LID_CACHE_TTL_MS = 3600000; // 1 hora

  // Chatwoot URLs whose conversation filter does not accept contact_id (versions before 2026-06)
  private readonly contactFilterUnsupported = new Set<string>();

  private readonly unprotectedWarned = new Set<string>();

  constructor(
    private readonly waMonitor: WAMonitoringService,
    private readonly configService: ConfigService,
    private readonly prismaRepository: PrismaRepository,
    private readonly cache: CacheService,
  ) {}

  private pgClient = postgresClient.getChatwootConnection();

  /** Secrets that may already be in an inbox but are not stored yet, so trying again sends the same one. */
  private readonly pendingSecrets = new Map<string, string>();

  /** Instances are served at once and each one has its own Chatwoot, so "provider" belongs to the call. */
  public forOneCall(): ChatwootService {
    return Object.create(this);
  }

  private async getProvider(instance: InstanceDto): Promise<ChatwootModel | null> {
    const cacheKey = `${instance.instanceName}:getProvider`;
    if (await this.cache.has(cacheKey)) {
      const provider = (await this.cache.get(cacheKey)) as ChatwootModel;

      return provider;
    }

    const provider = await this.waMonitor.waInstances[instance.instanceName]?.findChatwoot();

    if (!provider) {
      this.logger.warn('provider not found');
      return null;
    }

    this.cache.set(cacheKey, provider);

    return provider;
  }

  private async clientCw(instance: InstanceDto) {
    const provider = await this.getProvider(instance);

    if (!provider) {
      this.logger.error('provider not found');
      return null;
    }

    this.provider = provider;

    const client = new ChatwootClient({
      config: this.getClientCwConfig(),
    });

    return client;
  }

  public getClientCwConfig(): ChatwootAPIConfig & { nameInbox: string; mergeBrazilContacts: boolean } {
    protectChatwootSdk();

    return {
      basePath: this.provider.url,
      with_credentials: true,
      credentials: 'include',
      token: this.provider.token,
      nameInbox: this.provider.nameInbox,
      mergeBrazilContacts: this.provider.mergeBrazilContacts,
    };
  }

  public getCache() {
    return this.cache;
  }

  public async markMessageAsFailed(message: MessageModel, error: WhatsAppErrorStatus) {
    if (!message?.chatwootMessageId) {
      return;
    }

    if (!this.pgClient?.query) {
      this.logger.warn('Chatwoot database connection not available');
      return;
    }

    const metadata = {
      evolution_error: {
        status: error.status,
        code: error.code,
        key_id: error.keyId,
        remote_jid: error.remoteJid,
        at: new Date().toISOString(),
      },
    };

    let result: { rowCount: number };
    try {
      const provider = await this.prismaRepository.chatwoot.findUnique({ where: { instanceId: message.instanceId } });
      if (!provider || !(await chatwootImport.getChatwootUser(provider))) {
        this.logger.warn(`Chatwoot message ${message.chatwootMessageId} is not in the account of its instance`);
        return;
      }

      result = await this.pgClient.query(
        `
          UPDATE messages
          SET
            status = 3,
            additional_attributes = COALESCE(additional_attributes, '{}'::jsonb) || $1::jsonb,
            updated_at = NOW()
          WHERE id = $2 AND account_id = $3
        `,
        [JSON.stringify(metadata), message.chatwootMessageId, provider.accountId],
      );
    } catch (dbError) {
      this.logger.error(`Could not mark Chatwoot message ${message.chatwootMessageId} as failed: ${dbError}`);
      return;
    }

    this.logger.warn(
      `Marked Chatwoot message ${message.chatwootMessageId} as failed after WhatsApp ${error.status}${
        error.code ? ` (${error.code})` : ''
      }; rows affected: ${result.rowCount}`,
    );
  }

  /** Null when the inbox was connected before the secret existed, undefined when there is no Chatwoot at all. */
  private async storedWebhookSecret(instanceName: string): Promise<string | null | undefined> {
    const instanceId = this.waMonitor.waInstances[instanceName]?.instanceId;
    if (!instanceId) return undefined;

    const stored = await this.prismaRepository.chatwoot.findUnique({
      where: { instanceId },
      select: { webhookSecret: true },
    });
    return stored?.webhookSecret;
  }

  public async webhookUrl(instanceName: string): Promise<string> {
    const secret = await this.storedWebhookSecret(instanceName);
    return chatwootWebhookUrl(this.configService.get<HttpServer>('SERVER').URL, instanceName, secret);
  }

  public async isWebhookAccepted(instanceName: string, received: unknown): Promise<boolean> {
    const secret = await this.storedWebhookSecret(instanceName);
    if (secret) return isSameSecret(received, secret);
    // The same answer as to a wrong secret.
    if (secret === undefined) return false;

    if (!this.unprotectedWarned.has(instanceName)) {
      this.unprotectedWarned.add(instanceName);
      this.logger.warn(
        `The Chatwoot webhook of ${instanceName} has no secret and accepts any caller. ` +
          'Send secureWebhook: true to /chatwoot/set to protect it',
      );
    }
    return true;
  }

  /** A new connection always gets a secret. One that already works keeps its URL until newSecret is asked for. */
  public async create(...args: Parameters<ChatwootService['connect']>): Promise<ChatwootDto> {
    return this.forOneCall().connect(...args);
  }

  protected async connect(instance: InstanceDto, data: ChatwootDto, newSecret?: string) {
    const { instanceName } = instance;
    const inboxName = data.nameInbox ?? instanceName.split('-cwId-')[0];
    const stored = await this.storedWebhookSecret(instanceName);
    const { instanceId } = this.waMonitor.waInstances[instanceName];
    const requested = newSecret && (this.pendingSecrets.get(instanceId) ?? newSecret);
    const secret = stored ?? requested ?? (stored === undefined ? createWebhookSecret() : null);
    const isActivation = stored === null && !!secret && !!data.autoCreate;

    if (isActivation) this.pendingSecrets.set(instanceId, secret);

    // While a working inbox is being changed the old URL is still accepted, so a failure here cuts nothing.
    await this.waMonitor.waInstances[instanceName].setChatwoot(data, isActivation ? null : secret);

    if (isActivation) await this.activateWebhookSecret(instance, inboxName, secret);
    this.pendingSecrets.delete(instanceId);

    if (data.autoCreate) {
      this.logger.log('Auto create chatwoot instance');

      await this.initInstanceChatwoot(
        instance,
        inboxName,
        await this.webhookUrl(instanceName),
        true,
        data.number,
        data.organization,
        data.logo,
      );
    }
    return data;
  }

  private async activateWebhookSecret(instance: InstanceDto, inboxName: string, secret: string) {
    const { instanceName } = instance;
    const client = await this.clientCw(instance);
    const { payload } = (await client.inboxes.list({ accountId: this.provider.accountId })) as any;
    const url = chatwootWebhookUrl(this.configService.get<HttpServer>('SERVER').URL, instanceName, secret);
    // Every inbox that calls this instance needs the secret: a renamed one can live next to the one created later.
    const calling = payload.filter(({ webhook_url }) => this.isWebhookOf(webhook_url, url));
    const inboxes = calling.length ? calling : payload.filter(({ name }) => name === inboxName).slice(0, 1);

    // It may belong to another server with an instance of the same name, and replacing its secret would cut it.
    const taken = calling.find(
      ({ webhook_url }) => ![null, secret].includes(new URL(webhook_url).searchParams.get('secret')),
    );
    if (taken) {
      throw new BadRequestException(
        `Inbox ${taken.id} already carries another secret, so nothing was changed. ` +
          'If it belongs to this server, remove the secret from its webhook_url and try again',
      );
    }

    for (const inbox of inboxes) {
      if (await this.updateInboxWebhook(client, inbox, url)) continue;

      throw new BadRequestException(
        'The inbox calls another URL, so its webhook was not protected and keeps working as before. ' +
          'Send autoCreate: false and set the new webhook_url in the inbox by hand',
      );
    }

    await this.prismaRepository.chatwoot.update({
      where: { instanceId: this.waMonitor.waInstances[instanceName].instanceId },
      data: { webhookSecret: secret },
    });
  }

  public async find(instance: InstanceDto): Promise<ChatwootDto> {
    try {
      return await this.waMonitor.waInstances[instance.instanceName].findChatwoot();
    } catch {
      this.logger.error('chatwoot not found');
      return { enabled: null, url: '' };
    }
  }

  public async getContact(instance: InstanceDto, id: number) {
    const client = await this.clientCw(instance);

    if (!client) {
      this.logger.warn('client not found');
      return null;
    }

    if (!id) {
      this.logger.warn('id is required');
      return null;
    }

    const contact = await client.contact.getContactable({
      accountId: this.provider.accountId,
      id,
    });

    if (!contact) {
      this.logger.warn('contact not found');
      return null;
    }

    return contact;
  }

  /** Same instance in the path. The host does not count: the inbox may call an internal address. */
  private isWebhookOf(current: string, expected: string): boolean {
    if (!URL.canParse(current)) return false;

    const path = `/chatwoot/webhook/${expected.split('?')[0].split('/').pop()}`;
    return decodeURIComponent(new URL(current).pathname).endsWith(decodeURIComponent(path));
  }

  /** Adds the secret to the URL an existing inbox calls, keeping its host: it may be an internal address. */
  private async updateInboxWebhook(client: ChatwootClient, inbox: any, webhookUrl: string): Promise<boolean> {
    const [plainUrl, secret] = webhookUrl.split('?secret=');
    if (!secret) return true;

    const currentUrl = URL.canParse(inbox.webhook_url) ? inbox.webhook_url : plainUrl;
    if (!this.isWebhookOf(currentUrl, plainUrl)) {
      this.logger.warn(`Inbox ${inbox.id} calls another webhook, so its URL was not changed`);
      return false;
    }

    const url = new URL(currentUrl);
    if (url.searchParams.get('secret') === secret && inbox.webhook_url) return true;

    url.searchParams.set('secret', secret);
    await client.inboxes.update({
      accountId: this.provider.accountId,
      id: inbox.id,
      data: { channel: { webhook_url: url.toString() } } as any,
    });
    return true;
  }

  public async initInstanceChatwoot(
    instance: InstanceDto,
    inboxName: string,
    webhookUrl: string,
    qrcode: boolean,
    number: string,
    organization?: string,
    logo?: string,
  ) {
    const client = await this.clientCw(instance);

    if (!client) {
      this.logger.warn('client not found');
      return null;
    }

    const findInbox: any = await client.inboxes.list({
      accountId: this.provider.accountId,
    });

    const checkDuplicate = findInbox.payload.map((inbox) => inbox.name).includes(inboxName);

    let inboxId: number;

    this.logger.log('Creating chatwoot inbox');
    if (!checkDuplicate) {
      const data = {
        type: 'api',
        webhook_url: webhookUrl,
      };

      const inbox = await client.inboxes.create({
        accountId: this.provider.accountId,
        data: {
          name: inboxName,
          channel: data as any,
        },
      });

      if (!inbox) {
        this.logger.warn('inbox not found');
        return null;
      }

      inboxId = inbox.id;
    } else {
      const inbox = findInbox.payload.find((inbox) => inbox.name === inboxName);

      if (!inbox) {
        this.logger.warn('inbox not found');
        return null;
      }

      inboxId = inbox.id;
      await this.updateInboxWebhook(client, inbox, webhookUrl);
    }
    this.logger.log(`Inbox created - inboxId: ${inboxId}`);

    if (!this.configService.get<Chatwoot>('CHATWOOT').BOT_CONTACT) {
      this.logger.log('Chatwoot bot contact is disabled');

      return true;
    }

    this.logger.log('Creating chatwoot bot contact');
    const contact =
      (await this.findContact(instance, '123456')) ||
      ((await this.createContact(
        instance,
        '123456',
        inboxId,
        false,
        organization ? organization : PRODUCT.NAME,
        logo || undefined,
      )) as any);

    if (!contact) {
      this.logger.warn('contact not found');
      return null;
    }

    const contactId = contact.id || contact.payload.contact.id;
    this.logger.log(`Contact created - contactId: ${contactId}`);

    if (qrcode) {
      this.logger.log('QR code enabled');
      const data = {
        contact_id: contactId.toString(),
        inbox_id: inboxId.toString(),
      };

      const conversation = await client.conversations.create({
        accountId: this.provider.accountId,
        data,
      });

      if (!conversation) {
        this.logger.warn('conversation not found');
        return null;
      }

      let contentMsg = 'init';

      if (number) {
        contentMsg = `init:${number}`;
      }

      const message = await client.messages.create({
        accountId: this.provider.accountId,
        conversationId: conversation.id,
        data: {
          content: contentMsg,
          message_type: 'outgoing',
        },
      });

      if (!message) {
        this.logger.warn('conversation not found');
        return null;
      }
      this.logger.log('Init message sent');
    }

    return true;
  }

  public async createContact(
    instance: InstanceDto,
    phoneNumber: string,
    inboxId: number,
    isGroup: boolean,
    name?: string,
    avatar_url?: string,
    jid?: string,
  ) {
    let data: any = {};
    try {
      const client = await this.clientCw(instance);

      if (!client) {
        this.logger.warn('client not found');
        return null;
      }

      if (!isGroup) {
        data = {
          inbox_id: inboxId,
          name: name || phoneNumber,
          identifier: jid,
          avatar_url: avatar_url,
        };

        // A LID is not a phone number: such a contact is known by its identifier only.
        if (((jid && jid.includes('@')) || !jid) && !jid?.endsWith('@lid')) {
          data['phone_number'] = `+${phoneNumber}`;
        }
      } else {
        data = {
          inbox_id: inboxId,
          name: name || phoneNumber,
          identifier: phoneNumber,
          avatar_url: avatar_url,
        };
      }

      const create = () => client.contacts.create({ accountId: this.provider.accountId, data });
      const contact: any = await create().catch(async (error: any) => {
        const isRefused = error.status === 422 || error.response?.status === 422;
        if (!isRefused || !isPhoneJid(jid) || !data.phone_number || (await this.findContactByIdentifier(instance, jid)))
          throw error;
        // Another contact has this phone, written by an agent, and Chatwoot takes it only once.
        delete data.phone_number;
        return create();
      });

      if (!contact) {
        this.logger.warn('contact not found');
        return null;
      }

      const findContact = jid?.endsWith('@lid')
        ? await this.findContactByIdentifier(instance, jid)
        : await this.findContact(instance, phoneNumber);

      const contactId = findContact?.id ?? contact.payload?.contact?.id ?? contact.id;

      await this.addLabelToContact(this.provider.nameInbox, contactId);

      return contact;
    } catch (error) {
      if ((error.status === 422 || error.response?.status === 422) && jid) {
        this.logger.warn(`Contact with identifier ${jid} creation failed (422). Checking if it already exists...`);
        const existingContact = await this.findContactByIdentifier(instance, jid);
        if (existingContact) {
          const contactId = existingContact.id;
          await this.addLabelToContact(this.provider.nameInbox, contactId);
          return existingContact;
        }
      }

      this.logger.error('Error creating contact');
      this.logger.error(error);
      return null;
    }
  }

  public async updateContact(instance: InstanceDto, id: number, data: any) {
    const client = await this.clientCw(instance);

    if (!client) {
      this.logger.warn('client not found');
      return null;
    }

    if (!id) {
      this.logger.warn('id is required');
      return null;
    }

    try {
      const contact = await client.contacts.update({
        accountId: this.provider.accountId,
        id,
        data,
      });

      return contact;
    } catch {
      return null;
    }
  }

  public async addLabelToContact(nameInbox: string, contactId: number) {
    try {
      const uri = this.configService.get<Chatwoot>('CHATWOOT').IMPORT.DATABASE.CONNECTION.URI;

      if (!uri || !(await chatwootImport.getChatwootUser(this.provider))) return false;
      if (!(await chatwootImport.belongsToAccount('contacts', contactId, this.provider))) return false;

      const sqlTag = `INSERT INTO tags (name, taggings_count)
                      VALUES ($1, 0)
                      ON CONFLICT (name)
                      DO UPDATE SET name = EXCLUDED.name
                      RETURNING id`;

      const tagId = (await this.pgClient.query(sqlTag, [nameInbox]))?.rows[0]?.id;

      const sqlCheckTagging = `SELECT 1 FROM taggings 
                               WHERE tag_id = $1 AND taggable_type = 'Contact' AND taggable_id = $2 AND context = 'labels' LIMIT 1`;

      const taggingExists = (await this.pgClient.query(sqlCheckTagging, [tagId, contactId]))?.rowCount > 0;

      if (!taggingExists) {
        const sqlInsertLabel = `INSERT INTO taggings (tag_id, taggable_type, taggable_id, context, created_at) 
                                VALUES ($1, 'Contact', $2, 'labels', NOW())`;

        await this.pgClient.query(sqlInsertLabel, [tagId, contactId]);
        await this.pgClient.query('UPDATE tags SET taggings_count = COALESCE(taggings_count, 0) + 1 WHERE id = $1', [
          tagId,
        ]);
      }

      return true;
    } catch {
      return false;
    }
  }

  public async findContactByIdentifier(instance: InstanceDto, identifier: string) {
    const client = await this.clientCw(instance);

    if (!client) {
      this.logger.warn('client not found');
      return null;
    }

    // ChatwootClient has no generic get/post, so go through the SDK's search and
    // the filter endpoint, as findContact does. Search matches partially (name,
    // phone, email, identifier), so only an exact identifier match counts. The
    // provider is read once: this service is shared by every instance, and
    // this.provider can change during the awaits below.
    const { accountId } = this.provider;
    const config = this.getClientCwConfig();

    try {
      const searched = (await client.contacts.search({ accountId, q: identifier })) as any;
      const found = searched?.payload?.find((contact) => contact.identifier === identifier);
      if (found) {
        return found;
      }
    } catch (error) {
      this.logger.error(`Error searching contact by identifier: ${error}`);
    }

    try {
      const filtered = (await chatwootRequest(config, {
        method: 'POST',
        url: `/api/v1/accounts/${accountId}/contacts/filter`,
        body: {
          payload: [
            {
              attribute_key: 'identifier',
              filter_operator: 'equal_to',
              values: [identifier],
              query_operator: null,
            },
          ],
        },
      })) as any;
      if (filtered?.payload?.length > 0) {
        return filtered.payload[0];
      }
    } catch (error) {
      this.logger.error(`Error filtering contact by identifier: ${error}`);
    }

    return null;
  }

  /** An agent can write the phone of somebody in the contact of another person, who is not looked for with it. */
  private async canBeContact(instance: InstanceDto, { identifier }: any, phone: string, lid?: string | null) {
    if (isLidJid(identifier) && !lid && identifier.split('@')[0] !== phone.split('@')[0]) {
      const known = await this.phoneOfLid(instance, identifier);
      if (known) return canBe(known, phone);
      const lidOfPhone = await this.lidOfPhone(instance, phone);
      return !lidOfPhone || lidOfPhone === identifier;
    }
    return canBe(identifier, phone, lid);
  }

  public async findContact(instance: InstanceDto, phoneNumber: string, lid?: string | null) {
    const client = await this.clientCw(instance);

    if (!client) {
      this.logger.warn('client not found');
      return null;
    }

    let query: any;
    const isGroup = phoneNumber.includes('@g.us');

    if (!isGroup) {
      query = `+${phoneNumber}`;
    } else {
      query = phoneNumber;
    }

    let contact: any;

    if (isGroup) {
      contact = await client.contacts.search({
        accountId: this.provider.accountId,
        q: query,
      });
    } else {
      contact = await chatwootRequest(this.getClientCwConfig(), {
        method: 'POST',
        url: `/api/v1/accounts/${this.provider.accountId}/contacts/filter`,
        body: {
          payload: this.getFilterPayload(query),
        },
      });
    }

    if (!contact && contact?.payload?.length === 0) {
      this.logger.warn('contact not found');
      return null;
    }

    if (!isGroup) {
      const contacts: any[] = [];
      for (const found of contact.payload)
        if (await this.canBeContact(instance, found, `${phoneNumber}@s.whatsapp.net`, lid)) contacts.push(found);
      return contacts.length > 1 ? this.findContactInContactList(contacts, query) : contacts[0];
    } else {
      return contact.payload.find((contact) => contact.identifier === query);
    }
  }

  private async mergeContacts(baseId: number, mergeId: number) {
    try {
      const contact = await chatwootRequest(this.getClientCwConfig(), {
        method: 'POST',
        url: `/api/v1/accounts/${this.provider.accountId}/actions/contact_merge`,
        body: {
          base_contact_id: baseId,
          mergee_contact_id: mergeId,
        },
      });

      return contact;
    } catch {
      this.logger.error('Error merging contacts');
      return null;
    }
  }

  private async mergeBrazilianContacts(contacts: any[]) {
    try {
      const contact = await chatwootRequest(this.getClientCwConfig(), {
        method: 'POST',
        url: `/api/v1/accounts/${this.provider.accountId}/actions/contact_merge`,
        body: {
          base_contact_id: contacts.find((contact) => contact.phone_number.length === 14)?.id,
          mergee_contact_id: contacts.find((contact) => contact.phone_number.length === 13)?.id,
        },
      });

      return contact;
    } catch {
      this.logger.error('Error merging contacts');
      return null;
    }
  }

  private findContactInContactList(contacts: any[], query: string) {
    const phoneNumbers = this.getNumbers(query);
    const searchableFields = this.getSearchableFields();

    if (contacts.length === 2 && this.getClientCwConfig().mergeBrazilContacts && query.startsWith('+55')) {
      const contact = this.mergeBrazilianContacts(contacts);
      if (contact) {
        return contact;
      }
    }

    const phone = phoneNumbers.reduce(
      (savedNumber, number) => (number.length > savedNumber.length ? number : savedNumber),
      '',
    );

    const contact_with9 = contacts.find((contact) => contact.phone_number === phone);
    if (contact_with9) {
      return contact_with9;
    }

    for (const contact of contacts) {
      for (const field of searchableFields) {
        if (contact[field] && phoneNumbers.includes(contact[field])) {
          return contact;
        }
      }
    }

    return null;
  }

  private getNumbers(query: string) {
    return phoneVariants(query);
  }

  private getSearchableFields() {
    return ['phone_number'];
  }

  private getFilterPayload(query: string) {
    const filterPayload = [];

    const numbers = this.getNumbers(query);
    const fieldsToSearch = this.getSearchableFields();

    fieldsToSearch.forEach((field, index1) => {
      numbers.forEach((number, index2) => {
        const queryOperator = fieldsToSearch.length - 1 === index1 && numbers.length - 1 === index2 ? null : 'OR';
        filterPayload.push({
          attribute_key: field,
          filter_operator: 'equal_to',
          values: [number.replace('+', '')],
          query_operator: queryOperator,
        });
      });
    });

    return filterPayload;
  }

  public async createConversation(instance: InstanceDto, body: any) {
    const isLid = body.key.addressingMode === 'lid';
    const isGroup = body.key.remoteJid.endsWith('@g.us');
    const { remoteJid } = body.key;
    // Keep the LID until it can be resolved: WhatsApp does not always send the phone number with it.
    const phoneNumber = isGroup ? remoteJid : (await this.resolveLidToPhone(instance, body.key)) || remoteJid;

    // A LID that could not be resolved is not a phone number: such a contact is
    // looked up by identifier only, never by phone.
    const unresolvedLid = phoneNumber.endsWith('@lid');
    const lid = [body.lid, remoteJid, body.key.fromMe ? null : body.key.remoteJidAlt].find(isLidJid);

    // Only the phone of its contact in Chatwoot says that number, and an agent could have written the one of somebody
    // else: it chooses the conversation of this LID, and changes no contact.
    const isWrittenByAgent = lid && this.lidToContactMap.get(`${instance.instanceName}:${lid}`)?.phone === phoneNumber;

    // Usa phoneNumber como base para cache (não o LID)
    const chatKey = isWrittenByAgent ? lid : phoneNumber;
    const cacheKey = `${instance.instanceName}:createConversation-${chatKey}`;
    const lockKey = `${instance.instanceName}:lock:createConversation-${chatKey}`;
    const maxWaitTime = 5000; // 5 seconds
    const client = await this.clientCw(instance);
    if (!client) return null;

    try {
      // Processa atualização de contatos já criados @lid
      if (phoneNumber && remoteJid && !isGroup && !unresolvedLid && !isWrittenByAgent) {
        const contact = await this.findContact(instance, phoneNumber.split('@')[0], lid);

        // A contact created while only the LID was known has no phone number;
        // give it the phone number now instead of creating a second contact.
        if (!contact && lid) {
          const lidContact = await this.findContactByIdentifier(instance, lid);
          if (lidContact) {
            // Not over the phone number that an agent wrote.
            const written = lidContact.phone_number?.replace(/\D/g, '');
            const isWritten = written && written !== lid.split('@')[0];
            const identifier = phoneNumber;
            const updated = await this.updateContact(instance, lidContact.id, {
              identifier,
              ...(isWritten ? {} : { phone_number: `+${phoneNumber.split('@')[0]}` }),
            });
            // Chatwoot refuses a phone that another contact has.
            if (updated === null && !isWritten) await this.updateContact(instance, lidContact.id, { identifier });
          }
        }

        if (contact && contact.identifier !== remoteJid) {
          this.logger.verbose(
            `Identifier needs update: (contact.identifier: ${contact.identifier}, phoneNumber: ${phoneNumber}, body.key.remoteJidAlt: ${remoteJid}`,
          );
          const updateContact = await this.updateContact(instance, contact.id, {
            identifier: phoneNumber,
            phone_number: `+${phoneNumber.split('@')[0]}`,
          });

          if (updateContact === null) {
            const baseContact = await this.findContact(instance, phoneNumber.split('@')[0], lid);
            if (baseContact) {
              await this.mergeContacts(baseContact.id, contact.id);
              this.logger.verbose(`Merge contacts: ${baseContact.id} and ${contact.id}`);
            }
          }
        }
      }
      this.logger.verbose(`--- Start createConversation ---`);
      this.logger.verbose(`Instance: ${instance.instanceName}`);

      // If it already exists in the cache, return conversationId
      if (await this.cache.has(cacheKey)) {
        const conversationId = (await this.cache.get(cacheKey)) as number;
        this.logger.verbose(`Found conversation to: ${phoneNumber}, conversation ID: ${conversationId}`);
        let conversationExists: any;
        try {
          conversationExists = await client.conversations.get({
            accountId: this.provider.accountId,
            conversationId: conversationId,
          });
          this.logger.verbose(`Conversation exists: ID: ${conversationExists.id}`);
        } catch (error) {
          this.logger.error(`Error getting conversation: ${error}`);
          conversationExists = false;
        }
        if (!conversationExists) {
          this.logger.verbose('Conversation does not exist, re-calling createConversation');
          this.cache.delete(cacheKey);
          return await this.createConversation(instance, body);
        }
        return conversationId;
      }

      // If lock already exists, wait until release or timeout
      if (await this.cache.has(lockKey)) {
        this.logger.verbose(`Operação de criação já em andamento para ${remoteJid}, aguardando resultado...`);
        const start = Date.now();
        while (await this.cache.has(lockKey)) {
          if (Date.now() - start > maxWaitTime) {
            this.logger.warn(`Timeout aguardando lock para ${remoteJid}`);
            break;
          }
          await new Promise((res) => setTimeout(res, this.LOCK_POLLING_DELAY_MS));
          if (await this.cache.has(cacheKey)) {
            const conversationId = (await this.cache.get(cacheKey)) as number;
            this.logger.verbose(`Resolves creation of: ${remoteJid}, conversation ID: ${conversationId}`);
            return conversationId;
          }
        }
      }

      // Adquire lock
      await this.cache.set(lockKey, true, 30);
      this.logger.verbose(`Bloqueio adquirido para: ${lockKey}`);

      try {
        /*
        Double check after lock
        Utilizei uma nova verificação para evitar que outra thread execute entre o terminio do while e o set lock
        */
        if (await this.cache.has(cacheKey)) {
          return (await this.cache.get(cacheKey)) as number;
        }

        const chatId = isGroup ? remoteJid : phoneNumber.split('@')[0].split(':')[0];
        let nameContact = !body.key.fromMe ? body.pushName : chatId;
        const filterInbox = await this.getInbox(instance);
        if (!filterInbox) return null;

        if (isGroup) {
          this.logger.verbose(`Processing group conversation`);
          const group = await this.waMonitor.waInstances[instance.instanceName].client.groupMetadata(chatId);
          this.logger.verbose('Group metadata received');

          const participantJid =
            isLid && !body.key.fromMe ? body.key.participantAlt || body.key.participant : body.key.participant;
          nameContact = `${group.subject} (GROUP)`;

          const participantId = participantJid?.split('@')?.[0];

          // An outgoing message's participant is the account owner and its pushName the owner's own name.
          const { participant, participantAlt } = body.key;
          const isExcluded = await this.isExcludedMember(instance, participant, participantAlt);
          if (!body.key.fromMe && participantId && !isExcluded) {
            const picture_url = await this.waMonitor.waInstances[instance.instanceName].profilePicture(participantId);

            const findParticipant = await this.findContact(instance, participantId);

            if (findParticipant) {
              this.logger.verbose(`Found participant: ID:${findParticipant.id}`);
              if (!findParticipant.name || findParticipant.name === chatId) {
                await this.updateContact(instance, findParticipant.id, {
                  name: body.pushName,
                  avatar_url: picture_url.profilePictureUrl || null,
                });
              }
            } else {
              await this.createContact(
                instance,
                participantId.split(':')[0],
                filterInbox.id,
                false,
                body.pushName,
                picture_url.profilePictureUrl || null,
                participantJid,
              );
            }
          }
        }

        const picture_url = await this.waMonitor.waInstances[instance.instanceName].profilePicture(chatId);

        this.logger.verbose(`Searching contact for: ${chatId}`);
        let contact =
          unresolvedLid || isWrittenByAgent
            ? await this.findContactByIdentifier(instance, unresolvedLid ? phoneNumber : lid)
            : null;
        if (!contact && !unresolvedLid) contact = await this.findContact(instance, chatId, lid);

        if (contact) {
          this.logger.verbose(`Found contact: ID:${contact.id}`);
          if (!body.key.fromMe) {
            const waProfilePictureFile =
              picture_url?.profilePictureUrl?.split('#')[0].split('?')[0].split('/').pop() || '';
            const chatwootProfilePictureFile = contact?.thumbnail?.split('#')[0].split('?')[0].split('/').pop() || '';
            const pictureNeedsUpdate = waProfilePictureFile !== chatwootProfilePictureFile;
            const nameNeedsUpdate = !contact.name || contact.name === chatId;
            this.logger.verbose(`Picture needs update: ${pictureNeedsUpdate}`);
            this.logger.verbose(`Name needs update: ${nameNeedsUpdate}`);
            if (pictureNeedsUpdate || nameNeedsUpdate) {
              contact = await this.updateContact(instance, contact.id, {
                ...(nameNeedsUpdate && { name: nameContact }),
                ...(waProfilePictureFile === '' && { avatar: null }),
                ...(pictureNeedsUpdate && { avatar_url: picture_url?.profilePictureUrl }),
              });
            }
          }
        } else {
          contact = await this.createContact(
            instance,
            chatId,
            filterInbox.id,
            isGroup,
            nameContact,
            picture_url.profilePictureUrl || null,
            phoneNumber,
          );
        }

        if (!contact) {
          this.logger.warn(`Contact not created or found`);
          return null;
        }

        const contactId = contact?.payload?.id || contact?.payload?.contact?.id || contact?.id;
        this.logger.verbose(`Contact ID: ${contactId}`);

        const contactConversations = await this.listContactConversationsInInbox(client, contactId, filterInbox.id);

        if (!contactConversations || !contactConversations.payload) {
          this.logger.error(`No conversations found or payload is undefined`);
          return null;
        }

        let inboxConversation = contactConversations.payload.find(
          (conversation) => conversation.inbox_id == filterInbox.id,
        );
        if (inboxConversation) {
          if (this.provider.reopenConversation) {
            this.logger.verbose(`Found conversation in reopenConversation mode: ID: ${inboxConversation.id}`);
            if (inboxConversation && this.provider.conversationPending && inboxConversation.status !== 'open') {
              await client.conversations.toggleStatus({
                accountId: this.provider.accountId,
                conversationId: inboxConversation.id,
                data: {
                  status: 'pending',
                },
              });
            }
          } else {
            inboxConversation = contactConversations.payload.find(
              (conversation) =>
                conversation && conversation.status !== 'resolved' && conversation.inbox_id == filterInbox.id,
            );
            this.logger.verbose(`Found conversation: ${inboxConversation?.id}`);
          }

          if (inboxConversation) {
            this.logger.verbose(`Returning existing conversation ID: ${inboxConversation.id}`);
            this.cache.set(cacheKey, inboxConversation.id, 1800);
            return inboxConversation.id;
          }
        }

        const data = {
          contact_id: contactId.toString(),
          inbox_id: filterInbox.id.toString(),
        };

        if (this.provider.conversationPending) {
          data['status'] = 'pending';
        }

        const conversation = await client.conversations.create({
          accountId: this.provider.accountId,
          data,
        });

        if (!conversation) {
          this.logger.warn(`Conversation not created or found`);
          return null;
        }

        this.logger.verbose(`New conversation created of ${remoteJid} with ID: ${conversation.id}`);
        this.cache.set(cacheKey, conversation.id, 1800);
        return conversation.id;
      } finally {
        await this.cache.delete(lockKey);
        this.logger.verbose(`Block released for: ${lockKey}`);
      }
    } catch (error) {
      this.logger.error(`Error in createConversation: ${error}`);
      return null;
    }
  }

  public async getInbox(instance: InstanceDto): Promise<inbox | null> {
    const cacheKey = `${instance.instanceName}:getInbox`;
    if (await this.cache.has(cacheKey)) {
      return (await this.cache.get(cacheKey)) as inbox;
    }

    const client = await this.clientCw(instance);

    if (!client) {
      this.logger.warn('client not found');
      return null;
    }

    const inbox = (await client.inboxes.list({
      accountId: this.provider.accountId,
    })) as any;

    if (!inbox) {
      this.logger.warn('inbox not found');
      return null;
    }

    const findByName = inbox.payload.find((inbox) => inbox.name === this.getClientCwConfig().nameInbox);

    if (!findByName) {
      this.logger.warn('inbox not found');
      return null;
    }

    this.cache.set(cacheKey, findByName);
    return findByName;
  }

  public async createMessage(
    instance: InstanceDto,
    conversationId: number,
    content: string,
    messageType: 'incoming' | 'outgoing' | undefined,
    privateMessage?: boolean,
    attachments?: {
      content: unknown;
      encoding: string;
      filename: string;
    }[],
    messageBody?: any,
    sourceId?: string,
    quotedMsg?: MessageModel,
    referral?: Record<string, string>,
  ) {
    const client = await this.clientCw(instance);

    if (!client) {
      this.logger.warn('client not found');
      return null;
    }

    const replyToIds = await this.getReplyToIds(messageBody, instance);

    const sourceReplyId = quotedMsg?.chatwootMessageId || null;

    // Filtra valores null/undefined do content_attributes para evitar erro 406
    const filteredReplyToIds = Object.fromEntries(Object.entries(replyToIds).filter(([, value]) => value != null));

    // Monta o objeto data, incluindo content_attributes apenas se houver dados válidos
    const messageData: any = {
      content: content,
      message_type: messageType,
      content_type: 'text', // Explicitamente define como texto para Chatwoot 4.x
      attachments: attachments,
      private: privateMessage || false,
    };

    // Adiciona source_id apenas se existir
    if (sourceId) {
      messageData.source_id = sourceId;
    }

    const contentAttributes: Record<string, unknown> = { ...filteredReplyToIds };

    if (referral) {
      contentAttributes.referral = referral;
    }

    // Adiciona content_attributes apenas se houver dados válidos
    if (Object.keys(contentAttributes).length > 0) {
      messageData.content_attributes = contentAttributes;
    }

    // Adiciona source_reply_id apenas se existir
    if (sourceReplyId) {
      messageData.source_reply_id = sourceReplyId.toString();
    }

    const message = await client.messages.create({
      accountId: this.provider.accountId,
      conversationId: conversationId,
      data: messageData,
    });

    if (!message) {
      this.logger.warn('message not found');
      return null;
    }

    return message;
  }

  /**
   * Lists the contact's conversations in a single inbox, most recent activity first.
   *
   * The contact conversations endpoint returns at most 20 conversations across all inboxes,
   * so a contact present in more than 20 inboxes (e.g. a group shared by many instances)
   * may not have its conversation for this inbox in the list, and a duplicate gets created.
   * Filtering by contact_id and inbox_id avoids that. Chatwoot versions without the
   * contact_id filter fall back to the old endpoint.
   */
  private async listContactConversationsInInbox(
    client: ChatwootClient,
    contactId: number | string,
    inboxId: number | string,
  ): Promise<{ payload: any[] } | null> {
    const providerUrl = this.provider.url;

    if (!this.contactFilterUnsupported.has(providerUrl)) {
      try {
        const filtered = (await client.conversations.filter({
          accountId: this.provider.accountId,
          payload: [
            {
              attribute_key: 'contact_id',
              filter_operator: 'equal_to',
              values: [Number(contactId)],
              query_operator: 'and',
            },
            {
              attribute_key: 'inbox_id',
              filter_operator: 'equal_to',
              values: [Number(inboxId)],
            },
          ] as any,
        })) as any;

        if (filtered?.payload) {
          return filtered;
        }
      } catch (error) {
        const status = error?.status;
        if (status === 400 || status === 422) {
          this.logger.warn(
            `Chatwoot at ${providerUrl} does not support filtering conversations by contact_id, using contact conversations endpoint`,
          );
          this.contactFilterUnsupported.add(providerUrl);
        } else {
          this.logger.error(`Error filtering conversations by contact and inbox: ${error}`);
        }
      }
    }

    return (await client.contacts.listConversations({
      accountId: this.provider.accountId,
      id: Number(contactId),
    })) as any;
  }

  public async getOpenConversationByContact(
    instance: InstanceDto,
    inbox: inbox,
    contact: generic_id & contact,
  ): Promise<conversation> {
    const client = await this.clientCw(instance);

    if (!client) {
      this.logger.warn('client not found');
      return null;
    }

    const contactId = contact.id || (contact as any)?.payload?.contact?.id;
    if (!contactId) {
      this.logger.warn('contact id not found');
      return null;
    }

    const conversations = await this.listContactConversationsInInbox(client, contactId, inbox.id);

    return (
      conversations?.payload?.find(
        (conversation) => conversation.inbox_id === inbox.id && conversation.status === 'open',
      ) || undefined
    );
  }

  /**
   * Resolves the bot contact conversation used for QR/status commands.
   * Reopens the latest inbox conversation when automations resolve it after init.
   */
  public async getOrOpenBotConversation(
    instance: InstanceDto,
    inbox: inbox,
    contact: generic_id & contact,
  ): Promise<conversation | null> {
    const openConversation = await this.getOpenConversationByContact(instance, inbox, contact);
    if (openConversation) {
      return openConversation;
    }

    const client = await this.clientCw(instance);
    if (!client) {
      this.logger.warn('client not found');
      return null;
    }

    const contactId = contact.id || (contact as any)?.payload?.contact?.id;
    if (!contactId) {
      this.logger.warn('contact id not found');
      return null;
    }

    const conversations = (await client.contacts.listConversations({
      accountId: this.provider.accountId,
      id: contactId,
    })) as any;

    const inboxConversations = (conversations?.payload ?? [])
      .filter((conversation: conversation) => conversation.inbox_id === inbox.id)
      .sort((a: conversation, b: conversation) => b.id - a.id);

    const latestConversation = inboxConversations[0];

    if (latestConversation) {
      if (latestConversation.status !== 'open') {
        await client.conversations.toggleStatus({
          accountId: this.provider.accountId,
          conversationId: latestConversation.id,
          data: {
            status: 'open',
          },
        });
        latestConversation.status = 'open';
      }

      this.logger.log(`Reopened bot conversation ID: ${latestConversation.id} for ${instance.instanceName}`);
      return latestConversation;
    }

    const created = await client.conversations.create({
      accountId: this.provider.accountId,
      data: {
        contact_id: contactId.toString(),
        inbox_id: inbox.id.toString(),
      },
    });

    if (!created) {
      this.logger.warn('bot conversation could not be created');
      return null;
    }

    this.logger.log(`Created bot conversation ID: ${created.id} for ${instance.instanceName}`);
    return created;
  }

  private isBotInitCommand(command: string): boolean {
    const normalized = command.trim().toLowerCase();
    return /^(init|iniciar)(:|$)/.test(normalized);
  }

  public async createBotMessage(
    instance: InstanceDto,
    content: string,
    messageType: 'incoming' | 'outgoing' | undefined,
    attachments?: {
      content: unknown;
      encoding: string;
      filename: string;
    }[],
  ) {
    const client = await this.clientCw(instance);

    if (!client) {
      this.logger.warn('client not found');
      return null;
    }

    const contact = await this.findContact(instance, '123456');

    if (!contact) {
      this.logger.warn('contact not found');
      return null;
    }

    const filterInbox = await this.getInbox(instance);

    if (!filterInbox) {
      this.logger.warn('inbox not found');
      return null;
    }

    const conversation = await this.getOrOpenBotConversation(instance, filterInbox, contact);

    if (!conversation) {
      this.logger.warn('bot conversation not found');
      return;
    }

    const message = await client.messages.create({
      accountId: this.provider.accountId,
      conversationId: conversation.id,
      data: {
        content: content,
        message_type: messageType,
        attachments: attachments,
      },
    });

    if (!message) {
      this.logger.warn('message not found');
      return null;
    }

    return message;
  }

  private async sendData(
    conversationId: number,
    fileStream: Readable,
    fileName: string,
    messageType: 'incoming' | 'outgoing' | undefined,
    content?: string,
    instance?: InstanceDto,
    messageBody?: any,
    sourceId?: string,
    quotedMsg?: MessageModel,
    referral?: Record<string, string>,
  ) {
    if (sourceId && this.isImportHistoryAvailable()) {
      const messageAlreadySaved = await chatwootImport.getExistingSourceIds([sourceId], conversationId);
      if (messageAlreadySaved) {
        if (messageAlreadySaved.size > 0) {
          this.logger.warn('Message already saved on chatwoot');
          return null;
        }
      }
    }
    const data = new FormData();

    if (content) {
      data.append('content', content);
    }

    data.append('message_type', messageType);

    data.append('attachments[]', fileStream, { filename: fileName });

    const sourceReplyId = quotedMsg?.chatwootMessageId || null;

    let contentAttributes: Record<string, unknown> = {};

    if (messageBody && instance) {
      const replyToIds = await this.getReplyToIds(messageBody, instance);

      // Filtra valores null/undefined antes de enviar
      const filteredReplyToIds = Object.fromEntries(Object.entries(replyToIds).filter(([, value]) => value != null));

      contentAttributes = { ...contentAttributes, ...filteredReplyToIds };
    }

    if (referral) {
      contentAttributes = { ...contentAttributes, referral };
    }

    if (Object.keys(contentAttributes).length > 0) {
      data.append('content_attributes', JSON.stringify(contentAttributes));
    }

    if (sourceReplyId) {
      data.append('source_reply_id', sourceReplyId.toString());
    }

    if (sourceId) {
      data.append('source_id', sourceId);
    }

    const config = {
      method: 'post',
      maxBodyLength: Infinity,
      url: `${this.provider.url}/api/v1/accounts/${this.provider.accountId}/conversations/${conversationId}/messages`,
      headers: {
        api_access_token: this.provider.token,
        ...data.getHeaders(),
      },
      data: data,
      ...botRequest(),
    };

    try {
      const { data } = await axios.request(config);

      return data;
    } catch (error) {
      this.logger.error(error);
      // It refused the file, so there is no message. After any other failure there can be one.
      if ([413, 422].includes(error?.response?.status)) return false;
    }
  }

  public async createBotQr(
    instance: InstanceDto,
    content: string,
    messageType: 'incoming' | 'outgoing' | undefined,
    fileStream?: Readable,
    fileName?: string,
  ) {
    const client = await this.clientCw(instance);

    if (!client) {
      this.logger.warn('client not found');
      return null;
    }

    if (!this.configService.get<Chatwoot>('CHATWOOT').BOT_CONTACT) {
      this.logger.log('Chatwoot bot contact is disabled');

      return true;
    }

    const contact = await this.findContact(instance, '123456');

    if (!contact) {
      this.logger.warn('contact not found');
      return null;
    }

    const filterInbox = await this.getInbox(instance);

    if (!filterInbox) {
      this.logger.warn('inbox not found');
      return null;
    }

    const conversation = await this.getOrOpenBotConversation(instance, filterInbox, contact);

    if (!conversation) {
      this.logger.warn('bot conversation not found');
      return;
    }

    const data = new FormData();

    if (content) {
      data.append('content', content);
    }

    data.append('message_type', messageType);

    if (fileStream && fileName) {
      data.append('attachments[]', fileStream, { filename: fileName });
    }

    const config = {
      method: 'post',
      maxBodyLength: Infinity,
      url: `${this.provider.url}/api/v1/accounts/${this.provider.accountId}/conversations/${conversation.id}/messages`,
      headers: {
        api_access_token: this.provider.token,
        ...data.getHeaders(),
      },
      data: data,
      ...botRequest(),
    };

    try {
      const { data } = await axios.request(config);

      return data;
    } catch (error) {
      this.logger.error(error);
    }
  }

  public async sendAttachment(waInstance: any, number: string, media: any, caption?: string, options?: Options) {
    try {
      const parsedMedia = path.parse(decodeURIComponent(media));
      let mimeType = mimeTypes.lookup(parsedMedia?.ext) || '';
      let fileName = parsedMedia?.name + parsedMedia?.ext;

      if (!mimeType) {
        const parts = media.split('/');
        fileName = decodeURIComponent(parts[parts.length - 1]);

        const response = await axios.get(media, { ...mediaRequest(), responseType: 'stream' });
        discardBody(response.data);
        mimeType = response.headers['content-type'] as string;
      }

      let type = 'document';

      switch (mimeType.split('/')[0]) {
        case 'image':
          type = 'image';
          break;
        case 'video':
          type = 'video';
          break;
        case 'audio':
          type = 'audio';
          break;
        default:
          type = 'document';
          break;
      }

      if (type === 'audio') {
        const data: SendAudioDto = {
          number: number,
          audio: media,
          delay: Math.floor(Math.random() * (2000 - 500 + 1)) + 500,
          quoted: options?.quoted,
        };

        sendTelemetry('/message/sendWhatsAppAudio');

        const messageSent = await waInstance?.audioWhatsapp(data, null, true);

        return messageSent;
      }

      const documentExtensions = ['.gif', '.svg', '.tiff', '.tif', '.dxf', '.dwg'];
      if (type === 'image' && parsedMedia && documentExtensions.includes(parsedMedia?.ext)) {
        type = 'document';
      }

      const data: SendMediaDto = {
        number: number,
        mediatype: type as any,
        fileName: fileName,
        media: media,
        delay: 1200,
        quoted: options?.quoted,
      };

      sendTelemetry('/message/sendMedia');

      if (caption) {
        data.caption = caption;
      }

      const messageSent = await waInstance?.mediaMessage(data, null, true);

      return messageSent;
    } catch (error) {
      this.logger.error(error);
      throw error; // Re-throw para que o erro seja tratado pelo caller
    }
  }

  public async onSendMessageError(instance: InstanceDto, conversation: number, error?: any) {
    this.logger.verbose('onSendMessageError');
    if (error) this.logger.verbose(error);

    const client = await this.clientCw(instance);

    if (!client) {
      return;
    }

    if (error && error?.status === 400 && error?.message[0]?.exists === false) {
      client.messages.create({
        accountId: this.provider.accountId,
        conversationId: conversation,
        data: {
          content: `${i18next.t('cw.message.numbernotinwhatsapp')}`,
          message_type: 'outgoing',
          private: true,
        },
      });

      return;
    }

    const reason = Array.isArray(error?.message) ? error.message.join('. ') : error?.toString();
    client.messages.create({
      accountId: this.provider.accountId,
      conversationId: conversation,
      data: {
        content: i18next.t('cw.message.notsent', {
          error: reason ? `_${reason}_` : '',
        }),
        message_type: 'outgoing',
        private: true,
      },
    });
  }

  /** These values end up in database filters, where an object would match other messages. */
  private assertPlainIds(body: any) {
    const ids = [
      body?.id,
      body?.inbox?.id,
      body?.conversation?.id,
      body?.conversation?.contact_inbox?.source_id,
      body?.content_attributes?.in_reply_to,
    ];
    const isPlain = ids.every((id) => id === undefined || id === null || ['string', 'number'].includes(typeof id));
    if (!isPlain) throw new BadRequestException('Chatwoot ids must be text or numbers');
  }

  public async receiveWebhook(...args: Parameters<ChatwootService['handleWebhook']>): Promise<any> {
    return this.forOneCall().handleWebhook(...args);
  }

  protected async handleWebhook(instance: InstanceDto, body: any) {
    this.assertPlainIds(body);

    try {
      await new Promise((resolve) => setTimeout(resolve, 500));

      const client = await this.clientCw(instance);

      if (!client) {
        this.logger.warn('client not found');
        return null;
      }

      if (
        this.provider.reopenConversation === false &&
        body.event === 'conversation_status_changed' &&
        body.status === 'resolved' &&
        body.meta?.sender?.identifier
      ) {
        const keyToDelete = `${instance.instanceName}:createConversation-${body.meta.sender.identifier}`;
        this.cache.delete(keyToDelete);
      }

      if (
        !body?.conversation ||
        body.private ||
        (body.event === 'message_updated' && !body.content_attributes?.deleted)
      ) {
        return { message: 'bot' };
      }

      const chatId =
        body.conversation.meta.sender?.identifier || body.conversation.meta.sender?.phone_number.replace('+', '');
      // Chatwoot to Whatsapp
      const messageReceived = body.content
        ? singleStrike(
            body.content
              .replaceAll(/(?<!\*)\*((?!\s)([^\n*]+?)(?<!\s))\*(?!\*)/g, '_$1_') // Substitui * por _
              .replaceAll(/\*{2}((?!\s)([^\n*]+?)(?<!\s))\*{2}/g, '*$1*'), // Substitui ** por *
          ) // Substitui ~~ por ~
            .replace(/(?<!`)`((?!\s)([^`*]+?)(?<!\s))`(?!`)/g, '```$1```') // Substitui ` por ```
        : body.content;

      const senderName = body?.conversation?.messages[0]?.sender?.available_name || body?.sender?.name;
      const waInstance = this.waMonitor.waInstances[instance.instanceName];

      if (!waInstance) {
        this.logger.warn(`wa instance not found: ${instance.instanceName}`);
        return { message: 'bot' };
      }

      instance.instanceId = waInstance.instanceId;

      if (body.event === 'message_updated' && body.content_attributes?.deleted) {
        const message = await this.prismaRepository.message.findFirst({
          where: {
            chatwootMessageId: body.id,
            instanceId: instance.instanceId,
          },
        });

        if (message) {
          const key = message.key as WAMessageKey;

          await waInstance?.client.sendMessage(key.remoteJid, { delete: key });

          await this.prismaRepository.message.deleteMany({
            where: {
              instanceId: instance.instanceId,
              chatwootMessageId: body.id,
            },
          });
        }
        return { message: 'bot' };
      }

      const cwBotContact = this.configService.get<Chatwoot>('CHATWOOT').BOT_CONTACT;

      if (chatId === '123456' && body.message_type === 'outgoing') {
        const command = messageReceived.replace('/', '');

        if (cwBotContact && this.isBotInitCommand(command)) {
          const state = waInstance?.connectionStatus?.state;

          if (state !== 'open') {
            const number = command.split(':')[1];
            await waInstance.releaseDisconnectStop?.();
            // To the other channels, what comes here is a message that they receive.
            const isWeb = waInstance.integration === Integration.WHATSAPP_BAILEYS;
            await waInstance.connectToWhatsapp(isWeb ? number : undefined);
          } else {
            await this.createBotMessage(
              instance,
              i18next.t('cw.inbox.alreadyConnected', {
                inboxName: body.inbox.name,
              }),
              'incoming',
            );
          }
        }

        if (command === 'clearcache') {
          waInstance.clearCacheChatwoot();
          await this.createBotMessage(
            instance,
            i18next.t('cw.inbox.clearCache', {
              inboxName: body.inbox.name,
            }),
            'incoming',
          );
        }

        if (command === 'status') {
          const state = waInstance?.connectionStatus?.state;

          if (!state) {
            await this.createBotMessage(
              instance,
              i18next.t('cw.inbox.notFound', {
                inboxName: body.inbox.name,
              }),
              'incoming',
            );
          }

          if (state) {
            await this.createBotMessage(
              instance,
              i18next.t('cw.inbox.status', {
                inboxName: body.inbox.name,
                state: state,
              }),
              'incoming',
            );
          }
        }

        if (cwBotContact && (command === 'disconnect' || command === 'desconectar')) {
          const msgLogout = i18next.t('cw.inbox.disconnect', {
            inboxName: body.inbox.name,
          });

          await this.createBotMessage(instance, msgLogout, 'incoming');

          // Also when it is waiting to reconnect. A channel without a socket has nothing to log out.
          await waInstance?.disconnectInstance?.();
        }
      }

      if (body.message_type === 'outgoing' && body?.conversation?.messages?.length && chatId !== '123456') {
        if (body?.conversation?.messages[0]?.source_id?.substring(0, 5) === 'WAID:') {
          return { message: 'bot' };
        }

        if (!waInstance && body.conversation?.id) {
          this.onSendMessageError(instance, body.conversation?.id, 'Instance not found');
          return { message: 'bot' };
        }

        let formatText: string;
        if (senderName === null || senderName === undefined) {
          formatText = messageReceived;
        } else {
          const formattedDelimiter = this.provider.signDelimiter
            ? this.provider.signDelimiter.replaceAll('\\n', '\n')
            : '\n';
          const textToConcat = this.provider.signMsg ? [`*${senderName}:*`] : [];
          textToConcat.push(messageReceived);

          formatText = textToConcat.join(formattedDelimiter);
        }

        for (const message of body.conversation.messages) {
          if (message.attachments && message.attachments.length > 0) {
            for (const attachment of message.attachments) {
              if (!messageReceived) {
                formatText = null;
              }

              const options: Options = {
                quoted: await this.getQuotedMessage(body, instance),
              };

              let messageSent: any;
              try {
                messageSent = await this.sendAttachment(waInstance, chatId, attachment.data_url, formatText, options);
              } catch (error) {
                // The agent has to see that the attachment did not leave.
                if (body.conversation?.id) this.onSendMessageError(instance, body.conversation.id, error);
                if (isOneRefused(waInstance, error)) continue;
                throw error;
              }
              if (!messageSent && body.conversation?.id) {
                this.onSendMessageError(instance, body.conversation?.id);
              }

              await this.updateChatwootMessageId(
                {
                  ...messageSent,
                },
                {
                  messageId: body.id,
                  inboxId: body.inbox?.id,
                  conversationId: body.conversation?.id,
                  contactInboxSourceId: body.conversation?.contact_inbox?.source_id,
                },
                instance,
              );
            }
          } else {
            const data: SendTextDto = {
              number: chatId,
              text: formatText,
              delay: Math.floor(Math.random() * (2000 - 500 + 1)) + 500,
              quoted: await this.getQuotedMessage(body, instance),
            };

            sendTelemetry('/message/sendText');

            let messageSent: any;
            try {
              messageSent = await waInstance?.textMessage(data, true);
              if (!messageSent) {
                throw new Error('Message not sent');
              }

              if (Long.isLong(messageSent?.messageTimestamp)) {
                messageSent.messageTimestamp = messageSent.messageTimestamp?.toNumber();
              }

              await this.updateChatwootMessageId(
                {
                  ...messageSent,
                },
                {
                  messageId: body.id,
                  inboxId: body.inbox?.id,
                  conversationId: body.conversation?.id,
                  contactInboxSourceId: body.conversation?.contact_inbox?.source_id,
                },
                instance,
              );
            } catch (error) {
              if (!messageSent && body.conversation?.id) {
                this.onSendMessageError(instance, body.conversation?.id, error);
              }
              if (!isOneRefused(waInstance, error)) throw error;
            }
          }
        }

        const chatwootRead = this.configService.get<Chatwoot>('CHATWOOT').MESSAGE_READ;
        if (chatwootRead && body.conversation.id) {
          const lastMessage = await this.prismaRepository.message.findFirst({
            where: {
              key: {
                path: jsonPath('fromMe'),
                equals: false,
              },
              instanceId: instance.instanceId,
              // The chat that the agent answered, not any other of the instance.
              chatwootConversationId: Number(body.conversation.id),
            },
            // Of two in the same second, one already read would hide the one that came after it.
            orderBy: [{ messageTimestamp: 'desc' }, { id: 'desc' }],
          });
          if (lastMessage && !lastMessage.chatwootIsRead) {
            const key = lastMessage.key as WAMessageKey;

            waInstance?.markMessageAsRead({
              readMessages: [
                {
                  id: key.id,
                  fromMe: key.fromMe,
                  remoteJid: key.remoteJid,
                },
              ],
            });
            const updateMessage = {
              chatwootMessageId: lastMessage.chatwootMessageId,
              chatwootConversationId: lastMessage.chatwootConversationId,
              chatwootInboxId: lastMessage.chatwootInboxId,
              chatwootContactInboxSourceId: lastMessage.chatwootContactInboxSourceId,
              chatwootIsRead: true,
            };

            await this.prismaRepository.message.updateMany({
              where: { id: lastMessage.id, instanceId: instance.instanceId },
              data: updateMessage,
            });
          }
        }
      }

      if (body.message_type === 'template' && body.event === 'message_created') {
        const data: SendTextDto = {
          number: chatId,
          text: body.content.replace(/\\\r\n|\\\n|\n/g, '\n'),
          delay: Math.floor(Math.random() * (2000 - 500 + 1)) + 500,
        };

        sendTelemetry('/message/sendText');

        await waInstance?.textMessage(data);
      }

      return { message: 'bot' };
    } catch (error) {
      this.logger.error(error);

      return { message: 'bot' };
    }
  }

  private async updateChatwootMessageId(
    message: MessageModel,
    chatwootMessageIds: ChatwootMessage,
    instance: InstanceDto,
  ) {
    const key = message.key as WAMessageKey;

    if (!chatwootMessageIds.messageId || !key?.id) {
      return;
    }

    const provider = this.configService.get<Database>('DATABASE').PROVIDER;
    let result: number;

    if (provider === 'mysql') {
      // MySQL version
      result = await this.prismaRepository.$executeRaw`
        UPDATE Message
        SET
          chatwootMessageId = ${chatwootMessageIds.messageId},
          chatwootConversationId = ${chatwootMessageIds.conversationId},
          chatwootInboxId = ${chatwootMessageIds.inboxId},
          chatwootContactInboxSourceId = ${chatwootMessageIds.contactInboxSourceId},
          chatwootIsRead = ${chatwootMessageIds.isRead || false}
        WHERE instanceId = ${instance.instanceId}
        AND ${mysqlKeyIs('id', key.id)}
        AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(\`key\`, '$.fromMe')), 'false') = ${String(!!key.fromMe)}
      `;
    } else {
      // PostgreSQL version
      result = await this.prismaRepository.$executeRaw`
        UPDATE ${postgresTable('Message')}
        SET
          "chatwootMessageId" = ${chatwootMessageIds.messageId},
          "chatwootConversationId" = ${chatwootMessageIds.conversationId},
          "chatwootInboxId" = ${chatwootMessageIds.inboxId},
          "chatwootContactInboxSourceId" = ${chatwootMessageIds.contactInboxSourceId},
          "chatwootIsRead" = ${chatwootMessageIds.isRead || false}
        WHERE "instanceId" = ${instance.instanceId}
        AND "key"->>'id' = ${key.id}
        AND COALESCE("key"->>'fromMe', 'false') = ${String(!!key.fromMe)}
      `;
    }

    this.logger.verbose(`Update result: ${result} rows affected`);

    if (this.isImportHistoryAvailable()) {
      try {
        await chatwootImport.updateMessageSourceID(chatwootMessageIds.messageId, key.id, this.provider);
      } catch (error) {
        this.logger.error(`Error updating Chatwoot message source ID: ${error}`);
      }
    }
  }

  /**
   * The message that a change is about. The WhatsApp channel says which row it is, because two people can use the same
   * id; the others give only its key.
   */
  private async getChangedMessage(instance: InstanceDto, body: any): Promise<MessageModel | null> {
    if (body.messageId === undefined) return this.getMessageByKeyId(instance, body.key?.id, body.key?.fromMe);
    if (!body.messageId) return null;
    return this.prismaRepository.message.findFirst({
      where: { id: body.messageId, instanceId: instance.instanceId },
    });
  }

  private async getMessageByKeyId(instance: InstanceDto, keyId: string, fromMe?: boolean): Promise<MessageModel> {
    const provider = this.configService.get<Database>('DATABASE').PROVIDER;
    let messages: MessageModel[];

    if (provider === 'mysql') {
      // MySQL version
      messages = await this.prismaRepository.$queryRaw`
        SELECT * FROM Message
        WHERE instanceId = ${instance.instanceId}
        AND ${mysqlKeyIs('id', keyId)}
        LIMIT 50
      `;
    } else {
      // PostgreSQL version
      messages = await this.prismaRepository.$queryRaw`
        SELECT * FROM ${postgresTable('Message')}
        WHERE "instanceId" = ${instance.instanceId}
        AND "key"->>'id' = ${keyId}
        LIMIT 50
      `;
    }

    return (messages.find(({ key }) => !!(key as WAMessageKey)?.fromMe === fromMe) ?? messages[0]) || null;
  }

  private async getReplyToIds(
    msg: any,
    instance: InstanceDto,
  ): Promise<{ in_reply_to: string; in_reply_to_external_id: string }> {
    let inReplyTo = null;
    let inReplyToExternalId = null;

    if (msg) {
      inReplyToExternalId = msg.message?.extendedTextMessage?.contextInfo?.stanzaId ?? msg.contextInfo?.stanzaId;
      if (inReplyToExternalId) {
        // An edition already knows its message: two people can use the same id.
        inReplyTo =
          msg.repliesTo ?? (await this.getMessageByKeyId(instance, inReplyToExternalId))?.chatwootMessageId ?? null;
      }
    }

    return {
      in_reply_to: inReplyTo,
      in_reply_to_external_id: inReplyToExternalId,
    };
  }

  private async getQuotedMessage(msg: any, instance: InstanceDto): Promise<Quoted> {
    if (msg?.content_attributes?.in_reply_to) {
      const message = await this.prismaRepository.message.findFirst({
        where: {
          chatwootMessageId: msg?.content_attributes?.in_reply_to,
          instanceId: instance.instanceId,
        },
      });

      const key = message?.key as WAMessageKey;
      const messageContent = message?.message as WAMessageContent;

      if (messageContent && key?.id) {
        return {
          key: key,
          message: messageContent,
        };
      }
    }

    return null;
  }

  private isMediaMessage(message: any) {
    const media = [
      'imageMessage',
      'documentMessage',
      'documentWithCaptionMessage',
      'audioMessage',
      'videoMessage',
      'stickerMessage',
      'viewOnceMessageV2',
    ];

    const messageKeys = Object.keys(message);

    const result = messageKeys.some((key) => media.includes(key));

    return result;
  }

  private isInteractiveButtonMessage(messageType: string, message: any) {
    return messageType === 'interactiveMessage' && message.interactiveMessage?.nativeFlowMessage?.buttons?.length > 0;
  }

  /**
   * The ad that a contact answers with a text of Baileys. The preview of a link comes in the same place, also in what
   * other bots write: only an ad says which one it is.
   */
  private adOfText({ key, message, contextInfo }: any) {
    if (!message?.conversation || key?.fromMe || key?.remoteJid?.endsWith('@g.us')) return undefined;
    const reply = contextInfo?.externalAdReply;
    return reply?.sourceId || reply?.sourceType || reply?.ctwaClid ? reply : undefined;
  }

  private getAdsMessage(msg: any) {
    interface AdsMessage {
      title: string;
      body: string;
      thumbnailUrl: string;
      sourceUrl: string;
      sourceId?: string;
      sourceType?: string;
      mediaType?: string;
      mediaUrl?: string;
    }

    const externalAdReply =
      msg.extendedTextMessage?.contextInfo?.externalAdReply ||
      msg.message?.extendedTextMessage?.contextInfo?.externalAdReply ||
      msg.message?.contextInfo?.externalAdReply ||
      this.adOfText(msg);

    const adsMessage: AdsMessage | undefined = {
      title: externalAdReply?.title,
      body: externalAdReply?.body,
      thumbnailUrl: externalAdReply?.thumbnailUrl,
      sourceUrl: externalAdReply?.sourceUrl,
      sourceId: externalAdReply?.sourceId,
      sourceType: externalAdReply?.sourceType,
      mediaType: externalAdReply?.mediaType,
      mediaUrl: externalAdReply?.mediaUrl,
    };

    return adsMessage;
  }

  private buildReferralAttributes(adsMessage: {
    title?: string;
    body?: string;
    thumbnailUrl?: string;
    sourceUrl?: string;
    sourceId?: string;
    sourceType?: string;
    mediaType?: string;
    mediaUrl?: string;
  }) {
    const referral: Record<string, string> = {};

    if (adsMessage.sourceId) referral.source_id = adsMessage.sourceId;
    if (adsMessage.sourceType) referral.source_type = adsMessage.sourceType;
    if (adsMessage.sourceUrl) referral.source_url = adsMessage.sourceUrl;
    if (adsMessage.title) referral.headline = adsMessage.title;
    if (adsMessage.body) referral.body = adsMessage.body;
    if (adsMessage.mediaType) referral.media_type = adsMessage.mediaType;
    if (adsMessage.thumbnailUrl) referral.image_url = adsMessage.thumbnailUrl;

    return Object.keys(referral).length > 0 ? referral : undefined;
  }

  private getReactionMessage(msg: any) {
    interface ReactionMessage {
      key: {
        id: string;
        fromMe: boolean;
        remoteJid: string;
        participant?: string;
      };
      text: string;
    }
    const reactionMessage: ReactionMessage | undefined = msg?.reactionMessage;

    return reactionMessage;
  }

  private getTypeMessage(msg: any) {
    const types = {
      conversation: msg.conversation,
      imageMessage: msg.imageMessage?.caption,
      videoMessage: msg.videoMessage?.caption,
      extendedTextMessage: msg.extendedTextMessage?.text,
      messageContextInfo: msg.messageContextInfo?.stanzaId,
      stickerMessage: undefined,
      documentMessage: msg.documentMessage?.caption,
      documentWithCaptionMessage: msg.documentWithCaptionMessage?.message?.documentMessage?.caption,
      audioMessage: msg.audioMessage ? (msg.audioMessage.caption ?? '') : undefined,
      contactMessage: msg.contactMessage?.vcard,
      contactsArrayMessage: msg.contactsArrayMessage,
      locationMessage: msg.locationMessage,
      liveLocationMessage: msg.liveLocationMessage,
      listMessage: msg.listMessage,
      listResponseMessage: msg.listResponseMessage,
      orderMessage: msg.orderMessage,
      quotedProductMessage: msg.contextInfo?.quotedMessage?.productMessage,
      viewOnceMessageV2:
        msg?.message?.viewOnceMessageV2?.message?.imageMessage?.url ||
        msg?.message?.viewOnceMessageV2?.message?.videoMessage?.url ||
        msg?.message?.viewOnceMessageV2?.message?.audioMessage?.url,
    };

    return types;
  }

  private getMessageContent(types: any) {
    const typeKey = Object.keys(types).find((key) => types[key] !== undefined);

    let result = typeKey ? types[typeKey] : undefined;

    // Remove externalAdReplyBody| in Chatwoot
    if (result && typeof result === 'string' && result.includes('externalAdReplyBody|')) {
      result = result.split('externalAdReplyBody|').filter(Boolean).join('');
    }

    // Tratamento de Pedidos do Catálogo (WhatsApp Business Catalog)
    if (typeKey === 'orderMessage' && result.orderId) {
      const now = Date.now();
      // Limpa entradas antigas do cache
      this.processedOrderIds.forEach((timestamp, id) => {
        if (now - timestamp > this.ORDER_CACHE_TTL_MS) {
          this.processedOrderIds.delete(id);
        }
      });
      // Verifica se já processou este orderId
      if (this.processedOrderIds.has(result.orderId)) {
        return undefined; // Ignora duplicado
      }
      this.processedOrderIds.set(result.orderId, now);
    }
    // Tratamento de Produto citado (WhatsApp Desktop)
    if (typeKey === 'quotedProductMessage' && result?.product) {
      const product = result.product;

      // Extrai preço
      let rawPrice = 0;
      const amount = product.priceAmount1000;

      if (Long.isLong(amount)) {
        rawPrice = amount.toNumber();
      } else if (amount && typeof amount === 'object' && 'low' in amount) {
        rawPrice = Long.fromValue(amount).toNumber();
      } else if (typeof amount === 'number') {
        rawPrice = amount;
      }

      const price = (rawPrice / 1000).toLocaleString('pt-BR', {
        style: 'currency',
        currency: product.currencyCode || 'BRL',
      });

      const productTitle = product.title || 'Produto do catálogo';
      const productId = product.productId || 'N/A';

      return (
        `🛒 *PRODUTO DO CATÁLOGO (Desktop)*\n` +
        `━━━━━━━━━━━━━━━━━━━━━\n` +
        `📦 *Produto:* ${productTitle}\n` +
        `💰 *Preço:* ${price}\n` +
        `🆔 *Código:* ${productId}\n` +
        `━━━━━━━━━━━━━━━━━━━━━\n` +
        `_Cliente perguntou: "${types.conversation || 'Me envia este produto?'}"_`
      );
    }
    if (typeKey === 'orderMessage') {
      // Extrai o valor - pode ser Long, objeto {low, high}, ou número direto
      let rawPrice = 0;
      const amount = result.totalAmount1000;

      if (Long.isLong(amount)) {
        rawPrice = amount.toNumber();
      } else if (amount && typeof amount === 'object' && 'low' in amount) {
        // Formato {low: number, high: number, unsigned: boolean}
        rawPrice = Long.fromValue(amount).toNumber();
      } else if (typeof amount === 'number') {
        rawPrice = amount;
      }

      const price = (rawPrice / 1000).toLocaleString('pt-BR', {
        style: 'currency',
        currency: result.totalCurrencyCode || 'BRL',
      });

      const itemCount = result.itemCount || 1;
      const orderTitle = result.orderTitle || 'Produto do catálogo';
      const orderId = result.orderId || 'N/A';

      return (
        `🛒 *NOVO PEDIDO NO CATÁLOGO*\n` +
        `━━━━━━━━━━━━━━━━━━━━━\n` +
        `📦 *Produto:* ${orderTitle}\n` +
        `📊 *Quantidade:* ${itemCount}\n` +
        `💰 *Total:* ${price}\n` +
        `🆔 *Pedido:* #${orderId}\n` +
        `━━━━━━━━━━━━━━━━━━━━━\n` +
        `_Responda para atender este pedido!_`
      );
    }

    if (typeKey === 'locationMessage' || typeKey === 'liveLocationMessage') {
      const latitude = result.degreesLatitude;
      const longitude = result.degreesLongitude;

      const locationName = result?.name;
      const locationAddress = result?.address;

      const formattedLocation =
        `*${i18next.t('cw.locationMessage.location')}:*\n\n` +
        `_${i18next.t('cw.locationMessage.latitude')}:_ ${latitude} \n` +
        `_${i18next.t('cw.locationMessage.longitude')}:_ ${longitude} \n` +
        (locationName ? `_${i18next.t('cw.locationMessage.locationName')}:_ ${locationName}\n` : '') +
        (locationAddress ? `_${i18next.t('cw.locationMessage.locationAddress')}:_ ${locationAddress} \n` : '') +
        `_${i18next.t('cw.locationMessage.locationUrl')}:_ ` +
        `https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`;

      return formattedLocation;
    }

    if (typeKey === 'contactMessage') {
      const vCardData = result.split('\n');
      const contactInfo = {};

      vCardData.forEach((line) => {
        const [key, value] = line.split(':');
        if (key && value) {
          contactInfo[key] = value;
        }
      });

      let formattedContact =
        `*${i18next.t('cw.contactMessage.contact')}:*\n\n` +
        `_${i18next.t('cw.contactMessage.name')}:_ ${contactInfo['FN']}`;

      let numberCount = 1;
      Object.keys(contactInfo).forEach((key) => {
        if (key.startsWith('item') && key.includes('TEL')) {
          const phoneNumber = contactInfo[key];
          formattedContact += `\n_${i18next.t('cw.contactMessage.number')} (${numberCount}):_ ${phoneNumber}`;
          numberCount++;
        } else if (key.includes('TEL')) {
          const phoneNumber = contactInfo[key];
          formattedContact += `\n_${i18next.t('cw.contactMessage.number')} (${numberCount}):_ ${phoneNumber}`;
          numberCount++;
        }
      });

      return formattedContact;
    }

    if (typeKey === 'contactsArrayMessage') {
      const formattedContacts = result.contacts.map((contact) => {
        const vCardData = contact.vcard.split('\n');
        const contactInfo = {};

        vCardData.forEach((line) => {
          const [key, value] = line.split(':');
          if (key && value) {
            contactInfo[key] = value;
          }
        });

        let formattedContact = `*${i18next.t('cw.contactMessage.contact')}:*\n\n_${i18next.t(
          'cw.contactMessage.name',
        )}:_ ${contact.displayName}`;

        let numberCount = 1;
        Object.keys(contactInfo).forEach((key) => {
          if (key.startsWith('item') && key.includes('TEL')) {
            const phoneNumber = contactInfo[key];
            formattedContact += `\n_${i18next.t('cw.contactMessage.number')} (${numberCount}):_ ${phoneNumber}`;
            numberCount++;
          } else if (key.includes('TEL')) {
            const phoneNumber = contactInfo[key];
            formattedContact += `\n_${i18next.t('cw.contactMessage.number')} (${numberCount}):_ ${phoneNumber}`;
            numberCount++;
          }
        });

        return formattedContact;
      });

      const formattedContactsArray = formattedContacts.join('\n\n');

      return formattedContactsArray;
    }

    if (typeKey === 'listMessage') {
      const listTitle = result?.title || 'Unknown';
      const listDescription = result?.description || 'Unknown';
      const listFooter = result?.footerText || 'Unknown';

      let formattedList =
        '*List Menu:*\n\n' +
        '_Title_: ' +
        listTitle +
        '\n' +
        '_Description_: ' +
        listDescription +
        '\n' +
        '_Footer_: ' +
        listFooter;

      if (result.sections && result.sections.length > 0) {
        result.sections.forEach((section, sectionIndex) => {
          formattedList += '\n\n*Section ' + (sectionIndex + 1) + ':* ' + section.title || 'Unknown\n';

          if (section.rows && section.rows.length > 0) {
            section.rows.forEach((row, rowIndex) => {
              formattedList += '\n*Line ' + (rowIndex + 1) + ':*\n';
              formattedList += '_▪️ Title:_ ' + (row.title || 'Unknown') + '\n';
              formattedList += '_▪️ Description:_ ' + (row.description || 'Unknown') + '\n';
              formattedList += '_▪️ ID:_ ' + (row.rowId || 'Unknown') + '\n';
            });
          } else {
            formattedList += '\nNo lines found in this section.\n';
          }
        });
      } else {
        formattedList += '\nNo sections found.\n';
      }

      return formattedList;
    }

    if (typeKey === 'listResponseMessage') {
      const responseTitle = result?.title || 'Unknown';
      const responseDescription = result?.description || 'Unknown';
      const responseRowId = result?.singleSelectReply?.selectedRowId || 'Unknown';

      const formattedResponseList =
        '*List Response:*\n\n' +
        '_Title_: ' +
        responseTitle +
        '\n' +
        '_Description_: ' +
        responseDescription +
        '\n' +
        '_ID_: ' +
        responseRowId;
      return formattedResponseList;
    }

    return result;
  }

  public getConversationMessage(msg: any) {
    const types = this.getTypeMessage(msg);

    const messageContent = this.getMessageContent(types);

    return messageContent;
  }

  public async eventWhatsapp(...args: Parameters<ChatwootService['handleWhatsappEvent']>): Promise<any> {
    return this.forOneCall().handleWhatsappEvent(...args);
  }

  protected async handleWhatsappEvent(event: string, instance: InstanceDto, body: any) {
    try {
      const waInstance = this.waMonitor.waInstances[instance.instanceName];

      if (!waInstance) {
        this.logger.warn('wa instance not found');
        return null;
      }

      const client = await this.clientCw(instance);

      if (!client) {
        this.logger.warn('client not found');
        return null;
      }

      // The other address of an own message may be the one of the account.
      const other = body?.key?.fromMe ? null : body?.key?.remoteJidAlt;
      if (await this.isExcluded(instance, body?.key?.remoteJid, other)) {
        this.logger.warn('Ignoring message from: ' + body.key.remoteJid);
        return;
      }

      if (body?.key?.remoteJid?.includes('@lid')) {
        const { key } = body;
        // The caller goes on with its message (row, webhooks, bots): it only takes the number that WhatsApp gave.
        const given = this.phoneFromWhatsapp(instance, key);
        const resolvedPhone = given ?? (await this.resolveLidToPhone(instance, key));

        if (await this.isExcluded(instance, resolvedPhone)) {
          this.logger.warn('Ignoring message from: ' + key.remoteJid);
          return;
        }

        // With its LID, which is all that a contact of Chatwoot may have so far.
        if (resolvedPhone)
          body = { ...body, key: { ...key, remoteJid: resolvedPhone }, lid: withoutDevice(key.remoteJid) };
        else this.logger.warn('Could not resolve the LID of the event, keeping it');
        if (given) key.remoteJid = given;
      }

      if (event === 'messages.upsert' || event === 'send.message') {
        this.logger.info(`[${event}] New message received - Instance: ${instance.instanceName} - ID: ${body?.key?.id}`);
        if (body.key.remoteJid === 'status@broadcast') {
          return;
        }

        if (body.message?.ephemeralMessage?.message) {
          body.message = {
            ...body.message?.ephemeralMessage?.message,
          };
        }

        const originalMessage = await this.getConversationMessage(body.message);
        let bodyMessage = originalMessage
          ? originalMessage
              .replaceAll(/\*((?!\s)([^\n*]+?)(?<!\s))\*/g, '**$1**')
              .replaceAll(/_((?!\s)([^\n_]+?)(?<!\s))_/g, '*$1*')
              .replaceAll(/~((?!\s)([^\n~]+?)(?<!\s))~/g, '~~$1~~')
          : originalMessage;

        if (bodyMessage && bodyMessage.includes('/survey/responses/') && bodyMessage.includes('http')) {
          return;
        }

        const quotedId = body.contextInfo?.stanzaId || body.message?.contextInfo?.stanzaId;

        let quotedMsg = null;

        if (quotedId)
          quotedMsg = await this.prismaRepository.message.findFirst({
            where: {
              // Every instance in a group stores the message under the same id.
              instanceId: instance.instanceId,
              ...(await messageOfId(this.prismaRepository, instance.instanceId, quotedId)),
              chatwootMessageId: {
                not: null,
              },
            },
          });

        const isMedia = this.isMediaMessage(body.message);

        const adsMessage = this.getAdsMessage(body);

        const reactionMessage = this.getReactionMessage(body.message);
        const isInteractiveButtonMessage = this.isInteractiveButtonMessage(body.messageType, body.message);

        if (!bodyMessage && !isMedia && !reactionMessage && !isInteractiveButtonMessage) {
          this.logger.warn('no body message found');
          return;
        }

        const getConversation = await this.createConversation(instance, body);

        if (!getConversation) {
          this.logger.warn('conversation not found');
          return;
        }

        if (body.key.id && this.isImportHistoryAvailable()) {
          const sourceId = 'WAID:' + body.key.id;
          const messageAlreadySaved = await chatwootImport.getExistingSourceIds([sourceId], getConversation);
          if (messageAlreadySaved) {
            if (messageAlreadySaved.size > 0) {
              this.logger.warn('Message already saved on chatwoot');
              return;
            }
          }
        }

        const messageType = body.key.fromMe ? 'outgoing' : 'incoming';

        let downloadBase64: any;
        if (isMedia) {
          try {
            downloadBase64 = await waInstance?.getBase64FromMediaMessage({
              message: {
                ...body,
              },
            });
          } catch (error) {
            // The agent has to see that something came, with the text it had.
            this.logger.warn(`File not received for Chatwoot: ${error?.message ?? error}`);
            const note = i18next.t('cw.message.fileNotReceived');
            bodyMessage = bodyMessage ? `${bodyMessage}\n\n${note}` : note;
          }
        }

        if (downloadBase64) {
          let nameFile: string;
          const messageBody = body?.message[body?.messageType];
          const originalFilename =
            messageBody?.fileName || messageBody?.filename || messageBody?.message?.documentMessage?.fileName;
          if (originalFilename) {
            const parsedFile = path.parse(originalFilename);
            if (parsedFile.name && parsedFile.ext) {
              nameFile = `${parsedFile.name}-${Math.floor(Math.random() * (99 - 10 + 1) + 10)}${parsedFile.ext}`;
            }
          }

          if (!nameFile) {
            nameFile = `${Math.random().toString(36).substring(7)}.${mimeTypes.extension(downloadBase64.mimetype) || ''}`;
          }

          const fileData = Buffer.from(downloadBase64.base64, 'base64');

          const fileStream = new Readable();
          fileStream._read = () => {};
          fileStream.push(fileData);
          fileStream.push(null);

          if (body.key.remoteJid.includes('@g.us')) {
            const participantName = body.pushName;
            const rawPhoneNumber =
              body.key.addressingMode === 'lid' && !body.key.fromMe && body.key.participantAlt
                ? body.key.participantAlt.split('@')[0].split(':')[0]
                : body.key.participant.split('@')[0].split(':')[0];
            const formattedPhoneNumber = parsePhoneNumberFromString(`+${rawPhoneNumber}`).formatInternational();

            let content: string;

            if (!body.key.fromMe) {
              content = bodyMessage
                ? `**${formattedPhoneNumber} - ${participantName}:**\n\n${bodyMessage}`
                : `**${formattedPhoneNumber} - ${participantName}:**`;
            } else {
              content = bodyMessage || '';
            }

            const send = await this.sendData(
              getConversation,
              fileStream,
              nameFile,
              messageType,
              content,
              instance,
              body,
              'WAID:' + body.key.id,
              quotedMsg,
            );

            if (!send) {
              this.logger.warn('message not sent');
              return;
            }

            return send;
          } else {
            const send = await this.sendData(
              getConversation,
              fileStream,
              nameFile,
              messageType,
              bodyMessage,
              instance,
              body,
              'WAID:' + body.key.id,
              quotedMsg,
            );

            if (!send) {
              this.logger.warn('message not sent');
              return;
            }

            return send;
          }
        }

        if (reactionMessage) {
          if (reactionMessage.text) {
            const send = await this.createMessage(
              instance,
              getConversation,
              reactionMessage.text,
              messageType,
              false,
              [],
              {
                message: { extendedTextMessage: { contextInfo: { stanzaId: reactionMessage.key.id } } },
              },
              'WAID:' + body.key.id,
              quotedMsg,
            );
            if (!send) {
              this.logger.warn('message not sent');
              return;
            }
          }

          return;
        }

        if (isInteractiveButtonMessage) {
          const buttons = body.message.interactiveMessage.nativeFlowMessage.buttons;
          this.logger.info(`is Interactive Button Message: ${buttons?.length} buttons`);

          for (const button of buttons) {
            const buttonParams = JSON.parse(button.buttonParamsJson);
            const paymentSettings = buttonParams.payment_settings;

            if (button.name === 'payment_info' && paymentSettings[0].type === 'pix_static_code') {
              const pixSettings = paymentSettings[0].pix_static_code;
              const pixKeyType = (() => {
                switch (pixSettings.key_type) {
                  case 'EVP':
                    return 'Chave Aleatória';
                  case 'EMAIL':
                    return 'E-mail';
                  case 'PHONE':
                    return 'Telefone';
                  default:
                    return pixSettings.key_type;
                }
              })();
              const pixKey = pixSettings.key_type === 'PHONE' ? pixSettings.key.replace('+55', '') : pixSettings.key;
              const content = `*${pixSettings.merchant_name}*\nChave PIX: ${pixKey} (${pixKeyType})`;

              const send = await this.createMessage(
                instance,
                getConversation,
                content,
                messageType,
                false,
                [],
                body,
                'WAID:' + body.key.id,
                quotedMsg,
              );
              if (!send) this.logger.warn('message not sent');
            } else {
              this.logger.warn('Interactive Button Message not mapped');
            }
          }
          return;
        }

        const isAdsMessage = (adsMessage && adsMessage.title) || adsMessage.body || adsMessage.thumbnailUrl;
        if (isAdsMessage) {
          const truncStr = (str: string, len: number) => {
            if (!str) return '';

            return str.length > len ? str.substring(0, len) + '...' : str;
          };

          const title = truncStr(adsMessage.title, 40);
          const description = truncStr(adsMessage?.body, 75);
          const referralAttributes = this.buildReferralAttributes(adsMessage);
          const adCaption = `${bodyMessage}\n\n\n**${title}**\n${description}\n${adsMessage.sourceUrl ?? ''}`;

          const sendWithoutThumbnail = async () => {
            const send = await this.createMessage(
              instance,
              getConversation,
              adCaption,
              messageType,
              false,
              [],
              body,
              'WAID:' + body.key.id,
              quotedMsg,
              referralAttributes,
            );

            if (!send) {
              this.logger.warn('message not sent');
              return;
            }

            return send;
          };

          let imgBuffer;
          try {
            // Whoever wrote chose the address, and would see the one of the server.
            const agent = await waInstance.mediaAgent?.();
            const config: AxiosRequestConfig = {
              responseType: 'arraybuffer',
              maxContentLength: MAX_THUMBNAIL_BYTES,
              signal: AbortSignal.timeout(THUMBNAIL_TIMEOUT_MS),
            };
            const proxy = agent && { httpAgent: agent, httpsAgent: agent };
            imgBuffer = (await publicGet<ArrayBuffer>(adsMessage.thumbnailUrl, config, proxy, 5)).response;
          } catch (error) {
            this.logger.warn(`Failed to download ads thumbnail: ${error?.message || error}`);
            return sendWithoutThumbnail();
          }

          const extension = mimeTypes.extension(imgBuffer.headers['content-type'] as string);
          const mimeType = extension && mimeTypes.lookup(extension);

          if (!mimeType) {
            this.logger.warn('mimetype of Ads message not found');
            return sendWithoutThumbnail();
          }

          const random = Math.random().toString(36).substring(7);
          const nameFile = `${random}.${mimeTypes.extension(mimeType)}`;
          const fileData = Buffer.from(imgBuffer.data, 'binary');

          let processedBuffer: Buffer = fileData;
          try {
            if (!PICTURE_START.test(fileData.toString('latin1', 0, 12))) throw new Error('not a picture');
            // Only the first page, turned as the photo says, and within the limit of pixels. A small damage is no reason
            // to send the whole file.
            processedBuffer = await sharp(fileData, { limitInputPixels: MAX_THUMBNAIL_PIXELS, failOn: 'none' })
              .rotate()
              .resize(320, 180, { fit: 'cover' })
              .png()
              .timeout({ seconds: THUMBNAIL_TIMEOUT_MS / 1000 })
              .toBuffer();
          } catch (error) {
            this.logger.warn(`Failed to resize the ads thumbnail, sending it as it came: ${error?.message || error}`);
          }

          const fileStream = new Readable();
          fileStream._read = () => {}; // _read is required but you can noop it
          fileStream.push(processedBuffer);
          fileStream.push(null);

          const send = await this.sendData(
            getConversation,
            fileStream,
            nameFile,
            messageType,
            adCaption,
            instance,
            body,
            'WAID:' + body.key.id,
            quotedMsg,
            referralAttributes,
          );

          if (send === false) return sendWithoutThumbnail();

          if (!send) {
            this.logger.warn('message not sent');
            return;
          }

          return send;
        }

        if (body.key.remoteJid.includes('@g.us')) {
          const participantName = body.pushName;
          const rawPhoneNumber =
            body.key.addressingMode === 'lid' && !body.key.fromMe && body.key.participantAlt
              ? body.key.participantAlt.split('@')[0].split(':')[0]
              : body.key.participant.split('@')[0].split(':')[0];
          const formattedPhoneNumber = parsePhoneNumberFromString(`+${rawPhoneNumber}`).formatInternational();

          let content: string;

          if (!body.key.fromMe) {
            content = `**${formattedPhoneNumber} - ${participantName}:**\n\n${bodyMessage}`;
          } else {
            content = `${bodyMessage}`;
          }

          const send = await this.createMessage(
            instance,
            getConversation,
            content,
            messageType,
            false,
            [],
            body,
            'WAID:' + body.key.id,
            quotedMsg,
          );

          if (!send) {
            this.logger.warn('message not sent');
            return;
          }

          return send;
        } else {
          const send = await this.createMessage(
            instance,
            getConversation,
            bodyMessage,
            messageType,
            false,
            [],
            body,
            'WAID:' + body.key.id,
            quotedMsg,
          );

          if (!send) {
            this.logger.warn('message not sent');
            return;
          }

          return send;
        }
      }

      if (event === Events.MESSAGES_DELETE) {
        const chatwootDelete = this.configService.get<Chatwoot>('CHATWOOT').MESSAGE_DELETE;

        if (chatwootDelete === true) {
          if (!body?.key?.id) {
            this.logger.warn('message id not found');
            return;
          }

          const message = await this.getChangedMessage(instance, body);

          if (message?.chatwootMessageId && message?.chatwootConversationId) {
            await this.prismaRepository.message.deleteMany({
              where: { id: message.id, instanceId: instance.instanceId },
            });

            return await client.messages.delete({
              accountId: this.provider.accountId,
              conversationId: message.chatwootConversationId,
              messageId: message.chatwootMessageId,
            });
          }
        }
      }

      if (event === 'messages.edit' || event === 'send.message.update') {
        const editedMessageContentRaw =
          body?.editedMessage?.conversation ??
          body?.editedMessage?.extendedTextMessage?.text ??
          body?.editedMessage?.imageMessage?.caption ??
          body?.editedMessage?.videoMessage?.caption ??
          body?.editedMessage?.documentMessage?.caption ??
          (typeof body?.text === 'string' ? body.text : undefined);

        const editedMessageContent = (editedMessageContentRaw ?? '').trim();

        if (!editedMessageContent) {
          this.logger.info('[CW.EDIT] Conteúdo vazio — ignorando (DELETE tratará se for revoke).');
          return;
        }

        const message = await this.getChangedMessage(instance, body);

        if (!message) {
          this.logger.warn('Message not found for edit event');
          return;
        }

        const key = message.key as WAMessageKey;

        const messageType = key?.fromMe ? 'outgoing' : 'incoming';

        if (message && message.chatwootConversationId && message.chatwootMessageId) {
          // Criar nova mensagem com formato: "Mensagem editada:\n\nteste1"
          const editedText = `\n\n\`${i18next.t('cw.message.edited')}:\`\n\n${editedMessageContent}`;

          const send = await this.createMessage(
            instance,
            message.chatwootConversationId,
            editedText,
            messageType,
            false,
            [],
            {
              message: { extendedTextMessage: { contextInfo: { stanzaId: key.id } } },
              repliesTo: message.chatwootMessageId,
            },
            'WAID:' + body.key.id,
            null,
          );
          if (!send) {
            this.logger.warn('edited message not sent');
            return;
          }
        }
        return;
      }

      if (event === 'messages.read') {
        if (!body?.key?.id || !body?.key?.remoteJid) {
          this.logger.warn('message id not found');
          return;
        }

        const message = await this.getChangedMessage(instance, body);
        const conversationId = message?.chatwootConversationId;
        const contactInboxSourceId = message?.chatwootContactInboxSourceId;

        if (conversationId) {
          let sourceId = contactInboxSourceId;
          const inbox = (await this.getInbox(instance)) as inbox & {
            inbox_identifier?: string;
          };

          if (!sourceId && inbox) {
            const conversation = (await client.conversations.get({
              accountId: this.provider.accountId,
              conversationId: conversationId,
            })) as conversation_show & {
              last_non_activity_message: { conversation: { contact_inbox: contact_inboxes } };
            };
            sourceId = conversation.last_non_activity_message?.conversation?.contact_inbox?.source_id;
          }

          if (sourceId && inbox?.inbox_identifier) {
            const url =
              `/public/api/v1/inboxes/${inbox.inbox_identifier}/contacts/${sourceId}` +
              `/conversations/${conversationId}/update_last_seen`;
            await chatwootRequest(this.getClientCwConfig(), {
              method: 'POST',
              url: url,
            });
          }
        }
        return;
      }

      if (event === 'status.instance') {
        const data = body;
        const inbox = await this.getInbox(instance);

        if (!inbox) {
          this.logger.warn('inbox not found');
          return;
        }

        const msgStatus = i18next.t('cw.inbox.status', {
          inboxName: inbox.name,
          state: data.status,
        });

        await this.createBotMessage(instance, msgStatus, 'incoming');
      }

      if (event === 'connection.update' && body.status === 'open') {
        const waInstance = this.waMonitor.waInstances[instance.instanceName];
        if (!waInstance) return;

        const now = Date.now();
        const timeSinceLastNotification = now - (waInstance.lastConnectionNotification || 0);

        // Se a conexão foi estabelecida via QR code, notifica imediatamente.
        if (waInstance.qrCode && waInstance.qrCode.count > 0) {
          const msgConnection = i18next.t('cw.inbox.connected');
          await this.createBotMessage(instance, msgConnection, 'incoming');
          waInstance.qrCode.count = 0;
          waInstance.lastConnectionNotification = now;
          chatwootImport.clearAll(instance);
        }
        // Se não foi via QR code, verifica o throttling.
        else if (timeSinceLastNotification >= 30000) {
          const msgConnection = i18next.t('cw.inbox.connected');
          await this.createBotMessage(instance, msgConnection, 'incoming');
          waInstance.lastConnectionNotification = now;
        } else {
          this.logger.warn(
            `Connection notification skipped for ${instance.instanceName} - too frequent (${timeSinceLastNotification}ms since last)`,
          );
        }
      }

      if (event === 'qrcode.updated') {
        if (body.statusCode === 500) {
          const erroQRcode = `🚨 ${i18next.t('qrlimitreached')}`;
          return await this.createBotMessage(instance, erroQRcode, 'incoming');
        } else {
          const fileData = Buffer.from(body?.qrcode.base64.replace('data:image/png;base64,', ''), 'base64');

          const fileStream = new Readable();
          fileStream._read = () => {};
          fileStream.push(fileData);
          fileStream.push(null);

          let msgQrCode = `⚡️${i18next.t('qrgeneratedsuccesfully')}\n\n${i18next.t('scanqr')}`;

          if (body?.qrcode?.pairingCode) {
            msgQrCode =
              msgQrCode +
              `\n\n*Pairing Code:* ${body.qrcode.pairingCode.substring(0, 4)}-${body.qrcode.pairingCode.substring(
                4,
                8,
              )}`;
          }

          await this.createBotQr(instance, msgQrCode, 'incoming', fileStream, `${instance.instanceName}.png`);
        }
      }
    } catch (error) {
      this.logger.error(error);
    }
  }

  public normalizeJidIdentifier(remoteJid: string) {
    if (!remoteJid) {
      return '';
    }
    if (remoteJid.includes('@lid')) {
      return remoteJid;
    }
    return remoteJid.replace(/:\d+/, '').split('@')[0];
  }

  /**
   * Limpa entradas antigas do cache de mapeamento LID
   */
  private cleanLidCache() {
    const now = Date.now();
    for (const map of [this.lidToPhoneMap, this.lidToContactMap]) {
      map.forEach((value, lid) => {
        if (now - value.timestamp > this.LID_CACHE_TTL_MS) map.delete(lid);
      });
    }
  }

  /**
   * The phone number that WhatsApp gives for the LID of a message, or gave in an earlier one of the same instance.
   * An own message teaches nothing: its remoteJidAlt may be the number of the account instead of the contact's.
   */
  private phoneFromWhatsapp(instance: InstanceDto, { remoteJid, remoteJidAlt, fromMe }: any): string | null {
    const cacheKey = `${instance.instanceName}:${remoteJid}`;
    const known = this.lidToPhoneMap.get(cacheKey)?.phone ?? null;
    const alternative = remoteJidAlt && !remoteJidAlt.includes('@lid') ? withoutDevice(remoteJidAlt) : null;

    if (fromMe) {
      const user = (jid?: string) => jid?.split('@')[0].split(':')[0];
      const isOwnNumber = user(alternative) === user(this.waMonitor.waInstances[instance.instanceName]?.wuid);
      return known ?? (isOwnNumber ? null : alternative);
    }
    if (!alternative) return known;

    this.cleanLidCache();
    this.lidToContactMap.delete(cacheKey);
    this.lidToPhoneMap.set(cacheKey, { phone: alternative, timestamp: Date.now() });
    return alternative;
  }

  /** The number that WhatsApp has for a LID in its own memory of this instance. It asks nobody. */
  public async phoneOfLid(instance: InstanceDto, lid: string): Promise<string | null> {
    const known = this.lidToPhoneMap.get(`${instance.instanceName}:${lid}`)?.phone;
    if (known) return known;

    try {
      const { client } = this.waMonitor.waInstances[instance.instanceName] ?? {};
      const phone = await client?.signalRepository?.lidMapping?.getPNForLID(lid);
      return phone ? withoutDevice(phone) : null;
    } catch (error) {
      this.logger.warn(`Error looking for the number of a LID: ${error}`);
      return null;
    }
  }

  /** The LID that WhatsApp has for a number in its own memory of this instance. Without `useUSync: false` it asks the network. */
  private async lidOfPhone(instance: InstanceDto, phone: string): Promise<string | null> {
    try {
      const { client } = this.waMonitor.waInstances[instance.instanceName] ?? {};
      const lid = await client?.signalRepository?.lidMapping?.getLIDForPN(phone, { useUSync: false });
      return lid ? withoutDevice(lid) : null;
    } catch (error) {
      this.logger.warn(`Error looking for the LID of a number: ${error}`);
      return null;
    }
  }

  /** The rule of the import: who is excluded by their LID is out by their number too, when WhatsApp has told it. */
  private async isExcluded(instance: InstanceDto, ...jids: Array<string | null | undefined>): Promise<boolean> {
    const ignoreJids: unknown = this.provider?.ignoreJids;
    if (isIgnoredJid(ignoreJids, ...jids)) return true;
    if (!Array.isArray(ignoreJids) || !jids.some(isPhoneJid)) return false;

    const phones = await Promise.all(ignoreJids.filter(isLidJid).map((lid) => this.phoneOfLid(instance, lid)));
    return phones.some((phone) => phone && jids.includes(phone));
  }

  /** Whether somebody who writes in a group is excluded one by one. The group itself, and `@s.whatsapp.net`, say nothing. */
  private async isExcludedMember(instance: InstanceDto, ...jids: Array<string | undefined>): Promise<boolean> {
    const ignoreJids: unknown = this.provider?.ignoreJids;
    const excluded = Array.isArray(ignoreJids) ? ignoreJids.filter((jid) => !String(jid).startsWith('@')) : [];
    if (!excluded.length) return false;

    const known = jids.filter(Boolean).map(withoutDevice);
    const phones = await Promise.all(
      [...known, ...excluded].filter(isLidJid).map((lid) => this.phoneOfLid(instance, lid)),
    );
    const lids = known.filter(isLidJid).length;
    // The numbers of the member are excluded, or the member has the number of an excluded LID.
    return (
      isIgnoredJid(excluded, ...known, ...phones.slice(0, lids)) ||
      phones.slice(lids).some((phone) => known.includes(phone))
    );
  }

  /** Who a message is with. Only what WhatsApp says: the digits of a LID, or the id of a channel, are no phone number. */
  public async addressOf(
    instance: InstanceDto,
    key: any,
    phoneOfLid = (lid: string) => this.phoneOfLid(instance, lid),
  ): Promise<ChatAddress> {
    const jid = key.remoteJid?.includes('@') ? withoutDevice(key.remoteJid) : `${key.remoteJid}@s.whatsapp.net`;
    if (isLidJid(jid)) {
      const phone = this.phoneFromWhatsapp(instance, { ...key, remoteJid: jid }) ?? (await phoneOfLid(jid));
      return { phone: isPhoneJid(phone) ? phone : null, lid: jid };
    }
    // The other address of an own message may be the one of the account.
    const lid = !key.fromMe && isLidJid(key.remoteJidAlt) ? withoutDevice(key.remoteJidAlt) : null;
    return { phone: isPhoneJid(jid) ? jid : null, lid };
  }

  /**
   * Phone number of a LID, or null. The one of a Chatwoot contact only chooses the conversation in that Chatwoot, and is
   * never given back to the caller. It is remembered apart: the contact stops being found by its LID once it is updated.
   */
  private async resolveLidToPhone(instance: InstanceDto, messageKey: any): Promise<string | null> {
    const { remoteJid } = messageKey;
    if (!remoteJid?.includes('@lid')) return remoteJid;

    const given = this.phoneFromWhatsapp(instance, messageKey);
    if (given) return given;

    const mapped = await this.phoneOfLid(instance, withoutDevice(remoteJid));
    const memoryKey = `${instance.instanceName}:${remoteJid}`;
    if (mapped) {
      this.lidToContactMap.delete(memoryKey);
      return mapped;
    }

    try {
      const lidIdentifier = this.normalizeJidIdentifier(remoteJid);
      const contact = await this.findContactByIdentifier(instance, lidIdentifier);

      // Contacts created from a LID carry the LID digits as phone_number.
      // That is not a WhatsApp number and must not be used as one.
      const lidDigits = remoteJid.split('@')[0].split(':')[0];
      const phoneDigits = contact?.phone_number?.replace(/\D/g, '');
      if (phoneDigits && phoneDigits !== lidDigits) {
        const phone = phoneDigits + '@s.whatsapp.net';
        this.cleanLidCache();
        this.lidToContactMap.set(memoryKey, { phone, timestamp: Date.now() });
        return phone;
      }
      // An agent took the phone out of it.
      if (contact) this.lidToContactMap.delete(memoryKey);
    } catch (error) {
      this.logger.warn(`Error looking for the contact of a LID: ${error}`);
    }

    return this.lidToContactMap.get(memoryKey)?.phone ?? null;
  }

  public startImportHistoryMessages(instance: InstanceDto) {
    if (!this.isImportHistoryAvailable()) {
      return;
    }

    this.forOneCall().createBotMessage(instance, i18next.t('cw.import.startImport'), 'incoming');
  }

  public isImportHistoryAvailable() {
    const uri = this.configService.get<Chatwoot>('CHATWOOT').IMPORT.DATABASE.CONNECTION.URI;

    return uri && uri !== 'postgres://user:password@hostname:port/dbname';
  }

  public addHistoryMessages(instance: InstanceDto, messagesRaw: MessageModel[]) {
    if (!this.isImportHistoryAvailable()) {
      return;
    }

    chatwootImport.addHistoryMessages(instance, messagesRaw);
  }

  public addHistoryContacts(instance: InstanceDto, contactsRaw: ContactModel[]) {
    if (!this.isImportHistoryAvailable()) {
      return;
    }

    return chatwootImport.addHistoryContacts(instance, contactsRaw, (lid) => this.phoneOfLid(instance, lid));
  }

  public async importHistoryMessages(...args: Parameters<ChatwootService['runHistoryImport']>): Promise<any> {
    return this.forOneCall().runHistoryImport(...args);
  }

  protected async runHistoryImport(instance: InstanceDto) {
    if (!this.isImportHistoryAvailable()) {
      return;
    }

    // The inbox can come from the cache, so nothing else is sure to load the provider before it is used.
    await this.clientCw(instance);

    this.createBotMessage(instance, i18next.t('cw.import.importingMessages'), 'incoming');

    const result = await chatwootImport.importHistoryMessages(
      instance,
      this,
      await this.getInbox(instance),
      this.provider,
    );
    this.updateContactAvatarInRecentConversations(instance);

    const totalMessagesImported = result?.imported;
    let msg = Number.isInteger(totalMessagesImported)
      ? i18next.t('cw.import.messagesImported', { totalMessagesImported })
      : i18next.t('cw.import.messagesException');

    const leftOut = Object.values(result?.leftOut ?? {}).reduce((total, count) => total + count, 0);
    if (leftOut) msg += `\n${i18next.t('cw.import.messagesLeftOut', { leftOut, ...result.leftOut })}`;

    this.createBotMessage(instance, msg, 'incoming');

    return totalMessagesImported;
  }

  public async updateContactAvatarInRecentConversations(instance: InstanceDto, limitContacts = 100) {
    try {
      if (!this.isImportHistoryAvailable()) {
        return;
      }

      const client = await this.clientCw(instance);
      if (!client) {
        this.logger.warn('client not found');
        return null;
      }

      const inbox = await this.getInbox(instance);
      if (!inbox) {
        this.logger.warn('inbox not found');
        return null;
      }

      const recentContacts = await chatwootImport.getContactsOrderByRecentConversations(
        inbox,
        this.provider,
        limitContacts,
      );

      const contactIdentifiers = recentContacts
        .map((contact) => contact.identifier)
        .filter((identifier) => identifier !== null);

      const contactsWithProfilePicture = (
        await this.prismaRepository.contact.findMany({
          where: {
            instanceId: instance.instanceId,
            remoteJid: {
              in: contactIdentifiers,
            },
            profilePicUrl: {
              not: null,
            },
          },
        })
      ).reduce(
        (acc: Map<string, ContactModel>, contact: ContactModel) => acc.set(contact.remoteJid, contact),
        new Map(),
      );

      const { accountId } = this.provider;
      for (const { id, identifier } of recentContacts) {
        const avatar_url = contactsWithProfilePicture.get(identifier)?.profilePicUrl;
        if (!avatar_url) continue;
        try {
          await client.contacts.update({ accountId, id, data: { avatar_url } });
        } catch (error) {
          this.logger.error(`Error on update avatar of a recent contact: ${error?.message}`);
        }
      }
    } catch (error) {
      this.logger.error(`Error on update avatar in recent conversations: ${error.toString()}`);
    }
  }

  public async syncLostMessages(...args: Parameters<ChatwootService['runLostMessagesSync']>): Promise<any> {
    return this.forOneCall().runLostMessagesSync(...args);
  }

  protected async runLostMessagesSync(
    instance: InstanceDto,
    chatwootConfig: ChatwootDto,
    prepareMessage: (message: any) => any,
  ) {
    try {
      if (!this.isImportHistoryAvailable()) {
        return;
      }
      if (!this.configService.get<Database>('DATABASE').SAVE_DATA.MESSAGE_UPDATE) {
        return;
      }

      // The inbox can come from the cache, so nothing else is sure to load the provider before it is used.
      await this.clientCw(instance);

      const inbox = await this.getInbox(instance);

      const sqlMessages = `select * from messages m
      where account_id = $1
      and inbox_id = $2
      and created_at >= now() - interval '6h'
      order by created_at desc`;

      const messagesData = (await this.pgClient.query(sqlMessages, [chatwootConfig.accountId, inbox.id]))?.rows;
      const ids: string[] = messagesData
        .filter((message) => !!message.source_id)
        .map((message) => message.source_id.replace('WAID:', ''));

      const savedMessages = await this.prismaRepository.message.findMany({
        where: {
          Instance: { name: instance.instanceName },
          messageTimestamp: { gte: Number(dayjs().subtract(6, 'hours').unix()) },
          AND: ids.map((id) => ({ key: { path: jsonPath('id'), not: id } })),
        },
      });

      const filteredMessages = savedMessages.filter(
        (msg: any) => !chatwootImport.isIgnorePhoneNumber(msg.key?.remoteJid),
      );
      const messagesRaw: any[] = [];
      for (const m of filteredMessages) {
        if (!m.message || !m.key || !m.messageTimestamp) {
          continue;
        }

        if (Long.isLong(m?.messageTimestamp)) {
          m.messageTimestamp = m.messageTimestamp?.toNumber();
        }

        messagesRaw.push(prepareMessage(m as any));
      }

      this.addHistoryMessages(
        instance,
        messagesRaw.filter((msg) => !chatwootImport.isIgnorePhoneNumber(msg.key?.remoteJid)),
      );

      await chatwootImport.importHistoryMessages(instance, this, inbox, this.provider);
      const waInstance = this.waMonitor.waInstances[instance.instanceName];
      waInstance.clearCacheChatwoot();
    } catch {
      return;
    }
  }
}
