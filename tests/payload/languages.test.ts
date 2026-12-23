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
