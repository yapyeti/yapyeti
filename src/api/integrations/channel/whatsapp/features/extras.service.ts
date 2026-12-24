import { CallLinkDto } from '@api/dto/call.dto';
import { GroupJoinApprovalDto, GroupJoinRequestsDto } from '@api/dto/group.dto';
import { PinMessageDto, SendAlbumDto } from '@api/dto/sendMessage.dto';
import { BadRequestException } from '@exceptions';
import { Boom } from '@hapi/boom';
import { createJid } from '@utils/createJid';
import { throwWhatsAppError, whatsappFailure } from '@utils/whatsappError';
import { AnyMessageContent, CALL_AUDIO_PREFIX, isJidGroup, isJidNewsletter, proto } from 'baileys';

import { mediaContents } from './media.content';
import { WhatsAppFeature } from './whatsapp.feature';

const PIN_SECONDS = { '24h': 86_400, '7d': 604_800, '30d': 2_592_000 } as const;

const noAnswer = () => new Boom('WhatsApp did not answer in time', { statusCode: 408 });

/** Pinned messages, albums, call links and requests to join a group. */
export class ExtrasService extends WhatsAppFeature {
  public pinMessage({ key, action, duration = '7d' }: PinMessageDto) {
    if (isJidGroup(key.remoteJid) && !key.fromMe && !key.participant) {
      throw new BadRequestException('"key.participant" is required for a message of someone else in a group');
    }
    const { PIN_FOR_ALL, UNPIN_FOR_ALL } = proto.PinInChat.Type;

    return this.run('Error pinning message', async (client) => {
      const { message, confirmed } = await this.sendConfirmed(client, key.remoteJid, {
        pin: key,
        type: action === 'pin' ? PIN_FOR_ALL : UNPIN_FOR_ALL,
        ...(action === 'pin' ? { time: PIN_SECONDS[duration] } : {}),
      });
      return { key: message.key, action, ...(action === 'pin' ? { duration } : {}), confirmed };
    });
  }

  /**
   * One message announces the album and the photos and videos follow it, in order. It stops at the first one that
   * fails or gets no answer: the result lists those that left and says why it stopped, so nobody sends them twice.
   */
  public sendAlbum({ number, medias }: SendAlbumDto) {
    const action = 'Error sending album';
    return this.run(action, async (client) => {
      const jid = await this.recipient(number);
      const contents = await mediaContents(medias);
      const expectedImageCount = medias.filter(({ mediatype }) => mediatype === 'image').length;
      const expectedVideoCount = medias.length - expectedImageCount;
      const ephemeralExpiration = isJidGroup(jid) ? (await this.deps.groupMetadata(jid))?.ephemeralDuration : undefined;
      const send = (content: AnyMessageContent) =>
        this.sendConfirmed(client, jid, content, ephemeralExpiration ? { ephemeralExpiration } : {});

      const announcement = await send({ album: { expectedImageCount, expectedVideoCount } } as AnyMessageContent);
      const album = announcement.message.key;
      await this.deps.recordSent(announcement.message, { chatwoot: false });
      if (!announcement.confirmed) throwWhatsAppError(action, noAnswer(), { album });

      const messages: Record<string, any>[] = [];
      for (const [index, content] of contents.entries()) {
        const association = { type: 'MEDIA_ALBUM', parent: album };
        let failure: unknown;
        try {
          const { message, confirmed } = await send({ ...content, association } as AnyMessageContent);
          messages.push({ ...(await this.deps.recordSent(message, { chatwoot: true })), confirmed });
          if (!confirmed) failure = noAnswer();
        } catch (error) {
          failure = error;
        }
        if (failure && !messages.length) throwWhatsAppError(action, failure, { album });
        if (failure) return { album, messages, failure: { index, ...whatsappFailure(failure) } };
      }
      return { album, messages };
    });
  }

  public createCallLink({ startTime }: CallLinkDto) {
    return this.run('Error creating call link', async (client) => {
      const token = await client.createCallLink('audio', startTime ? { startTime } : undefined);
      if (!token) throw new Boom('WhatsApp returned no call link', { statusCode: 502 });
      return { token, url: `${CALL_AUDIO_PREFIX}${token}` };
    });
  }

  public groupJoinRequests(groupJid: string) {
    return this.run('Error fetching join requests', async (client) => ({
      requests: await client.groupRequestParticipantsList(groupJid),
    }));
  }

  public updateGroupJoinRequests({ groupJid, action, participants }: GroupJoinRequestsDto) {
    return this.run('Error updating join requests', async (client) => ({
      participants: await client.groupRequestParticipantsUpdate(groupJid, participants.map(createJid), action),
    }));
  }

  public updateGroupJoinApproval({ groupJid, mode }: GroupJoinApprovalDto) {
    return this.update('Error updating join approval', (client) => client.groupJoinApprovalMode(groupJid, mode));
  }

  private async recipient(number: string): Promise<string> {
    if (isJidNewsletter(createJid(number))) throw new BadRequestException('Albums can only go to chats and groups');

    const [found] = await this.deps.whatsappNumber({ numbers: [number] });
    if (!found?.exists) throw new BadRequestException(found ?? { number, exists: false });
    return found.jid;
  }
}
