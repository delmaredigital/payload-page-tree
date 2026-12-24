/** The order of pages and folders on a real Payload with a real database, on every major and database. */
import { getPayload, type Payload } from 'payload'
import { beforeAll, describe, expect, it } from 'vitest'
import { databaseName, hasTransactions } from '../database.js'
import { client, siteConfig } from './site.js'

type Doc = Record<string, any>
type Item = { type: 'folder' | 'page'; collection?: string; id: number | string }
const folders = 'payload-folders'
let payload: Payload
let api: Awaited<ReturnType<typeof client>>
let whileSaving: ((doc: Doc) => Promise<unknown> | undefined) | undefined

const text = (name: string, more: object = {}) => ({ name, type: 'text' as const, ...more })

beforeAll(async () => {
  const update = ({ req }: Doc) => req.user?.role === 'editor'
  const config = await siteConfig({
    localization: { locales: ['en', 'es'], defaultLocale: 'en' },
    plugin: { collections: ['stories', 'notes'] },
    collections: [{
      slug: 'stories',
      versions: { drafts: { autosave: true } },
      access: { read: ({ req }) => (req.user as Doc | null)?.role === 'editor' || { secret: { not_equals: true } }, update },
      hooks: { beforeChange: [async ({ data, originalDoc }) => { await whileSaving?.({ ...originalDoc, ...data }); return data }] },
      fields: [
        text('title', { localized: true }), text('slug'), text('intro', { localized: true }), { name: 'secret', type: 'checkbox' },
        { name: 'rows', type: 'array', fields: [text('label'), text('words', { localized: true })] },
        { name: 'layout', type: 'blocks', blocks: [{ slug: 'quote', fields: [text('words')] }] },
        { name: 'tags', type: 'text', hasMany: true },
      ],
    }, { slug: 'notes', timestamps: false, versions: false, fields: [text('title'), text('slug')] }],
  })
  payload = await getPayload({ config, key: 'order' })
  api = await client(config, payload, 'order')
}, 60_000)

const make = async (collection: string, data: Doc) =>
  ((await payload.create({ overrideAccess: true, collection: collection as never, data: data as never })) as Doc).id as number
const row = async (collection: string, id: unknown) =>
  (await payload.db.findOne({ collection: collection as never, where: { id: { equals: id } }, locale: 'all' } as never)) as Doc
const versionsOf = async (id: unknown) =>
  (await payload.findVersions({ overrideAccess: true, collection: 'stories' as never, where: { parent: { equals: id } }, limit: 0 })).totalDocs

/** A folder with a page per name. `!name` is one that readers can't see, `/name` a folder, and `:name` a page of the other collection. */
async function level(names: string[], orders?: number[]) {
  const parent = await make(folders, { name: 'Level' })
  const items: Record<string, Item> = {}
  for (const [index, name] of names.entries()) {
    const data = { folder: parent, sortOrder: orders?.[index] ?? 0 }
    const title = name.replace(/^\W/, '')
    if (name[0] === '/') items[title] = { type: 'folder', id: await make(folders, { ...data, name: title }) }
    else if (name[0] === ':') items[title] = { type: 'page', collection: 'notes', id: await make('notes', { ...data, title }) }
    else items[title] = { type: 'page', collection: 'stories', id: await make('stories', { ...data, title, secret: name[0] === '!', _status: 'published' }) }
  }
  return { parent, items }
}
const everything = [folders, 'stories', 'notes']
/** The names in a folder, in the order the tree gives them, with all of the collections in it. */
async function namesIn(parent: number | null) {
  const found: { name: string; type: number; order: number }[] = []
  for (const collection of everything) {
    const { docs } = await payload.find({ overrideAccess: true, collection: collection as never, where: { folder: { equals: parent } }, limit: 0, depth: 0 })
    for (const doc of docs as Doc[]) found.push({ name: doc.title ?? doc.name, type: collection === folders ? 0 : 1, order: doc.sortOrder })
  }
  return found.sort((a, b) => a.order - b.order || a.type - b.type || a.name.localeCompare(b.name)).map(({ name }) => name)
}
const ref = ({ type, collection, id }: Item) => ({ type, collection, id: String(id) })
const move = (item: Item, parent: number | null, place: { before?: Item; after?: Item; newIndex?: number } = {}, as?: 'reader') =>
  api('POST', '/page-tree/move', {
    ...ref(item), newParentId: parent === null ? null : String(parent), newParentType: 'folder',
    ...(place.before ? { before: ref(place.before) } : {}), ...(place.after ? { after: ref(place.after) } : {}),
    ...(place.newIndex === undefined ? {} : { newIndex: place.newIndex }),
  }, as)
const ok = async (answer: Promise<{ status: number; body: unknown }>) => expect(await answer).toEqual({ status: 200, body: { success: true } })

describe('the order in a folder', () => {
  it.each([
    ['up', 'd', { before: 'b' }, ['a', 'd', 'b', 'c']],
    ['down', 'a', { after: 'c' }, ['b', 'c', 'a', 'd']],
    ['to the first place', 'c', { before: 'a' }, ['c', 'a', 'b', 'd']],
    ['to the last place', 'a', { after: 'd' }, ['b', 'c', 'd', 'a']],
    ['to the end without a neighbor', 'b', {}, ['a', 'c', 'd', 'b']],
    ['next to itself', 'b', { after: 'a' }, ['a', 'b', 'c', 'd']],
  ] as const)('moves a page %s where every page still has 0', async (_, name, place, expected) => {
    const { parent, items } = await level(['a', 'b', 'c', 'd'])
    const [side, other] = Object.entries(place)[0] ?? []
    await ok(move(items[name], parent, side ? { [side]: items[other as string] } : {}))
    expect(await namesIn(parent)).toEqual(expected)
  })

  it('keeps every one of many moves', async () => {
    const { parent, items } = await level(['/f', 'a', 'b', ':n', '/g', 'c'])
    let expected = ['f', 'g', 'a', 'b', 'c', 'n']
    for (const [name, before] of [['a', 'f'], ['n', 'g'], ['f', 'c'], ['g', 'a'], ['c', 'n'], ['b', 'g'], ['a', 'b'], ['n', 'a'], ['f', 'n']]) {
      await ok(move(items[name], parent, { before: items[before] }))
      expected = expected.filter((other) => other !== name)
      expected.splice(expected.indexOf(before), 0, name)
      expect(await namesIn(parent)).toEqual(expected)
    }
  })

  it('gives only the moved page a number where there is room, and numbers the level once where there is none', async () => {
    const { parent, items } = await level(['a', 'b', 'c'], [1024, 1026, 4096])
    const orders = async () => Promise.all(['a', 'b', 'c'].map(async (name) => (await row('stories', items[name].id)).sortOrder))
    await ok(move(items.c, parent, { before: items.b }))
    expect(await orders()).toEqual([1024, 1026, 1025])
    const before = await row('stories', items.a.id)
    await ok(move(items.b, parent, { before: items.c }))
    // The folder got numbers, and then b went halfway. a already had its number, so nothing was written to it.
    expect(await orders()).toEqual([1024, 1536, 2048])
    expect(await row('stories', items.a.id)).toEqual(before)
  })

  it.each([
    ['huge and tiny numbers', [-1e300, -1.5, 0.25, 0.5, Number.MAX_SAFE_INTEGER, 1e300]],
    ['fractions next to each other', [0.1, 0.2, 0.3, 1.25, 1.5, 1.75]],
    ['nothing but huge numbers', [1e300, 2e300, 3e300, 4e300, 5e300, 6e300]],
    ['nothing but negative numbers', [-6e300, -5e300, -3000, -2, -1, -0.5]],
    ['numbers at the end of what can be counted', [2 ** 40 - 3, 2 ** 40 - 2, 2 ** 40 - 1, 2 ** 40, 2 ** 53 - 2, 2 ** 53 - 1]],
  ])('works in a folder with %s', async (_, orders) => {
    const { parent, items } = await level(['a', 'b', 'c', ':d', '/e', 'f'], orders)
    expect(await namesIn(parent)).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
    await ok(move(items.f, parent, { before: items.b }))
    expect(await namesIn(parent)).toEqual(['a', 'f', 'b', 'c', 'd', 'e'])
    await ok(move(items.a, parent, { after: items.d }))
    expect(await namesIn(parent)).toEqual(['f', 'b', 'c', 'd', 'a', 'e'])
    await ok(move(items.c, parent, { before: items.f }))
    await ok(move(items.f, parent))
    expect(await namesIn(parent)).toEqual(['c', 'b', 'd', 'a', 'e', 'f'])
    for (const { type, collection, id } of Object.values(items)) {
      const { sortOrder } = await row(type === 'folder' ? folders : collection!, id)
      expect(Number.isSafeInteger(Number(sortOrder))).toBe(true)
    }
    // New pages still come first
    await api('POST', '/page-tree/create', { type: 'page', name: 'new', parentId: String(parent), collection: 'stories' })
    expect((await namesIn(parent))[0]).toBe('new')
  })

  it.each([1e300, -1e300, 2 ** 53, 0.5, '3', null, undefined])('does not take %s as a number for the order', async (sortOrder) => {
    const { items } = await level(['a', 'b'])
    const answer = await api('POST', '/page-tree/reorder', { type: 'page', collection: 'stories', items: [{ id: String(items.a.id), sortOrder: 1 }, { id: String(items.b.id), sortOrder }] })
    expect(answer.status).toBe(400)
    expect((await row('stories', items.a.id)).sortOrder).toBe(0)
  })

  it('puts a page at the chosen place of another folder', async () => {
    const { parent, items } = await level(['a', 'b', '/f'])
    const other = await level(['x'])
    await ok(move(other.items.x, parent, { before: items.b }))
    expect(await namesIn(parent)).toEqual(['f', 'a', 'x', 'b'])
    expect(await namesIn(other.parent)).toEqual([])
  })

  it('orders the top level too', async () => {
    const [a, b, c] = [await make('notes', { title: 'top a' }), await make('notes', { title: 'top b' }), await make('notes', { title: 'top c' })]
    const item = (id: number): Item => ({ type: 'page', collection: 'notes', id })
    await ok(move(item(c), null, { before: item(b) }))
    await ok(move(item(a), null, { after: item(b) }))
    expect((await namesIn(null)).filter((name) => name.startsWith('top '))).toEqual(['top c', 'top b', 'top a'])
  })

  it('puts a new page first', async () => {
    const { parent, items } = await level(['a', 'b'])
    await ok(move(items.b, parent, { before: items.a }))
    await api('POST', '/page-tree/create', { type: 'page', name: 'new', parentId: String(parent), collection: 'stories' })
    expect(await namesIn(parent)).toEqual(['new', 'b', 'a'])
  })

  it('goes by the names in the language on screen while pages have no number yet', async () => {
    const { parent, items } = await level(['a', 'b', 'c'])
    for (const [name, title] of [['a', 'z'], ['b', 'y'], ['c', 'x']]) await payload.update({ overrideAccess: true, collection: 'stories' as never, id: items[name].id, locale: 'es', data: { title, _status: 'published' } as never })
    // In Spanish the tree shows c, b, a
    await ok(api('POST', '/page-tree/move', { ...ref(items.a), newParentId: String(parent), before: ref(items.b), locale: 'es' }))
    expect(await namesIn(parent)).toEqual(['c', 'a', 'b'])
    expect((await row('stories', items.a.id)).title).toEqual({ en: 'a', es: 'z' })
  })

  it('leaves everything else of the pages around it alone', async () => {
    const parent = await make(folders, { name: 'Level' })
    const data = { folder: parent, rows: [{ label: 'one', words: 'uno' }], layout: [{ blockType: 'quote', words: 'Hello' }], tags: ['x', 'y'], intro: 'Hi' }
    const live = await make('stories', { ...data, title: 'a', _status: 'published' })
    await payload.update({ overrideAccess: true, collection: 'stories' as never, id: live, locale: 'es', data: { intro: 'Hola', title: 'a' } as never })
    const drafted = await make('stories', { ...data, title: 'b', _status: 'published' })
    await payload.update({ overrideAccess: true, collection: 'stories' as never, id: drafted, draft: true, data: { intro: 'Draft' } as never })
    const draft = await make('stories', { ...data, title: 'c', _status: 'draft' })
    const inner = await make(folders, { name: 'inner', folder: parent })
    const note = await make('notes', { title: 'n', folder: parent })
    const moved = await make('stories', { title: 'z', folder: parent, _status: 'published' })
    const around = [['stories', live], ['stories', drafted], ['stories', draft], [folders, inner], ['notes', note]] as const
    const look = () => Promise.all(around.map(async ([collection, id]) => {
      const { sortOrder, ...rest } = await row(collection, id)
      const newest = collection === 'stories' && ((await payload.findByID({ overrideAccess: true, collection: 'stories' as never, id, draft: true, locale: 'all' })) as Doc)
      return { rest, versions: collection === 'stories' && await versionsOf(id), newest: newest && { ...newest, sortOrder: undefined } }
    }))
    const before = await look()
    await ok(move({ type: 'page', collection: 'stories', id: moved }, parent, { after: { type: 'folder', id: inner } }))
    expect(await namesIn(parent)).toEqual(['inner', 'z', 'a', 'b', 'c', 'n'])
    expect(await Promise.all(around.map(async ([collection, id]) => (await row(collection, id)).sortOrder))).toEqual([2048, 3072, 4096, 1024, 5120])
    expect(await look()).toEqual(before)
  })
})

describe('what does not change the order', () => {
  const newestOf = async (id: unknown) => (await payload.findByID({ overrideAccess: true, collection: 'stories' as never, id: id as number, draft: true })) as Doc
  const update = (id: unknown, data: Doc, more: Doc = {}) => payload.update({ overrideAccess: true, collection: 'stories' as never, id: id as number, data: data as never, ...more } as never)

  it.each(['autosave', 'draft', 'publish', 'an open edit screen', 'unpublish', 'restore', 'restore as a draft'] as const)('%s, with the number from before', async (how) => {
    const { parent, items } = await level(['a', 'b', 'c'])
    const { id } = items.a
    const [first] = (await payload.findVersions({ overrideAccess: true, collection: 'stories' as never, where: { parent: { equals: id } }, limit: 1 })).docs as Doc[]
    // A draft from before the move, whose number is 0
    await update(id, { intro: 'Draft' }, { draft: true })
    await ok(move(items.c, parent, { before: items.a }))
    await ok(move(items.b, parent, { before: items.a }))
    const order = (await row('stories', id)).sortOrder
    expect(order).toBeGreaterThan(0)
    if (how === 'autosave') await update(id, { intro: 'More', sortOrder: 0 }, { draft: true, autosave: true })
    if (how === 'draft') await update(id, { intro: 'More' }, { draft: true })
    if (how === 'publish') await update(id, { _status: 'published' })
    if (how === 'an open edit screen') await update(id, { intro: 'More', sortOrder: 0, _status: 'published' })
    if (how === 'unpublish') await update(id, { _status: 'draft' })
    if (how.startsWith('restore')) await payload.restoreVersion({ overrideAccess: true, collection: 'stories' as never, id: first.id, ...(how === 'restore' ? {} : { draft: true }) } as never)
    expect((await row('stories', id)).sortOrder).toBe(order)
    expect(await namesIn(parent)).toEqual(['c', 'b', 'a'])
    // And publishing what is newest now does not change it either
    await update(id, { _status: 'published' })
    expect(await namesIn(parent)).toEqual(['c', 'b', 'a'])
    expect((await newestOf(id)).sortOrder).toBe(order)
  })

  it('an open edit screen of a folder', async () => {
    const { parent, items } = await level(['/a', '/b'])
    await ok(move(items.b, parent, { before: items.a }))
    await payload.update({ overrideAccess: true, collection: folders as never, id: items.a.id as number, data: { name: 'A', sortOrder: 0 } as never })
    expect(await namesIn(parent)).toEqual(['b', 'A'])
  })

  it('new URLs for the pages of a folder that is moved', async () => {
    const { parent, items } = await level(['/f', 'p'])
    const [a, b] = [await make('stories', { title: 'a', folder: items.f.id, _status: 'published' }), await make('stories', { title: 'b', folder: items.f.id, _status: 'published' })]
    await update(a, { intro: 'Draft' }, { draft: true })
    await ok(move({ type: 'page', collection: 'stories', id: b }, items.f.id as number, { before: { type: 'page', collection: 'stories', id: a } }))
    await ok(api('POST', '/page-tree/move', { ...ref(items.f), newParentId: null, updateSlugs: true }))
    expect(await namesIn(items.f.id as number)).toEqual(['b', 'a'])
    expect(await namesIn(parent)).toEqual(['p'])
  })
})

describe('what the user may not see', () => {
  it('keeps the place of a hidden page between those around it, and never tells of it', async () => {
    const { parent, items } = await level(['a', '!b', 'c', 'd'], [1, 2, 3, 4])
    const reader = await api('POST', '/page-tree/move', { ...ref(items.d), newParentId: String(parent), before: ref(items.b) }, 'reader')
    const missing = await api('POST', '/page-tree/move', { ...ref(items.d), newParentId: String(parent), before: { ...ref(items.b), id: databaseName === 'MongoDB' ? '0'.repeat(24) : '999999' } }, 'reader')
    expect(reader).toEqual(missing)
    expect(reader).toEqual({ status: 409, body: { error: 'This folder has changed in the meantime. Please try again.' } })
    await ok(move(items.d, parent, { before: items.c }))
    expect(await namesIn(parent)).toEqual(['a', 'b', 'd', 'c'])
    await ok(move(items.d, parent, { before: items.a }))
    expect(await namesIn(parent)).toEqual(['d', 'a', 'b', 'c'])
  })

  it('refuses a move by someone who may not change the page, and writes nothing', async () => {
    const { parent, items } = await level(['a', 'b', 'c'])
    expect((await move(items.c, parent, { before: items.a }, 'reader')).status).toBe(403)
    expect(await Promise.all(Object.values(items).map(async ({ id }) => (await row('stories', id)).sortOrder))).toEqual([0, 0, 0])
  })

  it('says so when the neighbor is not in that folder anymore', async () => {
    const { parent, items } = await level(['a', 'b'])
    const other = await level(['x'])
    expect((await move(items.a, parent, { before: other.items.x })).status).toBe(409)
    expect(await namesIn(parent)).toEqual(['a', 'b'])
  })

  it.each([{ before: 'x' }, { before: { type: 'page', id: '1' } }, { before: { type: 'page', collection: 'users', id: '1' } }, { after: { type: 'other', id: '1' } }, { after: { type: 'folder' } }])('refuses a neighbor that is no page or folder: %j', async (place) => {
    const { parent, items } = await level(['a'])
    expect((await api('POST', '/page-tree/move', { ...ref(items.a), newParentId: String(parent), ...place })).status).toBe(400)
  })
})

it('still takes the index that a tab from before this version sends', async () => {
  const { parent, items } = await level(['a', '!b', ':n', 'c', 'd'], [1, 2, 3, 4, 5])
  // Such a tab counts the rows it shows: one collection, without what the user can't see, and with the moved row
  await ok(move(items.d, parent, { newIndex: 0 }))
  expect(await namesIn(parent)).toEqual(['d', 'a', 'b', 'n', 'c'])
  await ok(move(items.d, parent, { newIndex: 3 }))
  expect(await namesIn(parent)).toEqual(['a', 'b', 'n', 'd', 'c'])
  await ok(move(items.a, parent, { newIndex: 9 }))
  expect(await namesIn(parent)).toEqual(['b', 'n', 'd', 'c', 'a'])
})

describe('two people at the same time', () => {
  const busy = { status: 503, body: { error: 'Someone else changed the same pages at that moment. Please try again.' } }
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  const relative = (names: string[], some: string[]) => names.filter((name) => some.includes(name))

  it.each([['two moves that number the level', undefined], ['two moves into one gap', [1024, 2048, 3072, 4096, 5120]]] as const)('%s', async (_, orders) => {
    let refused = 0
    for (let gap = 0; gap < 24; gap += 3) {
      const { parent, items } = await level(['a', 'b', 'c', 'd', 'e'], orders && [...orders])
      const first = move(items.e, parent, { before: items.b })
      await wait(gap)
      const answers = await Promise.all([first, move(items.d, parent, { before: items.b })])
      for (const answer of answers) {
        if (answer.status === 200) continue
        refused++
        expect(answer).toEqual(busy)
      }
      const [e, d] = answers.map(({ status }) => status === 200)
      // MongoDB can even refuse both, when each has already changed what the other needs
      if (databaseName !== 'MongoDB') expect([e, d]).toEqual([true, true])
      const names = await namesIn(parent)
      if (!e && !d) expect(names).toEqual(['a', 'b', 'c', 'd', 'e'])
      // Each move that was accepted is there, and the others kept their order
      expect(relative(names, ['a', 'b', 'c'])).toEqual(['a', 'b', 'c'])
      if (e) expect(relative(names, ['a', 'e', 'b'])).toEqual(['a', 'e', 'b'])
      if (d) expect(relative(names, ['a', 'd', 'b'])).toEqual(['a', 'd', 'b'])
      if (e !== d) expect(relative(names, ['c', e ? 'd' : 'e'])).toEqual(['c', e ? 'd' : 'e'])
    }
    if (databaseName !== 'MongoDB') expect(refused).toBe(0)
  }, 60_000)

  it.runIf(hasTransactions)('a save that began before the level was numbered does not bring back the old number', async () => {
    const { parent, items } = await level(['a', 'b', 'c'])
    let moved: Promise<{ status: number; body: unknown }> | undefined
    whileSaving = async (doc) => {
      if (doc.id !== items.a.id || moved) return
      whileSaving = undefined
      moved = move(items.c, parent, { before: items.a })
      await wait(80)
    }
    const saved = await payload.update({ overrideAccess: true, collection: 'stories' as never, id: items.a.id as number, data: { intro: 'Typed', _status: 'published' } as never }).then(() => true, () => false)
    const answer = await moved!
    if (databaseName === 'Postgres') expect([saved, answer.status]).toEqual([true, 200])
    if (answer.status !== 200) expect(answer).toEqual(busy)
    expect(await namesIn(parent)).toEqual(answer.status === 200 ? ['c', 'a', 'b'] : ['a', 'b', 'c'])
    if (saved) expect(await row('stories', items.a.id)).toMatchObject({ intro: { en: 'Typed' } })
  })

  it.runIf(databaseName === 'Postgres')('editors who save pages of the folder meanwhile, without a deadlock', async () => {
    for (let gap = 0; gap < 30; gap += 5) {
      const { parent, items } = await level(['a', 'b', 'c', 'd'])
      const type = (name: string, autosave: boolean) => payload.update({
        overrideAccess: true, collection: 'stories' as never, id: items[name].id as number, data: { intro: 'Typed', ...(autosave ? {} : { _status: 'published' }) } as never, ...(autosave ? { draft: true, autosave } : {}),
      } as never)
      const change = move(items.d, parent, { before: items.a })
      await wait(gap)
      const [answer] = await Promise.all([change, type('a', false), type('b', true), type('c', false), type('d', true)])
      expect(answer.status).toBe(200)
      expect(await namesIn(parent)).toEqual(['d', 'a', 'b', 'c'])
      for (const item of Object.values(items)) expect((await newest(item.id)).intro).toBe('Typed')
    }
  }, 60_000)
  const newest = async (id: unknown) => (await payload.findByID({ overrideAccess: true, collection: 'stories' as never, id: id as number, draft: true })) as Doc
})
