import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// `pnpm test:payload-4` runs the same tests against the copy of Payload 4 in compat/.
const compat = (name: string) => fileURLToPath(new URL(`./compat/payload-4/node_modules/${name}`, import.meta.url))
const alias =
  process.env.PAYLOAD_MAJOR === '4'
    ? ['payload', '@payloadcms/db-sqlite', '@payloadcms/db-postgres', '@payloadcms/db-mongodb', '@payloadcms/plugin-multi-tenant'].map((name) => ({ find: new RegExp(`^${name}$`), replacement: compat(name) }))
    : []

export default defineConfig({
  resolve: { alias },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
})
