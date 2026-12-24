/** The rows as a database gives them for an `orderBy` of Prisma: what it leaves tied comes in any order, here the stored one. */
export function ordered<T extends Record<string, any>>(rows: T[], orderBy: any): T[] {
  const fields: Array<[string, string]> = [orderBy ?? {}].flat().flatMap((order: any) => Object.entries(order));
  return [...rows].sort((a, b) => {
    for (const [field, way] of fields) {
      if (a[field] !== b[field]) return a[field] < b[field] === (way === 'asc') ? -1 : 1;
    }
    return 0;
  });
}
