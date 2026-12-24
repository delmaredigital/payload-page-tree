import type { CollectionSlug, PayloadRequest } from 'payload'
import { sessionOf, tableOf, type SqlDatabase } from './tables.js'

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
/** How long to try for rows that someone else is saving. */
const TRIES = 20
const PAUSE = 50

/** Someone is saving one of these pages, for longer than a move should wait. Has the code of Postgres' own error for that. */
class RowsInUse extends Error {
  code = '55P03'
}

/**
 * Give the pages or folders of one collection in a folder other numbers. In bulk, straight to the database:
 * no hooks, versions or dates, and nothing but the number changes. The newest version of each gets its
 * number too, because that is what Payload makes a copy from, and what a list of drafts goes by.
 */
export async function writeOrder(req: PayloadRequest, collection: string, parentId: Id | null, numbers: Map<Id, number>): Promise<void> {
  if (numbers.size === 0) return
  const db = req.payload.db as unknown as SqlDatabase & MongoDatabase
  const hasDrafts = Boolean(req.payload.collections[collection as CollectionSlug]?.config.versions?.drafts)
  if (await writeSql(req, db, collection, parentId, numbers, hasDrafts)) return
  if (await writeMongo(req, db, collection, numbers, hasDrafts)) return

  // An adapter we do not know. Payload has no way to change one field of a version, so those keep their number.
  for (const [id, sortOrder] of numbers) {
    await req.payload.db.updateOne({
      collection: collection as CollectionSlug,
      id,
      // `null` leaves the date alone. Before Payload 3.54 the SQL databases set it all the same.
      data: { sortOrder, updatedAt: null },
      req,
      returning: false,
    })
  }
}

async function writeSql(req: PayloadRequest, db: SqlDatabase, collection: string, parentId: Id | null, numbers: Map<Id, number>, hasDrafts: boolean): Promise<boolean> {
  const pages = tableOf(db, collection)
  const [sortOrder, folder] = [pages?.column('sortOrder'), pages?.column('folder')]
  if (!db.execute || !pages || !sortOrder || !folder) return false
  const versions = hasDrafts ? tableOf(db, collection, true) : undefined
  const [parent, latest, versionOrder] = [versions?.column('parent'), versions?.column('latest'), versions?.column('version_sortOrder')]
  if (hasDrafts && (!parent || !latest || !versionOrder)) return false

  const session = await sessionOf(req)
  const run = (raw: string) => db.execute!({ db: session, drizzle: db.drizzle, raw })
  const list = (ids: Id[]) => ids.map(pages.quote).join(', ')
  const isHere = (ids: Id[]) => `"id" in (${list(ids)}) and ${folder} ${parentId === null ? 'is null' : `= ${pages.quote(parentId)}`}`
  // By the live row: a page can have gone to another folder meanwhile, or have a draft that is in another one
  const isNewest = (ids: Id[]) => `${parent} in (select "id" from ${pages.from} where ${isHere(ids)}) and ${latest} = true`
  const ids = [...numbers.keys()]
  const chunks = Array.from({ length: Math.ceil(ids.length / CHUNK) }, (_, index) => ids.slice(index * CHUNK, (index + 1) * CHUNK))

  if (db.name === 'postgres' && session) {
    await holdFree(run, pages.from, isHere(ids))
    if (versions) await holdFree(run, versions.from, isNewest(ids))
  }
  for (const chunk of chunks) {
    const number = (id: string) => `case ${id} ${chunk.map((of) => `when ${pages.quote(of)} then ${numbers.get(of)}`).join(' ')} end`
    await run(`update ${pages.from} set ${sortOrder} = ${number('"id"')} where ${isHere(chunk)}`)
    if (versions) await run(`update ${versions.from} set ${versionOrder} = ${number(parent!)} where ${isNewest(chunk)}`)
  }
  return true
}

/**
 * Take these rows on Postgres, without ever waiting for one in the database. By now this request holds the page
 * it moved. If it waited for a row here, and the other one for that page, Postgres would stop one of the two, and
 * that could be someone who publishes a whole folder. So it takes what is free, tries again for the
 * rest, and then gives up itself.
 */
async function holdFree(run: (raw: string) => Promise<{ rows?: Record<string, unknown>[] }>, from: string, which: string): Promise<void> {
  for (let tries = 0; tries < TRIES; tries++) {
    if (tries > 0) await new Promise((resolve) => setTimeout(resolve, PAUSE))
    const { rows: held } = await run(`select "id" from ${from} where ${which} for no key update skip locked`)
    const { rows: all } = await run(`select "id" from ${from} where ${which}`)
    const ids = new Set(held?.map(({ id }) => String(id)))
    if (all?.every(({ id }) => ids.has(String(id)))) return
  }
  throw new RowsInUse('Someone else is saving these pages')
}

async function writeMongo(req: PayloadRequest, db: MongoDatabase & { name: string }, collection: string, numbers: Map<Id, number>, hasDrafts: boolean): Promise<boolean> {
  const [pages, versions] = db.name === 'mongoose' ? [db.collections[collection], db.versions[collection]] : []
  if (!pages?.bulkWrite || (hasDrafts && !versions?.bulkWrite)) return false
  const transaction = await req.transactionID
  const options = { ordered: false, session: transaction ? db.sessions?.[transaction] : undefined, timestamps: false }
  const write = (id: Id, change: object) => ({ updateOne: { filter: { _id: id }, timestamps: false, update: { $set: change } } })

  await pages.bulkWrite([...numbers].map(([id, sortOrder]) => write(id, { sortOrder })), options)
  if (!hasDrafts) return true
  const byId = new Map([...numbers].map(([id, number]) => [String(id), number]))
  const { docs } = await req.payload.db.findVersions<{ id: Id }>({
    collection: collection as CollectionSlug,
    limit: 0,
    pagination: false,
    req,
    select: { parent: true } as never,
    where: { and: [{ latest: { equals: true } }, { parent: { in: [...numbers.keys()] } }] },
  })
  const newest = (docs as { id: Id; parent: Id }[]).flatMap(({ id, parent }) => {
    const sortOrder = byId.get(String(parent))
    return sortOrder === undefined ? [] : [write(id, { 'version.sortOrder': sortOrder })]
  })
  if (newest.length > 0) await versions!.bulkWrite!(newest, options)
  return true
}
