/** Moves on a database that takes only a few connections at once, and from two servers at once. */
import { getPayload } from 'payload'
import { describe, expect, it } from 'vitest'
import { databaseName, hasTransactions, newName, testDatabase } from '../database.js'
import { client, siteConfig } from './site.js'

type Doc = Record<string, any>
type Database = Parameters<typeof testDatabase>[0]
const folders = 'payload-folders'
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const within = <T>(ms: number, work: Promise<T>) => Promise.race([work, wait(ms).then(() => 'still waiting' as const)])

/** What a hook of these sites does after a page was saved. */
let afterSave: ((doc: Doc) => unknown) | undefined

/** A server. */
async function start(key: string, database: Database) {
  const config = await siteConfig({
    db: await testDatabase(database),
    plugin: { collections: ['reports'] },
    collections: [{
      slug: 'reports',
      versions: { drafts: true },
      hooks: { afterChange: [async ({ doc }) => { await afterSave?.(doc); return doc }] },
      fields: [{ name: 'title', type: 'text' }, { name: 'slug', type: 'text' }],
    }],
  })
  const payload = await getPayload({ config, key })
  const make = async (collection: string, data: Doc) => ((await payload.create({ overrideAccess: true, collection: collection as never, data: data as never })) as Doc).id
  const titles = async (parent: unknown) =>
    ((await payload.find({ overrideAccess: true, collection: 'reports' as never, where: { folder: { equals: parent } }, limit: 0, sort: ['sortOrder', 'title'] })).docs as Doc[]).map(({ title }) => title)
  return { config, payload, make, titles }
}
type Api = Awaited<ReturnType<typeof client>>
const page = (id: unknown) => ({ type: 'page', collection: 'reports', id: String(id) })
const move = (api: Api, item: Doc, parent: unknown, before?: unknown) => api('POST', '/page-tree/move', { ...item, newParentId: String(parent), ...(before ? { before: page(before) } : {}) })

describe.runIf(databaseName === 'Postgres')('a pool of connections', () => {
  it.each([[2, 1], [2, 6], [5, 4], [10, 9]])('of %i is never used up by a folder and %i pages that go into one folder', async (connections, count) => {
    const { config, payload, make } = await start(`pool-${connections}-${count}`, { connections })
    const api = await client(config, payload, `pool-${connections}-${count}`)
    const [here, there] = [await make(folders, { name: 'Here' }), await make(folders, { name: 'There' })]
    const inner = await make(folders, { name: 'Inner', folder: there })
    const pages: unknown[] = []
    for (let index = 0; index < count; index++) pages.push(await make('reports', { title: `p${index}`, folder: here, _status: 'published' }))
    for (let round = 0; round < 12; round++) {
      // On Payload 3 the save of a moved folder needs a second connection
      const folder = move(api, { type: 'folder', id: String(inner) }, round % 2 ? there : here)
      await wait(round)
      const moves = Promise.all([folder, ...pages.map((id) => move(api, page(id), here, id === pages[0] ? undefined : pages[0]))])
      const read = payload.find({ overrideAccess: true, collection: 'users', limit: 1 }).then(({ docs }) => docs.length)
      expect(await within(5000, read)).toBe(1)
      const answers = await within(15_000, moves)
      expect(answers).not.toBe('still waiting')
      expect((answers as Doc[]).map(({ status }) => status)).toEqual(Array(count + 1).fill(200))
    }
  }, 60_000)
})

describe('the queue of moves into one folder', () => {
  it('goes on after a move that failed, and after one that never ends', async () => {
    const { config, payload, make, titles } = await start('queue', {})
    const api = await client(config, payload, 'queue')
    const parent = await make(folders, { name: 'Folder' })
    const [a, b, c] = [await make('reports', { title: 'a', folder: parent }), await make('reports', { title: 'b', folder: parent }), await make('reports', { title: 'c', folder: parent })]
    afterSave = ({ id }) => { if (id === b) throw new Error('The site refuses b') }
    const answers = await Promise.all([move(api, page(b), parent, a), move(api, page(c), parent, a)])
    expect(answers.map(({ status }) => status)).toEqual([500, 200])
    // Without transactions what was saved before the hook failed stays
    expect((await titles(parent)).filter((title) => title !== 'b')).toEqual(['c', 'a'])

    let release!: () => void
    afterSave = ({ id }) => (id === b ? new Promise<void>((resolve) => { release = resolve }) : undefined)
    const stuck = move(api, page(b), parent)
    await wait(300)
    const next = await within(20_000, move(api, page(a), parent, c))
    afterSave = undefined
    release()
    await stuck
    expect(next).toMatchObject({ status: 200 })
    expect((await titles(parent)).filter((title) => title !== 'b')).toEqual(['a', 'c'])
  }, 60_000)
})

describe.runIf(databaseName === 'Postgres' && hasTransactions)('two servers on one database', () => {
  it('move pages into the same folder at once', async () => {
    const name = newName()
    const one = await start('server-one', { name })
    const api = [await client(one.config, one.payload, 'server-one')]
    const two = await start('server-two', { name, hasTables: true })
    api.push(async (method, path, body) => {
      const { handleEndpoints } = await import('payload')
      const { token } = await two.payload.login({ collection: 'users', data: { email: 'editor@example.com', password: 'test-password' } })
      const sites = (globalThis as { _payload?: Map<string, unknown> })._payload
      if (process.env.PAYLOAD_MAJOR === '3-minimum') sites!.set('default', sites!.get('server-two'))
      const response = await handleEndpoints({ config: two.config, payloadInstanceCacheKey: 'server-two', request: new Request(`http://localhost/api${path}`, { method, headers: { Authorization: `JWT ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) } as never)
      return { status: response.status, body: await response.json() }
    })
    for (let round = 0; round < 12; round++) {
      const parent = await one.make(folders, { name: 'Shared' })
      const ids: Doc = {}
      for (const title of ['a', 'b', 'c', 'd', 'e']) ids[title] = await one.make('reports', { title, folder: parent, _status: 'published' })
      const first = move(api[0], page(ids.e), parent, ids.b)
      await wait(round * 3)
      const answers = await within(20_000, Promise.all([first, move(api[1], page(ids.d), parent, ids.b)]))
      expect((answers as Doc[]).map(({ status }) => status)).toEqual([200, 200])
      const names = await one.titles(parent)
      const only = (some: string[]) => names.filter((title) => some.includes(title))
      expect([only(['a', 'b', 'c']), only(['a', 'e', 'b']), only(['a', 'd', 'b'])]).toEqual([['a', 'b', 'c'], ['a', 'e', 'b'], ['a', 'd', 'b']])
    }
  }, 60_000)
})
