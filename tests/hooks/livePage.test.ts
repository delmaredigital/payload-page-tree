import { expect, it } from 'vitest'
import { createBuildSlugHook } from '../../src/hooks/buildSlugFromFolder.js'

it.each([['1', ['live/address', 'draft/address']], ['2', ['draft/address']]])('adds the address of the live page only to its own draft (page %s)', async (id, expected) => {
  const hook = createBuildSlugHook({ folderSlug: 'payload-folders', folderFieldName: 'folder', segmentFieldName: 'pathSegment', pageSegmentFieldName: 'pageSegment' } as never)
  // Payload keeps the context for whatever a site's own hook saves next on the same request
  const context = { updateSlugs: true, livePage: { id: 1, slug: 'live/address' } }
  const data = await hook({
    data: {},
    originalDoc: { id, slug: 'draft/address', pageSegment: 'page', folder: null },
    operation: 'update',
    context,
    req: { context, payload: {} },
  } as never)
  expect(data).toMatchObject({ slug: 'page' })
  expect(data.slugHistory.map(({ slug }: { slug: string }) => slug)).toEqual(expected)
})
