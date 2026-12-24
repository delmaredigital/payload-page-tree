import { describe, expect, it } from 'vitest'
import { getFolderPath, urlChangeOf } from '../../src/components/urls.js'
import type { TreeNode } from '../../src/types.js'

const base = { children: [], pageCount: 0, sortOrder: 0 }
const page = (id: number, slug: string, folderId: string | null, pathSegment?: string): TreeNode => ({ ...base, id: `page-${id}`, type: 'page', name: slug, slug, folderId, pathSegment })
const folder = (id: number, pathSegment: string, folderId: string | null, children: TreeNode[] = []): TreeNode => ({ ...base, id: `folder-${id}`, type: 'folder', name: pathSegment, pathSegment, folderId, children })
const DIFFERENT = { words: 'different URLs' }
const NOW = { words: 'the URLs they have now' }
const UNSEEN = { words: "depends on a folder you can't see" }

describe('the URLs of a move', () => {
  it('knows them when the pages have the URLs that their folders give', () => {
    const legal = folder(2, 'legal', 'folder-1', [page(1, 'services/legal/fees', 'folder-2', 'fees'), folder(3, 'family', 'folder-2', [page(2, 'services/legal/family/x', 'folder-3', 'x')])])
    const tree = [folder(1, 'services', null, [legal])]
    expect(urlChangeOf(tree, legal, null, 2)).toEqual({ from: '/services/legal/...', to: '/legal/...', changes: true })
    expect(urlChangeOf(tree, legal, 'folder-1', 2)).toEqual({ from: '/services/legal/...', to: '/services/legal/...', changes: false })
  })

  it('does not claim to know the URLs of pages that this list does not show', () => {
    const legal = folder(2, 'legal', 'folder-1', [page(1, 'services/legal/fees', 'folder-2', 'fees'), page(2, 'services/legal/x', 'folder-2', 'x')])
    const tree = [folder(1, 'services', null, [legal])]
    // Three pages, but only two in this list: in another collection, or hidden
    expect(urlChangeOf(tree, legal, null, 3)).toEqual({ from: NOW, to: '/legal/...', changes: true })
    legal.children.pop()
    expect(urlChangeOf(tree, legal, null, 3).from).toEqual(NOW)
    legal.children.pop()
    expect(urlChangeOf(tree, legal, null, 3).from).toEqual(NOW)
  })

  it('shows the whole URL when there is one page', () => {
    const legal = folder(2, 'legal', null, [folder(3, 'family', 'folder-2', [page(1, 'old/fees', 'folder-3', 'fees')])])
    expect(urlChangeOf([legal], legal, null, 1)).toEqual({ from: '/old/fees', to: '/legal/family/fees', changes: true })
  })

  it('says that pages have different URLs only when they do', () => {
    const legal = folder(2, 'legal', null, [page(1, 'legal/fees', 'folder-2', 'fees'), page(2, 'services/legal/x', 'folder-2', 'x')])
    expect(urlChangeOf([legal], legal, null, 2)).toEqual({ from: DIFFERENT, to: '/legal/...', changes: true })
    expect(urlChangeOf([legal], legal, null, 5).from).toEqual(DIFFERENT)
    // A site can have built them in another way before
    legal.children = [page(1, 'a', 'folder-2', 'fees'), page(2, 'b', 'folder-2', 'x')]
    expect(urlChangeOf([legal], legal, null, 2).from).toEqual(DIFFERENT)
  })

  it('shows the URL that the pages of a moved folder kept', () => {
    const moved = folder(2, 'legal', null, [page(1, 'services/legal/fees', 'folder-2', 'fees'), page(2, 'services/legal/x', 'folder-2', 'x')])
    const tree = [folder(1, 'services', null), moved]
    expect(urlChangeOf(tree, moved, null, 2)).toEqual({ from: '/services/legal/...', to: '/legal/...', changes: true })
    // Back where they came from there is nothing to change
    expect(urlChangeOf(tree, moved, 'folder-1', 2).changes).toBe(false)
  })

  it('says so when a folder above is not in the tree', () => {
    const own = folder(2, 'legal', 'folder-99', [page(1, 'secret/legal/fees', 'folder-2', 'fees')])
    const tree = [own, page(5, 'home', null, 'home')]
    expect(getFolderPath(tree, 'folder-2')).toBeNull()
    expect(urlChangeOf(tree, own, 'folder-99', 1, 'law')).toEqual({ from: '/secret/legal/fees', to: UNSEEN, changes: true })
    const empty = folder(3, 'empty', 'folder-99')
    expect(urlChangeOf([empty], empty, null, 0)).toEqual({ from: UNSEEN, to: '/empty/...', changes: false })
    expect(urlChangeOf(tree, tree[1], 'folder-2', 1)).toEqual({ from: '/home', to: UNSEEN, changes: true })
  })

  it('uses the last part of the URL for a page without a segment, as the server does', () => {
    const old = page(1, 'contact-us', null)
    expect(urlChangeOf([folder(1, 'about', null), old], old, 'folder-1', 1).to).toBe('/about/contact-us')
  })
})
