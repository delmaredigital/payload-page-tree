import type { CollectionSlug, PayloadRequest } from 'payload'
import { sessionOf, tableOf, type SqlDatabase } from './tables.js'
import { InUse } from './turns.js'

type Id = string | number
/** What the MongoDB adapter adds to the database, on every Payload this plugin takes. */
interface MongoDatabase {
  collections: Record<string, MongoModel | undefined>
  versions: Record<string, MongoModel | undefined>
  sessions?: Record<string | number, unknown>
}
interface MongoModel {
  bulkWrite?: (operations: object[], options: object) => Promise<unknown>
}

/** Rows per update. Keeps it well below the length that every database takes. */
const CHUNK = 500

/** A page or folder that gets another number. */
export interface Renumbered {
  id: Id
  from: number
  to: number
}

/**
 * Give the pages or folders of one collection in a folder other numbers. In bulk, straight to the database:
 * no hooks, versions or dates, and nothing but the number changes. The newest version of each gets its
 * number too, because that is what Payload makes a copy from, and what a list of drafts goes by.
 *
 * Throws `InUse` when someone else is saving one of them. The transaction must end then.
 */
export async function writeOrder(req: PayloadRequest, collection: string, parentId: Id | null, items: Renumbered[]): Promise<void> {
  if (items.length === 0) return
  const db = req.payload.db as unknown as SqlDatabase & MongoDatabase
  const hasDrafts = Boolean(req.payload.collections[collection as CollectionSlug]?.config.versions?.drafts)
  if (await writeSql(req, db, collection, parentId, items, hasDrafts)) return
  if (await writeMongo(req, db, collection, items, hasDrafts)) return

  // An adapter we do not know. Payload has no way to change one field of a version, so those keep their number.
  for (const { id, to } of items) {
    await req.payload.db.updateOne({
      collection: collection as CollectionSlug,
      id,
      // `null` leaves the date alone. Before Payload 3.54 the SQL databases set it all the same.
      data: { sortOrder: to, updatedAt: null },
      req,
      returning: false,
    })
  }
}

async function writeSql(req: PayloadRequest, db: SqlDatabase, collection: string, parentId: Id | null, items: Renumbered[], hasDrafts: boolean): Promise<boolean> {
  const pages = tableOf(db, collection)
  const [sortOrder, folder] = [pages?.column('sortOrder'), pages?.column('folder')]
  if (!db.execute || !pages || !sortOrder || !folder) return false
  const versions = hasDrafts ? tableOf(db, collection, true) : undefined
  const [parent, latest, versionOrder] = [versions?.column('parent'), versions?.column('latest'), versions?.column('version_sortOrder')]
  if (hasDrafts && (!parent || !latest || !versionOrder)) return false

  const session = await sessionOf(req)
  const run = (raw: string) => db.execute!({ db: session, drizzle: db.drizzle, raw })
  const isHere = (some: Renumbered[]) => `"id" in (${some.map(({ id }) => pages.quote(id)).join(', ')}) and ${folder} ${parentId === null ? 'is null' : `= ${pages.quote(parentId)}`}`
  // By the live row: a page can have gone to another folder meanwhile, or have a draft that is in another one
  const isNewest = (some: Renumbered[]) => `${parent} in (select "id" from ${pages.from} where ${isHere(some)}) and ${latest} = true`

  if (db.name === 'postgres' && session) {
    await holdFree(run, pages.from, isHere(items))
    if (versions) await holdFree(run, versions.from, isNewest(items))
  }
  for (let start = 0; start < items.length; start += CHUNK) {
    const chunk = items.slice(start, start + CHUNK)
    const number = (id: string) => `case ${id} ${chunk.map((item) => `when ${pages.quote(item.id)} then ${item.to}`).join(' ')} end`
    await run(`update ${pages.from} set ${sortOrder} = ${number('"id"')} where ${isHere(chunk)}`)
    if (versions) await run(`update ${versions.from} set ${versionOrder} = ${number(parent!)} where ${isNewest(chunk)}`)
  }
  return true
}

/**
 * Take all of these rows on Postgres, or none: it never waits for one in the database. If it did while it holds
 * others, Postgres could find that two wait for each other and stop one of them, and that could be someone who
 * publishes the whole folder.
 */
async function holdFree(run: (raw: string) => Promise<{ rows?: Record<string, unknown>[] }>, from: string, which: string): Promise<void> {
  const { rows: held } = await run(`select "id" from ${from} where ${which} for no key update skip locked`)
  const { rows: all } = await run(`select "id" from ${from} where ${which}`)
  const ids = new Set(held?.map(({ id }) => String(id)))
  if (!all?.every(({ id }) => ids.has(String(id)))) throw new InUse()
}

async function writeMongo(req: PayloadRequest, db: MongoDatabase & { name: string }, collection: string, items: Renumbered[], hasDrafts: boolean): Promise<boolean> {
  const [pages, versions] = db.name === 'mongoose' ? [db.collections[collection], db.versions[collection]] : []
  if (!pages?.bulkWrite || (hasDrafts && !versions?.bulkWrite)) return false
  const transaction = await req.transactionID
  const options = { session: transaction ? db.sessions?.[transaction] : undefined, timestamps: false }
  const write = (filter: object, change: object) => ({ updateOne: { filter, timestamps: false, update: { $set: change } } })

  // Only where the number is still the one that was read: the page can have gone to another folder meanwhile
  await pages.bulkWrite(items.map(({ id, from, to }) => write({ _id: id, sortOrder: from === 0 ? { $in: [0, null] } : from }, { sortOrder: to })), options)
  if (!hasDrafts) return true
  const numbers = new Map(items.map(({ id, to }) => [String(id), to]))
  const { docs } = await req.payload.db.findVersions<{ id: Id }>({
    collection: collection as CollectionSlug,
    limit: 0,
    pagination: false,
    req,
    select: { parent: true } as never,
    where: { and: [{ latest: { equals: true } }, { parent: { in: items.map(({ id }) => id) } }] },
  })
  const newest = (docs as { id: Id; parent: Id }[]).flatMap(({ id, parent }) => {
    const sortOrder = numbers.get(String(parent))
    return sortOrder === undefined ? [] : [write({ _id: id }, { 'version.sortOrder': sortOrder })]
  })
  if (newest.length > 0) await versions!.bulkWrite!(newest, options)
  return true
}
