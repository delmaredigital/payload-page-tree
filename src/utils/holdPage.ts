import type { PayloadRequest } from 'payload'

/** What Payload's Postgres adapters add to the database, on Payload 3 and 4. */
interface Postgres {
  name: string
  execute?: (args: { db: unknown; raw: string }) => Promise<unknown>
  schemaName?: string
  sessions?: Record<string | number, { db: unknown } | undefined>
  tableNameMap?: Map<string, string>
}

/** The adapters look tables up by the slug in snake case, as the `to-snake-case` package writes it. */
function snakeCase(slug: string): string {
  if (/[\s_.:-]/.test(slug)) return slug.replace(/[\W_]+(.|$)/g, (_, next: string) => (next ? `_${next}` : '')).toLowerCase()
  if (!/[a-z][A-Z]|[A-Z][a-z]/.test(slug)) return slug.toLowerCase()
  return slug.replace(/(.)([A-Z]+)/g, (_, before: string, capitals: string) => `${before}_${capitals.toLowerCase().split('').join('_')}`).toLowerCase()
}

/** Collections whose table was not found, to say so only once. */
const warned = new Set<string>()

const quoteName = (name: string) => `"${name.replaceAll('"', '""')}"`
/** As `escapeLiteral` in node-postgres. */
const quoteValue = (value: string) => `${value.includes('\\') ? 'E' : ''}'${value.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`

/**
 * Hold a page until the transaction of this request ends. Others who want to hold
 * it, change it or add a version to it wait; they can still read it.
 *
 * Only Postgres needs this. SQLite lets one transaction write at a time, and MongoDB
 * refuses the second of two transactions that change one document.
 */
export async function holdPage(req: PayloadRequest, collection: string, id: string | number): Promise<void> {
  await lock(req, collection, `"id" = ${quoteValue(String(id))} for update`)
}

/**
 * Hold several documents, always in the same order, so that two requests never wait for each other in
 * a circle. Unlike `holdPage` this lets others add a version of one of them, or a page to one of these
 * folders: a save that holds one page and then does so would otherwise be part of such a circle.
 */
export async function holdInOrder(req: PayloadRequest, collection: string, ids: (string | number)[]): Promise<void> {
  if (ids.length === 0) return
  await lock(req, collection, `"id" in (${ids.map((id) => quoteValue(String(id))).join(', ')}) order by "id" for no key update`)
}

async function lock(req: PayloadRequest, collection: string, rows: string): Promise<void> {
  const db = req.payload.db as unknown as Postgres
  if (db.name !== 'postgres') return
  const session = db.sessions?.[(await req.transactionID)!]
  const table = db.tableNameMap?.get(snakeCase(collection))
  if (!db.execute || !session || !table) {
    if (!warned.has(collection)) {
      warned.add(collection)
      req.payload.logger.warn(
        `[payload-page-tree] Could not find the database table of "${collection}", so changes made to one page at the same moment do not wait for each other. Please report this with your versions of Payload and its database adapter.`,
      )
    }
    return
  }
  const from = [db.schemaName, table].filter((name) => name !== undefined).map((name) => quoteName(name!)).join('.')
  await db.execute({ db: session.db, raw: `select 1 from ${from} where ${rows}` })
}
