/**
 * Two people, or two quick drags, change one page at the same time. Only a real
 * database server does two things at once, so this runs on Postgres, where the
 * changes take turns, and on MongoDB, which refuses one of them.
 */
import { getPayload, type Payload } from 'payload'
import { beforeAll, describe, expect, it } from 'vitest'
import { databaseName, hasTransactions } from '../database.js'
import { client, siteConfig } from './site.js'

type Doc = Record<string, any>
const stories = 'newsStories' as never
let payload: Payload
let api: Awaited<ReturnType<typeof client>>
let whileSaving: ((doc: Doc) => Promise<unknown> | undefined) | undefined

const mongo = databaseName === 'MongoDB'

describe.runIf(hasTransactions)('changes at the same time', () => {
  beforeAll(async () => {
    const config = await siteConfig({
      plugin: { collections: ['newsStories', 'quotes'] },
      collections: [{
        slug: 'newsStories',
        versions: { drafts: { autosave: true } },
        hooks: { beforeChange: [async ({ data, originalDoc }) => { await whileSaving?.({ ...originalDoc, ...data }); return data }] },
        fields: [{ name: 'title', type: 'text' }, { name: 'slug', type: 'text' }, { name: 'body', type: 'text' }, { name: 'rows', type: 'array', fields: [{ name: 'label', type: 'text' }] }],
      }, {
        slug: 'quotes',
        versions: { drafts: true },
        fields: [{ name: 'id', type: 'text', required: true }, { name: 'title', type: 'text' }, { name: 'slug', type: 'text' }],
      }],
    })
    payload = await getPayload({ config, key: 'same-time' })
    api = await client(config, payload, 'same-time')
  }, 60_000)

  const autosave = (id: number, body: string) =>
    payload.update({ overrideAccess: true, collection: stories, id, draft: true, autosave: true, data: { body, rows: [{ label: body }] } as never })
  /** A published page with a newer draft, saved by hand or by the editor's autosave. */
  const add = async (saved: 'by hand' | 'automatically') => {
    const { id } = (await payload.create({ overrideAccess: true, collection: stories, data: { title: 'Story', body: 'Live', rows: [{ label: 'Live' }], _status: 'published' } as never })) as Doc
    if (saved === 'automatically') await autosave(id, 'Draft')
    else await payload.update({ overrideAccess: true, collection: stories, id, draft: true, data: { body: 'Draft', rows: [{ label: 'Draft' }] } as never })
    return id as number
  }
  const look = async (id: number) => {
    const read = async (draft: boolean) => {
      const { _status, body, rows, sortOrder } = (await payload.findByID({ overrideAccess: true, collection: stories, id, draft })) as Doc
      return { _status, body, rows: rows.map(({ label }: Doc) => label), sortOrder }
    }
    return { live: await read(false), newest: await read(true) }
  }
  const reorder = (id: number, sortOrder: number) => api('POST', '/page-tree/reorder', { type: 'page', collection: 'newsStories', items: [{ id: String(id), sortOrder }] })
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  it.runIf(mongo).each(['by hand', 'automatically'] as const)('asks to try again, and changes nothing, when MongoDB refuses one of two changes to a page with a draft saved %s', async (saved) => {
    let refused = 0
    for (let gap = 0; gap < 30; gap += 2) {
      const id = await add(saved)
      const first = reorder(id, 1)
      await wait(gap)
      const results = await Promise.all([first, api('POST', '/page-tree/rename', { type: 'page', collection: 'newsStories', id: String(id), name: 'New name' })])
      for (const { status, body } of results) {
        if (status === 200) continue
        refused++
        expect([status, body.error]).toEqual([503, 'Someone else changed the same pages at that moment. Please try again.'])
      }
      const [reordered, renamed] = results.map(({ status }) => status === 200)
      expect(reordered || renamed).toBe(true)
      const { live, newest } = await look(id)
      expect(live).toMatchObject({ _status: 'published', body: 'Live', rows: ['Live'] })
      expect(newest).toMatchObject({ _status: 'draft', body: 'Draft', rows: ['Draft'] })
      expect([live.sortOrder === 1, newest.sortOrder === 1]).toEqual([reordered, reordered])
      expect(await payload.findByID({ overrideAccess: true, collection: stories, id, draft: true })).toMatchObject({ title: renamed ? 'New name' : 'Story' })
    }
    expect(refused).toBeGreaterThan(0)
  }, 60_000)

  it.skipIf(mongo).each(['by hand', 'automatically'] as const)('keeps the page live and the draft a draft, saved %s, when two changes overlap', async (saved) => {
    for (const gap of [0, 0, 0, 3, 6, 10, 15, 20, 30]) {
      const id = await add(saved)
      const first = reorder(id, 1)
      await wait(gap)
      const results = await Promise.all([first, api('POST', '/page-tree/rename', { type: 'page', collection: 'newsStories', id: String(id), name: 'New name' })])
      expect(results.map(({ status }) => status)).toEqual([200, 200])
      // Neither change is lost either
      expect(await look(id)).toEqual({
        live: { _status: 'published', body: 'Live', rows: ['Live'], sortOrder: 1 },
        newest: { _status: 'draft', body: 'Draft', rows: ['Draft'], sortOrder: 1 },
      })
      expect(await payload.findByID({ overrideAccess: true, collection: stories, id, draft: true })).toMatchObject({ title: 'New name' })
    }
  }, 60_000)

  it.skipIf(mongo)('keeps what an editor types while the tree changes the page', async () => {
    for (let gap = 0; gap < 40; gap += 2) {
      const id = await add('automatically')
      const change = reorder(id, 1)
      await wait(gap)
      await Promise.all([change, autosave(id, 'Typed')])
      const { live, newest } = await look(id)
      expect(live).toEqual({ _status: 'published', body: 'Live', rows: ['Live'], sortOrder: 1 })
      expect(newest).toMatchObject({ _status: 'draft', body: 'Typed', rows: ['Typed'] })
    }
  }, 60_000)

  it.skipIf(mongo)('keeps the page live, and the text in the history, when an editor makes the first autosave of a draft', async () => {
    for (let gap = 0; gap < 40; gap += 2) {
      const id = await add('by hand')
      const change = reorder(id, 1)
      await wait(gap)
      const [changed] = await Promise.all([change, autosave(id, 'Typed')])
      expect(changed.status).toBe(200)
      const { live, newest } = await look(id)
      expect(live).toEqual({ _status: 'published', body: 'Live', rows: ['Live'], sortOrder: 1 })
      expect(newest._status).toBe('draft')
      const { docs } = await payload.findVersions({ overrideAccess: true, collection: stories, where: { parent: { equals: id } }, limit: 0 })
      expect((docs as Doc[]).map(({ version }) => version.body)).toContain('Typed')
    }
  }, 60_000)

  it('takes any text for an ID', async () => {
    for (const id of ["o'brien", "back\\'slash\\", "'; drop table quotes; --"]) {
      await payload.create({ overrideAccess: true, collection: 'quotes' as never, data: { id, title: 'Quote', _status: 'published' } as never })
      expect(await api('POST', '/page-tree/reorder', { type: 'page', collection: 'quotes', items: [{ id, sortOrder: 4 }] })).toMatchObject({ status: 200 })
      expect(await payload.findByID({ overrideAccess: true, collection: 'quotes' as never, id })).toMatchObject({ id, sortOrder: 4 })
    }
  })

  it.skipIf(mongo).each(['live', 'draft'])('keeps what an editor saves while the tree saves the %s page', async (saving) => {
    const id = await add('automatically')
    let typed: Promise<unknown> | undefined
    whileSaving = async (doc) => {
      if (typed || Number(doc.id) !== id || (doc._status === 'published') !== (saving === 'live')) return
      // The editor's save has to wait for the tree, which must not wait for the editor
      whileSaving = undefined
      typed = autosave(id, 'Typed')
      await wait(100)
    }
    expect((await reorder(id, 1)).status).toBe(200)
    await typed
    expect(await look(id)).toMatchObject({ live: { _status: 'published', body: 'Live' }, newest: { _status: 'draft', body: 'Typed', rows: ['Typed'] } })
  })
})
