// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { InstanceDto } from '@api/dto/instance.dto';
import { ChatwootDto } from '@api/integrations/chatbot/chatwoot/dto/chatwoot.dto';
import { postgresClient } from '@api/integrations/chatbot/chatwoot/libs/postgres.client';
import { ChatwootService } from '@api/integrations/chatbot/chatwoot/services/chatwoot.service';
import { Chatwoot, configService } from '@config/env.config';
import { inbox } from '@figuro/chatwoot-sdk';
import { Chatwoot as ChatwootModel, Contact, Message } from '@prisma/client';
import { RedactedLogger } from '@utils/redactedLogger';
import { proto } from 'baileys';

import { canBe, ChatAddress, isIgnoredJid, isLidJid, isPhoneJid, phoneVariants } from './chat-address';

type ChatwootUser = {
  user_type: string;
  user_id: number;
};

type FksChatwoot = {
  identifier: string;
  contact_id: string;
  conversation_id: string;
};

/** The messages of a chat that go to Chatwoot. The identifier is its phone number, or its LID when that is all there is. */
type ImportedChat = ChatAddress & { identifier: string; messages: Array<{ message: any; content: string }> };

/** Messages that did not go to Chatwoot. The ones that were there already are not among them. */
export type LeftOut = { excluded: number; withoutNumber: number; withoutText: number };

/** The phone number that WhatsApp gave for a LID. */
type PhoneOfLid = (lid: string) => Promise<string | null>;

const digits = (jid: string) => jid.split('@')[0];

/** PostgreSQL refuses the whole batch for one of these characters. */
const withoutNul = (text?: string | null) => text?.split('\0').join('');

/** Asks only once for each LID. */
const once = (find: PhoneOfLid): PhoneOfLid => {
  const asked = new Map<string, Promise<string | null>>();
  return (lid) => {
    if (!asked.has(lid)) asked.set(lid, find(lid));
    return asked.get(lid);
  };
};

type IWebMessageInfo = Omit<proto.IWebMessageInfo, 'key'> & Partial<Pick<proto.IWebMessageInfo, 'key'>>;

class ChatwootImport {
  private logger = new RedactedLogger('ChatwootImport');
  private repositoryMessagesCache = new Map<string, Set<string>>();
  private historyMessages = new Map<string, Message[]>();
  private historyContacts = new Map<string, Contact[]>();
  private phoneOfLid = new Map<string, PhoneOfLid>();

  public getRepositoryMessagesCache(instance: InstanceDto) {
    return this.repositoryMessagesCache.has(instance.instanceName)
      ? this.repositoryMessagesCache.get(instance.instanceName)
      : null;
  }

  public setRepositoryMessagesCache(instance: InstanceDto, repositoryMessagesCache: Set<string>) {
    this.repositoryMessagesCache.set(instance.instanceName, repositoryMessagesCache);
  }

  public deleteRepositoryMessagesCache(instance: InstanceDto) {
    this.repositoryMessagesCache.delete(instance.instanceName);
  }

  public addHistoryMessages(instance: InstanceDto, messagesRaw: Message[]) {
    const actualValue = this.historyMessages.has(instance.instanceName)
      ? this.historyMessages.get(instance.instanceName)
      : [];
    this.historyMessages.set(instance.instanceName, [...actualValue, ...messagesRaw]);
  }

  public addHistoryContacts(instance: InstanceDto, contactsRaw: Contact[], phoneOfLid?: PhoneOfLid) {
    if (phoneOfLid) this.phoneOfLid.set(instance.instanceName, phoneOfLid);
    const actualValue = this.historyContacts.has(instance.instanceName)
      ? this.historyContacts.get(instance.instanceName)
      : [];
    this.historyContacts.set(instance.instanceName, actualValue.concat(contactsRaw));
  }

  public deleteHistoryMessages(instance: InstanceDto) {
    this.historyMessages.delete(instance.instanceName);
  }

  public deleteHistoryContacts(instance: InstanceDto) {
    this.historyContacts.delete(instance.instanceName);
    this.phoneOfLid.delete(instance.instanceName);
  }

  public clearAll(instance: InstanceDto) {
    this.deleteRepositoryMessagesCache(instance);
    this.deleteHistoryMessages(instance);
    this.deleteHistoryContacts(instance);
  }

  public getHistoryMessagesLenght(instance: InstanceDto) {
    return this.historyMessages.get(instance.instanceName)?.length ?? 0;
  }

  public async importHistoryContacts(instance: InstanceDto, provider: ChatwootDto) {
    try {
      if (this.getHistoryMessagesLenght(instance) > 0) {
        return;
      }

      const pgClient = postgresClient.getChatwootConnection();

      if (!(await this.getChatwootUser(provider))) {
        throw new Error('The token does not belong to the configured Chatwoot account.');
      }

      let totalContactsImported = 0;

      const contacts = this.historyContacts.get(instance.instanceName) || [];
      const phoneOfLid = once(this.phoneOfLid.get(instance.instanceName) ?? (async () => null));
      if (contacts.length === 0) {
        return 0;
      }
      const jids = contacts.map(({ remoteJid }) => remoteJid);
      const lidOf = jids.some(isPhoneJid)
        ? await this.lidsByPhone(provider, jids, phoneOfLid)
        : new Map<string, string>();

      let contactsChunk: Contact[] = this.sliceIntoChunks(contacts, 3000);
      while (contactsChunk.length > 0) {
        const labelSql = 'SELECT id FROM labels WHERE title = $1 AND account_id = $2 LIMIT 1';

        let labelId = (await pgClient.query(labelSql, [provider.nameInbox, provider.accountId]))?.rows[0]?.id;

        if (!labelId) {
          // creating label in chatwoot db and getting the id
          const sqlLabel = `INSERT INTO labels (title, color, show_on_sidebar, account_id, created_at, updated_at) VALUES ($1, '#34039B', true, $2, NOW(), NOW()) RETURNING id`;

          labelId = (await pgClient.query(sqlLabel, [provider.nameInbox, provider.accountId]))?.rows[0]?.id;
        }

        // inserting contacts in chatwoot db
        let sqlInsert = `INSERT INTO contacts
          (name, phone_number, account_id, identifier, created_at, updated_at) VALUES `;
        const bindInsert = [provider.accountId];

        const toImport = await this.contactsToImport(contactsChunk, provider, lidOf, phoneOfLid);
        if (toImport.length === 0) {
          contactsChunk = this.sliceIntoChunks(contacts, 3000);
          continue;
        }

        for (const contact of toImport) {
          const isGroup = this.isIgnorePhoneNumber(contact.identifier);

          const contactName = isGroup ? `${contact.name} (GROUP)` : contact.name;
          bindInsert.push(contactName);
          const bindName = `$${bindInsert.length}`;

          let bindPhoneNumber: string;
          if (contact.phone) {
            bindInsert.push(`+${digits(contact.phone)}`);
            bindPhoneNumber = `$${bindInsert.length}`;
          } else {
            bindPhoneNumber = 'NULL';
          }
          bindInsert.push(contact.identifier);
          const bindIdentifier = `$${bindInsert.length}`;

          sqlInsert += `(${bindName}, ${bindPhoneNumber}, $1, ${bindIdentifier}, NOW(), NOW()),`;
        }
        if (sqlInsert.slice(-1) === ',') {
          sqlInsert = sqlInsert.slice(0, -1);
        }
        // An agent may have edited the contact: only what is missing is filled, and what is just the number or the LID.
        sqlInsert += ` ON CONFLICT (identifier, account_id)
                       DO UPDATE SET
                        name = CASE
                          WHEN COALESCE(ltrim(contacts.name, '+'), '') IN ('', split_part(contacts.identifier, '@', 1))
                          THEN EXCLUDED.name ELSE contacts.name END,
                        phone_number = CASE
                          WHEN COALESCE(ltrim(contacts.phone_number, '+'), '') IN ('', split_part(contacts.identifier, '@', 1))
                          THEN COALESCE(EXCLUDED.phone_number, contacts.phone_number) ELSE contacts.phone_number END,
                        updated_at = NOW()`;

        const imported = (await pgClient.query(sqlInsert, bindInsert))?.rowCount ?? 0;
        totalContactsImported += imported;

        const sqlTag = `INSERT INTO tags (name, taggings_count) VALUES ($1, 0) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`;

        const tagId = (await pgClient.query(sqlTag, [provider.nameInbox]))?.rows[0]?.id;

        // Who already has the label from an earlier import is neither labelled nor counted again.
        const sqlInsertLabel = `INSERT INTO taggings (tag_id, taggable_type, taggable_id, context, created_at)
          SELECT $1::int, 'Contact', contacts.id, 'labels', NOW() FROM contacts
          WHERE contacts.account_id = $2 AND contacts.identifier = ANY($3)
            AND NOT EXISTS (
              SELECT 1 FROM taggings
              WHERE tag_id = $1 AND taggable_type = 'Contact' AND taggable_id = contacts.id AND context = 'labels'
            )`;

        const identifiers = toImport.map((contact) => contact.identifier);
        const labelled =
          (await pgClient.query(sqlInsertLabel, [tagId, provider.accountId, identifiers]))?.rowCount ?? 0;

        await pgClient.query('UPDATE tags SET taggings_count = COALESCE(taggings_count, 0) + $2 WHERE id = $1', [
          tagId,
          labelled,
        ]);

        contactsChunk = this.sliceIntoChunks(contacts, 3000);
      }

      this.deleteHistoryContacts(instance);

      return totalContactsImported;
    } catch (error) {
      this.logger.error(`Error on import history contacts: ${error.toString()}`);
    }
  }

  /**
   * The LID of each number, for the LIDs that matter here: the given ones, the excluded ones and the contacts that
   * Chatwoot knows by it, with whatever phone they have there.
   */
  private async lidsByPhone(provider: Pick<ChatwootDto, 'accountId' | 'ignoreJids'>, lids: string[], find: PhoneOfLid) {
    const sql = "SELECT identifier FROM contacts WHERE account_id = $1 AND identifier LIKE '%@lid'";
    const { rows } = await postgresClient.getChatwootConnection().query(sql, [provider.accountId]);
    const excluded = Array.isArray(provider.ignoreJids) ? provider.ignoreJids : [];
    const all = new Set<string>([...rows.map((row: { identifier: string }) => row.identifier), ...excluded, ...lids]);

    const byPhone = new Map<string, string>();
    for (const lid of [...all].filter(isLidJid)) {
      const phone = await find(lid);
      if (phone && !byPhone.has(phone)) byPhone.set(phone, lid);
    }
    return byPhone;
  }

  /** One row for each contact that is not excluded. A LID is not a phone number: without one, the contact has none. */
  private async contactsToImport(
    contacts: Contact[],
    provider: ChatwootDto,
    lidOf: Map<string, string>,
    phoneOfLid: PhoneOfLid,
  ) {
    const known = await Promise.all(
      contacts.map(async ({ remoteJid, pushName }) => {
        const isLid = isLidJid(remoteJid);
        const found = isLid ? await phoneOfLid(remoteJid) : remoteJid;
        const phone = isPhoneJid(found) ? found : null;
        return { remoteJid, pushName: withoutNul(pushName), phone, lid: isLid ? remoteJid : lidOf.get(phone) };
      }),
    );
    const wanted = known.filter(
      ({ remoteJid, phone, lid }) => !isIgnoredJid(provider.ignoreJids, remoteJid, phone, lid),
    );

    // Whoever is in Chatwoot already, by their number, their LID or the phone that an agent wrote, stays one contact.
    const pgClient = postgresClient.getChatwootConnection();
    const { rows: stored }: { rows: Array<{ id: number; identifier: string | null; phone_number: string }> } =
      await pgClient.query(
        `SELECT id, identifier, phone_number FROM contacts
          WHERE account_id = $1 AND (identifier = ANY($2) OR phone_number = ANY($3)) ORDER BY id`,
        [
          provider.accountId,
          wanted.flatMap(({ phone, lid }) => [phone, lid]).filter(Boolean),
          wanted.flatMap(({ phone }) => (phone ? phoneVariants(`+${digits(phone)}`) : [])),
        ],
      );
    const identifiers = new Set(stored.map(({ identifier }) => identifier));
    const byPhone = new Map<string, typeof stored>();
    for (const row of stored) byPhone.set(row.phone_number, [...(byPhone.get(row.phone_number) ?? []), row]);

    // Their number is known: whoever else has the phone of one of these contacts, an agent wrote it there.
    const knownLids = new Set(lidOf.values());
    const named = new Map<number, string>();
    const identifierOf = ({ remoteJid, phone, lid }: (typeof wanted)[number]) => {
      if (!phone || identifiers.has(phone)) return phone ?? remoteJid;
      if (identifiers.has(lid)) return lid;
      const written = phoneVariants(`+${digits(phone)}`)
        .flatMap((variant) => byPhone.get(variant) ?? [])
        .find((row) => canBe(row.identifier, phone, lid) && !knownLids.has(row.identifier));
      if (!written) return phone;
      if (!written.identifier) named.set(written.id, phone);
      return written.identifier || phone;
    };

    const byIdentifier = new Map<string, { identifier: string; name: string; phone: string | null }>();
    for (const contact of wanted) {
      const { remoteJid, pushName, phone } = contact;
      const identifier = identifierOf(contact);
      const name = phone && pushName === digits(remoteJid) ? digits(phone) : pushName;

      // The same person can come by both addresses: the row that has a name stays.
      const before = byIdentifier.get(identifier);
      if (!before || before.name === digits(before.phone ?? identifier))
        byIdentifier.set(identifier, { identifier, name, phone });
    }

    // A contact that an agent created with its phone only is found by its identifier from now on.
    if (named.size)
      await pgClient.query(
        `UPDATE contacts SET identifier = named.identifier
           FROM unnest($2::bigint[], $3::text[]) AS named (id, identifier)
          WHERE contacts.id = named.id AND contacts.account_id = $1`,
        [provider.accountId, [...named.keys()], [...named.values()]],
      );
    // Chatwoot takes a phone only once in an account: who comes after another contact with it has none.
    const isTaken = ({ identifier, phone }: { identifier: string; phone: string | null }) =>
      !!phone &&
      (byPhone.get(`+${digits(phone)}`) ?? []).some((row) => (row.identifier || named.get(row.id)) !== identifier);
    return [...byIdentifier.values()].map((contact) => (isTaken(contact) ? { ...contact, phone: null } : contact));
  }

  /** Ids, with their WAID: prefix, already in a conversation or in a whole inbox. Accounts can share the same ids. */
  public async getExistingSourceIds(
    sourceIds: string[],
    where: number | { accountId: string; inboxId: number },
  ): Promise<Set<string>> {
    try {
      const existingSourceIdsSet = new Set<string>();

      if (sourceIds.length === 0) {
        return existingSourceIdsSet;
      }

      // Ensure all sourceIds are consistently prefixed with 'WAID:' as required by downstream systems and database queries.
      const formattedSourceIds = sourceIds.map((sourceId) => `WAID:${sourceId.replace('WAID:', '')}`);
      const pgClient = postgresClient.getChatwootConnection();

      const isInbox = typeof where === 'object';
      const params = isInbox ? [formattedSourceIds, where.accountId, where.inboxId] : [formattedSourceIds, where];
      const query = isInbox
        ? 'SELECT source_id FROM messages WHERE source_id = ANY($1) AND account_id = $2 AND inbox_id = $3'
        : 'SELECT source_id FROM messages WHERE source_id = ANY($1) AND conversation_id = $2';

      const result = await pgClient.query(query, params);
      for (const row of result.rows) {
        existingSourceIdsSet.add(row.source_id);
      }

      return existingSourceIdsSet;
    } catch (error) {
      this.logger.error(`Error on getExistingSourceIds: ${error.toString()}`);
      return new Set<string>();
    }
  }

  public async importHistoryMessages(
    instance: InstanceDto,
    chatwootService: ChatwootService,
    inbox: inbox,
    provider: ChatwootModel,
  ): Promise<{ imported: number; leftOut: LeftOut } | undefined> {
    const leftOut: LeftOut = { excluded: 0, withoutNumber: 0, withoutText: 0 };
    try {
      const pgClient = postgresClient.getChatwootConnection();

      const chatwootUser = await this.getChatwootUser(provider);
      if (!chatwootUser) {
        throw new Error('User not found to import messages.');
      }
      if (!(await this.belongsToAccount('inboxes', inbox.id, provider))) {
        throw new Error('The inbox does not belong to the configured Chatwoot account.');
      }

      let totalMessagesImported = 0;

      let messagesOrdered = this.historyMessages.get(instance.instanceName) || [];
      if (messagesOrdered.length === 0) {
        return { imported: 0, leftOut };
      }

      const existingSourceIds = await this.getExistingSourceIds(
        messagesOrdered.map((message: any) => message.key.id),
        { accountId: provider.accountId, inboxId: inbox.id },
      );
      // An import that did not finish leaves its messages here, and the next one adds them again.
      const seen = new Set<string>();
      messagesOrdered = messagesOrdered.filter(({ key }: any) => {
        const message = JSON.stringify([key.remoteJid, !!key.fromMe, key.participant, key.id]);
        if (seen.has(message) || existingSourceIds.has(`WAID:${key.id}`)) return false;
        seen.add(message);
        return true;
      });
      messagesOrdered.sort((a, b) => Number(a.messageTimestamp) - Number(b.messageTimestamp));

      const { chats, lids } = await this.chatsToImport(instance, chatwootService, provider, messagesOrdered, leftOut);
      // Each group of chats gets its messages at once, so that a failure leaves few empty conversations.
      const batchSize = 4000;
      while (chats.length > 0) {
        const group: ImportedChat[] = [];
        let size = 0;
        while (chats.length > 0 && group.length < 200 && size < batchSize) {
          size += chats[0].messages.length;
          group.push(chats.shift());
        }
        const fksByIdentifier = await this.selectOrCreateFksFromChatwoot(provider, inbox, group, lids);

        const rows: any[] = [];
        for (const { identifier, messages } of group) {
          const fksChatwoot = fksByIdentifier.get(identifier);
          if (!fksChatwoot) leftOut.withoutNumber += messages.length;
          else for (const row of messages) rows.push({ ...row, fksChatwoot });
        }

        let rowsChunk = this.sliceIntoChunks(rows, batchSize);
        while (rowsChunk.length > 0) {
          // inserting messages in chatwoot db
          let sqlInsertMsg = `INSERT INTO messages
            (content, processed_message_content, account_id, inbox_id, conversation_id, message_type, private, content_type,
            sender_type, sender_id, source_id, created_at, updated_at) VALUES `;
          const bindInsertMsg = [provider.accountId, inbox.id];

          for (const { message, content, fksChatwoot } of rowsChunk) {
            bindInsertMsg.push(content);
            const bindContent = `$${bindInsertMsg.length}`;

            bindInsertMsg.push(fksChatwoot.conversation_id);
            const bindConversationId = `$${bindInsertMsg.length}`;

            bindInsertMsg.push(message.key.fromMe ? '1' : '0');
            const bindMessageType = `$${bindInsertMsg.length}`;

            bindInsertMsg.push(message.key.fromMe ? chatwootUser.user_type : 'Contact');
            const bindSenderType = `$${bindInsertMsg.length}`;

            bindInsertMsg.push(message.key.fromMe ? chatwootUser.user_id : fksChatwoot.contact_id);
            const bindSenderId = `$${bindInsertMsg.length}`;

            bindInsertMsg.push('WAID:' + message.key.id);
            const bindSourceId = `$${bindInsertMsg.length}`;

            bindInsertMsg.push(message.messageTimestamp as number);
            const bindmessageTimestamp = `$${bindInsertMsg.length}`;

            sqlInsertMsg += `(${bindContent}, ${bindContent}, $1, $2, ${bindConversationId}, ${bindMessageType}, FALSE, 0,
                  ${bindSenderType},${bindSenderId},${bindSourceId}, to_timestamp(${bindmessageTimestamp}), to_timestamp(${bindmessageTimestamp})),`;
          }
          totalMessagesImported += (await pgClient.query(sqlInsertMsg.slice(0, -1), bindInsertMsg))?.rowCount ?? 0;
          rowsChunk = this.sliceIntoChunks(rows, batchSize);
        }
      }

      if (Object.values(leftOut).some(Boolean)) this.logger.warn(['Messages left out of the import', leftOut]);

      this.deleteHistoryMessages(instance);
      this.deleteRepositoryMessagesCache(instance);

      const providerData: ChatwootDto = {
        ...provider,
        ignoreJids: Array.isArray(provider.ignoreJids) ? provider.ignoreJids.map((event) => String(event)) : [],
      };

      this.importHistoryContacts(instance, providerData);

      return { imported: totalMessagesImported, leftOut };
    } catch (error) {
      this.logger.error(`Error on import history messages: ${error.toString()}`);

      this.deleteHistoryMessages(instance);
      this.deleteRepositoryMessagesCache(instance);
    }
  }

  /** Groups the messages by who they are with. What cannot or must not go to Chatwoot is counted in `leftOut`. */
  private async chatsToImport(
    instance: InstanceDto,
    chatwootService: Pick<ChatwootService, 'getConversationMessage' | 'addressOf' | 'phoneOfLid'>,
    provider: ChatwootModel,
    messages: any[],
    leftOut: LeftOut,
  ): Promise<{ chats: ImportedChat[]; lids: string[] }> {
    // The number of a LID comes with the messages of the contact, and serves for the own ones too.
    const addresses = new Map<string, ChatAddress>();
    const phoneOfLid = once((jid) => chatwootService.phoneOfLid(instance, jid));
    for (const fromMe of [false, true]) {
      for (const { key } of messages) {
        if (!!key.fromMe !== fromMe) continue;

        const known = addresses.get(key.remoteJid);
        if (known && (!key.remoteJidAlt || (known.phone && known.lid))) continue;
        const { phone, lid } = await chatwootService.addressOf(instance, key, phoneOfLid);
        addresses.set(key.remoteJid, { phone: known?.phone ?? phone, lid: known?.lid ?? lid });
      }
    }

    // A later message can say the number of a LID that had none when it was asked for.
    const told = new Map<string, string>();
    for (const { phone, lid } of addresses.values()) if (phone && lid) told.set(lid, phone);
    const numberOf: PhoneOfLid = async (lid) => told.get(lid) ?? phoneOfLid(lid);
    const lidOf = [...addresses.values()].some(({ phone, lid }) => phone && !lid)
      ? await this.lidsByPhone(provider as Pick<ChatwootDto, 'accountId' | 'ignoreJids'>, [], numberOf)
      : new Map<string, string>();

    const chats = new Map<string, ImportedChat>();
    for (const message of messages) {
      const { remoteJid } = message.key;
      if (this.isIgnorePhoneNumber(remoteJid)) continue;

      const { phone, lid: given } = addresses.get(remoteJid);
      const lid = given ?? lidOf.get(phone) ?? null;
      if (isIgnoredJid(provider.ignoreJids, remoteJid, phone, lid)) {
        leftOut.excluded += 1;
        continue;
      }

      const content = message.message && withoutNul(this.getContentMessage(chatwootService, message));
      if (!content) {
        leftOut.withoutText += 1;
        continue;
      }

      const identifier = phone ?? lid;
      if (!identifier) {
        leftOut.withoutNumber += 1;
        continue;
      }

      const chat = chats.get(identifier) ?? { identifier, phone, lid, messages: [] };
      chat.lid ??= lid;
      chat.messages.push({ message, content });
      chats.set(identifier, chat);
    }
    return { chats: [...chats.values()], lids: [...lidOf.values()] };
  }

  /**
   * The contact and the conversation of each chat, by its identifier. Agents edit the phone of a contact, so it is looked
   * up by its WhatsApp address first. Only a phone number that nobody has becomes a new contact. The number of each one
   * of `lids` is known, so their contacts are only of the chats that have that LID.
   */
  private async selectOrCreateFksFromChatwoot(
    provider: ChatwootModel,
    inbox: inbox,
    chats: ImportedChat[],
    lids: string[],
  ): Promise<Map<string, FksChatwoot>> {
    if (chats.length === 0) return new Map();

    const sqlFromChatwoot = `WITH
              chat AS (
                SELECT * FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::bigint[], $8::bigint[])
                  AS t (identifier, phone_number, other_phone, lid, created_at, last_activity_at)
              ),

              candidate AS (
                SELECT chat.identifier, c.id AS contact_id, 1 AS preference
                  FROM chat JOIN contacts c ON c.identifier = chat.identifier AND c.account_id = $1
                UNION ALL
                SELECT chat.identifier, c.id, 2
                  FROM chat JOIN contacts c ON c.identifier = chat.lid AND c.account_id = $1
                UNION ALL
                SELECT chat.identifier, c.id, 3
                  FROM chat JOIN contacts c ON c.phone_number IN (chat.phone_number, chat.other_phone) AND c.account_id = $1
                 -- As in canBe: not the contact of another number, nor of another LID.
                 WHERE (COALESCE(c.identifier, '') NOT LIKE '%@s.whatsapp.net'
                    OR right(split_part(c.identifier, '@', 1), 8) = right(ltrim(chat.phone_number, '+'), 8))
                   AND (COALESCE(c.identifier, '') NOT LIKE '%@lid' OR (chat.lid IS NULL AND c.identifier <> ALL($9::text[])))
              ),

              current_conversation AS (
                SELECT DISTINCT ON (con.contact_id) con.contact_id, con.id
                  FROM conversations con
                  JOIN contact_inboxes ci ON ci.id = con.contact_inbox_id AND ci.contact_id = con.contact_id
                 WHERE con.account_id = $1 AND con.inbox_id = $2 AND ci.inbox_id = $2
                   AND con.contact_id IN (SELECT contact_id FROM candidate)
                 ORDER BY con.contact_id, con.last_activity_at DESC NULLS LAST, con.id DESC
              ),

              known_contact AS (
                SELECT DISTINCT ON (candidate.identifier) candidate.identifier, candidate.contact_id
                  FROM candidate LEFT JOIN current_conversation con ON con.contact_id = candidate.contact_id
                 ORDER BY candidate.identifier, (candidate.preference = 3), (con.id IS NULL), candidate.preference, candidate.contact_id
              ),

              new_contact AS (
                INSERT INTO contacts (name, phone_number, account_id, identifier, created_at, updated_at)
                SELECT REPLACE(chat.phone_number, '+', ''),
                  -- Chatwoot takes a phone only once in an account.
                  CASE WHEN NOT EXISTS (SELECT 1 FROM contacts c WHERE c.account_id = $1 AND c.phone_number = chat.phone_number)
                    THEN chat.phone_number END,
                  $1, chat.identifier,
                  to_timestamp(chat.created_at), to_timestamp(chat.last_activity_at)
                FROM chat
                WHERE chat.phone_number IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM known_contact k WHERE k.identifier = chat.identifier)
                ON CONFLICT(identifier, account_id) DO UPDATE SET updated_at = EXCLUDED.updated_at
                RETURNING id, identifier
              ),

              contact AS (
                SELECT identifier, contact_id FROM known_contact
                UNION ALL
                SELECT identifier, id FROM new_contact
              ),

              without_conversation AS (
                SELECT contact.contact_id, MIN(chat.created_at) AS created_at, MAX(chat.last_activity_at) AS last_activity_at
                  FROM contact JOIN chat ON chat.identifier = contact.identifier
                 WHERE NOT EXISTS (SELECT 1 FROM current_conversation con WHERE con.contact_id = contact.contact_id)
                 GROUP BY contact.contact_id
              ),

              new_contact_inbox AS (
                INSERT INTO contact_inboxes (contact_id, inbox_id, source_id, created_at, updated_at)
                SELECT contact_id, $2, gen_random_uuid(), to_timestamp(created_at), to_timestamp(last_activity_at)
                FROM without_conversation
                RETURNING id, contact_id, created_at, updated_at
              ),

              new_conversation AS (
                INSERT INTO conversations (account_id, inbox_id, status, contact_id,
                  contact_inbox_id, uuid, last_activity_at, created_at, updated_at)
                SELECT $1, $2, 0, new_contact_inbox.contact_id, new_contact_inbox.id, gen_random_uuid(),
                  new_contact_inbox.updated_at, new_contact_inbox.created_at, new_contact_inbox.updated_at
                FROM new_contact_inbox
                RETURNING id, contact_id
              )

              SELECT contact.identifier, contact.contact_id, con.id AS conversation_id
                FROM contact
                JOIN (
                  SELECT contact_id, id FROM current_conversation
                  UNION ALL
                  SELECT contact_id, id FROM new_conversation
                ) con ON con.contact_id = contact.contact_id`;

    const { rows } = await postgresClient
      .getChatwootConnection()
      .query(sqlFromChatwoot, [
        provider.accountId,
        inbox.id,
        chats.map(({ identifier }) => identifier),
        chats.map(({ phone }) => (phone ? `+${digits(phone)}` : null)),
        chats.map(({ phone }) => (phone ? (phoneVariants(`+${digits(phone)}`)[1] ?? null) : null)),
        chats.map(({ lid }) => lid),
        chats.map(({ messages }) => messages[0].message.messageTimestamp),
        chats.map(({ messages }) => messages[messages.length - 1].message.messageTimestamp),
        lids,
      ]);

    return new Map(rows.map((item: FksChatwoot) => [item.identifier, item]));
  }

  /** The database is shared by every account, so the token has to belong to the one that the instance configured. */
  public async getChatwootUser(provider: Pick<ChatwootDto, 'token' | 'accountId'>): Promise<ChatwootUser> {
    try {
      const pgClient = postgresClient.getChatwootConnection();

      const sqlUser = `SELECT owner_type AS user_type, owner_id AS user_id
                         FROM access_tokens
                       WHERE token = $1
                         AND (
                           (owner_type = 'User' AND EXISTS (
                             SELECT 1 FROM account_users WHERE user_id = owner_id AND account_id = $2))
                           OR (owner_type = 'AgentBot' AND EXISTS (
                             SELECT 1 FROM agent_bots WHERE id = owner_id AND account_id = $2))
                         )`;

      return (await pgClient.query(sqlUser, [provider.token, provider.accountId]))?.rows[0] || false;
    } catch (error) {
      this.logger.error(`Error on getChatwootUser: ${error.toString()}`);
    }
  }

  /** The ids come from the address that the instance configured, and the database is shared by every account. */
  public async belongsToAccount(
    table: 'contacts' | 'inboxes',
    id: number,
    provider: Pick<ChatwootDto, 'accountId'>,
  ): Promise<boolean> {
    const sql = `SELECT 1 FROM ${table} WHERE id = $1 AND account_id = $2`;
    return (await postgresClient.getChatwootConnection().query(sql, [id, provider.accountId])).rows.length > 0;
  }

  public async getContactsOrderByRecentConversations(
    inbox: inbox,
    provider: ChatwootModel,
    limit = 50,
  ): Promise<{ id: number; phone_number: string; identifier: string }[]> {
    try {
      const pgClient = postgresClient.getChatwootConnection();

      const sql = `SELECT contacts.id, contacts.identifier, contacts.phone_number
                     FROM conversations
                   JOIN contacts ON contacts.id = conversations.contact_id
                   WHERE conversations.account_id = $1
                     AND inbox_id = $2
                   ORDER BY conversations.last_activity_at DESC
                   LIMIT $3`;

      return (await pgClient.query(sql, [provider.accountId, inbox.id, limit]))?.rows;
    } catch (error) {
      this.logger.error(`Error on get recent conversations: ${error.toString()}`);
    }
  }

  public getContentMessage(chatwootService: Pick<ChatwootService, 'getConversationMessage'>, msg: IWebMessageInfo) {
    const contentMessage = chatwootService.getConversationMessage(msg.message);
    if (contentMessage) {
      return contentMessage;
    }

    if (!configService.get<Chatwoot>('CHATWOOT').IMPORT.PLACEHOLDER_MEDIA_MESSAGE) {
      return '';
    }

    const types = {
      documentMessage: msg.message.documentMessage,
      documentWithCaptionMessage: msg.message.documentWithCaptionMessage?.message?.documentMessage,
      imageMessage: msg.message.imageMessage,
      videoMessage: msg.message.videoMessage,
      audioMessage: msg.message.audioMessage,
      stickerMessage: msg.message.stickerMessage,
      templateMessage: msg.message.templateMessage?.hydratedTemplate?.hydratedContentText,
    };

    const typeKey = Object.keys(types).find((key) => types[key] !== undefined && types[key] !== null);
    switch (typeKey) {
      case 'documentMessage': {
        const doc = msg.message.documentMessage;
        const fileName = doc?.fileName || 'document';
        const caption = doc?.caption ? ` ${doc.caption}` : '';
        return `_<File: ${fileName}${caption}>_`;
      }

      case 'documentWithCaptionMessage': {
        const doc = msg.message.documentWithCaptionMessage?.message?.documentMessage;
        const fileName = doc?.fileName || 'document';
        const caption = doc?.caption ? ` ${doc.caption}` : '';
        return `_<File: ${fileName}${caption}>_`;
      }

      case 'templateMessage': {
        const template = msg.message.templateMessage?.hydratedTemplate;
        return (
          (template?.hydratedTitleText ? `*${template.hydratedTitleText}*\n` : '') +
          (template?.hydratedContentText || '')
        );
      }

      case 'imageMessage':
        return '_<Image Message>_';

      case 'videoMessage':
        return '_<Video Message>_';

      case 'audioMessage':
        return '_<Audio Message>_';

      case 'stickerMessage':
        return '_<Sticker Message>_';

      default:
        return '';
    }
  }

  public sliceIntoChunks(arr: any[], chunkSize: number) {
    return arr.splice(0, chunkSize);
  }

  public isGroup(remoteJid: string) {
    return remoteJid.includes('@g.us');
  }

  public isIgnorePhoneNumber(remoteJid: string) {
    return this.isGroup(remoteJid) || remoteJid === 'status@broadcast' || remoteJid === '0@s.whatsapp.net';
  }

  public async updateMessageSourceID(
    messageId: string | number,
    sourceId: string,
    provider: Pick<ChatwootDto, 'token' | 'accountId'>,
  ) {
    if (!(await this.getChatwootUser(provider))) return null;

    const pgClient = postgresClient.getChatwootConnection();

    const sql = `UPDATE messages SET source_id = $1, status = 0, created_at = NOW(), updated_at = NOW() WHERE id = $2 AND account_id = $3;`;

    return pgClient.query(sql, [`WAID:${sourceId}`, messageId, provider.accountId]);
  }
}

export const chatwootImport = new ChatwootImport();
