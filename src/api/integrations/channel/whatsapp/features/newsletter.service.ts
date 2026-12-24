import {
  NewsletterCreateDto,
  NewsletterFindDto,
  NewsletterMessagesDto,
  NewsletterPublishDto,
} from '@api/dto/newsletter.dto';
import { BadRequestException, NotFoundException } from '@exceptions';
import { Boom } from '@hapi/boom';
import { answeredInTime } from '@utils/answeredInTime';
import { AnyMessageContent, BinaryNode, getBinaryNodeChild, proto } from 'baileys';

import { mediaContents } from './media.content';
import { ANSWER_TIMEOUT_MS, WhatsAppFeature } from './whatsapp.feature';

function childrenOf(node: BinaryNode): BinaryNode[] {
  return Array.isArray(node.content) ? node.content : [];
}

/** Baileys returns the posts of a channel as the raw answer; its posts are the `message` nodes, at any depth. */
export function newsletterPosts(node: BinaryNode): Record<string, unknown>[] {
  if (node.tag !== 'message') return childrenOf(node).flatMap(newsletterPosts);

  const { id, server_id: serverId, t, type } = node.attrs;
  const children = childrenOf(node);
  const plaintext = children.find(({ tag }) => tag === 'plaintext')?.content;
  const views = children.find(({ tag }) => tag === 'views_count')?.attrs.count;
  const reactions = children
    .filter(({ tag }) => tag === 'reactions')
    .flatMap(childrenOf)
    .map(({ attrs }) => ({ code: attrs.code, count: Number(attrs.count) }));

  return [
    {
      id: id ?? null,
      serverId: serverId ?? null,
      timestamp: t ? Number(t) : null,
      type: type ?? null,
      views: views ? Number(views) : null,
      reactions,
      message: decodePost(plaintext),
    },
  ];
}

// One post this version cannot read must not hide the others.
function decodePost(content: BinaryNode['content']) {
  if (!content || Array.isArray(content)) return null;
  try {
    return proto.Message.decode(typeof content === 'string' ? Buffer.from(content, 'binary') : content).toJSON();
  } catch {
    return null;
  }
}

/** WhatsApp channels, which Baileys calls newsletters. */
export class NewsletterService extends WhatsAppFeature {
  public create({ name, description }: NewsletterCreateDto) {
    return this.run('Error creating channel', (client) => client.newsletterCreate(name, description));
  }

  public find({ newsletterJid, inviteCode }: NewsletterFindDto) {
    if (!newsletterJid === !inviteCode) {
      throw new BadRequestException('Send either "newsletterJid" or "inviteCode"');
    }

    return this.run('Error fetching channel', async (client) => {
      const newsletter = newsletterJid
        ? await client.newsletterMetadata('jid', newsletterJid)
        : await client.newsletterMetadata('invite', inviteCode);
      if (!newsletter) throw new NotFoundException('WhatsApp found no such channel');
      return newsletter;
    });
  }

  public messages({ newsletterJid, count = 20, since, after }: NewsletterMessagesDto) {
    if (since !== undefined && !after) {
      throw new BadRequestException('"since" needs "after": together they give the views and reactions that changed');
    }

    return this.run('Error fetching channel messages', async (client) => {
      const request: Promise<BinaryNode> = client.newsletterFetchMessages(newsletterJid, count, since, after);
      const answer = await answeredInTime(request, ANSWER_TIMEOUT_MS);
      // An answer of another shape must not look like a channel without posts.
      if (!getBinaryNodeChild(answer, 'messages') && !getBinaryNodeChild(answer, 'message_updates')) {
        throw new Boom('WhatsApp answered without the list of posts');
      }
      return { messages: newsletterPosts(answer) };
    });
  }

  public follow(newsletterJid: string) {
    return this.run('Error following channel', async (client) => {
      await client.newsletterFollow(newsletterJid);
      return { newsletterJid, following: true };
    });
  }

  public unfollow(newsletterJid: string) {
    return this.run('Error unfollowing channel', async (client) => {
      await client.newsletterUnfollow(newsletterJid);
      return { newsletterJid, following: false };
    });
  }

  /** Permanent. Nothing is sent unless WhatsApp says that this account owns the channel. */
  public delete(newsletterJid: string) {
    const action = 'Error deleting channel';
    return this.run(action, async (client) => {
      const channel = await this.readBefore(action, client.newsletterMetadata('jid', newsletterJid));
      if (!channel) throw new NotFoundException('WhatsApp found no such channel');
      if (channel.id !== newsletterJid || channel.viewer_metadata?.role !== 'OWNER') {
        throw new BadRequestException('Only the owner of the channel can delete it');
      }

      this.assertStillWanted();
      await answeredInTime(client.newsletterDelete(newsletterJid), ANSWER_TIMEOUT_MS).catch((error) => {
        // Baileys gives an accepted answer it cannot read as a 400, with the whole stanza: that is not a refusal.
        if (error?.data?.tag !== 'iq') throw error;
      });
      return { newsletterJid, deleted: await this.isGone(client.newsletterMetadata('jid', newsletterJid)) };
    });
  }

  public publish({ newsletterJid, text, mediatype, media, caption }: NewsletterPublishDto) {
    if (!text === !media || !media !== !mediatype) {
      throw new BadRequestException('Send either "text", or "mediatype" with "media"');
    }

    return this.run('Error publishing in the channel', async (client) => {
      // No link preview: Baileys would download it from the address in the text.
      const content: AnyMessageContent = media
        ? (await mediaContents([{ mediatype, media, caption }]))[0]
        : { text, linkPreview: null };
      const { message, confirmed } = await this.sendConfirmed(client, newsletterJid, content);
      return { ...(await this.deps.recordSent(message, { chatwoot: false })), confirmed };
    });
  }
}
