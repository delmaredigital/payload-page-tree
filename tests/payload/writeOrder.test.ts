/** The bulk write of numbers: in the whole database, nothing but those numbers may change. */
import { commitTransaction, getPayload, initTransaction, killTransaction, type Payload, type PayloadRequest } from 'payload'
import { beforeAll, beforeEach, expect, it } from 'vitest'
import { databaseName, hasTransactions } from '../database.js'
import { writeOrder } from '../../src/utils/writeOrder.js'
import { siteConfig } from './site.js'

type Doc = Record<string, any>
const folders = 'payload-folders'
let payload: Payload
let numbered: Payload
let named: Payload
const text = (name: string, more: object = {}) => ({ name, type: 'text' as const, ...more })
const fields = [
  text('title', { localized: true }), text('slug'), { name: 'when', type: 'date' as const }, { name: 'tags', type: 'text' as const, hasMany: true },
  { name: 'rows', type: 'array' as const, fields: [text('label'), text('words', { localized: true })] },
  { name: 'layout', type: 'blocks' as const, blocks: [{ slug: 'quote', fields: [text('words')] }] },
  { name: 'meta', type: 'group' as const, fields: [text('note'), { name: 'count', type: 'number' as const }] },
]

beforeAll(async () => {
  const config = await siteConfig({
    localization: { locales: ['en', 'es'], defaultLocale: 'en' },
    plugin: { collections: ['newsItems', 'plain'] },
    collections: [
      { slug: 'newsItems', trash: true, versions: { drafts: { autosave: true } }, fields },
      { slug: 'plain', versions: false, fields },
    ],
  })
  numbered = await getPayload({ config, key: 'write-order' })
  named = await getPayload({
    config: await siteConfig({
      plugin: { collections: ['named'] },
      collections: [{ slug: 'named', versions: { drafts: true }, fields: [text('id', { required: true }), text('title'), text('slug')] }],
    }),
    key: 'write-order-named',
  })
}, 60_000)
beforeEach(() => { payload = numbered })

/** Every row of every table, or every document, as the database has it. */
async function everything(): Promise<Record<string, Doc[]>> {
  const db = payload.db as any
  const found: Record<string, Doc[]> = {}
  if (databaseName === 'MongoDB') {
    for (const collection of await db.connection.db.collections()) found[collection.collectionName] = await collection.find().sort({ _id: 1 }).toArray()
  } else {
    for (const [name, table] of Object.entries<any>(db.tables)) found[name] = (await db.drizzle.select().from(table)).sort((a: Doc, b: Doc) => JSON.stringify([a.id, a._order, a]).localeCompare(JSON.stringify([b.id, b._order, b])))
  }
  return structuredClone(JSON.parse(JSON.stringify(found)))
}
/** The numbers, taken out of what `everything` found. */
function takeNumbers(all: Record<string, Doc[]>) {
  const numbers: Record<string, unknown> = {}
  for (const [table, rows] of Object.entries(all)) {
    for (const row of rows) {
      const id = `${table} ${row._id ?? row.id}`
      if ('sortOrder' in row) numbers[id] = Number(row.sortOrder)
      if ('version_sortOrder' in row) numbers[id] = Number(row.version_sortOrder)
      if (row.version && 'sortOrder' in row.version) numbers[id] = row.version.sortOrder
      delete row.sortOrder
      delete row.version_sortOrder
      delete row.version?.sortOrder
    }
  }
  return numbers
}

/** Straight to the database: Payload on Postgres can't read a folder when its pages have text for IDs and the folders numbers. */
const folder = async (name: string) => (await payload.db.create({ collection: folders as never, req: {} as never, data: { name } as never })) as Doc

const content = (words: string) => ({ title: words, when: '2026-01-02T03:04:05.678Z', tags: [words, 'tag'], rows: [{ label: words, words }, { label: 'second' }], layout: [{ blockType: 'quote', words }], meta: { note: words, count: 1.5 } })

it.each(['newsItems', 'plain', folders])('changes only the numbers of the live rows and of their newest versions (%s)', async (collection) => {
  const isFolder = collection === folders
  const make = async (data: Doc) => isFolder ? ((await payload.db.create({ collection: collection as never, req: {} as never, data: data as never })) as Doc).id : ((await payload.create({ overrideAccess: true, collection: collection as never, data: data as never })) as Doc).id
  const save = (id: any, data: Doc, more: Doc = {}) => payload.update({ overrideAccess: true, collection: collection as never, id, data: data as never, ...more } as never)
  const [parent, other] = [await folder('Here'), await folder('There')]
  const hasDrafts = !isFolder && collection !== 'plain'
  const data = (words: string, more: Doc = {}) => ({ folder: parent.id, sortOrder: 3, ...(isFolder ? { name: words } : content(words)), ...(hasDrafts ? { _status: 'published' } : {}), ...more })
  const [live, second, draft, gone] = [await make(data('live')), await make(data('second')), await make(data('draft', hasDrafts ? { _status: 'draft' } : {})), await make(data('gone', { folder: other.id }))]
  if (hasDrafts) {
    await save(live, { title: 'Changed' })
    await save(live, { title: 'A draft' }, { draft: true })
    await save(second, { title: 'Escrito', _status: 'published' }, { locale: 'es' })
  }
  if (collection === 'newsItems') await save(second, { title: 'Automatic' }, { draft: true, autosave: true })

  const before = await everything()
  const req = { payload, context: {} } as PayloadRequest
  const owns = await initTransaction(req)
  if (!(await req.transactionID)) delete req.transactionID
  expect(Boolean(req.transactionID)).toBe(hasTransactions)
  // One of them went to another folder meanwhile. MongoDB finds that out by itself, when it was changed since this transaction began.
  const items = [[live, 3, 1024], [second, 3, 2048], [draft, 3, 4096], ...(databaseName === 'MongoDB' ? [] : [[gone, 3, 9999]])].map(([id, from, to]) => ({ id, from, to }))
  try {
    await writeOrder(req, collection, parent.id, items)
    if (owns && req.transactionID) await commitTransaction(req)
  } catch (error) {
    await killTransaction(req)
    throw error
  }

  const after = await everything()
  const [was, is] = [takeNumbers(before), takeNumbers(after)]
  expect(after).toEqual(before)
  const changed = Object.keys(is).filter((key) => is[key] !== was[key]).map((key) => is[key])
  expect(changed.sort()).toEqual((hasDrafts ? [1024, 1024, 2048, 2048, 4096, 4096] : [1024, 2048, 4096]).sort())
  if (!hasDrafts) return
  const newest = async (id: any) => ((await payload.findByID({ overrideAccess: true, collection: collection as never, id, draft: true })) as Doc).sortOrder
  expect([await newest(live), await newest(second), await newest(draft)]).toEqual([1024, 2048, 4096])
})

it('still numbers the live rows on an adapter it does not know', async () => {
  const parent = await folder('Here')
  const page = (await payload.create({ overrideAccess: true, collection: 'newsItems' as never, data: { ...content('page'), folder: parent.id, _status: 'published' } as never })) as Doc
  const { updateOne } = payload.db
  const req = { payload, context: {} } as PayloadRequest
  const unknown = { name: 'other', updateOne: updateOne.bind(payload.db) }
  const before = await everything()
  await writeOrder({ ...req, payload: { collections: payload.collections, db: unknown } } as never, 'newsItems', parent.id, [{ id: page.id, from: 0, to: 512 }])
  const after = await everything()
  const [was, is] = [takeNumbers(before), takeNumbers(after)]
  expect(after).toEqual(before)
  expect(Object.keys(is).filter((key) => is[key] !== was[key]).map((key) => is[key])).toEqual([512])
})

it('takes any text for an ID', async () => {
  payload = named
  const parent = await folder('Here')
  const ids = ["it's", 'back\\slash\\', "'; drop table named; --", 'E\\\'x']
  for (const id of ids) {
    const data = { id, title: id, folder: parent.id, sortOrder: 0, _status: 'published' }
    await payload.db.create({ collection: 'named' as never, req: {} as never, customID: id, data: data as never } as never)
    const now = new Date().toISOString()
    await payload.db.createVersion({ autosave: false, collectionSlug: 'named' as never, createdAt: now, parent: id, updatedAt: now, versionData: data as never } as never)
  }
  const before = await everything()
  await writeOrder({ payload, context: {} } as never, 'named', parent.id, ids.map((id, index) => ({ id, from: 0, to: (index + 1) * 1024 })))
  const after = await everything()
  takeNumbers(before)
  const numbers = Object.values(takeNumbers(after)).filter(Boolean)
  expect(after).toEqual(before)
  expect(numbers.sort()).toEqual([1024, 1024, 2048, 2048, 3072, 3072, 4096, 4096])
  for (const [index, id] of ids.entries()) expect(await payload.db.findOne({ collection: 'named' as never, where: { id: { equals: id } } })).toMatchObject({ title: id, sortOrder: (index + 1) * 1024 })
})
