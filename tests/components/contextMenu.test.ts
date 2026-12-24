import { expect, it, vi } from 'vitest'
import type { TreeNode } from '../../src/types.js'

vi.stubGlobal('React', await import('react'))
const { menuGroups } = await import('../../src/components/ContextMenu.js')

const labels = (node: Partial<TreeNode>, puckEnabled = false, singular = 'Page') =>
  menuGroups({ id: 'x', name: 'x', children: [], pageCount: 0, sortOrder: 0, type: 'page', ...node }, puckEnabled, singular)
    .flat().flatMap((item) => (item ? [item[1]] : []))

it('offers what fits the page or folder', () => {
  expect(labels({ slug: 'a', status: 'draft' })).toEqual(['Edit', 'Open in New Tab', 'View on Site', 'Copy URL', 'Duplicate', 'Rename', 'Edit URL', 'Move to...', 'Publish', 'Delete'])
  expect(labels({ status: 'published', slugHistory: [{ slug: 'b', changedAt: '' }] }, true)).toEqual(['Edit with Visual Editor', 'Edit Details', 'Open in New Tab', 'Duplicate', 'Rename', 'Edit URL', 'Move to...', 'URL History', 'Unpublish', 'Delete'])
  expect(labels({ type: 'folder' }, false, 'Post')).toEqual(['New Post', 'New Folder', 'Rename', 'Edit URL', 'Move to...', 'Regenerate URLs', 'Delete'])
})

it('offers to publish only where pages can be drafts', () => {
  expect(labels({}).filter((label) => /publish/i.test(label))).toEqual([])
})
