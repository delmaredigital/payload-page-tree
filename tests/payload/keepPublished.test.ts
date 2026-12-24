/**
 * Changes made in the tree touch only what they are about. The live page stays
 * live with its own text, and a newer draft stays a draft with its own text.
 */
import { getPayload, type CollectionConfig, type Payload } from 'payload'
import { beforeAll, describe, expect, it } from 'vitest'
import { hasTransactions as transactions } from '../database.js'
import { client, siteConfig } from './site.js'

type Doc = Record<string, any>
type State = 'never published' | 'published' | 'published with a newer draft' | 'unpublished again'

const text = (en: string, es: string) => ({ en, es })
let failOn: ((doc: Doc) => boolean) | undefined
let failAfter: string | undefined
let saves: { id: number; status: string; slug: string }[] = []

const articles: CollectionConfig = {
  slug: 'articles',
  trash: true,
  versions: { drafts: true },
  access: {
    read: () => true,
    // Readers may work on pages that are not live, and on open ones, but never on closed ones
    update: ({ req }) => (req.user as Doc | null)?.role === 'editor' || {
      and: [{ section: { not_equals: 'closed' } }, { title: { not_equals: 'Cerrado' } }, { or: [{ _status: { not_equals: 'published' } }, { section: { equals: 'open' } }] }],
    },
  },
  hooks: {
    beforeChange: [({ data, originalDoc }) => {
      if (failOn?.({ ...originalDoc, ...data })) throw new Error('The site refused this save')
      return data
    }],
    afterChange: [({ doc }) => {
      saves.push({ id: doc.id, status: doc._status, slug: doc.slug })
      if (failAfter === doc._status) throw new Error('The site failed after this save')
    }],
  },
  fields: [
    { name: 'title', type: 'text', localized: true, required: true },
    { name: 'slug', type: 'text' },
    { name: 'intro', type: 'text' },
    { name: 'section', type: 'text' },
    { name: 'tags', type: 'text', hasMany: true },
    { name: 'related', type: 'relationship', relationTo: 'articles', hasMany: true },
    { name: 'rows', type: 'array', fields: [{ name: 'label', type: 'text', localized: true }] },
    { name: 'layout', type: 'blocks', blocks: [{ slug: 'quote', fields: [{ name: 'words', type: 'text', localized: true }] }] },
  ],
}

let payload: Payload
let api: Awaited<ReturnType<typeof client>>
let other: number

beforeAll(async () => {
  const config = await siteConfig({
    localization: { locales: ['en', 'es'], defaultLocale: 'en' },
    plugin: { collections: ['articles', 'notes', 'journal'] },
    collections: [
      articles,
      { ...articles, slug: 'notes', trash: false, versions: { drafts: true, maxPerDoc: 1 }, fields: articles.fields.filter((field) => (field as Doc).name !== 'related') },
      { ...articles, slug: 'journal', trash: false, versions: { drafts: { autosave: true } }, fields: articles.fields.filter((field) => (field as Doc).name !== 'related') },
    ],
  })
  payload = await getPayload({ config, key: 'keep-published' })
  api = await client(config, payload, 'keep-published')
  other = (await payload.create({ overrideAccess: true, collection: 'articles' as never, data: { title: 'Other', _status: 'published' } as never }) as Doc).id
}, 60_000)

/** The live page and the newest version, in every language, without when and by whom they were saved. */
async function look(id: number, collection = 'articles') {
  const read = async (draft: boolean) => {
    const { updatedAt: _, updatedBy: __, ...doc } = (await payload.findByID({ overrideAccess: true, collection: collection as never, id, draft, locale: 'all', depth: 0, trash: true })) as Doc
    return doc
  }
  return { live: await read(false), newest: await read(true) }
}

/** Payload keeps one status for a page, or one per language. */
const isLive = ({ _status }: Doc) => [_status].flatMap((status) => (typeof status === 'string' ? status : Object.values(status))).every((status) => status === 'published')

// With a limit: 0 means none to Payload 3.54 on MongoDB
const versionsOf = async (id: number, collection = 'articles') =>
  (await payload.findVersions({ overrideAccess: true, collection: collection as never, where: { parent: { equals: id } }, sort: '-updatedAt', limit: 1000, depth: 0, locale: 'all', trash: true })).docs as unknown as Doc[]

async function folder(name: string, parent?: number) {
  return (await api('POST', '/page-tree/create', { type: 'folder', name, parentId: parent })).body.id as number
}

const content = (words: string) => ({
  en: { title: `${words} title`, intro: words, tags: [words, 'tag'], related: [other], rows: [{ label: `${words} row` }], layout: [{ blockType: 'quote', words: `${words} quote` }] },
  es: { title: `${words} título` },
})

let count = 0
async function page(state: State, { collection = 'articles', draft = {} as Doc, parent }: { collection?: string; draft?: Doc; parent?: number } = {}) {
  const target = { overrideAccess: true, collection: collection as never }
  const save = async (id: number | undefined, words: string, data: Doc) => {
    const { en, es } = content(words)
    if (collection !== 'articles') delete (en as Doc).related
    const doc = id
      ? await payload.update({ ...target, id, locale: 'en', draft: data._status !== 'published', data: { ...en, ...data } as never })
      : await payload.create({ ...target, locale: 'en', draft: data._status !== 'published', data: { ...en, ...data } as never })
    await payload.update({ ...target, id: (doc as Doc).id, locale: 'es', draft: data._status !== 'published', data: { ...es, _status: data._status } as never })
    return (doc as Doc).id as number
  }
  const place = { folder: parent ?? (await folder(`Folder ${++count}`)), pageSegment: `page-${count}` }
  const id = await save(undefined, 'First', { ...place, _status: state === 'never published' ? 'draft' : 'published' })
  if (state === 'unpublished again') {
    for (const locale of ['en', 'es'] as const) await payload.update({ ...target, id, locale, data: { _status: 'draft' } as never })
  }
  if (state !== 'published') await save(id, 'Secret', { ...draft, _status: 'draft' })
  saves = []
  return { id, folder: place.folder, segment: place.pageSegment }
}

type Change = {
  run: (page: { id: number; folder: number; segment: string }) => Promise<{ status: number }>
  /** What the change is about, on the live page and on the draft alike. */
  expected: (doc: Doc, page: { folder: number; segment: string }) => Doc | Promise<Doc>
}

const moved = (doc: Doc, slug: string, reason: string) => ({
  slug,
  slugHistory: [{ id: expect.anything(), slug: doc.slug, reason, changedAt: expect.anything() }, ...(doc.slugHistory ?? [])],
})
const target = (id: number, collection = 'articles') => ({ type: 'page', id: String(id), collection })
let elsewhere: number

const changes: Record<string, Change> = {
  reorder: {
    run: ({ id }) => api('POST', '/page-tree/reorder', { type: 'page', collection: 'articles', items: [{ id: String(id), sortOrder: 7 }] }),
    expected: () => ({ sortOrder: 7 }),
  },
  rename: {
    run: ({ id }) => api('POST', '/page-tree/rename', { ...target(id), name: 'New name' }),
    expected: (doc) => ({ title: { ...doc.title, en: 'New name' } }),
  },
  'move, keeping the address': {
    run: ({ id }) => api('POST', '/page-tree/move', { ...target(id), newParentId: elsewhere, newIndex: 3 }),
    expected: () => ({ folder: elsewhere, sortOrder: expect.any(Number) }),
  },
  'move, updating the address': {
    run: ({ id }) => api('POST', '/page-tree/move', { ...target(id), newParentId: elsewhere, newIndex: 3, updateSlugs: true }),
    expected: (doc, { segment }) => ({ folder: elsewhere, sortOrder: expect.any(Number), ...moved(doc, `elsewhere/${segment}`, 'move') }),
  },
  'edit the address': {
    run: ({ id }) => api('POST', '/page-tree/edit-url', { ...target(id), segment: 'renamed' }),
    expected: (doc) => ({ pageSegment: 'renamed', ...moved(doc, doc.slug.replace(/[^/]+$/, 'renamed'), 'edit-url') }),
  },
  'restore an old address': {
    run: async ({ id }) => {
      const { slug } = (await look(id)).live
      await api('POST', '/page-tree/edit-url', { ...target(id), segment: 'interim' })
      saves = []
      return api('POST', '/page-tree/restore-slug', { id: String(id), collection: 'articles', slug })
    },
    expected: (doc) => ({ slugHistory: [expect.objectContaining({ slug: doc.slug.replace(/[^/]+$/, 'interim'), reason: 'restore' })] }),
  },
  'regenerate addresses in a folder': {
    run: async ({ folder }) => {
      await payload.update({ overrideAccess: true, collection: 'payload-folders' as never, id: folder, data: { pathSegment: `again-${folder}` } as never })
      return api('POST', `/page-tree/regenerate-slugs?folderId=${folder}`)
    },
    expected: (doc, { folder, segment }) => moved(doc, `again-${folder}/${segment}`, 'regenerate'),
  },
  'regenerate every address': {
    run: async ({ folder }) => {
      await payload.update({ overrideAccess: true, collection: 'payload-folders' as never, id: folder, data: { pathSegment: `all-${folder}` } as never })
      return api('POST', '/page-tree/regenerate-slugs')
    },
    expected: (doc, { folder, segment }) => moved(doc, `all-${folder}/${segment}`, 'regenerate'),
  },
  "edit the folder's address": {
    run: ({ folder }) => api('POST', '/page-tree/edit-url', { type: 'folder', id: String(folder), segment: `changed-${folder}` }),
    expected: (doc, { folder, segment }) => moved(doc, `changed-${folder}/${segment}`, 'edit-url'),
  },
  'move the folder, updating addresses': {
    run: ({ folder }) => api('POST', '/page-tree/move', { type: 'folder', id: String(folder), newParentId: elsewhere, newIndex: 0, updateSlugs: true }),
    expected: (doc) => moved(doc, `elsewhere/${doc.slug}`, 'move'),
  },
}

describe.each<State>(['never published', 'published', 'published with a newer draft', 'unpublished again'])('a page that is %s', (state) => {
  beforeAll(async () => {
    elsewhere ??= await folder('Elsewhere')
  })

  it.each(Object.keys(changes))('%s', async (name) => {
    const change = changes[name]
    const made = await page(state)
    const before = await look(made.id)
    const published = state.startsWith('published')
    expect(isLive(before.live)).toBe(published)

    expect(await change.run(made)).toMatchObject({ status: 200 })

    const after = await look(made.id)
    const newest = { ...before.newest, ...(await change.expected(before.newest, made)) }
    expect(after.newest).toEqual(newest)
    if (published) {
      expect(after.live).toEqual({ ...before.live, ...(await change.expected(before.live, made)) })
    } else {
      // Nobody sees this one. The tree reads its place and its name from it.
      const { folder, sortOrder, slug, slugHistory, pageSegment, title } = newest
      expect(after.live).toMatchObject({ folder, sortOrder, slug, slugHistory, pageSegment, title: { en: title.en } })
      expect(isLive(after.live)).toBe(false)
    }
    // The site hears about the live page once, with the address it has now.
    expect(saves.filter((save) => save.id === made.id && save.status === 'published')).toEqual(published ? [{ id: made.id, status: 'published', slug: after.live.slug }] : [])
  })
})

const newer = 'published with a newer draft'

describe.each<State>(['never published', 'published', newer, 'unpublished again'])('what was already right for a page that is %s', (state) => {
  const fields = ({ title, intro, rows, layout, tags }: Doc) => JSON.stringify([title, intro, tags, rows.map(({ label }: Doc) => label), layout.map(({ words }: Doc) => words)])
  const setStatus = (id: number, status: string) => api('POST', '/page-tree/status', { id: String(id), collection: 'articles', status })

  it('publish puts the newest version live, and unpublish keeps it as a draft', async () => {
    const { id } = await page(state)
    const { newest } = await look(id)
    expect((await setStatus(id, 'published')).status).toBe(200)
    let now = await look(id)
    expect([isLive(now.live), fields(now.live), fields(now.newest)]).toEqual([true, fields(newest), fields(newest)])
    expect((await setStatus(id, 'draft')).status).toBe(200)
    now = await look(id)
    expect([isLive(now.live), fields(now.newest)]).toEqual([false, fields(newest)])
  })

  it('unpublish takes the page offline and keeps the newest version', async () => {
    const { id } = await page(state)
    const { newest } = await look(id)
    expect((await setStatus(id, 'draft')).status).toBe(200)
    const now = await look(id)
    expect([isLive(now.live), fields(now.newest)]).toEqual([false, fields(newest)])
  })

  it('duplicate copies the newest version as a draft and leaves the page alone', async () => {
    const { id } = await page(state)
    const before = [await look(id), await versionsOf(id)] as const
    const copy = await api('POST', `/page-tree/duplicate?id=${id}&collection=articles`)
    expect(copy.status).toBe(200)
    expect([await look(id), await versionsOf(id)]).toEqual(before)
    const { live, newest } = await look(copy.body.id)
    expect([isLive(live), newest.intro, newest.slugHistory]).toEqual([false, before[0].newest.intro, []])
  })

  it('delete removes the page, alone or with its folder', async () => {
    const [alone, inFolder] = [await page(state), await page(state)]
    expect((await api('DELETE', `/page-tree/delete?type=page&id=${alone.id}&collection=articles`)).status).toBe(200)
    expect((await api('DELETE', `/page-tree/delete?type=folder&id=${inFolder.folder}&deleteChildren=true`)).status).toBe(200)
    for (const { id } of [alone, inFolder]) await expect(look(id)).rejects.toThrow('Not Found')
  })
})

describe('a page with a newer draft', () => {
  it('keeps the history as it was, and adds the live page and then the draft', async () => {
    const { id } = await page(newer)
    const before = await versionsOf(id)
    await changes.reorder.run({ id } as never)
    const [draft, live, ...rest] = await versionsOf(id)
    const { live: livePage, newest } = await look(id)
    expect(live.version).toMatchObject({ title: livePage.title, sortOrder: 7 })
    expect(isLive(live.version)).toBe(true)
    expect(draft.version).toMatchObject({ title: newest.title, sortOrder: 7, _status: newest._status })
    // The databases differ in how they say that a version is not the latest: null, false or nothing
    const without = ({ latest: _, ...version }: Doc) => version
    expect(rest.map(without)).toEqual(before.map(without))
    expect(rest.filter(({ latest }) => latest)).toEqual([])
  })

  it('gives a draft with its own address its own new address', async () => {
    const { id, folder, segment } = await page(newer, { draft: { pageSegment: 'other' } })
    const slug = (await look(id)).live.slug
    expect(await changes["edit the folder's address"].run({ id, folder, segment })).toMatchObject({ status: 200 })
    let { live, newest } = await look(id)
    expect(live).toMatchObject({ slug: `changed-${folder}/${segment}`, slugHistory: [{ slug }] })
    // The live page's new address too: it stops working once the draft is published
    expect(newest).toMatchObject({ slug: `changed-${folder}/other`, slugHistory: [{ slug: `changed-${folder}/${segment}` }, { slug: slug.replace(segment, 'other') }, { slug }] })

    expect(await api('POST', '/page-tree/restore-slug', { id: String(id), collection: 'articles', slug })).toMatchObject({ status: 200 })
    ;({ live, newest } = await look(id))
    expect(live).toMatchObject({ slug, pageSegment: segment, slugHistory: [{ slug: `changed-${folder}/${segment}` }] })
    expect(newest).toMatchObject({ slug, pageSegment: segment, slugHistory: [{ slug: `changed-${folder}/other` }, { slug: `changed-${folder}/${segment}` }, { slug: slug.replace(segment, 'other') }] })
    expect(live.slugHistory).toHaveLength(1)
    expect(newest.slugHistory).toHaveLength(3)
  })

  it('redirects every address the live page had, after a draft with its own address is published', async () => {
    const { id, folder, segment } = await page(newer, { draft: { pageSegment: 'other' } })
    const slug = (await look(id)).live.slug
    for (const name of ['again', 'last']) {
      expect(await api('POST', '/page-tree/edit-url', { type: 'folder', id: String(folder), segment: `${name}-${folder}` })).toMatchObject({ status: 200 })
    }
    const redirects = async () => (await api('GET', '/page-tree/redirects?collection=articles')).body.redirects.filter(({ to }: Doc) => to.startsWith(`/last-${folder}/`)).map(({ from }: Doc) => from)
    expect((await redirects()).sort()).toEqual([`/again-${folder}/${segment}`, `/${slug}`].sort())
    // Regenerating changes no address, and lists none twice
    const { slugHistory } = (await look(id)).newest
    expect(await api('POST', `/page-tree/regenerate-slugs?folderId=${folder}`, {})).toMatchObject({ status: 200 })
    expect((await look(id)).newest.slugHistory).toEqual(slugHistory)
    expect(new Set(slugHistory.map((entry: Doc) => entry.slug)).size).toBe(slugHistory.length)
    expect(await api('POST', '/page-tree/status', { id: String(id), collection: 'articles', status: 'published' })).toMatchObject({ status: 200 })
    expect((await look(id)).live.slug).toBe(`last-${folder}/other`)
    expect(await redirects()).toEqual(expect.arrayContaining([`/last-${folder}/${segment}`, `/again-${folder}/${segment}`, `/${slug}`]))
  })

  it('does not list an address as old when the draft already has it', async () => {
    const { id, segment } = await page(newer)
    const { slug } = (await look(id)).live
    expect(await api('POST', '/page-tree/edit-url', { ...target(id), segment: 'renamed' })).toMatchObject({ status: 200 })
    await payload.update({ overrideAccess: true, collection: 'articles' as never, id, draft: true, data: { pageSegment: segment } as never })
    expect(await api('POST', '/page-tree/restore-slug', { id: String(id), collection: 'articles', slug })).toMatchObject({ status: 200 })
    const { live, newest } = await look(id)
    const renamed = slug.replace(segment, 'renamed')
    expect([live.slug, live.slugHistory.map((entry: Doc) => entry.slug)]).toEqual([slug, [renamed]])
    expect([newest.slug, newest.slugHistory.map((entry: Doc) => entry.slug)]).toEqual([slug, [renamed]])
  })

  it('keeps the page live when several versions are marked as the latest', async () => {
    const { id } = await page(newer)
    const before = await look(id)
    // Payload leaves this behind when it saves two versions in the same millisecond
    for (const { id: version, updatedAt } of (await versionsOf(id)).slice(0, 3)) {
      await payload.db.updateVersion({ collection: 'articles' as never, id: version, versionData: { latest: true, updatedAt } as never })
    }
    expect(await changes.reorder.run({ id } as never)).toMatchObject({ status: 200 })
    expect(await look(id)).toEqual({ live: { ...before.live, sortOrder: 7 }, newest: { ...before.newest, sortOrder: 7 } })
  })

  it.each(['all', '*'])('changes only the page when a request asks for every language (%s)', async (locale) => {
    const { id } = await page(newer)
    const before = await look(id)
    expect(await api('POST', `/page-tree/reorder?locale=${locale}`, { type: 'page', collection: 'articles', items: [{ id: String(id), sortOrder: 7 }] })).toMatchObject({ status: 200 })
    expect(await look(id)).toEqual({ live: { ...before.live, sortOrder: 7 }, newest: { ...before.newest, sortOrder: 7 } })
  })

  // Payload 4 has a status per language instead
  it.skipIf(process.env.PAYLOAD_MAJOR === '4')('leaves the other languages as they were after one language was published', async () => {
    const { id } = await page(newer)
    await payload.update({ overrideAccess: true, collection: 'articles' as never, id, locale: 'en', publishSpecificLocale: 'en', data: { _status: 'published' } as never })
    const before = await look(id)
    expect(before.live.title).toEqual({ en: 'Secret title', es: 'First título' })
    expect(before.newest.title).toEqual({ en: 'Secret title', es: 'Secret título' })
    expect(await changes.reorder.run({ id } as never)).toMatchObject({ status: 200 })
    expect(await look(id)).toEqual({ live: { ...before.live, sortOrder: 7 }, newest: { ...before.newest, sortOrder: 7 } })
    // Still hidden: nobody made a draft
    expect((await versionsOf(id))[0]).toMatchObject({ snapshot: true, version: { _status: 'draft' } })
  })

  it('keeps both in the trash when the folder address changes', async () => {
    const made = await page(newer)
    await payload.update({ overrideAccess: true, collection: 'articles' as never, id: made.id, draft: true, data: { deletedAt: new Date().toISOString() } as never })
    await payload.db.updateOne({ collection: 'articles' as never, id: made.id, data: { deletedAt: new Date().toISOString() } })
    const before = await look(made.id)
    expect(before.live.deletedAt).toBeTruthy()
    expect(await changes["edit the folder's address"].run(made)).toMatchObject({ status: 200 })
    const slug = `changed-${made.folder}/${made.segment}`
    expect(await look(made.id)).toMatchObject({ live: { ...before.live, slug, slugHistory: expect.anything() }, newest: { ...before.newest, slug, slugHistory: expect.anything() } })
  })

  it.each([['notes', 'one version per page'], ['journal', 'autosave']])('keeps both in %s, with %s', async (collection) => {
    const { id } = await page(newer, { collection })
    if (collection === 'journal') {
      await payload.update({ overrideAccess: true, collection: collection as never, id, draft: true, autosave: true, data: { intro: 'Typing' } as never })
    }
    const before = await look(id, collection)
    const kept = (await versionsOf(id, collection)).length
    for (const segment of ['renamed', 'again']) {
      expect(await api('POST', '/page-tree/edit-url', { ...target(id, collection), segment })).toMatchObject({ status: 200 })
    }
    const slug = before.live.slug.replace(/[^/]+$/, 'again')
    const changed = { slug, pageSegment: 'again', slugHistory: expect.anything() }
    expect(await look(id, collection)).toEqual({ live: { ...before.live, ...changed }, newest: { ...before.newest, ...changed } })
    // An autosaved draft is changed in place, so only the live page adds versions
    expect(await versionsOf(id, collection)).toHaveLength(collection === 'notes' ? 1 : kept + 2)
    // An editor that is still open goes on saving on top of the draft
    await payload.update({ overrideAccess: true, collection: collection as never, id, draft: true, autosave: true, data: { intro: 'More' } as never })
    expect(await look(id, collection)).toMatchObject({ live: { intro: 'First', slug }, newest: { intro: 'More', slug } })
  })

  it('changes nothing when the live page cannot be saved', async () => {
    const { id } = await page(newer)
    const before = [await look(id), await versionsOf(id)]
    failOn = (doc) => String(doc.id) === String(id) && doc._status === 'published'
    const edited = await api('POST', '/page-tree/edit-url', { ...target(id), segment: 'renamed' }).finally(() => { failOn = undefined })
    expect(edited).toMatchObject({ status: 500, body: { error: 'The site refused this save' } })
    expect([await look(id), await versionsOf(id)]).toEqual(before)
  })

  it('keeps the page live and the draft newest when the draft cannot be saved', async () => {
    const { id, segment } = await page(newer)
    const before = await look(id)
    const history = await versionsOf(id)
    failOn = (doc) => String(doc.id) === String(id) && doc._status === 'draft'
    const edited = await api('POST', '/page-tree/edit-url', { ...target(id), segment: 'renamed' }).finally(() => { failOn = undefined })
    expect(edited).toMatchObject({ status: 500, body: { error: 'The site refused this save' } })
    const slug = before.live.slug.replace(segment, 'renamed')
    const changed = { slug, pageSegment: 'renamed', slugHistory: expect.anything() }
    if (transactions) {
      expect([await look(id), await versionsOf(id)]).toEqual([before, history])
    } else {
      // Without transactions: the live page has its new address, the draft is untouched
      expect(await look(id)).toEqual({ live: { ...before.live, ...changed }, newest: before.newest })
      expect(isLive((await versionsOf(id))[0].version)).toBe(false)
    }
    // Trying again finishes the change
    expect(await api('POST', '/page-tree/edit-url', { ...target(id), segment: 'renamed' })).toMatchObject({ status: 200 })
    expect(await look(id)).toEqual({ live: { ...before.live, ...changed }, newest: { ...before.newest, ...changed } })
  })

  it.each(['published', 'draft'])('keeps the page live and the draft newest when the site fails after saving the %s one', async (status) => {
    const { id } = await page(newer)
    const before = await look(id)
    failAfter = status
    const edited = await api('POST', '/page-tree/rename', { ...target(id), name: 'New name' }).finally(() => { failAfter = undefined })
    expect(edited).toMatchObject({ status: 500, body: { error: 'The site failed after this save' } })
    const { live, newest } = await look(id)
    const renamed = (doc: Doc) => ({ ...doc, title: { ...doc.title, en: 'New name' } })
    expect(live).toEqual(transactions ? before.live : renamed(before.live))
    expect(newest).toEqual(transactions || status === 'published' ? before.newest : renamed(before.newest))
    expect(isLive((await versionsOf(id))[0].version)).toBe(false)
  })

  it('undoes the folder and every page when one page fails, where the database has transactions', async () => {
    const first = await page(newer)
    const second = await page(newer, { parent: first.folder })
    const before = [await look(first.id), await look(second.id)]
    failOn = (doc) => String(doc.id) === String(second.id) && doc._status === 'draft'
    const edited = await changes["edit the folder's address"].run(first).finally(() => { failOn = undefined })
    expect(edited.status).toBe(500)
    const after = [await look(first.id), await look(second.id)]
    if (transactions) expect(after).toEqual(before)
    // Without transactions some addresses have changed. The text and the status of every page have not.
    after.forEach(({ live, newest }, i) => {
      expect([live.title, live._status]).toEqual([before[i].live.title, before[i].live._status])
      expect([newest.title, newest._status]).toEqual([before[i].newest.title, before[i].newest._status])
    })
  })

  const refused = async (id: number, folder: number, oldSlug: string) => {
    const before = [await look(id), await versionsOf(id)]
    for (const [path, body] of [
      ['reorder', { type: 'page', collection: 'articles', items: [{ id: String(id), sortOrder: 7 }] }],
      ['rename', { ...target(id), name: 'New name' }],
      ['move', { ...target(id), newParentId: elsewhere, newIndex: 1, updateSlugs: true }],
      ['edit-url', { ...target(id), segment: 'renamed' }],
      ['edit-url', { type: 'folder', id: String(folder), segment: `renamed-${folder}` }],
      ['restore-slug', { id: String(id), collection: 'articles', slug: oldSlug }],
      [`regenerate-slugs?folderId=${folder}`, {}],
    ] as const) {
      expect([path, (await api('POST', `/page-tree/${path}`, body, 'reader')).status]).toEqual([path, 403])
    }
    expect([await look(id), await versionsOf(id)]).toEqual(before)
    // Nothing is left open that would keep others waiting
    expect(Object.keys((payload.db as Doc).sessions ?? {})).toEqual([])
    expect(await changes.reorder.run({ id } as never)).toMatchObject({ status: 200 })
  }

  // Payload 3.54 fails on every change by someone whose rule names a localized field, also without this plugin
  const minimum = process.env.PAYLOAD_MAJOR === '3-minimum'

  it.skipIf(minimum)('refuses people who may not change the live page', async () => {
    const { id, folder } = await page(newer)
    const { slug } = (await look(id)).live
    await changes['edit the address'].run({ id } as never)
    await refused(id, folder, slug)
    // A page that is not live is theirs to change
    const draft = await page('never published')
    expect((await api('POST', '/page-tree/edit-url', { ...target(draft.id), segment: 'renamed' }, 'reader')).status).toBe(200)
  })

  it.skipIf(minimum).each(['en', 'es'])('applies a rule about a localized field to the draft in the language of the request (%s)', async (locale) => {
    const { id } = await page('published')
    await payload.update({ overrideAccess: true, collection: 'articles' as never, id, data: { section: 'open', _status: 'published' } as never })
    await payload.update({ overrideAccess: true, collection: 'articles' as never, id, locale: 'es', draft: true, data: { title: 'Cerrado' } as never })
    const before = await look(id)
    const { status } = await api('POST', `/page-tree/reorder?locale=${locale}`, { type: 'page', collection: 'articles', items: [{ id: String(id), sortOrder: 7 }] }, 'reader')
    expect(status).toBe(locale === 'es' ? 403 : 200)
    if (locale === 'es') expect(await look(id)).toEqual(before)
  })

  it.skipIf(minimum)('refuses people who may change the live page but not its draft, and keeps the draft', async () => {
    const { id, folder } = await page('published')
    const { slug } = (await look(id)).live
    await payload.update({ overrideAccess: true, collection: 'articles' as never, id, data: { section: 'open', _status: 'published' } as never })
    await changes['edit the address'].run({ id } as never)
    expect((await api('POST', '/page-tree/rename', { ...target(id), name: 'Allowed' }, 'reader')).status).toBe(200)
    await payload.update({ overrideAccess: true, collection: 'articles' as never, id, draft: true, data: { section: 'closed', intro: 'Secret' } as never })
    await refused(id, folder, slug)
    expect(await look(id)).toMatchObject({ live: { intro: 'First', section: 'open' }, newest: { intro: 'Secret', section: 'closed' } })
  })
})
