// @ts-ignore -- only Payload 3 has this entry; see PageTreeView.payload4.tsx
import { DefaultTemplate } from '@payloadcms/next/templates'
import { renderPageTreeView, type AdminTemplate, type PageTreeViewProps } from './PageTreeView.js'

export async function PageTreeView(props: PageTreeViewProps) {
  return renderPageTreeView(props, DefaultTemplate as AdminTemplate)
}

export default PageTreeView
