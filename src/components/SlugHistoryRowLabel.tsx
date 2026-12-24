'use client'

import { useRowLabel } from '@payloadcms/ui'
import type { SlugHistoryEntry } from '../types.js'
import { formatDate } from './slugHistory.js'

/** A previous URL on the edit screen of a page, readable without opening its row. */
export function SlugHistoryRowLabel() {
  const { data } = useRowLabel<Partial<SlugHistoryEntry>>()
  return (
    <span style={{ overflowWrap: 'anywhere' }}>
      /{data?.slug}
      {data?.changedAt && <span style={{ color: 'var(--theme-elevation-600)' }}> until {formatDate(data.changedAt)}</span>}
    </span>
  )
}

export default SlugHistoryRowLabel
