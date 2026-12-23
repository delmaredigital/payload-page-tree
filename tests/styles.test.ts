import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { PAYLOAD_4_TOKENS_CSS } from '../src/styles/payload4Tokens.js'

it('defines every Payload 3 color the tree uses, since Payload 4 has none of them', () => {
  const dir = new URL('../src/components/', import.meta.url)
  const source = readdirSync(dir).map((file) => readFileSync(new URL(file, dir), 'utf8')).join('\n')
  const used = [...new Set(source.match(/--theme-[a-z0-9-]+/g))]
  expect(used.length).toBeGreaterThan(10)
  expect(used.filter((token) => !PAYLOAD_4_TOKENS_CSS.includes(`${token}:`))).toEqual([])
})
