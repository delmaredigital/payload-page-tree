/**
 * In an npm workspace with a Payload 3 app and a Payload 4 app, a shared copy of
 * this plugin loads the Payload next to it, which for one of the apps is the
 * wrong one. Folders would then be set up for the other major.
 */
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { getPayload } from 'payload'
import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.doUnmock('payload')
  vi.resetModules()
})

it('stops before the database is touched when the plugin loaded another Payload than the site', async () => {
  vi.resetModules()
  vi.doMock('payload', async (original) => ({
    ...(await original<object>()),
    // What tells the majors apart: give the plugin the other one's answer.
    createFolderField:
      process.env.PAYLOAD_MAJOR === '4'
        ? undefined
        : ({ relationTo }: { relationTo: string }) => ({ name: `_h_${relationTo}`, type: 'relationship', relationTo }),
  }))
  const { siteConfig } = await import('./site.js')
  const file = join(mkdtempSync(join(tmpdir(), 'page-tree-mismatch-')), 'site.db')
  const config = await siteConfig({ db: sqliteAdapter({ client: { url: `file:${file}` } }) })
  const outcome = await getPayload({ config, key: 'mismatch' }).then(() => 'started', String)
  expect(outcome).toContain('another version of Payload')
  expect(existsSync(file)).toBe(false)
})
