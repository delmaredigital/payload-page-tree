/** After a change in the tree, the admin still offers to publish a newer draft. */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { getPayload, type Payload } from 'payload'
import { beforeAll, describe, expect, it } from 'vitest'
import { databaseName } from '../database.js'
import { client, siteConfig } from './site.js'

type Doc = Record<string, any>

// What the edit screen asks, from Payload's own code. It is not exported.
const root = process.env.PAYLOAD_MAJOR === '4'
  ? 'compat/payload-4/node_modules/@payloadcms/ui/dist/utilities/getVersions.js'
  : 'node_modules/@payloadcms/next/dist/views/Document/getVersions.js'
const { getVersions } = (await import(/* @vite-ignore */ join(process.cwd(), root))) as { getVersions: (args: Doc) => Promise<Doc> }

const databases = databaseName === 'SQLite' ? ['SQLite', 'SQLite with transactions'] : [databaseName]

describe.each(databases)('publishing a draft after a change in the tree, on %s', (name) => {
  let payload: Payload
  let api: Awaited<ReturnType<typeof client>>
  const guides = 'guides' as never

  beforeAll(async () => {
    const file = () => `file:${join(mkdtempSync(join(tmpdir(), 'page-tree-')), 'site.db')}`
    const config = await siteConfig({
      ...(name === 'SQLite with transactions' ? { db: sqliteAdapter({ client: { url: file() }, transactionOptions: {} }) } : {}),
      plugin: { collections: ['guides'] },
      collections: [{
        slug: 'guides',
        versions: { drafts: { autosave: true } },
        fields: [{ name: 'title', type: 'text' }, { name: 'slug', type: 'text' }, { name: 'rows', type: 'array', fields: [{ name: 'label', type: 'text' }] }],
      }],
    })
    payload = await getPayload({ config, key: `publish-${name}` })
    api = await client(config, payload, `publish-${name}`)
  }, 60_000)

  const asked = async (id: number) => {
    const doc = await payload.findByID({ overrideAccess: true, collection: guides, id, draft: true })
    const { hasPublishedDoc, unpublishedVersionCount } = await getVersions({
      id, doc, payload, collectionConfig: payload.collections[guides].config, docPermissions: { readVersions: true, update: true }, user: { id: 1, collection: 'users', role: 'editor' },
    })
    return { hasPublishedDoc, canPublish: unpublishedVersionCount > 0 }
  }
  const row = async (id: number, draft: boolean) => (await payload.findByID({ overrideAccess: true, collection: guides, id, draft })) as Doc

  it.each([['by hand', false], ['automatically', true]])('offers to publish a draft saved %s, and only a draft', async (_, autosave) => {
    const { id } = (await payload.create({ overrideAccess: true, collection: guides, data: { title: 'Live', rows: [{ label: 'Live' }], _status: 'published' } as never })) as unknown as { id: number }
    const change = async (sortOrder: number) => {
      const before = (await row(id, false)).updatedAt
      expect((await api('POST', '/page-tree/reorder', { type: 'page', collection: 'guides', items: [{ id: String(id), sortOrder }] })).status).toBe(200)
      expect(await row(id, false)).toMatchObject({ title: 'Live', rows: [{ label: 'Live' }], _status: 'published', sortOrder })
      // A sitemap or a cache can still see that the page changed
      expect(new Date((await row(id, false)).updatedAt).getTime()).toBeGreaterThan(new Date(before).getTime())
    }
    await change(1)
    expect(await asked(id)).toEqual({ hasPublishedDoc: true, canPublish: false })
    await payload.update({ overrideAccess: true, collection: guides, id, draft: true, autosave, data: { title: 'Draft', rows: [{ label: 'Draft' }] } as never })
    expect(await asked(id)).toEqual({ hasPublishedDoc: true, canPublish: true })
    for (const sortOrder of [2, 3, 4]) {
      await change(sortOrder)
      expect(await asked(id)).toEqual({ hasPublishedDoc: true, canPublish: true })
      expect(await row(id, true)).toMatchObject({ title: 'Draft', rows: [{ label: 'Draft' }], _status: 'draft', sortOrder })
    }
    await payload.update({ overrideAccess: true, collection: guides, id, data: { _status: 'published' } as never })
    expect(await asked(id)).toEqual({ hasPublishedDoc: true, canPublish: false })
    expect(await row(id, false)).toMatchObject({ title: 'Draft', _status: 'published', sortOrder: 4 })
  })
})
