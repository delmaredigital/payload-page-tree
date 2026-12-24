import { describe, expect, it } from 'vitest'
import { getFolderPath, urlChangeOf } from '../../src/components/urls.js'
import type { TreeNode } from '../../src/types.js'

const base = { children: [], pageCount: 0, sortOrder: 0 }
const page = (id: number, slug: string, folderId: string | null, pathSegment?: string): TreeNode => ({ ...base, id: `page-${id}`, type: 'page', name: slug, slug, folderId, pathSegment })
const folder = (id: number, pathSegment: string, folderId: string | null, children: TreeNode[] = []): TreeNode => ({ ...base, id: `folder-${id}`, type: 'folder', name: pathSegment, pathSegment, folderId, children })
const DIFFERENT = { words: 'different URLs' }
const UNSEEN = { words: "depends on a folder you can't see" }

describe('the URLs of a move', () => {
  it('knows them when the pages have the URLs that their folders give', () => {
    const legal = folder(2, 'legal', 'folder-1', [page(1, 'services/legal/fees', 'folder-2', 'fees'), folder(3, 'family', 'folder-2', [page(2, 'services/legal/family/x', 'folder-3', 'x')])])
    const tree = [folder(1, 'services', null, [legal])]
    expect(urlChangeOf(tree, legal, null, 2)).toEqual({ from: '/services/legal/...', to: '/legal/...', changes: true })
    expect(urlChangeOf(tree, legal, 'folder-1', 2)).toEqual({ from: '/services/legal/...', to: '/services/legal/...', changes: false })
    // Three pages, but only two in this list
    expect(urlChangeOf(tree, legal, 'folder-1', 3)).toEqual({ from: DIFFERENT, to: '/services/legal/...', changes: true })
  })

  it('does not claim the URL of a folder whose pages kept another one', () => {
    const moved = folder(2, 'legal', null, [page(1, 'services/legal/fees', 'folder-2', 'fees')])
    const tree = [folder(1, 'services', null), moved]
    expect(urlChangeOf(tree, moved, null, 1)).toEqual({ from: DIFFERENT, to: '/legal/...', changes: true })
    // Back where they came from there is nothing to change
    expect(urlChangeOf(tree, moved, 'folder-1', 1).changes).toBe(false)
  })

  it('says so when a folder above is not in the tree', () => {
    const own = folder(2, 'legal', 'folder-99', [page(1, 'secret/legal/fees', 'folder-2', 'fees')])
    const tree = [own, page(5, 'home', null, 'home')]
    expect(getFolderPath(tree, 'folder-2')).toBeNull()
    expect(urlChangeOf(tree, own, 'folder-99', 1, 'law')).toEqual({ from: DIFFERENT, to: UNSEEN, changes: true })
    expect(urlChangeOf(tree, tree[1], 'folder-2', 1)).toEqual({ from: '/home', to: UNSEEN, changes: true })
  })

  it('uses the last part of the URL for a page without a segment, as the server does', () => {
    const old = page(1, 'contact-us', null)
    expect(urlChangeOf([folder(1, 'about', null), old], old, 'folder-1', 1).to).toBe('/about/contact-us')
  })
})
