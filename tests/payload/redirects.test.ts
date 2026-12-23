/** Old addresses lead to the page that had them, unless another page is there now. */
import { getPayload, type CollectionConfig, type Payload, type PayloadRequest } from 'payload'
import { beforeAll, expect, it } from 'vitest'
import { getRedirectMap } from '../../src/index.js'
import { client, siteConfig } from './site.js'

const shop = 'shop' as never
let payload: Payload
let api: Awaited<ReturnType<typeof client>>

beforeAll(async () => {
  const config = await siteConfig({
    plugin: { collections: ['shop', 'plain', 'words', 'places', 'things'] },
    localization: { locales: ['en', 'es'], defaultLocale: 'en' },
    collections: [
      {
        slug: 'shop',
        trash: true,
        versions: { drafts: true },
        access: { read: ({ req }) => (req.user as { role?: string } | null)?.role === 'editor' || { secret: { not_equals: true } } },
        fields: [{ name: 'title', type: 'text' }, { name: 'slug', type: 'text' }, { name: 'secret', type: 'checkbox' }],
      },
      { slug: 'plain', fields: [{ name: 'title', type: 'text' }, { name: 'slug', type: 'text' }] },
      { slug: 'words', versions: { drafts: true }, fields: [{ name: 'title', type: 'text', localized: true }, { name: 'slug', type: 'text' }] },
      // An address per language, and one for all. Visitors read what is published, as the documentation sets it up.
      ...[true, false].map((localized) => ({
        slug: localized ? 'places' : 'things',
        versions: { drafts: true },
        access: { read: ({ req }: { req: PayloadRequest }) => Boolean(req.user) || { _status: { equals: 'published' } } },
        fields: [{ name: 'title', type: 'text', localized: true }, { name: 'slug', type: 'text', localized }],
      }) as CollectionConfig),
    ],
  })
  payload = await getPayload({ config, key: 'redirects' })
  api = await client(config, payload, 'redirects')
}, 60_000)

const add = async (pageSegment: string, data: object = {}, collection = shop) =>
  ((await payload.create({ overrideAccess: true, collection, data: { title: pageSegment, pageSegment, _status: 'published', ...data } as never })) as unknown as { id: number }).id
const change = (id: number, data: object, collection = shop) => payload.update({ overrideAccess: true, collection, id, data: data as never })
const move = (id: number, pageSegment: string, collection = shop) => change(id, { pageSegment }, collection)
/** The redirects from or to addresses with this prefix, as `from to`. */
const redirects = async (prefix: string, collection = 'shop', options = {}) =>
  (await getRedirectMap(payload, collection, options)).filter(({ from, to }) => (from + to).includes(prefix)).map(({ from, to }) => `${from} ${to}`).sort()

it.each(['shop', 'plain'])('leaves an old address to the page that has it now (%s)', async (collection) => {
  const id = await add('reuse-a', {}, collection as never)
  await move(id, 'reuse-b', collection as never)
  expect(await redirects('reuse', collection)).toEqual(['/reuse-a /reuse-b'])
  const next = await add('reuse-a', {}, collection as never)
  expect(await redirects('reuse', collection)).toEqual([])
  // And back again when that page goes elsewhere, now to the last page that had the address
  await move(next, 'reuse-c', collection as never)
  expect(await redirects('reuse', collection)).toEqual(['/reuse-a /reuse-c'])
})

it('does not send visitors in circles when two pages swap addresses', async () => {
  const [one, two] = [await add('swap-a'), await add('swap-b')]
  await move(one, 'swap-tmp')
  await move(two, 'swap-a')
  await move(one, 'swap-b')
  expect(await redirects('swap')).toEqual(['/swap-tmp /swap-b'])
  // With one of them offline, its address leads to the live one
  await change(one, { _status: 'draft' })
  expect(await redirects('swap')).toEqual(['/swap-b /swap-a'])
  // With both offline there is nowhere to go
  await change(two, { _status: 'draft' })
  expect(await redirects('swap')).toEqual([])
})

it('keeps three pages that each took the address of the next one apart', async () => {
  const [one, two, three] = [await add('chain-a'), await add('chain-b'), await add('chain-c')]
  await move(three, 'chain-d')
  await move(two, 'chain-c')
  await move(one, 'chain-b')
  expect(await redirects('chain')).toEqual(['/chain-a /chain-b'])
  await change(one, { _status: 'draft' })
  // Nobody is at b now, and it was two's
  expect(await redirects('chain')).toEqual(['/chain-b /chain-c'])
})

it('leads to the last page that had an address, and to a live one before a draft', async () => {
  const [one, two] = [await add('last-x'), await add('last-a')]
  await move(two, 'last-b')
  await move(one, 'last-a')
  await move(one, 'last-c')
  expect(await redirects('/last-a')).toEqual(['/last-a /last-c'])
  await change(one, { _status: 'draft' })
  expect(await redirects('/last-a')).toEqual(['/last-a /last-b'])
})

it('does not count drafts, pages in the trash and drafts of a move as live', async () => {
  const id = await add('idle-a')
  await move(id, 'idle-b')
  await add('idle-a', { _status: 'draft' })
  const other = await add('idle-other')
  await payload.update({ overrideAccess: true, collection: shop, id: other, draft: true, data: { pageSegment: 'idle-a' } as never })
  const gone = await add('idle-a')
  expect(await redirects('idle')).toEqual([])
  await change(gone, { deletedAt: new Date().toISOString() })
  expect(await redirects('idle')).toEqual(['/idle-a /idle-b'])
})

it('counts a page as live when it is published in another language only', async () => {
  const words = 'words' as never
  const id = await add('lang-a', {}, words)
  await move(id, 'lang-b', words)
  const spanish = (await payload.create({ overrideAccess: true, collection: words, locale: 'en', draft: true, data: { title: 'Draft', pageSegment: 'lang-a' } as never })) as unknown as { id: number }
  expect(await redirects('lang', 'words')).toEqual(['/lang-a /lang-b'])
  await payload.update({ overrideAccess: true, collection: words, id: spanish.id, locale: 'es', data: { title: 'Vivo', _status: 'published' } as never })
  expect(await redirects('lang', 'words')).toEqual([])
})

it('tells nobody about pages they may not read', async () => {
  const id = await add('hush-a')
  await move(id, 'hush-b')
  const secret = await add('hush-a', { secret: true })
  const seen = async (as: 'editor' | 'reader') =>
    (await api('GET', '/page-tree/redirects?collection=shop', undefined, as)).body.redirects.filter(({ from }: { from: string }) => from.startsWith('/hush'))
  expect(await seen('editor')).toEqual([])
  // As if the secret page did not exist
  expect(await seen('reader')).toEqual([{ from: '/hush-a', to: '/hush-b' }])
  expect(await redirects('hush', 'shop', { overrideAccess: false })).toEqual(['/hush-a /hush-b'])
  expect(await redirects('hush')).toEqual([])
  await move(secret, 'hush-c')
  expect(await redirects('hush', 'shop', { overrideAccess: false })).toEqual(['/hush-a /hush-b'])
  expect(await redirects('hush')).toEqual(['/hush-a /hush-c'])
})

it.each(['places', 'things'])('finds old addresses when a status or address is kept per language (%s)', async (slug) => {
  const collection = slug as never
  const inLanguage = (locale: 'en' | 'es') => ({ overrideAccess: true, collection, locale: locale as never })
  const moved = async (locale: 'en' | 'es', pageSegment: string, status = 'published') => {
    const { id } = await payload.create({ ...inLanguage(locale), data: { title: pageSegment, pageSegment, _status: 'published' } as never })
    await payload.update({ ...inLanguage(locale), id, data: { pageSegment: `${pageSegment}-new`, _status: status } as never })
  }
  await moved('en', 'tongue-a')
  await moved('es', 'tongue-b')
  await moved('en', 'tongue-c', 'draft')
  // Without an address
  await payload.create({ ...inLanguage('en'), draft: true, data: { title: '' } as never })

  const [a, b, c] = ['a', 'b', 'c'].map((name) => `/tongue-${name} /tongue-${name}-new`)
  // An address that only exists in Spanish is no address in English, the default language
  const spanish = slug === 'things' ? [b] : []
  expect(await redirects('tongue', slug)).toEqual([a, ...spanish, c])
  expect(await redirects('tongue', slug, { overrideAccess: false })).toEqual([a, ...spanish])
  for (const locale of ['es', 'all']) {
    const req = { locale } as PayloadRequest
    const found = await redirects('tongue', slug, { req })
    if (locale === 'es') expect(found).toContain(b)
    else expect(found).toEqual([a, ...spanish])
    expect(req.locale).toBe(locale)
  }
  // The history is one for all languages, so an old address leads to the one in the language asked for
  const { id } = await payload.create({ ...inLanguage('en'), data: { title: 'Team', pageSegment: 'team-old', _status: 'published' } as never })
  if (slug === 'places') {
    await payload.update({ ...inLanguage('en'), id, data: { pageSegment: 'team', _status: 'published' } as never })
    await payload.update({ ...inLanguage('es'), id, data: { title: 'Equipo', pageSegment: 'equipo', _status: 'published' } as never })
    expect(await redirects('team-old', slug)).toEqual(['/team-old /team'])
    expect(await redirects('team-old', slug, { req: { locale: 'es' } as PayloadRequest, overrideAccess: true })).toEqual(['/team-old /equipo'])
  }
})
