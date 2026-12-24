import type { Config, Field } from 'payload'
import { expect, it } from 'vitest'
import { pageTreePlugin } from '../../src/index.js'

const namesOf = (fields: Field[]) => {
  const config = pageTreePlugin({ collections: ['pages'] })({ collections: [{ slug: 'pages', fields }] } as unknown as Config)
  return (config as Config).collections!.find(({ slug }) => slug === 'pages')!.fields.flatMap((field) => ('name' in field ? [field.name] : []))
    .filter((name) => !/folder/i.test(name))
}

it('puts the part of the URL people can change right after the slug it makes', () => {
  const field = (name: string): Field => ({ name, type: 'text' })
  expect(namesOf([field('title'), field('slug'), field('seo')])).toEqual(['title', 'slug', 'pageSegment', 'seo', 'sortOrder', 'slugHistory'])
  expect(namesOf([field('title')])).toEqual(['title', 'pageSegment', 'sortOrder', 'slugHistory'])
})
