import type { PayloadRequest } from 'payload'

/** What Payload's Postgres and SQLite adapters add to the database, from Payload 3.54 to 4. */
export interface SqlDatabase {
  name: string
  drizzle?: unknown
  execute?: (args: { db?: unknown; drizzle?: unknown; raw: string }) => Promise<{ rows?: Record<string, unknown>[] }>
  schemaName?: string
  sessions?: Record<string | number, { db: unknown } | undefined>
  tableNameMap?: Map<string, string>
  tables?: Record<string, Record<string, { name?: string } | undefined> | undefined>
  versionsSuffix?: string
}

/** The adapters look tables up by the slug in snake case, as the `to-snake-case` package writes it. */
function snakeCase(slug: string): string {
  if (/[\s_.:-]/.test(slug)) return slug.replace(/[\W_]+(.|$)/g, (_, next: string) => (next ? `_${next}` : '')).toLowerCase()
  if (!/[a-z][A-Z]|[A-Z][a-z]/.test(slug)) return slug.toLowerCase()
  return slug.replace(/(.)([A-Z]+)/g, (_, before: string, capitals: string) => `${before}_${capitals.toLowerCase().split('').join('_')}`).toLowerCase()
}

export const quoteName = (name: string) => `"${name.replaceAll('"', '""')}"`
/** As `escapeLiteral` in node-postgres. */
const quoteText = (value: string) => `${value.includes('\\') ? 'E' : ''}'${value.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`

/** The connection of this request's transaction, or `undefined`. */
export async function sessionOf(req: PayloadRequest): Promise<unknown> {
  const id = await req.transactionID
  return id ? (req.payload.db as unknown as SqlDatabase).sessions?.[id]?.db : undefined
}

/** The table of a collection, or of its versions: its full name, its columns by field, and how to write a value for it. */
export function tableOf(db: SqlDatabase, collection: string, versions = false) {
  const name = db.tableNameMap?.get(versions ? `_${snakeCase(collection)}${db.versionsSuffix ?? '_v'}` : snakeCase(collection))
  if (!name) return undefined
  return {
    from: [db.schemaName, name].filter((part) => part !== undefined).map((part) => quoteName(part!)).join('.'),
    column: (field: string) => {
      const column = db.tables?.[name]?.[field]?.name
      return column === undefined ? undefined : quoteName(column)
    },
    // Only Postgres has another meaning for a backslash after an E, and SQLite knows no E
    quote: (value: string | number) => (db.name === 'postgres' ? quoteText(String(value)) : `'${String(value).replaceAll("'", "''")}'`),
  }
}
