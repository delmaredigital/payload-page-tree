/** Publishing in the tree is about the page, in every language it has. */
import { getPayload, type Payload } from 'payload'
import { beforeAll, expect, it } from 'vitest'
import { client, siteConfig } from './site.js'

let payload: Payload
let api: Awaited<ReturnType<typeof client>>

beforeAll(async () => {
  const config = await siteConfig({
    localization: { locales: ['en', 'es'], defaultLocale: 'en' },
    plugin: { collections: ['guides'] },
    collections: [{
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
