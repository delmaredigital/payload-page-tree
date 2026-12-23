// @ts-ignore -- only Payload 4 exports it here; see PageTreeView.payload3.tsx
import { DefaultTemplate } from '@payloadcms/ui/rsc'
import { renderPageTreeView, type AdminTemplate, type PageTreeViewProps } from './PageTreeView.js'
import { PAYLOAD_4_TOKENS_CSS } from '../styles/payload4Tokens.js'

export async function PageTreeView(props: PageTreeViewProps) {
  return (
    <>
      <style>{PAYLOAD_4_TOKENS_CSS}</style>
      {await renderPageTreeView(props, DefaultTemplate as AdminTemplate)}
    </>
  )
}

export default PageTreeView
