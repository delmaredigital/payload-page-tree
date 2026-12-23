/** Payload 4 has a status per language. A change in the tree leaves the status and the text of every language alone. */
import { getPayload, type Payload } from 'payload'
import { beforeAll, expect, it } from 'vitest'
import { client, siteConfig } from './site.js'

const guides = 'guides' as never
let payload: Payload
let api: Awaited<ReturnType<typeof client>>

beforeAll(async () => {
  const config = await siteConfig({
    localization: { locales: ['en', 'es'], defaultLocale: 'en' },
    plugin: { collections: ['guides'] },
    collections: [{
      slug: 'guides',
      versions: { drafts: true },
      fields: [{ name: 'title', type: 'text', localized: true }, { name: 'slug', type: 'text' }, { name: 'intro', type: 'text' }],
    }],
  })
  payload = await getPayload({ config, key: 'keep-published-languages' })
  api = await client(config, payload, 'keep-published-languages')
}, 60_000)

const save = (id: number, locale: 'en' | 'es', data: Record<string, unknown>) =>
  payload.update({ overrideAccess: true, collection: guides, id, locale, draft: data._status !== 'published', data: data as never })

async function look(id: number) {
  const read = async (draft: boolean) => {
    const { title, _status, slug, intro, sortOrder } = (await payload.findByID({ overrideAccess: true, collection: guides, id, draft, locale: 'all' })) as Record<string, unknown>
    return { title, _status, slug, intro, sortOrder }
  }
  return { live: await read(false), newest: await read(true) }
}

/** Which languages are published first, and which get a newer draft after that. */
it.skipIf(process.env.PAYLOAD_MAJOR !== '4').each([
  { published: ['en', 'es'], drafts: ['en'], newest: { en: 'draft', es: 'published' } },
  { published: ['en', 'es'], drafts: ['es'], newest: { en: 'published', es: 'draft' } },
  { published: ['en', 'es'], drafts: ['en', 'es'], newest: { en: 'draft', es: 'draft' } },
  { published: ['en'], drafts: ['es'], newest: { en: 'published', es: 'draft' } },
  { published: ['en'], drafts: ['en', 'es'], newest: { en: 'draft', es: 'draft' } },
] as const)('published in $published, newer draft in $drafts', async ({ published, drafts, newest }) => {
  for (const locale of ['en', 'es'] as const) {
    const { id } = (await payload.create({ overrideAccess: true, collection: guides, locale: 'en', draft: true, data: { title: 'en first', intro: 'Intro' } as never })) as { id: number }
    await save(id, 'es', { title: 'es first' })
    for (const language of published) await save(id, language, { _status: 'published' })
    for (const language of drafts) await save(id, language, { title: `${language} secret` })
    const before = await look(id)
    expect(before.newest._status).toEqual(newest)
    for (const language of published) {
      expect(before.live).toMatchObject({ title: { [language]: `${language} first` }, _status: { [language]: 'published' } })
    }

    const reorder = await api('POST', `/page-tree/reorder?locale=${locale}`, { type: 'page', collection: 'guides', items: [{ id: String(id), sortOrder: 7 }] })
    expect(reorder.status).toBe(200)
    const after = await look(id)
    expect(after.newest).toEqual({ ...before.newest, sortOrder: 7 })
    for (const language of published) {
      expect(after.live).toMatchObject({ title: { [language]: `${language} first` }, _status: { [language]: 'published' } })
    }
    expect(after.live).toMatchObject({ intro: 'Intro', sortOrder: 7 })
  }
})
