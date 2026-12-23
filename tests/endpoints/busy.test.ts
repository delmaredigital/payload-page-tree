import { afterEach, expect, it, vi } from 'vitest'
import { treeFixture } from '../helpers/treeFixture.js'

afterEach(() => vi.restoreAllMocks())

it.each([['40P01', 503], ['40001', 503], ['SQLITE_BUSY', 503], ['SQLITE_BUSY_SNAPSHOT', 503], [112, 503], [251, 503], ['23505', 500], [11000, 500]])('answers a database error %s with %s', async (code, status) => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const f = treeFixture()
  // As Drizzle reports it: the query in the message, the reason in the cause
  f.update.mockRejectedValueOnce(new Error('Failed query: update "pages"', { cause: Object.assign(new Error('deadlock detected'), { code }) }))
  const response = await f.call('rename', { type: 'page', id: '1', collection: 'pages', name: 'New' })
  expect(response.status).toBe(status)
  if (status === 503) expect((await response.json()).error).toBe('Someone else changed the same pages at that moment. Please try again.')
})

// MongoDB gives up after a minute, with the same code (251) as when another change came first.
it.each([[251, 61_000, 422], [251, 2_000, 503], [290, 2_000, 422], [388, 2_000, 422], [112, 61_000, 503]])('answers MongoDB error %s after %s ms of a folder change with %s', async (code, time, status) => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const f = treeFixture()
  const now = Date.now()
  f.update.mockImplementationOnce(async () => {
    vi.spyOn(Date, 'now').mockReturnValue(now + time)
    throw Object.assign(new Error('Transaction with { txnNumber: 309 } has been aborted.'), { code })
  })
  const response = await f.call('move', { type: 'folder', id: 'leaf', newParentId: 'root', newIndex: 0, updateSlugs: true })
  expect(response.status).toBe(status)
  const { error } = await response.json()
  if (status === 422) expect(error).toBe('This folder has too many pages to change at once, so nothing was changed. Move it again with “Keep existing URL”, then choose “Regenerate URLs” in its menu.')
  else expect(error).toContain('Please try again.')
})
