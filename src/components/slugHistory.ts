export function formatDate(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function formatReason(reason?: string): string {
  switch (reason) {
    case 'move':
      return 'Moved'
    case 'rename':
      return 'Renamed'
    case 'regenerate':
      return 'Regenerated'
    case 'restore':
      return 'Restored'
    case 'edit-url':
      return 'URL Edited'
    default:
      return 'Changed'
  }
}
