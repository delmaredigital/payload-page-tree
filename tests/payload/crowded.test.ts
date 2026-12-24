/** Moves in large folders, on sites with hooks of their own, and while other people save the pages around them. */
import { commitTransaction, getPayload, initTransaction, type Payload, type PayloadRequest } from 'payload'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { databaseName, hasTransactions } from '../database.js'
import { client, siteConfig } from './site.js'

type Doc = Record<string, any>
const folders = 'payload-folders'
const stories = 'bigStories'
let payload: Payload
let api: Awaited<ReturnType<typeof client>>
/** What the hooks of this site do, set by each test. */
let site: { beforeSave?: (doc: Doc) => unknown; afterSave?: (doc: Doc) => unknown; afterRead?: (doc: Doc) => unknown } = {}

const text = (name: string, more: object = {}) => ({ name, type: 'text' as const, ...more })

beforeAll(async () => {
  const config = await siteConfig({
    plugin: { collections: [stories, 'notes'] },
    collections: [{
      slug: stories,
      versions: { drafts: { autosave: true } },
      hooks: {
        afterChange: [async ({ doc }) => { await site.afterSave?.(doc); return doc }],
        afterRead: [({ doc }) => { site.afterRead?.(doc); return doc }],
      },
      fields: [
        text('title'), text('slug'), text('code'),
        // Runs after the hooks of the collection, so it can hold up a save right before it is written
        text('intro', { hooks: { beforeChange: [async ({ value, originalDoc }: Doc) => { await site.beforeSave?.(originalDoc ?? {}); return value }] } }),
        { name: 'rows', type: 'array', fields: [text('label')] },
      ],
    }, { slug: 'notes', fields: [text('title'), text('slug')] }],
  })
  payload = await getPayload({ config, key: 'crowded' })
  api = await client(config, payload, 'crowded')
}, 60_000)
beforeEach(() => { site = {} })

const make = async (collection: string, data: Doc) => ((await payload.create({ overrideAccess: true, collection: collection as never, data: data as never })) as Doc).id
const save = (id: unknown, data: Doc, more: Doc = {}) => payload.update({ overrideAccess: true, collection: stories as never, id: id as number, data: data as never, ...more } as never)
const move = (id: unknown, parent: unknown, before?: unknown) =>
  api('POST', '/page-tree/move', { type: 'page', collection: stories, id: String(id), newParentId: String(parent), ...(before ? { before: { type: 'page', collection: stories, id: String(before) } } : {}) })
const read = async (parent: unknown, draft = false) =>
  (await payload.find({ overrideAccess: true, collection: stories as never, draft, where: { folder: { equals: parent } }, limit: 0, sort: ['sortOrder', 'title'] })).docs as Doc[]
const titles = async (parent: unknown, draft = false) => (await read(parent, draft)).map(({ title }) => title)
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function level(names: string[]) {
  const parent = await make(folders, { name: 'Level' })
  const ids: Record<string, any> = {}
  for (const title of names) ids[title] = await make(stories, { title, folder: parent, _status: 'published' })
  return { parent, ids }
}
/** Many pages at once, without their versions. */
async function largeLevel(size: number) {
  const parent = await make(folders, { name: 'Large' })
  const ids: any[] = []
  for (let index = 0; index < size; index++) {
    ids.push(((await payload.db.create({ collection: stories as never, req: {} as never, data: { title: `p${String(index).padStart(5, '0')}`, folder: parent, sortOrder: 0, _status: 'published' } as never })) as Doc).id)
  }
  return { parent, ids }
}
const busy = { status: 503, body: { error: 'Someone else changed the same pages at that moment. Please try again.' } }

describe('a site with hooks of its own', () => {
  it('never sees half a page', async () => {
    const { parent, ids } = await level(['a', 'b', 'c'])
    site.afterRead = (doc) => { doc.count = doc.rows.length }
    expect(await move(ids.c, parent, ids.a)).toMatchObject({ status: 200 })
    site = {}
    expect(await titles(parent)).toEqual(['c', 'a', 'b'])
  })

  it('goes by the titles that a hook makes, as the tree shows them', async () => {
    const parent = await make(folders, { name: 'Level' })
    const [first, second, third] = [await make(stories, { title: 'a', code: 'z', folder: parent }), await make(stories, { title: 'b', code: 'y', folder: parent }), await make(stories, { title: 'c', code: 'x', folder: parent })]
    site.afterRead = (doc) => { doc.title = doc.code }
    // On screen: x, y, z
    expect(await move(first, parent, second)).toMatchObject({ status: 200 })
    site = {}
    expect((await read(parent)).map(({ id }) => id)).toEqual([third, first, second])
  })

  it('can save a page next to the moved one without the request', async () => {
    const { parent, ids } = await level(['a', 'b', 'c'])
    let saving = false
    site.afterSave = async ({ id }) => {
      if (id !== ids.c || saving) return
      saving = true
      await save(ids.a, { intro: 'From a hook' })
    }
    const answer = await Promise.race([move(ids.c, parent, ids.a), wait(5000).then(() => 'still waiting')])
    expect(answer).toMatchObject({ status: 200 })
    expect(await titles(parent)).toEqual(['c', 'a', 'b'])
    expect((await read(parent))[1].intro).toBe('From a hook')
  }, 20_000)
})

it('changes nothing when the folder can not be numbered, and does it the next time', async () => {
  const { parent, ids } = await level(['a', 'b', 'c'])
  const other = await level(['x'])
  const db = payload.db as any
  const [target, name] = databaseName === 'MongoDB' ? [db.collections[stories], 'bulkWrite'] : [db, 'execute']
  const before = Object.getOwnPropertyDescriptor(target, name)
  const original = target[name]
  // As when another process writes at that moment
  target[name] = function (this: unknown, args: Doc) {
    if (databaseName === 'MongoDB' || args.raw?.startsWith('update')) throw Object.assign(new Error('In use'), { code: databaseName === 'MongoDB' ? 112 : 'SQLITE_BUSY' })
    return original.call(this, args)
  }
  try {
    expect(await move(other.ids.x, parent, ids.b)).toEqual(busy)
  } finally {
    if (before) Object.defineProperty(target, name, before)
    else delete target[name]
  }
  expect([await titles(parent), await titles(other.parent)]).toEqual([['a', 'b', 'c'], ['x']])
  expect((await move(other.ids.x, parent, ids.b)).status).toBe(200)
  expect(await titles(parent)).toEqual(['a', 'x', 'b', 'c'])
}, 30_000)

it.runIf(databaseName === 'SQLite')('keeps the order when it can not write all of the numbers, without transactions', async () => {
  const parent = await make(folders, { name: 'Level' })
  const names = ['a', 'b', 'c', 'd', 'e', 'f']
  const ids: any[] = []
  // Pages of two collections in turn, with high numbers and no room between them
  for (const [index, title] of names.entries()) ids.push(await make(index % 2 ? 'notes' : stories, { title, folder: parent, sortOrder: 9000 + index }))
  const shown = async () => {
    const all: Doc[] = []
    for (const collection of [stories, 'notes']) all.push(...((await payload.find({ overrideAccess: true, collection: collection as never, where: { folder: { equals: parent } }, limit: 0 })).docs as Doc[]))
    return all.sort((a, b) => a.sortOrder - b.sortOrder).map(({ title }) => title)
  }
  const db = payload.db as any
  const original = db.execute
  // Seven writes in all: five pages, of which two have a version. The first page can keep its number.
  for (let writes = 0; writes < 7; writes++) {
    let left = writes
    db.execute = function (this: unknown, args: Doc) {
      if (args.raw?.startsWith('update') && left-- <= 0) throw new Error('The disk is full')
      return original.call(this, args)
    }
    try {
      const { status } = await move(ids[4], parent, ids[2])
      expect(status).toBe(500)
    } finally {
      db.execute = original
    }
    expect(await shown()).toEqual(names)
    for (const [index, id] of ids.entries()) await payload.db.updateOne({ collection: (index % 2 ? 'notes' : stories) as never, id, data: { sortOrder: 9000 + index }, returning: false })
  }
})

describe('drafts and copies', () => {
  it('have the order too, once the folder was numbered', async () => {
    const { parent, ids } = await level(['a', 'b', 'c', 'd'])
    await save(ids.b, { intro: 'Draft' }, { draft: true })
    await save(ids.c, { intro: 'Automatic' }, { draft: true, autosave: true })
    expect((await move(ids.d, parent, ids.a)).status).toBe(200)
    expect(await titles(parent)).toEqual(['d', 'a', 'b', 'c'])
    expect(await titles(parent, true)).toEqual(['d', 'a', 'b', 'c'])
  })

  it.each(['the tree', 'Payload'])('a copy made by %s goes next to its original', async (by) => {
    const { parent, ids } = await level(['a', 'b', 'c', 'd'])
    expect((await move(ids.d, parent, ids.a)).status).toBe(200)
    if (by === 'the tree') expect((await api('POST', `/page-tree/duplicate?id=${ids.b}&collection=${stories}`)).status).toBe(200)
    else await payload.duplicate({ overrideAccess: true, collection: stories as never, id: ids.b, data: { title: 'b (copy)' } as never })
    expect(await titles(parent)).toEqual(['d', 'a', 'b', 'b (copy)', 'c'])
  })
})

it('reads the numbers from the primary database, because a read replica can lag behind', async () => {
  const { parent, ids } = await level(['a', 'b', 'c'])
  const db = payload.db as unknown as { find: Payload['db']['find']; lastWriteTimestamp?: number }
  const { find } = db
  const ages: number[] = []
  db.lastWriteTimestamp = undefined
  // Payload reads from the primary for two seconds after `lastWriteTimestamp`
  db.find = function (this: unknown, args) { ages.push(Date.now() - (db.lastWriteTimestamp ?? 0)); return find.call(this, args) } as typeof find
  try {
    expect((await move(ids.c, parent, ids.a)).status).toBe(200)
  } finally {
    db.find = find
  }
  expect(ages.length).toBeGreaterThan(0)
  expect(Math.max(...ages)).toBeLessThan(2000)
})

describe('a large folder', () => {
  /** How often the database is asked for something. */
  async function calls(work: () => Promise<unknown>) {
    const db = payload.db as unknown as Record<string, any>
    const counted: [Doc, string, unknown][] = []
    let count = 0
    const watch = (target: Doc, name: string) => {
      const original = target[name]
      counted.push([target, name, Object.getOwnPropertyDescriptor(target, name)])
      Object.defineProperty(target, name, { configurable: true, writable: true, value(this: unknown, ...args: unknown[]) { count++; return original.apply(this, args) } })
    }
    for (const name of ['find', 'findOne', 'findVersions', 'count', 'updateOne', 'updateMany', 'updateVersion', 'createVersion', 'execute']) if (typeof db[name] === 'function') watch(db, name)
    if (databaseName === 'MongoDB') for (const models of [db.collections, db.versions]) for (const slug of [stories, folders]) if (models[slug]) watch(models[slug], 'bulkWrite')
    try {
      await work()
    } finally {
      for (const [target, name, before] of counted) before ? Object.defineProperty(target, name, before as PropertyDescriptor) : delete target[name]
    }
    return count
  }

  it('takes no more calls to the database than a small one, but for a few to write its numbers', async () => {
    const [small, large] = [await largeLevel(20), await largeLevel(2000)]
    const first = async ({ parent, ids }: typeof small) => calls(async () => expect((await move(ids.at(-1), parent, ids[1])).status).toBe(200))
    const [few, many] = [await first(small), await first(large)]
    expect(few).toBeLessThan(60)
    expect(many - few).toBeLessThan(12)
    const names = await titles(large.parent)
    expect(names.slice(0, 3)).toEqual(['p00000', 'p01999', 'p00001'])
    expect(names.slice(3)).toEqual([...names.slice(3)].sort())
    expect(names).toHaveLength(2000)
  }, 120_000)
})

describe.runIf(hasTransactions)('while someone else saves the pages of the folder', () => {
  it('never costs them their work when they publish all of them', async () => {
    const size = 200
    const found = { moved: 0, refused: 0, lost: 0 }
    const { parent, ids: byTitle } = await level(Array.from({ length: size }, (_, index) => `p${String(index).padStart(5, '0')}`))
    const ids = Object.values(byTitle)
    for (let round = 0; round < 32; round++) {
      // As if nothing was ever moved here, so that every move has to number the folder
      for (const id of ids) await payload.db.updateOne({ collection: stories as never, id, data: { sortOrder: 0 }, returning: false })
      const words = `Round ${round}`
      const publish = () => payload.update({ overrideAccess: true, collection: stories as never, where: { folder: { equals: parent } }, data: { intro: words, _status: 'published' } as never })
        .then(({ errors }) => errors.length, () => size)
      // The page that publishing begins with, which the move waits for, or the one it ends with, which the move has first
      const index = round % 2 ? size - 1 : 1
      const start = () => move(ids[index], parent, ids[0])
      const gap = Math.floor(round / 4) * 25
      const moveFirst = round % 4 > 1
      const early = moveFirst ? start() : publish()
      await wait(gap)
      const late = moveFirst ? publish() : start()
      const [answer, errors] = (await Promise.all(moveFirst ? [early, late] : [late, early])) as [Awaited<ReturnType<typeof move>>, number]
      if (answer.status === 200) found.moved++
      else {
        expect(answer).toEqual(busy)
        found.refused++
      }
      if (errors) found.lost++
      const pages = await read(parent)
      if (databaseName === 'Postgres') expect(pages.filter(({ intro }) => intro === words)).toHaveLength(size)
      const names = Object.keys(byTitle)
      expect(pages.map(({ title }) => title)).toEqual(answer.status === 200 ? [names[index], ...names.filter((name) => name !== names[index])] : names)
    }
    console.info(`[${databaseName}] bulk publish against a move:`, JSON.stringify(found))
    // MongoDB refuses whoever comes second, and there is no way to let the other go first
    if (databaseName === 'Postgres') {
      expect(found.lost).toBe(0)
      expect(found.moved).toBeGreaterThan(0)
    }
  }, 180_000)

  it.runIf(databaseName === 'Postgres')('gives up itself when each has what the other needs', async () => {
    const { parent, ids } = await level(['a', 'b', 'c'])
    // Someone saves b, and then c, in one transaction. Between the two, c is moved to the front.
    const req = { payload, context: {} } as PayloadRequest
    await initTransaction(req)
    await save(ids.b, { intro: 'Typed', _status: 'published' }, { req })
    // A hook of the site takes its time. So the other one is the first to wait, and Postgres, which looks for
    // two that wait for each other after a second, would stop that one if the move waited there too.
    site.afterSave = async ({ id, intro }) => { if (id === ids.c && !intro) await wait(900) }
    const moved = move(ids.c, parent, ids.a)
    await wait(200)
    const saved = save(ids.c, { intro: 'Typed', _status: 'published' }, { req }).then(() => 'saved', (error) => String(error.cause ?? error))
    expect(await moved).toEqual(busy)
    expect(await saved).toBe('saved')
    await commitTransaction(req)
    expect((await read(parent)).map(({ title, intro, sortOrder }) => [title, intro, sortOrder])).toEqual([['a', null, 0], ['b', 'Typed', 0], ['c', 'Typed', 0]])
  }, 20_000)

  it.each(['publish', 'unpublish'])('never brings back an old number when they %s a page', async (how) => {
    const { parent, ids } = await level(['a', 'b', 'c'])
    let answer: Promise<{ status: number; body: unknown }> | undefined
    site.beforeSave = async ({ id }) => {
      if (id !== ids.a || answer) return
      answer = move(ids.c, parent, ids.a)
      await wait(300)
    }
    const saved = await save(ids.a, { intro: 'Typed', _status: how === 'publish' ? 'published' : 'draft' }).then(() => true, () => false)
    const { status, body } = await answer!
    if (databaseName === 'Postgres') expect([saved, status]).toEqual([true, 200])
    if (status !== 200) expect({ status, body }).toEqual(busy)
    expect(await titles(parent)).toEqual(status === 200 ? ['c', 'a', 'b'] : ['a', 'b', 'c'])
  }, 30_000)
})
