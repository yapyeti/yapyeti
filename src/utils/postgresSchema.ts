import { Prisma } from '@prisma/client';

// The Postgres driver adapter ignores the `schema` query parameter that `prisma migrate` honors, so it is passed explicitly.
export function postgresSchemaFrom(connectionString: string): string | undefined {
  try {
    return new URL(connectionString).searchParams.get('schema') || undefined;
  } catch {
    return undefined;
  }
}

/**
 * The name of a table for a query written by hand. Prisma only adds the schema to the queries it writes itself, and a
 * `search_path` set when connecting would not get through PgBouncer.
 */
export function postgresTable(name: Prisma.ModelName): Prisma.Sql {
  const schema = postgresSchemaFrom(process.env.DATABASE_CONNECTION_URI);
  return Prisma.raw(schema ? `"${schema.replace(/"/g, '""')}"."${name}"` : `"${name}"`);
}
