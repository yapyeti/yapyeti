// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { ConfigService, Database } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { postgresSchemaFrom } from '@utils/postgresSchema';

export class Query<T> {
  where?: T;
  sort?: 'asc' | 'desc';
  page?: number;
  offset?: number;
}

/**
 * Without it, a query whose server disappears without closing the connection waits for ever, and its connection is lost.
 * It does not cut slow queries: the system asks the other side, and only a dead one does not answer.
 */
const KEEP_ALIVE_MS = 10_000;

/**
 * The driver of MySQL takes its options from the address. It is added as text, because writing the address again changes
 * how its values are encoded. One that already says it, or that is not a URL, is left as it is.
 */
export function withKeepAlive(connectionString: string): string {
  try {
    const { search, searchParams: options, hash } = new URL(connectionString);
    if (options.has('keepAliveDelay') || options.has('enableKeepAlive') || hash) return connectionString;
    const separator = search ? '&' : connectionString.endsWith('?') ? '' : '?';
    return `${connectionString}${separator}keepAliveDelay=${KEEP_ALIVE_MS}`;
  } catch {
    return connectionString;
  }
}

// Prisma 7 exige driver adapter. Seleciona o adapter conforme DATABASE_PROVIDER.
export function createPrismaAdapter(connectionString: string) {
  const provider = process.env.DATABASE_PROVIDER ?? 'postgresql';
  if (provider === 'mysql') {
    return new PrismaMariaDb(withKeepAlive(connectionString));
  }
  // postgresql e psql_bouncer usam o adapter do Postgres
  const schema = postgresSchemaFrom(connectionString);
  const config = { connectionString, keepAlive: true, keepAliveInitialDelayMillis: KEEP_ALIVE_MS };
  return new PrismaPg(config, schema ? { schema } : undefined);
}

export class PrismaRepository extends PrismaClient {
  constructor(private readonly configService: ConfigService) {
    super({
      adapter: createPrismaAdapter(configService.get<Database>('DATABASE').CONNECTION.URI),
      // Whole instances are returned by the API and sent to webhooks.
      omit: { instance: { webhookSecret: true } },
    });
  }

  private readonly logger = new Logger('PrismaRepository');

  public async onModuleInit() {
    await this.$connect();
    this.logger.info('Repository:Prisma - ON');
  }

  public async onModuleDestroy() {
    await this.$disconnect();
    this.logger.warn('Repository:Prisma - OFF');
  }
}
