import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig, handleEndpoints, type CollectionConfig, type Payload, type SanitizedConfig } from 'payload'
import { pageTreePlugin, type PageTreePluginConfig } from '../../src/index.js'

export type Role = 'editor' | 'reader'

/** A small site with the plugin on it. The same config runs on Payload 3 and on Payload 4. */
export function siteConfig({ url = ':memory:', plugin = {}, collections = [] }: {
  url?: string
  plugin?: PageTreePluginConfig
  collections?: CollectionConfig[]
} = {}): Promise<SanitizedConfig> {
  return buildConfig({
    secret: 'page-tree-test-secret',
    telemetry: false,
    typescript: { autoGenerate: false },
    db: sqliteAdapter({ client: { url } }),
    admin: { user: 'users' },
    collections: [
      { slug: 'users', auth: true, fields: [{ name: 'role', type: 'text', saveToJWT: true }] },
      { slug: 'members', auth: true, fields: [] },
      {
        slug: 'pages',
        versions: { drafts: true },
        access: {
          // Readers see and change everything but a page marked secret.
          read: ({ req }) => (req.user as { role?: Role } | null)?.role === 'editor' || { secret: { not_equals: true } },
          update: ({ req }) => (req.user as { role?: Role } | null)?.role === 'editor',
        },
        fields: [{ name: 'title', type: 'text' }, { name: 'slug', type: 'text' }, { name: 'secret', type: 'checkbox' }],
      },
      { slug: 'posts', fields: [{ name: 'title', type: 'text' }, { name: 'slug', type: 'text' }] },
      ...collections,
    ],
    plugins: [pageTreePlugin({ collections: ['pages', 'posts'], ...plugin })],
  })
}

/** Sign-ins and HTTP requests through Payload's own router. */
export async function client(config: SanitizedConfig, payload: Payload) {
  const tokens: Record<string, string> = {}
  for (const [name, collection] of [['editor', 'users'], ['reader', 'users'], ['member', 'members']] as const) {
    const login = { email: `${name}@example.com`, password: 'test-password' }
    await payload.create({ overrideAccess: true, collection, data: { ...login, ...(collection === 'users' ? { role: name } : {}) } as never })
    tokens[name] = (await payload.login({ collection, data: login })).token!
  }
  return async (method: string, path: string, body?: unknown, as: keyof typeof tokens | null = 'editor') => {
    const response = await handleEndpoints({
      config,
      request: new Request(`http://localhost/api${path}`, {
        method,
        headers: { ...(as ? { Authorization: `JWT ${tokens[as]}` } : {}), 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    })
    return { status: response.status, body: await response.json().catch(() => null) }
  }
}
