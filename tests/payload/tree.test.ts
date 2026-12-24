/**
 * The tree on a real Payload with a real database. `pnpm test` runs this on
 * Payload 3, whose folders are built in, and `pnpm test:payload-4` on Payload 4,
 * where the plugin adds the folder collection. Both must behave the same.
 */
import { getPayload, type CollectionConfig, type Payload, type SanitizedConfig } from 'payload'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { getRedirectMap, pageTreePlugin } from '../../src/index.js'
import { databaseName, hasTransactions } from '../database.js'
import { client, siteConfig } from './site.js'

const onPayload4 = process.env.PAYLOAD_MAJOR === '4'

let config: SanitizedConfig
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
  config = await siteConfig()
  payload = await getPayload({ config })
  api = await client(config, payload)
}, 60_000)

describe('page tree on a real Payload', () => {
  it('keeps the folder collection and its fields the same on both majors', () => {
    expect(payload.db.name).toBe({ Postgres: 'postgres', MongoDB: 'mongoose', SQLite: 'sqlite' }[databaseName])
    const folders = payload.collections['payload-folders' as never] as any
    const names = folders.config.flattenedFields.map((field: { name: string }) => field.name)
    expect(names).toEqual(expect.arrayContaining(['name', 'folder', 'folderType', 'pathSegment', 'sortOrder']))
    const page = payload.collections['pages' as never] as any
    expect(page.config.flattenedFields.find((field: { name: string }) => field.name === 'folder')).toMatchObject({ relationTo: 'payload-folders', type: 'relationship' })
    expect(config.admin.components.views!.pageTree).toMatchObject({
      Component: `@delmaredigital/payload-page-tree/rsc${onPayload4 ? '/payload-4' : ''}#PageTreeView`,
    })
  })

  it('builds slugs from folders, and follows a rename or move only when asked', async () => {
    const services = await add('folder', 'Services')
    const legal = await add('folder', 'Legal', services)
    const page = await add('page', 'Appeals', legal)
    const post = await add('page', 'News', legal, 'posts')
    expect(await read('pages', page)).toMatchObject({ slug: 'services/legal/appeals', folder: legal, pageSegment: 'appeals' })
    expect(await read('posts', post)).toMatchObject({ slug: 'services/legal/news' })

    expect((await api('POST', '/page-tree/rename', { type: 'folder', id: String(legal), name: 'Law' })).status).toBe(200)
    expect(await read('pages', page)).toMatchObject({ slug: 'services/legal/appeals' })

    expect((await api('GET', `/page-tree/folder-impact?folderId=${services}`)).body).toMatchObject({ childPageCount: 2 })
    expect(await api('POST', '/page-tree/edit-url', { type: 'folder', id: String(services), segment: 'work', updateSlugs: true })).toMatchObject({ status: 200 })
    expect(await read('pages', page)).toMatchObject({ slug: 'work/legal/appeals', slugHistory: [{ slug: 'services/legal/appeals', reason: 'edit-url' }] })
    expect(await read('posts', post)).toMatchObject({ slug: 'work/legal/news' })

    expect((await api('POST', '/page-tree/move', { type: 'folder', id: String(legal), newParentId: null, newIndex: 0, updateSlugs: true })).status).toBe(200)
    expect(await read('pages', page)).toMatchObject({ slug: 'legal/appeals' })
    expect((await api('POST', '/page-tree/move', { type: 'page', collection: 'pages', id: String(page), newParentId: services, newIndex: 0, updateSlugs: false })).status).toBe(200)
    expect(await read('pages', page)).toMatchObject({ folder: services, slug: 'legal/appeals' })
  })

  describe('a page from before the plugin, with a URL but without a part of its own', () => {
    /** Such a page, in a folder it is then moved into. */
    async function moveOld(site: Payload, http: typeof api, slug: string) {
      const create = async (collection: string, data: object) => ((await site.create({ overrideAccess: true, collection: collection as never, data: data as never })) as { id: number }).id
      const folder = await create('payload-folders', { name: 'About' })
      const id = await create('posts', { title: 'Contact' })
      await site.db.updateOne({ collection: 'posts' as never, id, data: { slug, pageSegment: null } })
      const look = async () => {
        const { slug, pageSegment, title } = (await site.findByID({ overrideAccess: true, collection: 'posts' as never, id })) as Record<string, any>
        return { slug, pageSegment, title }
      }
      expect((await http('POST', '/page-tree/move', { type: 'page', collection: 'posts', id: String(id), newParentId: String(folder), updateSlugs: true })).status).toBe(200)
      const save = () => site.update({ overrideAccess: true, collection: 'posts' as never, id, data: { title: 'Saved' } as never })
      return { folder, look, save }
    }

    it('keeps the last part instead of getting one from its title', async () => {
      const { look } = await moveOld(payload, api, 'contact-us')
      expect(await look()).toEqual({ slug: 'about/contact-us', pageSegment: 'contact-us', title: 'Contact' })
    })

    it.each(['About.html', 'über-uns', 'Team'])('keeps it with the next saves too, when it would be stored in another way (%s)', async (part) => {
      const { folder, look, save } = await moveOld(payload, api, part)
      expect(await look()).toEqual({ slug: `about/${part}`, pageSegment: null, title: 'Contact' })
      await save()
      await save()
      expect(await look()).toMatchObject({ slug: `about/${part}`, title: 'Saved' })
      expect((await api('POST', `/page-tree/regenerate-slugs?folderId=${folder}`)).status).toBe(200)
      expect((await look()).slug).toBe(`about/${part}`)
    })

    it("does not take the end that a site's own buildSlug added for a part of the page", async () => {
      const config = await siteConfig({ plugin: { buildSlug: ({ folderPath, pageSegment }) => `${folderPath ? `${folderPath}/` : ''}${pageSegment}-1` } })
      const site = await getPayload({ config, key: 'own-urls' })
      const http = await client(config, site, 'own-urls')
      const { folder, look, save } = await moveOld(site, http, 'contact-1')
      expect((await look()).slug).toBe('about/contact-1')
      await save()
      expect((await http('POST', `/page-tree/regenerate-slugs?folderId=${folder}`)).status).toBe(200)
      expect((await look()).slug).toBe('about/contact-1')
    })
  })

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

  it('duplicates, publishes, reorders and deletes', async () => {
    const folder = await add('folder', 'Library')
    const inner = await add('folder', 'Archive', folder)
    const page = await add('page', 'Guide', inner)
    const copy = await api('POST', `/page-tree/duplicate?id=${page}&collection=pages`)
    expect(copy.status).toBe(200)
    expect((await read('pages', copy.body.id))!.slug).toMatch(/^library\/archive\/guide-/)
    expect((await api('POST', '/page-tree/status', { id: String(page), collection: 'pages', status: 'published' })).status).toBe(200)
    expect(await read('pages', page)).toMatchObject({ _status: 'published', slug: 'library/archive/guide' })
    expect((await api('POST', '/page-tree/reorder', { type: 'folder', items: [{ id: String(inner), sortOrder: 7 }] })).status).toBe(200)
    expect(await read('payload-folders', inner)).toMatchObject({ sortOrder: 7, folder })

    const gone = await api('DELETE', `/page-tree/delete?type=folder&id=${folder}&deleteChildren=true`)
    expect(gone.status).toBe(200)
    expect(await read('payload-folders', inner)).toBeNull()
    expect(await read('pages', page)).toBeNull()
  })

  it('takes ids as the tree sends them, which is always as text', async () => {
    const [from, to] = [await add('folder', 'From'), await add('folder', 'To')]
    const made = await api('POST', '/page-tree/create', { type: 'page', name: 'Leaflet', parentId: String(from) })
    expect(made).toMatchObject({ status: 200 })
    const inner = await api('POST', '/page-tree/create', { type: 'folder', name: 'Nested', parentId: String(from) })
    expect(inner).toMatchObject({ status: 200 })
    const page = made.body.id
    const move = (type: string, id: unknown, newParentId: string | null) =>
      api('POST', '/page-tree/move', { type, id: String(id), ...(type === 'page' ? { collection: 'pages' } : {}), newParentId, newIndex: 0, updateSlugs: true })
    expect(await move('page', page, String(to))).toMatchObject({ status: 200 })
    expect(await read('pages', page)).toMatchObject({ folder: to, slug: 'to/leaflet' })
    expect(await move('folder', inner.body.id, String(to))).toMatchObject({ status: 200 })
    expect(await read('payload-folders', inner.body.id)).toMatchObject({ folder: to })
    expect(await move('page', page, null)).toMatchObject({ status: 200 })
    expect(await read('pages', page)).toMatchObject({ folder: null, slug: 'leaflet' })
    expect(await move('page', page, 'no-such-folder')).toMatchObject({ status: 404 })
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

  it('never leaves folders in a loop', async () => {
    const outer = await add('folder', 'Outer')
    const inner = await add('folder', 'Inner', outer)
    // Payload 4 refuses the move; Payload 3 allows it and moves the inner folder up.
    const moved = await api('PATCH', `/payload-folders/${outer}`, { folder: inner })
    expect(moved.status).toBe(onPayload4 ? 400 : 200)
    const parents = [(await read('payload-folders', outer))!.folder ?? null, (await read('payload-folders', inner))!.folder ?? null]
    expect(parents).toEqual(onPayload4 ? [null, outer] : [inner, null])
  })

  it('limits folders and pages to the people who may use them', async () => {
    const folder = await add('folder', 'Private')
    const page = await add('page', 'Plan', folder)
    await payload.update({ overrideAccess: true, collection: 'pages' as never, id: page, data: { secret: true } as never })
    expect((await api('GET', '/payload-folders', undefined, null)).status).toBe(403)
    // Payload 3 only refuses other sign-in collections in its later releases.
    if (onPayload4) expect((await api('GET', '/payload-folders', undefined, 'member')).status).toBe(403)
    expect((await api('GET', '/payload-folders?limit=1000&sort=name', undefined, 'reader')).status).toBe(200)
    const refused = await api('POST', '/page-tree/edit-url', { type: 'folder', id: String(folder), segment: 'open', updateSlugs: true }, 'reader')
    expect(refused.status).toBeGreaterThanOrEqual(400)
    expect(await read('payload-folders', folder)).toMatchObject({ pathSegment: 'private' })
    expect(await read('pages', page)).toMatchObject({ slug: 'private/plan' })
  })
})

describe.runIf(onPayload4)('folders on Payload 4', () => {
  it('refuses to start without folder overrides that Payload 4 would ignore', async () => {
    const pages: CollectionConfig = { slug: 'pages', fields: [] }
    const folders = { collectionOverrides: [({ collection }: { collection: unknown }) => collection] }
    expect(() => pageTreePlugin()({ collections: [pages], folders } as never)).toThrow('customizeFolderCollection')
  })

  it("extends the site's own folder collection, if it keeps the parent in `folder`", () => {
    const own = (parentFieldName?: string): CollectionConfig =>
      ({ slug: 'payload-folders', fields: [{ name: 'name', type: 'text' }], folders: parentFieldName ? { parentFieldName } : true }) as never
    const build = (folder: CollectionConfig) =>
      pageTreePlugin()({ collections: [{ slug: 'pages', fields: [], folders: true } as never, folder] } as never).collections!
    const [pages, folder, ...others] = build(own('folder'))
    expect(others).toEqual([])
    expect(folder.fields.map((field) => 'name' in field && field.name)).toEqual(['name', 'pathSegment', 'sortOrder'])
    expect(pages).not.toHaveProperty('folders')
    expect(() => build(own())).toThrow("parentFieldName: 'folder'")
  })

  it('passes the folder collection through customizeFolderCollection', () => {
    const { collections } = pageTreePlugin({ customizeFolderCollection: (collection) => ({ ...collection, access: { read: () => false } }) as never })(
      { collections: [{ slug: 'pages', fields: [] }] } as never)
    expect(collections!.find(({ slug }) => slug === 'payload-folders')!.access).toEqual({ read: expect.any(Function) })
  })
})

it('saves no page without its folders in the address when a folder cannot be read', async () => {
  const folder = async (name: string) => (await api('POST', '/page-tree/create', { type: 'folder', name })).body.id
  const [from, to] = [await folder('Swallow from'), await folder('Swallow to')]
  const ids: unknown[] = []
  for (const title of ['One', 'Two', 'Three']) {
    ids.push((await payload.create({ overrideAccess: true, collection: 'pages', data: { title, pageSegment: title.toLowerCase(), folder: from, _status: 'published' } as never })).id)
  }
  // The database fails once, for the address of the second page
  const { findOne } = payload.db
  let pages = 0
  const failing = vi.spyOn(payload.db, 'findOne').mockImplementation(async (args) => {
    if (args.collection === 'pages') pages++
    if (args.collection === 'payload-folders' && pages > 4) {
      pages = -100
      throw new Error('The database stopped')
    }
    return findOne.call(payload.db, args) as never
  })
  const response = await api('POST', '/page-tree/move', { type: 'folder', id: String(from), newParentId: String(to), newIndex: 0, updateSlugs: true })
  failing.mockRestore()
  expect(pages).toBeLessThan(0)
  expect(response).toMatchObject({ status: 500, body: { error: 'The database stopped' } })
  const { docs } = await payload.find({ overrideAccess: true, collection: 'pages', where: { id: { in: ids } } })
  for (const { slug } of docs as unknown as { slug: string }[]) expect(slug).toMatch(/^(swallow-to\/)?swallow-from\/(one|two|three)$/)
  if (hasTransactions) expect(docs.every(({ slug }: { slug?: string }) => slug?.startsWith('swallow-from/'))).toBe(true)
})
