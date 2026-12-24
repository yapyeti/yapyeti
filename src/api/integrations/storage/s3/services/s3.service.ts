// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { InstanceDto } from '@api/dto/instance.dto';
import { MediaDto } from '@api/integrations/storage/s3/dto/media.dto';
import { getObjectUrl } from '@api/integrations/storage/s3/libs/minio.server';
import { PrismaRepository } from '@api/repository/repository.service';
import { Logger } from '@config/logger.config';
import { BadRequestException } from '@exceptions';

/** 7 days: what S3 allows, and what a link lasts if nobody says it. */
const MAX_EXPIRY = 7 * 24 * 60 * 60;

export class S3Service {
  constructor(private readonly prismaRepository: PrismaRepository) {}

  private readonly logger = new Logger('S3Service');

  public async getMedia(instance: InstanceDto, query?: MediaDto) {
    try {
      // The route only carries the name, and Prisma ignores an undefined filter: the id comes from the database.
      const owner = await this.prismaRepository.instance.findUnique({ where: { name: instance.instanceName } });
      if (!owner) throw 'Media not found';

      const media = await this.prismaRepository.media.findMany({
        where: {
          instanceId: owner.id,
          id: query?.id,
          type: query?.type,
          messageId: query?.messageId === undefined ? undefined : String(query.messageId),
        },
        select: {
          id: true,
          fileName: true,
          type: true,
          mimetype: true,
          createdAt: true,
          Message: true,
        },
      });

      if (!media || media.length === 0) {
        throw 'Media not found';
      }

      return media;
    } catch (error) {
      throw new BadRequestException(error);
    }
  }

  public async getMediaUrl(instance: InstanceDto, data: MediaDto) {
    const expiry = data.expiry === undefined ? undefined : Number(data.expiry);
    if (expiry < 1 || expiry > MAX_EXPIRY)
      throw new BadRequestException(`"expiry" goes from 1 to ${MAX_EXPIRY} seconds`);

    const media = (await this.getMedia(instance, { id: data.id }))[0];
    const mediaUrl = await getObjectUrl(media.fileName, expiry);
    return {
      mediaUrl,
      ...media,
    };
  }
}
