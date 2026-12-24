import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// `pnpm test:payload-4` runs the same tests against the copy of Payload 4 in compat/, and
// `pnpm test:payload-3-minimum` against the oldest Payload 3 this plugin takes, which it installs there.
const copy = process.env.PAYLOAD_MAJOR === '4' ? 'payload-4' : process.env.PAYLOAD_MAJOR === '3-minimum' ? 'payload-3-minimum' : undefined
const compat = (name: string) => fileURLToPath(new URL(`./compat/${copy}/node_modules/${name}`, import.meta.url))
const alias =
  copy
    ? ['payload', '@payloadcms/db-sqlite', '@payloadcms/db-postgres', '@payloadcms/db-mongodb', '@payloadcms/plugin-multi-tenant'].map((name) => ({ find: new RegExp(`^${name}$`), replacement: compat(name) }))
    : []

export default defineConfig({
  resolve: { alias },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
})
