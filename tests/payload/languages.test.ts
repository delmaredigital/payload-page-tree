/** Publishing in the tree is about the page, in every language it has. */
import { getPayload, type Payload } from 'payload'
import { beforeAll, expect, it } from 'vitest'
import { client, siteConfig } from './site.js'

let payload: Payload
let api: Awaited<ReturnType<typeof client>>

beforeAll(async () => {
  const config = await siteConfig({
    localization: { locales: ['en', 'es'], defaultLocale: 'en' },
    plugin: { collections: ['guides', 'manuals'] },
    collections: [{
      // As the documentation sets it up
      slug: 'manuals',
      versions: { drafts: true },
      fields: [{ name: 'title', type: 'text', required: true, localized: true }, { name: 'slug', type: 'text', required: true, unique: true, index: true }],
    }, {
      slug: 'guides',
      versions: { drafts: true },
      access: { read: ({ req }) => Boolean(req.user) || { _status: { equals: 'published' } } },
      fields: [{ name: 'title', type: 'text', localized: true }, { name: 'slug', type: 'text' }],
    }],
  })
  payload = await getPayload({ config, key: 'languages' })
  api = await client(config, payload, 'languages')
}, 60_000)

it('publishes and unpublishes a page in every language', async () => {
  const guides = 'guides' as never
  const { id } = await payload.create({ overrideAccess: true, collection: guides, locale: 'en', draft: true, data: { title: 'Guide' } as never }) as { id: number }
  await payload.update({ overrideAccess: true, collection: guides, id, locale: 'es', draft: true, data: { title: 'Guía' } as never })
  // What a visitor can open, in each language
  const open = async () => {
    const seen = []
    for (const locale of ['en', 'es']) seen.push((await api('GET', `/guides/${id}?locale=${locale}&fallback-locale=none`, undefined, null)).body?.title ?? null)
    return seen
  }
  const setStatus = (status: string) => api('POST', '/page-tree/status', { id: String(id), collection: 'guides', status })

  expect(await open()).toEqual([null, null])
  expect((await setStatus('published')).status).toBe(200)
  expect(await open()).toEqual(['Guide', 'Guía'])
  expect((await setStatus('draft')).status).toBe(200)
  expect(await open()).toEqual([null, null])
})

it('publishes a page with a unique address and a required title', async () => {
  const manuals = 'manuals' as never
  const { body } = await api('POST', '/page-tree/create', { type: 'page', name: 'Manual', collection: 'manuals' })
  expect(body.success).toBe(true)
  const { id } = (await payload.find({ overrideAccess: true, collection: manuals, draft: true })).docs[0] as { id: number }
  const publish = () => api('POST', '/page-tree/status', { id: String(id), collection: 'manuals', status: 'published' })
  if (process.env.PAYLOAD_MAJOR === '4') {
    // Payload 4 publishes every language only when all of them are complete. Payload 3 looks at one.
    expect(await publish()).toEqual({
      status: 400,
      body: { error: 'The page was not published, because it is not complete in every language: Title (es). Complete it, or open the page to publish one language.' },
    })
    await payload.update({ overrideAccess: true, collection: manuals, id, locale: 'es', draft: true, data: { title: 'Manual' } as never })
  }
  expect(await publish()).toEqual({ status: 200, body: { success: true } })
  expect(await payload.findByID({ overrideAccess: true, collection: manuals, id })).toMatchObject({ slug: 'manual', _status: 'published' })
})

it.each([false, true])('renames a live page only in the language of the tree, with a newer draft: %s', async (draft) => {
  const guides = 'guides' as never
  const save = (data: object, locale: string, asDraft = false) => payload.update({ overrideAccess: true, collection: guides, id, locale: locale as never, draft: asDraft, data: data as never })
  const { id } = await payload.create({ overrideAccess: true, collection: guides, locale: 'en', draft: true, data: { title: 'Team' } as never }) as { id: number }
  await save({ title: 'Equipo' }, 'es', true)
  expect(await api('POST', '/page-tree/status', { id: String(id), collection: 'guides', status: 'published' })).toMatchObject({ status: 200 })
  if (draft) await save({ title: 'Team, soon' }, 'en', true)
  expect(await api('POST', '/page-tree/rename?locale=es', { type: 'page', id: String(id), collection: 'guides', name: 'Nosotros' })).toMatchObject({ status: 200 })
  const read = async (asDraft: boolean) => ((await payload.findByID({ overrideAccess: true, collection: guides, id, draft: asDraft, locale: 'all' as never })) as { title: object }).title
  expect(await read(false)).toEqual({ en: 'Team', es: 'Nosotros' })
  expect(await read(true)).toEqual({ en: draft ? 'Team, soon' : 'Team', es: 'Nosotros' })
  for (const locale of ['en', 'es']) expect((await api('GET', `/guides/${id}?locale=${locale}`, undefined, null)).status).toBe(200)
})

/** Sites where English is the default language and the names of pages and folders are translated, too. */
async function translatedSite(fallback: boolean) {
  const title = (required: boolean) => [{ name: 'title', type: 'text', required, localized: true }, { name: 'slug', type: 'text' }] as never
  const config = await siteConfig({
    localization: { locales: ['en', 'es'], defaultLocale: 'en', fallback },
    plugin: {
      collections: ['drafts', 'strict', 'plain', 'optional'],
      customizeFolderCollection: (folders) => ({
        ...folders,
        fields: folders.fields.map((field) => ('name' in field && field.name === 'name' ? { ...field, localized: true } as never : field)),
      }),
    },
    collections: [
      { slug: 'drafts', versions: { drafts: true }, fields: title(true) },
      { slug: 'strict', versions: { drafts: { validate: true } }, fields: title(true) },
      { slug: 'plain', fields: title(true) },
      { slug: 'optional', versions: { drafts: true }, fields: title(false) },
    ],
  })
  const site = await getPayload({ config, key: `translated-${fallback}` })
  return { site, call: await client(config, site, `translated-${fallback}`) }
}
const sites: Record<string, ReturnType<typeof translatedSite>> = {}

it.each([true, false].flatMap((fallback) => ['drafts', 'strict', 'plain', 'optional', 'payload-folders'].map((collection) => ({ fallback, collection }))))(
  'keeps the placeholder of a new page or folder out of the other languages: $collection, fallback $fallback',
  async ({ fallback, collection }) => {
    const { site, call } = await (sites[String(fallback)] ??= translatedSite(fallback))
    const type = collection === 'payload-folders' ? 'folder' : 'page'
    const post = (path: string, body: object) => call('POST', `/page-tree/${path}`, { type, collection, ...body })
    const read = async (id: unknown) =>
      (await site.findByID({ overrideAccess: true, collection: collection as never, id: id as never, locale: 'all' as never, depth: 0 })) as unknown as Record<string, unknown>
    const name = type === 'folder' ? 'name' : 'title'

    const target = String((await call('POST', '/page-tree/create', { type: 'folder', name: `Target ${collection}` })).body.id)
    const { id } = (await post('create?locale=es', { name: 'New Page' })).body
    expect(await post('rename?locale=es', { id: String(id), name: 'Precios' })).toMatchObject({ status: 200 })
    expect((await read(id))[name]).toEqual({ es: 'Precios' })

    // The tree does not send a language with these. They must not ask for the English name.
    expect(await post('move', { id: String(id), newParentId: target, newIndex: 1, updateSlugs: true })).toEqual({ status: 200, body: { success: true } })
    expect(await post('reorder', { items: [{ id: String(id), sortOrder: 3 }] })).toEqual({ status: 200, body: { success: true } })
    expect(await post('edit-url', { id: String(id), segment: `precios-${collection}` })).toEqual({ status: 200, body: { success: true } })
    const saved = await read(id)
    expect(saved).toMatchObject({ [name]: { es: 'Precios' }, sortOrder: 3 })
    expect(String(saved.folder)).toBe(target)
    if (type === 'folder') return
    expect(saved.slug).toBe(`target-${collection}/precios-${collection}`)

    // Published in every language only once the required English title is there
    const publish = () => post('status', { id: String(id), status: 'published' })
    if (collection === 'optional') return expect(await publish()).toMatchObject({ status: 200 })
    const refused = await publish()
    expect(refused.status).toBe(400)
    expect(refused.body.error).toContain('not complete in every language: Title (en).')
    if (collection === 'plain') return
    // Published in Spanish from the page's own screen: it can still be moved, copied and unpublished
    await site.update({ overrideAccess: true, collection: collection as never, id, locale: 'es' as never, data: { _status: 'published' } as never })
    const open = async () => (await call('GET', `/${collection}/${id}?locale=es&draft=false`)).body._status
    expect(await post('move', { id: String(id), newParentId: null, newIndex: 0, updateSlugs: true })).toMatchObject({ status: 200 })
    expect(await read(id)).toMatchObject({ slug: `precios-${collection}`, title: { es: 'Precios' } })
    expect(await open()).toBe('published')
    const copy = await call('POST', `/page-tree/duplicate?id=${id}&collection=${collection}`)
    expect(copy).toMatchObject({ status: 200, body: { title: 'Precios (copy)' } })
    expect((await read(copy.body.id)).title).toEqual({ es: 'Precios (copy)' })
    expect(await post('status', { id: String(id), status: 'draft' })).toMatchObject({ status: 200 })
    expect(await open()).toBe('draft')
    expect(await post('rename', { id: String(id), name: 'Prices' })).toMatchObject({ status: 200 })
    expect(((await site.findByID({ overrideAccess: true, collection: collection as never, id, draft: true, locale: 'all' as never })) as { title: object }).title).toEqual({ en: 'Prices', es: 'Precios' })
    expect(await publish()).toMatchObject({ status: 200 })
  },
)
