'use client'

import { Link, NavGroup, useConfig } from '@payloadcms/ui'

export interface PageTreeNavLinkProps {
  /** Label of a navigation group for the link. Without one the link stands by itself. */
  navLabel?: string
  /** Admin-relative path of the Page Tree view. @default '/page-tree' */
  viewPath?: string
}

export function PageTreeNavLink({ navLabel, viewPath = '/page-tree' }: PageTreeNavLinkProps = {}) {
  const { config } = useConfig()
  const adminRoute = config?.routes?.admin || '/admin'
  // Payload's own link, which shows its progress bar while the tree loads
  const link = (
    <Link href={`${adminRoute}${viewPath}`} className="nav__link" id="nav-page-tree">
      <span className="nav__link-label">Page Tree</span>
    </Link>
  )

  return navLabel ? <NavGroup label={navLabel}>{link}</NavGroup> : link
}

export default PageTreeNavLink
