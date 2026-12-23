import { expect, it, vi } from 'vitest'
import { holdPage } from '../../src/utils/holdPage.js'

// Slugs, and the table names that Payload gives them
it.each([['pages', 'pages'], ['news-stories', 'news_stories'], ['newsStories', 'news_stories'], ['FAQ', 'faq'], ['FAQItems', 'f_a_q_items'], ['a_b', 'a_b']])('finds the table of %s', async (slug, key) => {
  const execute = vi.fn()
  const db = { name: 'postgres', execute, schemaName: 'my"schema', sessions: { tx: { db: 'session' } }, tableNameMap: new Map([[key, 'custom_name']]) }
  await holdPage({ transactionID: 'tx', payload: { db } } as never, slug, "o'brien")
  expect(execute).toHaveBeenCalledExactlyOnceWith({ db: 'session', raw: `select 1 from "my""schema"."custom_name" where "id" = 'o''brien' for update` })
})
