import { expect, it, vi } from 'vitest'
import * as React from 'react'
import type { TreeNode } from '../../src/types.js'

const hooks = vi.hoisted(() => ({ values: [] as any[], index: 0 }))
vi.mock('react', async (original) => ({
  ...await original<typeof import('react')>(),
  useState: (initial: any) => {
    const index = hooks.index++
    if (!(index in hooks.values)) hooks.values[index] = initial
    return [hooks.values[index], (next: any) => { hooks.values[index] = typeof next === 'function' ? next(hooks.values[index]) : next }]
  },
  useEffect: (fn: any, deps?: any[]) => {
    const index = hooks.index++
    if (hooks.values[index] && deps?.every((dep, i) => dep === hooks.values[index][i])) return
    hooks.values[index] = deps ?? []
    fn()
  },
  useId: () => 'id',
  useRef: (initial: any) => (hooks.values[hooks.index++] ??= { current: initial }),
}))
vi.stubGlobal('React', React)
const { EditUrlModal } = await import('../../src/components/EditUrlModal.js')

const find = (root: any, matches: (element: any) => boolean): any => {
  if (root?.props && matches(root)) return root
  for (const child of React.Children.toArray(root?.props?.children)) {
    const found = find(child, matches)
    if (found) return found
  }
}

/** The dialog for a page from before the plugin, whose last part would be stored in another way. */
function open(node: Partial<TreeNode> = {}) {
  hooks.values = []
  const page = { id: 'page-1', rawId: '1', type: 'page', collection: 'pages', name: 'About', slug: 'About.html', children: [], pageCount: 0, sortOrder: 0, ...node } as TreeNode
  const onSave = vi.fn(async () => {})
  const render = (current = page): any => {
    hooks.index = 0
    return EditUrlModal({ isOpen: true, node: current, parentId: null, apiCall: async () => ({ available: true }), onSave, onCancel: () => {}, change: (segment) => ({ from: `/${page.slug}`, to: `/${segment}`, changes: true }) })
  }
  render()
  const input = (current?: TreeNode) => find(render(current), ({ props }) => props.id === 'idsegment').props
  return { page, onSave, render, input, enter: () => input().onKeyDown({ key: 'Enter' }) }
}

it.each(['About.html', 'über-uns', 'about'])('saves nothing on Enter without a change (%s)', (slug) => {
  const { onSave, input, enter } = open({ slug })
  expect(input().value).toBe(slug)
  enter()
  input().onBlur()
  expect(input().value).toBe(slug)
  enter()
  expect(onSave).not.toHaveBeenCalled()
})

it('keeps what was typed when the tree is loaded again meanwhile', () => {
  const { page, input } = open()
  input().onChange({ target: { value: 'team' } })
  expect(input({ ...page, slug: 'other' }).value).toBe('team')
})
