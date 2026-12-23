/** Payload's multi-tenant plugin next to this one. A folder must stay inside its tenant. */
import { multiTenantPlugin } from '@payloadcms/plugin-multi-tenant'
import { getPayload, type Plugin } from 'payload'
import { expect, it } from 'vitest'
import { client, siteConfig } from './site.js'

const tenants = (collections: Record<string, object>) =>
  multiTenantPlugin({ tenantsSlug: 'tenants', collections: collections as never, userHasAccessToAllTenants: () => false }) as Plugin
// `name`: Payload does not push a schema twice in one process, so each site needs its own.
const site = (name: string, plugins: (tree: Plugin) => Plugin[]) =>
  siteConfig({ plugins, collections: [{ slug: 'tenants', dbName: name, fields: [{ name: 'name', type: 'text' }] }] })

const isolates = async (key: string, plugins: (tree: Plugin) => Plugin[]) => {
  const config = await site(key, plugins)
  const payload = await getPayload({ config, key })
  const api = await client(config, payload, key)
  const make = (collection: string, data: object) =>
    payload.create({ overrideAccess: true, collection: collection as never, data: data as never }) as Promise<{ id: number }>
  const [ours, theirs] = [await make('tenants', { name: 'Ours' }), await make('tenants', { name: 'Theirs' })]
  for (const tenant of [ours, theirs]) await make('payload-folders', { name: `Folder ${tenant.id}`, tenant: tenant.id })
  await payload.update({ overrideAccess: true, collection: 'users', where: { email: { equals: 'reader@example.com' } }, data: { tenants: [{ tenant: ours.id }] } as never })
  const { body } = await api('GET', '/payload-folders', undefined, 'reader')
  expect(body.docs.map(({ name }: { name: string }) => name)).toEqual([`Folder ${ours.id}`])
}

const both = { pages: {}, 'payload-folders': {} }

it('keeps folders inside their tenant when the tenant plugin comes last', () =>
  isolates('tenants_last', (tree) => [tree, tenants(both)]), 60_000)

it.runIf(process.env.PAYLOAD_MAJOR !== '4')('does so in either order on Payload 3', () =>
  isolates('tenants_first', (tree) => [tenants(both), tree]), 60_000)

it.runIf(process.env.PAYLOAD_MAJOR === '4')('refuses the order that leaves folders open to every tenant on Payload 4', async () => {
  const build = (collections: Record<string, object>) => site('refused', (tree) => [tenants(collections), tree]).then(() => 'built', String)
  expect(await build(both)).toContain('after pageTreePlugin()')
  // A site may share its folders between tenants on purpose.
  expect(await build({ pages: {} })).toBe('built')
}, 60_000)
