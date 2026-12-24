import { buildConfig, handleEndpoints, type CollectionConfig, type Config, type Payload, type Plugin, type SanitizedConfig } from 'payload'
import { testDatabase } from '../database.js'
import { pageTreePlugin, type PageTreePluginConfig } from '../../src/index.js'

export type Role = 'editor' | 'reader'

/** A small site with the plugin on it. The same config runs on Payload 3 and on Payload 4. */
export async function siteConfig({ db, plugin = {}, collections = [], localization, experimental, plugins = (tree) => [tree] }: {
  db?: Config['db']
  plugin?: PageTreePluginConfig
  collections?: CollectionConfig[]
  localization?: Config['localization']
  experimental?: Config['experimental']
  /** The site's plugins, around this one. */
  plugins?: (tree: Plugin) => Plugin[]
} = {}): Promise<SanitizedConfig> {
  return buildConfig({
    secret: 'page-tree-test-secret',
    telemetry: false,
    typescript: { autoGenerate: false },
    db: db ?? (await testDatabase()),
    admin: { user: 'users' },
    ...(localization ? { localization } : {}),
    ...(experimental ? { experimental } : {}),
    collections: [
      { slug: 'users', auth: true, fields: [{ name: 'role', type: 'text', saveToJWT: true }] },
      { slug: 'members', auth: true, fields: [] },
      {
        slug: 'pages',
        versions: { drafts: true },
        access: {
          // Readers see every page but a secret one, and change none.
          read: ({ req }) => (req.user as { role?: Role } | null)?.role === 'editor' || { secret: { not_equals: true } },
          create: ({ req }) => (req.user as { role?: Role } | null)?.role === 'editor',
          update: ({ req }) => (req.user as { role?: Role } | null)?.role === 'editor',
        },
        fields: [{ name: 'title', type: 'text' }, { name: 'slug', type: 'text' }, { name: 'secret', type: 'checkbox' }],
      },
      { slug: 'posts', fields: [{ name: 'title', type: 'text' }, { name: 'slug', type: 'text' }] },
      ...collections,
    ],
    plugins: plugins(pageTreePlugin({ collections: ['pages', 'posts'], ...plugin })),
  })
}

/** Sign-ins and HTTP requests through Payload's own router. */
export async function client(config: SanitizedConfig, payload: Payload, payloadInstanceCacheKey?: string) {
  const tokens: Record<string, string> = {}
  for (const [name, collection] of [['editor', 'users'], ['reader', 'users'], ['member', 'members']] as const) {
    const login = { email: `${name}@example.com`, password: 'test-password' }
    await payload.create({ overrideAccess: true, collection, data: { ...login, ...(collection === 'users' ? { role: name } : {}) } as never })
    tokens[name] = (await payload.login({ collection, data: login })).token!
  }
  // The router of the oldest Payload this plugin takes has no `payloadInstanceCacheKey`, and always asks for the site named "default"
  const sites = process.env.PAYLOAD_MAJOR === '3-minimum' && (globalThis as { _payload?: Map<string, unknown> })._payload
  const site = sites && sites.get(payloadInstanceCacheKey ?? 'default')
  return async (method: string, path: string, body?: unknown, as: keyof typeof tokens | null = 'editor') => {
    if (sites) sites.set('default', site)
    const response = await handleEndpoints({
      config,
      payloadInstanceCacheKey,
      request: new Request(`http://localhost/api${path}`, {
        method,
        headers: { ...(as ? { Authorization: `JWT ${tokens[as]}` } : {}), 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    })
    return { status: response.status, body: await response.json().catch(() => null) }
  }
}
