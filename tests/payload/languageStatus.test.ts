/** A site with a status per language: `experimental.localizeStatus` on Payload 3, every localized site on 4. */
import { getPayload, type Config, type Payload } from 'payload'
import { beforeAll, expect, it } from 'vitest'
import { client, siteConfig } from './site.js'

type Doc = Record<string, any>
const news = 'news' as never
let payload: Payload
let api: Awaited<ReturnType<typeof client>>

beforeAll(async () => {
  const config = await siteConfig({
    localization: { locales: ['en', 'es'], defaultLocale: 'en' },
    experimental: { localizeStatus: true } as Config['experimental'],
    plugin: { collections: ['news'] },
    collections: [{
      slug: 'news',
      versions: { drafts: { localizeStatus: true } as never },
      fields: [{ name: 'title', type: 'text', localized: true }, { name: 'slug', type: 'text' }, { name: 'intro', type: 'text' }],
    }],
  })
  payload = await getPayload({ config, key: 'language-status' })
  api = await client(config, payload, 'language-status')
}, 60_000)

const look = async (id: number) => {
  const read = async (draft: boolean) => {
    const { title, intro, sortOrder, _status } = (await payload.findByID({ overrideAccess: true, collection: news, id, draft, locale: 'all' })) as Doc
    // Payload fills in the languages that a page does not have yet
    return { title: { es: null, ...title }, intro, sortOrder, _status: { es: 'draft', ..._status } }
  }
  return { live: await read(false), newest: await read(true) }
}

// Payload 3.54 does not have the experiment yet
it.skipIf(process.env.PAYLOAD_MAJOR === '3-minimum').each(['en', 'es', 'all'])('keeps a draft of one language out of the live page of another (%s)', async (locale) => {
  const { id } = (await payload.create({ overrideAccess: true, collection: news, locale: 'en', data: { title: 'Live', intro: 'Live', _status: 'published' } as never })) as Doc
  // Only a draft in Spanish, but with a change to a field that the languages share
  await payload.update({ overrideAccess: true, collection: news, id, locale: 'es', draft: true, data: { title: 'Secreto', intro: 'Secret' } as never })
  const before = await look(id)
  expect(before).toMatchObject({ live: { intro: 'Live', _status: { en: 'published' } }, newest: { intro: 'Secret' } })
  expect(await api('POST', `/page-tree/reorder?locale=${locale}`, { type: 'page', collection: 'news', items: [{ id: String(id), sortOrder: 7 }] })).toMatchObject({ status: 200 })
  expect(await look(id)).toEqual({ live: { ...before.live, sortOrder: 7 }, newest: { ...before.newest, sortOrder: 7 } })
})

it.runIf(process.env.PAYLOAD_MAJOR === '4')('saves a page once when only some of its languages are published', async () => {
  const { id } = (await payload.create({ overrideAccess: true, collection: news, locale: 'en', draft: true, data: { title: 'Live', intro: 'Live' } as never })) as Doc
  await payload.update({ overrideAccess: true, collection: news, id, locale: 'es', draft: true, data: { title: 'Vivo' } as never })
  await payload.update({ overrideAccess: true, collection: news, id, locale: 'en', publishAllLocales: false, data: { _status: 'published' } as never })
  const count = async () => (await payload.countVersions({ overrideAccess: true, collection: news, where: { parent: { equals: id } } })).totalDocs
  const [before, versions] = [await look(id), await count()]
  expect(before).toMatchObject({ live: { _status: { en: 'published', es: 'draft' } }, newest: { _status: { en: 'published', es: 'draft' } } })
  expect(await api('POST', '/page-tree/reorder', { type: 'page', collection: 'news', items: [{ id: String(id), sortOrder: 7 }] })).toMatchObject({ status: 200 })
  expect(await look(id)).toEqual({ live: { ...before.live, sortOrder: 7 }, newest: { ...before.newest, sortOrder: 7 } })
  expect(await count()).toBe(versions + 1)
})
