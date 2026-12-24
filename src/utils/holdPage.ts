import type { PayloadRequest } from 'payload'
import { sessionOf, tableOf, type SqlDatabase } from './tables.js'

/** Collections whose table was not found, to say so only once. */
const warned = new Set<string>()

/**
 * Hold a page until the transaction of this request ends. Others who want to hold
 * it, change it or add a version to it wait; they can still read it.
 *
 * Only Postgres needs this. SQLite lets one transaction write at a time, and MongoDB
 * refuses the second of two transactions that change one document.
 */
export async function holdPage(req: PayloadRequest, collection: string, id: string | number): Promise<void> {
  await lock(req, collection, id, 'for update')
}

/** The same, but others can still add a version, or put a page in this folder. A save takes this much itself when it writes the row. */
export async function holdRow(req: PayloadRequest, collection: string, id: string | number): Promise<void> {
  await lock(req, collection, id, 'for no key update')
}

async function lock(req: PayloadRequest, collection: string, id: string | number, strength: string): Promise<void> {
  const db = req.payload.db as unknown as SqlDatabase
  if (db.name !== 'postgres') return
  const session = await sessionOf(req)
  const table = tableOf(db, collection)
  if (!db.execute || !session || !table) {
    if (!warned.has(collection)) {
      warned.add(collection)
      req.payload.logger.warn(
        `[payload-page-tree] Could not find the database table of "${collection}", so changes made to one page at the same moment do not wait for each other. Please report this with your versions of Payload and its database adapter.`,
      )
    }
    return
  }
  await db.execute({ db: session, raw: `select 1 from ${table.from} where "id" = ${table.quote(id)} ${strength}` })
}

/**
 * Moves into one folder take turns, until the transaction of this request ends. The lock is on a name, not on
 * rows, so nobody else ever waits for it: not a save, nor a hook of the site.
 */
export async function takeTurn(req: PayloadRequest, folderSlug: string, parentId: string | number | null): Promise<void> {
  const db = req.payload.db as unknown as SqlDatabase
  const session = db.name === 'postgres' ? await sessionOf(req) : undefined
  const table = tableOf(db, folderSlug)
  if (!db.execute || !session || !table) return
  await db.execute({ db: session, raw: `select pg_advisory_xact_lock(hashtext('payload-page-tree'), hashtext(${table.quote(`${table.from} ${parentId ?? 'top level'}`)}))` })
}
