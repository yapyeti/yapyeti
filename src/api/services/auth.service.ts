// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { PrismaRepository } from '@api/repository/repository.service';
import { Integration } from '@api/types/wa.types';
import { Logger } from '@config/logger.config';
import { BadRequestException } from '@exceptions';

/** Their token comes from outside: from Meta, where the numbers of one app share it, or from the hub. */
export const isOfficialChannel = (integration: string) =>
  integration === Integration.WHATSAPP_BUSINESS || integration === Integration.EVOHUB;

export class AuthService {
  private readonly logger = new Logger('AuthService');

  constructor(private readonly prismaRepository: PrismaRepository) {}

  /** Refuses the token of another instance, except between official channels, where the log says who shares it. */
  public async checkDuplicateToken({ token, integration, instanceName }: Record<string, any>) {
    if (!token) return;

    const others = await this.prismaRepository.instance.findMany({
      where: { token },
      select: { name: true, integration: true },
    });
    if (!others.length) return;

    if (![integration, ...others.map((other) => other.integration)].every(isOfficialChannel))
      throw new BadRequestException(
        'The "token" is already used by another instance: whoever has it controls both. Each instance needs its own',
      );

    this.logger.warn(
      `The new instance "${instanceName}" has the same token as ${others.map(({ name }) => `"${name}"`).join(', ')}: ` +
        `whoever has it controls all of them`,
    );
  }
}
