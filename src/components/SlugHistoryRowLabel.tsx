'use client'

import { useEffect, useState } from 'react'
import { useRowLabel } from '@payloadcms/ui'
import type { SlugHistoryEntry } from '../types.js'
import { formatDate } from './slugHistory.js'

/** A previous URL on the edit screen of a page, readable without opening its row. */
export function SlugHistoryRowLabel() {
  const { data } = useRowLabel<Partial<SlugHistoryEntry>>()
  // The server renders this too, and does not know the time zone of the reader
  const [until, setUntil] = useState('')
  useEffect(() => setUntil(data?.changedAt ? formatDate(data.changedAt) : ''), [data?.changedAt])
  return (
    <span style={{ overflowWrap: 'anywhere' }}>
      /{data?.slug}
      {until && <span style={{ color: 'var(--theme-elevation-600)' }}> until {until}</span>}
    </span>
  )
}

export default SlugHistoryRowLabel
