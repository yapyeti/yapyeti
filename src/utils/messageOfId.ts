import { PrismaRepository } from '@api/repository/repository.service';
import { configService, Database } from '@config/env.config';
import { Prisma } from '@prisma/client';
import { jsonPath } from '@utils/jsonPath';
import { mysqlKeyIs } from '@utils/mysqlMessageKey';

/**
 * Condition for the messages of an instance with that id of WhatsApp. The filter of Prisma does not use the index of
 * MySQL, and would read the key of every message, so there the rows are looked for first.
 */
export async function messageOfId(
  prisma: Pick<PrismaRepository, '$queryRaw'>,
  instanceId: string,
  id: string,
): Promise<Prisma.MessageWhereInput> {
  if (configService.get<Database>('DATABASE').PROVIDER !== 'mysql' || typeof id !== 'string') {
    return { key: { path: jsonPath('id'), equals: id } };
  }

  const rows = await prisma.$queryRaw<{ id: string }[]>(
    Prisma.sql`SELECT id FROM Message WHERE instanceId = ${instanceId} AND ${mysqlKeyIs('id', id)}`,
  );
  return { id: { in: rows.map((row) => row.id) } };
}
