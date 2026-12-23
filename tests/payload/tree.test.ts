/** The tree on a real Payload with a real database. */
import { getPayload, type Payload } from 'payload'
import { beforeAll, describe, expect, it } from 'vitest'
import { getRedirectMap } from '../../src/index.js'
import { client, siteConfig } from './site.js'

let payload: Payload
let api: Awaited<ReturnType<typeof client>>

const read = (collection: string, id: unknown) =>
  payload.findByID({ overrideAccess: true, collection: collection as never, id: id as number, depth: 0, disableErrors: true }) as Promise<Record<string, any> | null>

async function add(type: 'folder' | 'page', name: string, parentId?: number, collection?: string) {
  const made = await api('POST', '/page-tree/create', { type, name, parentId, collection })
  expect(made).toMatchObject({ status: 200, body: { success: true } })
  return made.body.id as number
}

beforeAll(async () => {
  const config = await siteConfig()
  payload = await getPayload({ config })
  api = await client(config, payload)
}, 60_000)

describe('page tree on a real Payload', () => {
  it('redirects every old address of a page, and only those', async () => {
    const folder = await add('folder', 'Archive')
    const page = await add('page', 'First', folder)
    await add('page', 'Never moved', folder)
    for (const segment of ['second', 'third']) {
      expect((await api('POST', '/page-tree/edit-url', { type: 'page', collection: 'pages', id: String(page), segment, updateSlugs: true })).status).toBe(200)
    }
    const expected = [{ from: '/archive/second', to: '/archive/third' }, { from: '/archive/first', to: '/archive/third' }]
    const ours = (all: { from: string }[]) => all.filter(({ from }) => from.startsWith('/archive/'))
    expect(ours(await getRedirectMap(payload, 'pages'))).toEqual(expected)
    const { status, body } = await api('GET', '/page-tree/redirects?collection=pages')
    expect(status).toBe(200)
    expect(ours(body.redirects)).toEqual(expected.map((entry) => expect.objectContaining(entry)))
  })

  it('adds folders and pages inside a folder limited to one collection, and refuses the others', async () => {
    const limited = await add('folder', 'Only pages')
    await payload.update({ overrideAccess: true, collection: 'payload-folders' as never, id: limited, data: { folderType: ['pages'] } as never })
    const inner = await add('folder', 'Inside', limited)
    expect((await read('payload-folders', inner))!.folderType ?? []).toEqual(['pages'])
    await add('page', 'Allowed', limited)
    const post = await add('page', 'Refused', undefined, 'posts')
    const moved = await api('POST', '/page-tree/move', { type: 'page', collection: 'posts', id: String(post), newParentId: String(limited), newIndex: 0 })
    expect(moved.status).toBeGreaterThanOrEqual(400)
    expect((await read('posts', post))!.folder ?? null).toBeNull()
  })

  it('refuses to publish or duplicate a page without the right to', async () => {
    const open = await add('page', 'Open')
    const secret = await add('page', 'Hidden')
    await payload.update({ overrideAccess: true, collection: 'pages', id: secret, draft: true, data: { secret: true } as never })
    await payload.db.updateOne({ collection: 'pages', id: secret, data: { secret: true } })
    const total = async () => (await payload.count({ overrideAccess: true, collection: 'pages' })).totalDocs
    const before = await total()
    const tries = async (id: number, as?: 'reader') => [
      (await api('POST', '/page-tree/status', { id: String(id), collection: 'pages', status: 'published' }, as)).status,
      (await api('POST', `/page-tree/duplicate?collection=pages&id=${id}`, undefined, as)).status,
    ]
    expect(await tries(open, 'reader')).toEqual([403, 403])
    expect(await tries(secret, 'reader')).toEqual([404, 404])
    expect(await tries(999_999)).toEqual([404, 404])
    expect([(await read('pages', open))!._status, (await read('pages', secret))!._status, await total()]).toEqual(['draft', 'draft', before])
    expect(await tries(open)).toEqual([200, 200])
  })
})
