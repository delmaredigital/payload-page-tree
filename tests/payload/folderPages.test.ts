/** The pages of a folder for visitors, such as for a menu: only what they may see, in the order of the tree. */
import { getPayload, type CollectionConfig, type Payload } from 'payload'
import { beforeAll, expect, it } from 'vitest'
import { getFolderPages, type FolderPagesOptions } from '../../src/index.js'
import { siteConfig } from './site.js'

let payload: Payload
let editor: FolderPagesOptions['user']
const all = { overrideAccess: true } as const
type Id = number | string

beforeAll(async () => {
  const config = await siteConfig({
    plugin: { collections: ['pages', 'posts', 'words', 'internal'] },
    localization: { locales: ['en', 'de'], defaultLocale: 'en' },
    collections: [
      { slug: 'words', versions: { drafts: true }, access: { read: () => true }, fields: [{ name: 'title', type: 'text', localized: true }, { name: 'slug', type: 'text' }, { name: 'note', type: 'text' }] },
      { slug: 'internal', access: { read: ({ req }) => Boolean(req.user) }, fields: [{ name: 'title', type: 'text' }, { name: 'slug', type: 'text' }] },
    ] as CollectionConfig[],
  })
  payload = await getPayload({ config, key: 'folder-pages' })
  editor = { ...(await payload.create({ ...all, collection: 'users', data: { email: 'editor@example.com', password: 'test-password', role: 'editor' } as never })), collection: 'users' } as never
}, 60_000)

const folder = async (name: string, parent?: Id) => ((await payload.create({ ...all, collection: 'payload-folders', data: { name, folder: parent } as never })) as { id: Id }).id
const add = async (collection: string, title: string | undefined, data: object, draft = false) =>
  ((await payload.create({ ...all, collection: collection as never, draft, data: { title, pageSegment: (title ?? 'untitled').toLowerCase(), ...data } as never })) as { id: Id }).id
const published = { _status: 'published' }
const titles = async (id: Id | null, options?: FolderPagesOptions) => (await getFolderPages(payload, id, options)).map(({ title }) => title)

it('gives a visitor the published pages of a folder, in the order of the tree', async () => {
  const services = await folder('Services')
  const inner = await folder('Inner', services)
  await add('pages', 'Prices', { folder: services, sortOrder: 2, ...published })
  await add('words', 'News', { folder: services, sortOrder: 1, ...published })
  // This site does not let visitors read posts
  await add('posts', 'Post', { folder: services, sortOrder: 1 })
  const about = await add('pages', 'About', { folder: services, sortOrder: 2, ...published })
  await add('pages', 'Draft', { folder: services, sortOrder: 0 }, true)
  await add('pages', 'Secret', { folder: services, sortOrder: 0, secret: true, ...published })
  await add('internal', 'Internal', { folder: services, sortOrder: 0 })
  await add('pages', 'Deeper', { folder: inner, sortOrder: 0, ...published })
  await add('pages', 'Elsewhere', { sortOrder: 0, ...published })

  expect(await titles(services)).toEqual(['News', 'About', 'Prices'])
  // As page data often keeps an id
  expect(await titles(String(services))).toEqual(['News', 'About', 'Prices'])
  expect((await getFolderPages(payload, services, { collections: ['pages'] }))[0]).toEqual({
    id: about, collection: 'pages', title: 'About', slug: 'services/about', doc: { id: about, title: 'About', slug: 'services/about', sortOrder: 2 },
  })
  expect(await titles(null)).toEqual(['Elsewhere'])

  // A page that goes offline is gone, and one that moves comes along
  await payload.update({ ...all, collection: 'pages', id: about, data: { _status: 'draft' } as never })
  expect(await titles(services)).toEqual(['News', 'Prices'])
})

it('reads drafts only for someone who is signed in', async () => {
  const id = await folder('Drafts')
  const page = await add('words', 'Old', { folder: id, ...published })
  await payload.update({ ...all, collection: 'words' as never, id: page, draft: true, data: { title: 'New', _status: 'draft' } as never })
  await add('words', 'Never', { folder: id, sortOrder: 5 }, true)
  await add('internal', 'Internal', { folder: id, sortOrder: 9 })
  expect(await titles(id)).toEqual(['Old'])
  expect(await titles(id, { user: editor })).toEqual(['Old', 'Internal'])
  expect(await titles(id, { user: editor, draft: true })).toEqual(['New', 'Never', 'Internal'])
  await expect(titles(id, { draft: true })).rejects.toThrow('signed-in')
})

it('reads the titles in a language, and more fields if asked', async () => {
  const id = await folder('Languages')
  const page = await add('words', 'Prices', { folder: id, note: 'x', ...published })
  await payload.update({ ...all, collection: 'words' as never, id: page, locale: 'de' as never, data: { title: 'Preise', ...published } as never })
  expect(await titles(id, { locale: 'de' })).toEqual(['Preise'])
  const [{ doc }] = await getFolderPages(payload, id, { select: { note: true } })
  expect(doc).toMatchObject({ title: 'Prices', note: 'x' })
})

it('gives nothing for a folder that is empty, gone or not an id', async () => {
  expect(await titles(await folder('Empty'))).toEqual([])
  const gone = await folder('Gone')
  await payload.delete({ ...all, collection: 'payload-folders', id: gone })
  expect(await titles(gone)).toEqual([])
  expect(await titles('')).toEqual([])
  if (typeof gone === 'number') expect(await titles('abc')).toEqual([])
})
