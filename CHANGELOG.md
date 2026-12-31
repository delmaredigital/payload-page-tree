# Changelog

All notable changes to this project will be documented in this file.

## [0.7.0] - 2026-12-31

### Added

- **The pages of a folder, for your site**: `getFolderPages(payload, folderId)` returns the pages in a folder in the order of the tree, for a menu or for a list of a section's pages. It reads as a visitor does: published pages only, with your access rules, and in the language you ask for. [How to use it](https://plugins.delmaredigital.com/docs/page-tree/guides/extensibility#the-pages-of-a-folder).

## [0.6.0] - 2026-12-24

**This version needs Payload 3.54.0 or later** (it was 3.40.0), or Payload 4 from 4.0.0-beta.15 as before. The order of pages and folders can only be kept from there on: before 3.50, restoring a version brought its old order back past every plugin, and before 3.54, SQL databases gave a page a new “last modified” date when only its place changed. If your site is on an older Payload, update Payload first, and then this plugin.

Run `payload generate:importmap` after updating, for the previous URLs on a page's edit screen. Without it that list still works, but its rows are numbered as before. There is no migration, and your config stays as it is.

### Changed

- **A page's title is a link**: One click opens the page for editing, and Cmd/Ctrl-click opens it in a new tab. A click anywhere else in the row still selects it. The link and the Enter key follow `getEditUrl` too; before, only the menu did.
- **One menu per row**: The “⋯” button opens the same menu as a right-click, so everything can be done on a phone or tablet. It replaces the four small icons in every row. “Expand All” and “Collapse All” are only above the tree now.
- **Quieter rows**: Only drafts are marked. Folders no longer have a gray bar with a stripe. A folder lights up when you hold something over it to drop it in.
- **New pages and folders get their name first**: “New Page” opens an empty row in the right folder. The page is created once you have typed its name, and its URL comes from that name; Escape creates nothing. Before, a page “New Page” with the URL `new-page` was there at once, and kept that URL when you renamed it.
- **Folders stay open**: Creating, duplicating, and changing or restoring a URL reloaded the whole page, which closed every folder.
- **Moves show the result**: The question whether to update the URL shows it before and after. It looks at the URLs the pages really have, and says so when the pages of a folder have different ones, when not all of them are in this list, or when the new one depends on a folder you can't see. For a folder it counts the pages of every collection, because the update changes all of them; before, a folder with only posts in it moved without a question while the tree showed pages. If the URL would stay the same, there is no question. Sites with their own `buildSlug` only see the current one.
- **Safer deletes**: Deleting a folder counts the pages of every collection in it, not only of the one on screen, because all of them are deleted. The focus starts on Cancel, so Enter alone deletes nothing.
- **On the edit screen of a page**: “Page Segment” is now called “Last Part of the URL” and comes right after the slug it belongs to, and “Slug History” is called “Previous URLs” and shows each one without opening it. The fields, their names and their data are the same.
- **In the navigation**: The link is called “Page Tree”, like the screen it opens, and stands by itself unless you set `adminView.navLabel`.
- **Plainer words**: Messages and labels say “URL” instead of “slug”, “segment” or “cascade”, and buttons name what the collection holds, such as “New Post”.
- **The order is only changed by the tree**: Saving a page or folder keeps its place, whatever `sortOrder` comes with it, because an edit screen or draft can hold an old one. Code of your own that sets `sortOrder` with `payload.update` no longer has an effect. Use the endpoints of the tree, or set it when you create the page.
- **`POST /page-tree/move`** takes `before` or `after`, the page or folder that the moved one goes next to (`{ type, id, collection }`), and puts it at the end without either. `newIndex` still works. It answers 409 when the neighbor is not in that folder anymore. `POST /page-tree/reorder` only takes whole numbers now.

### Fixed

- **Dragging into an order**: Pages and folders often went to another place than where you dropped them, or back to the old one after a reload, when you published a draft, saved an edit screen that was already open, or restored a version. They now stay where you put them, between pages and folders alike. Pages of other collections in the same folder, and those you can't see, keep their place too. Moving one page doesn't touch the others: no new versions, no new dates, and none of your hooks run on them. Copies go next to their original, also with Payload's own Duplicate, and lists of drafts have the same order.
- **Moving while others work**: The first move into a folder gives all of its pages a number, in a short step before the move itself. If someone is saving those pages for longer than about a second, such as when they publish the whole folder, the move is refused with a message to try again, and nothing has moved. On MongoDB with transactions, that first step can also make their save fail. The tree shows the folder as it is now after a move that failed.
- **Payload 3 before 3.69**: The tree screen used something that Payload only offers from 3.69.0 on, so it could not open on older versions. It now works from 3.54.0.
- **Keyboard shortcuts**: After a click or the arrow keys, F2 and Delete did nothing, and Enter renamed a page instead of opening it. They now do what the line below the tree says. Shift+F10 opens the menu, which works with the arrow keys and Escape.
- **Narrow screens**: Long titles are shortened instead of pushing the rest of the row off the screen, and dialogs fit on a phone.
- **Pages from before this plugin**: A page that had a URL but no part of its own got one from its title when it was moved with “Update URL”, such as `/about/contact` for `/contact-us`. It now keeps the last part of its URL, also when that has letters or dots that a new URL would not get, such as `About.html`.
- **Search**: A space after the words hid every result. A search that finds nothing says so instead of showing an empty box.
- **Edit URL** shows the URL before and after. For a page that kept its URL when it was moved, pressing Enter without a change gave it a new one; now only the Save button does. The dialog also no longer changes size while it looks up a folder's pages.
- **Renaming**: Switching to another window while you typed a name saved the half of it. The row now waits until you are back.
- **The breadcrumb** at the top still named the screen you came from, and nothing showed that the tree was loading.

## [0.5.1] - 2026-12-24

### Fixed

- **A page dropped on another page could end up in an unrelated folder**: The tree took every page for a folder you can drop into. Dropping a page or folder on the middle of a page, or just below one after Expand All, sent that page's number as if it were a folder's. If a folder with that number existed, the page was moved into it without a word; if not, the answer was “Folder not found”. On MongoDB, and with UUIDs, only the second could happen, because there a page and a folder never share an ID. A page is no longer a place to drop into, and the `move` endpoint refuses one that is sent as the parent. If a page is missing from its folder, search for its title in the tree and move it back; its address did not change if you chose “Keep existing URL”.
- **Old addresses after a move**: After “Update URL”, the tree showed the old address until you reloaded the page, and “Copy Slug” and “View on Site” used it. The tree now gets the new addresses from the server, and stays open where it was.
- **Number of pages in a folder**: A folder only counted the pages directly in it, until you moved something. It now counts those in its subfolders too, from the start.
- **Preview of a folder's address**: “Edit URL” on a folder inside another folder left out the folders above it, such as `/services` for `/about/services`. Only the preview was wrong, not the addresses it saved.
- **“Regenerate URLs” asks first**: It changed the address of every page in the folder at once, on the first click. It now says how many pages that concerns and waits for a yes.

## [0.5.0] - 2026-12-23

### Added

- **Payload 4, which is still a beta**: The same package now works on Payload 3 and on Payload 4, from 4.0.0-beta.15. A later beta can still change something the plugin needs, so try an update of Payload on a copy of your site first. On Payload 3 there is nothing to do when you update from 0.4: no migration, no new import map, no change to your config.
- **Folders on Payload 4**: Payload 4 removed the built-in folders this plugin extends, so there the plugin adds the folder collection itself, with the same `payload-folders` collection, fields and columns: folders, and the pages in them, keep their data. Payload 4's own folder screens work on it too. The [upgrade guide](https://plugins.delmaredigital.com/docs/page-tree/guides/payload-4) has the steps in order. Before upgrading a site to 4:
  - Run `payload generate:importmap`: the Page Tree view loads from a new entry, `@delmaredigital/payload-page-tree/rsc/payload-4`.
  - Remove `folders` from the root of your Payload config. If it has `collectionOverrides`, move them to this plugin's `customizeFolderCollection`; the plugin refuses to start until you do, because Payload 4 would ignore them.
  - Collections you put in folders yourself with `folders: true`, outside this plugin's `collections`, need Payload 4's `createFolderField({ relationTo: 'payload-folders' })` instead.
  - Folders are open only to people who can sign in to the admin panel, unless you set access in `customizeFolderCollection`. Payload 3 has the same default since 3.95; before that, any signed-in user could read and change folders, including those of other auth collections, such as customers.
  - If your pages have languages and drafts, copy their published status in the migration, as the guide shows. Otherwise every published page becomes a draft. This is how Payload 4 works, with or without this plugin.
  - Publish and Unpublish in the tree change the page in every language, as on Payload 3. Payload 4 keeps a status per language for pages with localized fields, and publishes them together only when each has its required fields. If one is missing, such as the title in Spanish, the tree says which. You can publish one language from the page's own screen.
  - With `@payloadcms/plugin-multi-tenant`, list `multiTenantPlugin()` after `pageTreePlugin()`. In the other order Payload 4 leaves folders without a tenant, open to everyone, so the plugin refuses to start.
  - In a workspace with a Payload 3 app and a Payload 4 app, each app needs its own copy of this plugin. With the wrong Payload loaded, the plugin stops the site before the database is touched.
  - Payload 4 refuses to move a folder into one of its own subfolders. Payload 3 moved the subfolder up instead.
  - Payload 4 requires Node 24.22.3 or later, Next.js 16.4.5 or later, and its own migration for SQL databases.

### Fixed

- **Renaming in another language**: With the admin set to Spanish, a new name given in the tree replaced the title in the default language, and the Spanish title stayed as it was. The name is now saved in the language the tree shows.
- **New pages and folders in another language**: With the admin set to Spanish, New Page saved its placeholder as the title in the default language. Renaming the page only changed the Spanish title, so “New Page” went public in English. The placeholder is now saved in the language the tree shows.
  - If the title is required, the tree publishes such a page only once it also has a title in the default language, and says so. You can publish one language from the page's own screen.
  - A page or folder without a name in the default language can still be moved, reordered, duplicated and unpublished in the tree, and its address can change. Before, the answer was “The following field is invalid: Title”.
- **Two changes at once on MongoDB**: On a server with transactions, MongoDB refuses the second of two changes to one page. The answer was a `500` with the database's own message. It is now a `503` that says to try again, as on Postgres. Nothing was lost before either.
- **Folders too large for MongoDB**: MongoDB stops a change that takes longer than a minute. Nothing was moved, but the message was the database's own, or said to try again, which could not help. On Payload 3 the tree could even report success. It now says that the folder has too many pages to change at once, and what to do instead.
- **A database error no longer shortens an address**: If the database failed while the plugin read a page's folders, the page was saved with an address without them, such as `/team` for `/about/team`. The change now fails with the error. `getFolderPath()` also throws such an error instead of returning an empty path; for a folder that is missing or hidden it still returns one.
- **Redirects on MongoDB with a status per language**: `getRedirectMap()` and the `redirects` endpoint found nothing when a collection keeps a status per language and its `slug` is localized, so old addresses did not redirect. The same happened with any `slug` when visitors' read rule asks for `_status: 'published'` and the list was read with `overrideAccess: false`. This concerns Payload 4 and, in earlier versions of this plugin too, Payload 3 with the experimental `localizeStatus`.
- **`getRedirectMap()` leaves your request as it was**: Called with `{ req }`, it could change the language of that request to `all`, and later reads returned every language.
- **The toolbar on a phone**: New Page was cut off at the right edge. The buttons now wrap.

## [0.4.2] - 2026-12-23

### Fixed

- **Changes in the tree keep a published page live**: When a published page also had a newer draft, reordering, renaming or moving it, changing or restoring its address, regenerating addresses, or changing the address of its folder took the page offline and put the draft's content in its place. A site that shows pages without checking their status showed the draft. Now the change is saved to the live page, which stays published with its own content, and to the draft, which stays a draft. Such a page gets two new versions per change instead of one, or one if its draft was autosaved, because that draft is changed in place. People need `update` access to both the live page and its draft; without it they get a `403` and nothing changes.
  - **Your hooks run twice for such a page**: `beforeChange`, `afterChange` and the other hooks of the collection run once for the live page, with `_status: 'published'`, and once for the draft, with `_status: 'draft'`. A hook that clears a cache can stay as it is. A hook that sends an email or a notification on every save now sends two: compare `previousDoc._status` with `doc._status`, which stay the same in both, so that it only sends when a page goes live.
  - **Finding pages that went offline this way**: They are marked Draft, but their version history has a Published version. After it is a draft version that differs from the one before it only in order, name, folder or address (an address change is also in the page's URL history, with its date). A page that was unpublished on purpose and moved later looks the same, so check before you publish. To bring the page back, restore its last Published version and check its address. The draft stays in the version history. The [documentation](https://plugins.delmaredigital.com/docs/page-tree/features/tree-view) has a script that lists the pages to check.
- **Changes at the same time**: Two quick changes to one page, by two people or two fast drags, could overlap; with a newer draft that could take the page offline. On Postgres they now take turns. Text that an editor's autosave writes meanwhile stays in the draft or, in rare cases with the first autosave of a draft, in its version history. When the database has to stop one of two changes, the answer is a `503` that says to try again, and not an SQL error. The tree also sends its own changes one at a time, in the order you made them, still shows them at once, and warns when you close the page before all of them were sent.
- **Every old address redirects**: When a draft had a different address from its live page, the live page's later addresses stopped redirecting once the draft was published. The draft now remembers them.
- **More refusals answer `403` or `404`**: Restoring an address, regenerating addresses, publishing, unpublishing and duplicating answered `500` when someone did not have the right to.
- **Redirects work on SQL databases**: `getRedirectMap()` and the `redirects` endpoint failed on Postgres and SQLite with “Cannot find field for path”, so old addresses did not redirect.
- **A redirect never hides a page or goes round in circles**: `getRedirectMap()` and the `redirects` endpoint leave out an old address that a live page has now. Before, a new page at that address was redirected away from on sites that check redirects first, and two pages that swapped addresses redirected to each other. No redirect leads to another one, and an address that several pages had is listed once: it leads to a live page if there is one, and to the last that had it. Reading the list as a user still tells nothing about pages that user may not read.
- **New folders inside a limited folder**: Creating a folder in the tree beneath one that only allows certain collections (`folderType`) failed. The new folder now allows the same collections as its parent.
- **A failed move no longer hides the item**: When a drag-and-drop move was refused, the page or folder disappeared from the tree until the page was reloaded. It now goes back to where it was, and changes made before or after it stay as they are.

### Changed

- **Payload 3.40 is the oldest version the package allows**: The plugin turns folders on with the `folders: true` option of a collection, which Payload has since 3.40.0. The package allowed any Payload 3, but on older versions pages had no folder field, and moving a page or changing its address failed.

## [0.4.1] - 2026-11-09

### Security

- **`folder-impact` requires READ on the folder**: The endpoint now checks the requesting user's READ access on `folderId` before counting. An unreadable folder returns the same `404 { error: 'Folder not found' }` as a missing one, so the descendant page count of a hidden folder is no longer exposed. The count beneath a readable folder still includes hidden pages, because the cascade has to update them.
- **`check-segment` and `create` require READ on the parent folder**: When `parentId` is given, both endpoints READ-check that folder before the trusted segment lookup. An unreadable parent returns the same `404 { error: 'Folder not found' }` as a missing one, so hidden folders can no longer be probed for their contents. Root requests are unchanged. A "segment is taken" answer beneath a readable folder remains possible, as before.
- **`move` requires READ on the destination folder**: Moving a page or folder into a `newParentId` the user can't read returns the same `404 { error: 'Folder not found' }` as a missing folder, and nothing is written. The target is still checked first, so a missing or unreadable target keeps its own 404.
- **`check-segment` requires READ on `excludeId`**: An `excludeId` naming a document the user can't read (or one that doesn't exist) returns `404 { error: 'Not found' }`, so excluding a hidden document no longer reveals whether it holds the segment. The tree only sends the record being edited, which the user can already read.

### Fixed

- **Recursive delete reports real errors**: The READ preflight now turns only access outcomes (403/404) into the `403` "unreadable documents" response. Database and other errors propagate as `500` with their message, and nothing is deleted.
- **Folder update denials return 403**: Moving or renaming a folder the user can read but not update now returns `403 { error: 'Update denied' }`, matching pages. Previously move returned `404` and rename `500`. Rename, create, `check-segment` and `folder-impact` now also pass through 403/404 statuses instead of reporting every failure as `500`.
- **Sequential folder reorder**: Folder reorder writes one folder at a time instead of running concurrent updates over the shared request, which could interleave inside a single database transaction.
- **Folder URL cascades include trashed pages**: On trash-enabled page collections, the cascade inventory, READ preflight and slug update include soft-deleted pages, so restoring one no longer brings back a stale URL. Like any other page, an unreadable trashed page refuses the folder change. Pages beneath a trashed folder are still skipped, because their path cannot be resolved through a trashed ancestor.

## [0.4.0] - 2026-11-09

### Documentation

- Documentation moved to https://plugins.delmaredigital.com/docs/page-tree. The GitHub Pages site now redirects there.

### Fixed

- **Collection READ access on tree operations**: Reads that select user-operated documents or return data to the caller (tree listings, redirects, and migration/regeneration selections) share the requesting user's `req` and enforce collection READ rules. Hidden documents stay out of these results.
- **Complete slug maintenance**: Stored slug ancestry, write-path collision checks, and cascade inventories use trusted access while retaining `req` and its transaction. Hidden ancestors remain in stored paths and hidden slug owners remain reserved. Folder URL changes require READ and UPDATE rights on every affected page; otherwise the change is refused and nothing is written within the request transaction. A READ preflight runs before the folder or any page is written, including without transactions; a later UPDATE denial requires transactions to roll back earlier writes. Server calls without a user keep full access. Cascade failures propagate instead of silently leaving stale URLs.
- **Consistent URL availability and impact counts**: `check-segment` uses the same trusted sibling probe as create/edit-url, so hidden siblings are reported as unavailable before submission. `folder-impact` uses trusted descendant counts to show the full number of pages the cascade will change, including unreadable pages and pages beneath unreadable folders. These endpoints return only availability or a count, never documents.
- **Move/reorder results reflect writes**: Missing and unreadable pages return the same generic 404; UPDATE denials after a successful READ return 403 instead of false success. The tree sends the page collection with moves. Both endpoints accept an optional validated `collection` for page operations, preserve lookup of the first existing ID for older callers, and never fall through to another collection after a READ or UPDATE denial. Empty reorder batches return 400.
- **Recursive deletion includes trash**: On trash-enabled collections, recursive folder deletion includes soft-deleted pages/folders in its trusted inventory and READ preflight, and permanently deletes them along with the rest of the subtree.
- **Atomic recursive folder deletion**: The entire subtree must pass READ checks and each deletion enforces DELETE access. A denied descendant rolls back the request transaction, preserving the subtree. Without database transactions (for example MongoDB without a replica set) the READ preflight still runs before anything is deleted, but a DELETE denied part-way cannot be rolled back.
- **Page deletion targets the selected collection**: The tree now sends the page's collection, and the delete endpoint validates it and deletes only there. Documents with the same id in another collection are preserved. Missing pages and denied deletes retain their 404/403 responses.
- **Folder cascade history reasons**: Descendant slug changes now retain the originating `move` or `edit-url` reason instead of `manual`. The URL History modal displays `edit-url` as "URL Edited". No new history enum value or database migration is needed.
- **Custom segment field names**: `segmentFieldName` and `pageSegmentFieldName` now apply consistently to create, duplicate, migrate, edit/restore URL, availability checks, folder cascades, and the tree's folder URL display and confirmation text.
- **Empty folder segments preserve ancestors**: A folder with no URL segment contributes nothing itself while descendant URLs retain the path segments of its ancestors.
- **Historical changelog version numbers**: Corrected the March `0.4.0` and `0.4.1` headings to their actual releases, `0.3.10` and `0.3.11`, restoring descending version order.

### Changed

- **Delete endpoint contract (breaking for direct API callers)**: Deleting a page now requires a `collection` query parameter naming a configured page collection. Missing or invalid collections return 400. Folder deletion keeps its existing contract.
- **Request-aware server helpers**: `getRedirectMap` and `getFolderPath` accept an optional trailing `{ req, overrideAccess }` argument. Supplying `req` enforces READ access by default; existing calls without options retain their trusted server behavior. Explicit `overrideAccess` takes precedence.
- **`BuildSlugArgs.folderPath` type**: Corrected from `string | null` to `string`, matching the existing runtime behavior: pages at root receive `''`.

## [0.3.18] - 2026-11-06

### Fixed

- **Duplicating legacy pages no longer fails with "The following field is invalid: slug" or copied array/block row ids**: Pages without a stored segment now use the last segment of their existing slug, and the copy goes through Payload's duplicate operation so row ids are regenerated and host `beforeDuplicate` hooks run. The copy starts with no URL history and picks a segment whose resulting slug is free, including with custom slug builders. The create endpoint uses the same slug-aware availability rule.

### Upgrade notes

- Duplicate now respects a collection's `disableDuplicate: true` and returns an error for it, as Payload's own duplicate does; previously the tree copied such documents anyway. With drafts enabled, the copy is made from the latest draft, and the segment and folder are read from that same version.

## [0.3.17] - 2026-09-09

### Security

- **The `/api/page-tree/*` endpoints now require authentication and enforce collection access control.** All fourteen tree endpoints (move, reorder, create, delete, duplicate, status, rename, regenerate-slugs, migrate, redirects, restore-slug, edit-url, check-segment, folder-impact) were registered as plain Payload custom endpoints with no user check, and their handlers called the Local API with Payload's default `overrideAccess: true`. Anyone who could reach the API, including unauthenticated visitors, could create, move, rename, publish and delete pages and folders regardless of the `access` rules on those collections.

  Every endpoint is now wrapped by an access gate that denies anonymous requests with `401` and denied users with `403` before any handler code runs, and every read, create, update and delete inside the handlers runs with `overrideAccess: false` as the requesting user, so collection and field access rules apply. The recursive folder delete, which previously ran outside the request entirely, now runs as the requesting user too.

### Added

- **`access` plugin option**: gate for the tree endpoints, `({ req }) => boolean | Promise<boolean>`. Defaults to any authenticated user. Use it to restrict the tree to a role, e.g. `access: ({ req }) => req.user?.role === 'admin'`. Exported alongside `withPageTreeAccess()` and `defaultPageTreeAccess` for anyone registering their own endpoints.
- **Test suite** (`pnpm test`, vitest) covering the access gate and asserting every registered endpoint is guarded. Runs in CI and gates publishing.

### Upgrade notes

- If you had non-admin users who relied on the tree, they now need `create`/`update`/`delete` access on your page collections and the folders collection. That is the intended behavior: the tree no longer has more power than the REST API.

## [0.3.16] - 2026-06-06

### Fixed

- **Duplicating a page with `slugHistory` no longer fails** (#4): The duplicate handler shallow-copied the source document into `payload.create()`, including `slugHistory` array rows that carry Payload-generated row `id`s. Payload rejected those nested ids with `The following field is invalid: id`. `slugHistory` is now stripped before duplication — the new page correctly starts with no prior URL history. Thanks to @superxiao for the report.

## [0.3.15] - 2026-06-06

### Fixed

- **`adminView.navLabel` and `adminView.path` are now respected**: `PageTreeNavLink` hardcoded its nav-group label ("Page Tree") and its href (`/page-tree`), so the `navLabel` option (declared in the type but never wired up) had no effect, and setting a custom `adminView.path` produced a broken sidebar link that still pointed at `/page-tree`. Both values are now passed to the nav link as `clientProps`; defaults preserve existing behavior. Follow-on to the 0.3.14 #3 custom-admin-route fix.

## [0.3.14] - 2026-04-16

### Fixed

- **Folder Edit URL no longer deadlocks on Postgres** (#2): The `cascadeSlugUpdates` afterChange hook now passes `req` through to its internal `find` and `update` calls. Previously those operations ran on a separate connection from the outer folder update's transaction, causing Postgres to deadlock on the locked folder row whenever the folder had child pages. The outer transaction would then roll back — the folder name appeared to persist briefly but child page slugs never updated. All nested payload operations inside the cascade now share the request transaction.
- **Custom admin routes are respected** (#3): The "Manage Pages" nav link and the context-menu "Edit in Payload" action previously hardcoded `/admin`, breaking anyone who set a custom `routes.admin` in their Payload config. The nav link now reads the admin route from `useConfig()`, and the context-menu action uses the `adminRoute` already plumbed through `PageTreeClient`.

Thanks to @superxiao for both reports.

## [0.3.13] - 2026-04-08

### Changed

- **Title and URL are now independent**: Renaming a page or folder display name no longer touches the URL segment. Previously, folder rename via the tree could cascade slug updates to all nested pages, and duplicate page/folder titles in the same parent were blocked. The new rule: display fields (`title`, `name`) and URL segments (`pageSegment`, `pathSegment`) are fully independent after create. To change a URL segment, use the **Edit URL** action explicitly.
- **Folder rename no longer prompts**: The "Keep URLs / Update URLs" confirmation that appeared when renaming a folder with children has been removed. Folder rename now just renames — it never touches child page slugs. If you want to change a folder's URL segment and cascade to children, use **Edit URL** on the folder instead (which has its own explicit confirmation with type-to-confirm safety gate).
- **Duplicate page behavior**: Duplicating a page still appends "(copy)" / "(copy 2)" to the title, but the new page's URL segment now auto-increments independently (`thank-you`, `thank-you-2`, `thank-you-3`) instead of being derived from the mangled title (`thank-you-copy`).
- **Create allows duplicate titles**: Creating a new page or folder with a title that already exists in the same parent is now allowed. The display name is kept as-is; only the URL segment is auto-disambiguated. The success toast surfaces the resolved URL when a collision is resolved.

### Added

- **Live URL availability check in Edit URL modal**: As you type a new URL segment, the modal performs a debounced server-side check (300ms) and shows a green "Available" or red "URL is already in use" indicator. The Save button is disabled until a valid, available segment is entered. Closes a data-integrity hole where duplicate segments could previously be saved silently.
- **Folder cascade safety gate**: Editing a folder's URL segment (via Edit URL) or moving a folder with children while choosing "Update URLs" now requires a type-to-confirm step. The modal shows the exact number of child pages affected and requires the user to type the new pathSegment to proceed. Applies to both single and bulk folder moves. Prevents accidental cascading URL rewrites.
- **Two new API endpoints**:
  - `GET /api/page-tree/check-segment` — lightweight availability lookup backing the live check in the Edit URL modal.
  - `GET /api/page-tree/folder-impact?folderId=X` — returns the count of pages whose slugs would be rewritten if the folder's URL segment changed.
- **New `'edit-url'` value in `SlugChangeReason`**: Slug history entries created via the Edit URL modal now use this reason instead of `'rename'`. Existing history entries are unchanged.

### Fixed

- **Renaming a page no longer changes its URL**: The rename endpoint previously had a code path that could rewrite `pageSegment` as a side effect of renaming. This was gated behind a flag the client never set, but the capability existed as a foot-gun. It has been removed entirely. Rename is now strictly a display-field-only write.
- **`countDescendantPages` no longer swallows errors**: If a per-collection query fails, the error now propagates to the endpoint (which returns 500) and the modal refuses to proceed, rather than silently undercounting and misleading the user about cascade impact.

### Removed

- **`generateUniqueName` internal helper**: Replaced by the new `src/utils/segments.ts` module which owns all segment availability and auto-increment logic (`findAvailableSegment`, `isSegmentAvailable`, `countDescendantPages`). This is an internal refactor and does not affect the plugin's public API.
- **`updateSlugs` parameter from rename request body**: Previously optional and unused by the tree UI. External callers (if any) that were passing this field will have it silently ignored.

**Migration required for Postgres users:** Adding `'edit-url'` to the slug history `reason` field enum IS a schema change at the database level. Postgres consumers must generate and run a migration before using this version:

```bash
pnpm payload migrate:create
pnpm payload migrate
```

The generated migration will look approximately like:

```ts
import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-vercel-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_pages_slug_history_reason" ADD VALUE 'edit-url';
    ALTER TYPE "public"."enum__pages_v_version_slug_history_reason" ADD VALUE 'edit-url';
  `)
}
```

(Adjust the enum type names to match your collection slugs if they're not named `pages`.) MongoDB and SQLite users do not need a migration — those adapters handle enum-shaped fields as flexible strings. **No data migration is required for any adapter.** Existing slug history entries with `reason: 'rename'` remain valid.

Apologies for the oversight — the initial release of `0.3.13` documented this as "no migrations required", which was incorrect for Postgres. The package code is correct; only the documentation was wrong.

---

## [0.3.12] - 2026-03-20

### Fixed

- **"Keep existing URL" ignored on move**: Choosing "Keep existing URL" when moving a page or folder still regenerated the slug. The hook now uses strict equality (`=== false`) to distinguish an explicit "don't update" from the default unset state.
- **Slug loses folder path when editing pageSegment in admin UI**: Editing the `pageSegment` field through Payload's admin panel produced a slug with no folder prefix (e.g. `complete` instead of `registration/complete`). The hook now treats `data.folder=null` from admin form serialization as unchanged, only accepting null as an intentional "move to root" during tree operations.
- **pageSegment overwritten with slugified title during moves**: Moving a page could replace its `pageSegment` with `slugify(title)` if the segment field was empty-string or null (rather than undefined). The fallback now uses a loose check and restricts auto-generation from title to `create` operations only.

---

## [0.3.11] - 2026-03-18

### Fixed

- **Folder rename now updates pathSegment**: Renaming a folder correctly updates its URL segment to match the new name. Previously, the folder's `pathSegment` was only updated when "Update URLs" was explicitly chosen, leaving the slug out of sync with the folder name.
- **Context menu viewport overflow**: Right-click context menu now repositions to stay within the viewport when opened near the bottom or right edge of the screen.

### Added

- **Rename confirmation for folders with children**: Renaming a folder that contains pages now prompts whether to update child page URLs or keep them unchanged, preventing accidental URL changes.

---

## [0.3.10] - 2026-03-03

### Added

- **`buildSlug` callback**: Optional custom slug builder function that replaces the default `folderPath/pageSegment` concatenation. Use this when you want flat slugs (tree is organizational only), random IDs, or any custom slug pattern. ([#1](https://github.com/delmaredigital/payload-page-tree/issues/1))

```ts
pageTreePlugin({
  // Flat slugs — ignore folder hierarchy
  buildSlug: ({ pageSegment }) => pageSegment,

  // Random IDs
  buildSlug: ({ doc }) => doc.customId as string || nanoid(),
})
```

This is a fully additive, non-breaking change. Existing configurations work identically without any modifications.

---

## [0.3.8] - 2026-01-28

### Fixed

#### Reduced Published Package Size

Disabled source maps (`.js.map`) and declaration maps (`.d.ts.map`) from the published package. These files doubled the unpacked size and served no purpose since source files are no longer included in the package.

#### Package Exports Pointing to Source Files

Fixed issue where the published package's `exports` field pointed to TypeScript source files (`src/`) instead of compiled JavaScript (`dist/`). This caused "Unknown module type" errors with Turbopack. Changed to point `exports` directly to `dist/`.

---

## [0.3.7] - 2026-01-28

### Changed

#### Build System Migration to SWC

Migrated from pure TypeScript compilation to SWC for faster builds:

- **Build time**: Significantly faster compilation (~85ms vs several seconds with tsc)
- **TypeScript**: Now only emits declaration files (`.d.ts`)

Build commands remain the same:
```bash
pnpm build      # Full build (SWC + types)
pnpm dev        # Watch mode with SWC
```

---

## [0.3.6] - 2026-01-24

### Added

- **`customizeFolderCollection` option**: Callback to customize the folders collection with custom fields, access control, or hooks. Enables organization scoping for multi-tenant apps without coupling the plugin to any specific auth system.

### Fixed

- **Multi-tenant access control**: Tree view now correctly applies access control - passes `req` to all Local API calls and sets `overrideAccess: false` on queries. Previously, users could see pages from all organizations.
- **API endpoint access control**: All tree operation endpoints (move, reorder, create, delete, duplicate, etc.) now pass `req` to respect collection access rules.

---

## [0.3.0] - 2026-01-14

### Added

- **Multi-select drag-and-drop**: Select multiple items with Cmd/Ctrl+click, then drag to move all at once
- **Bulk URL confirmation**: When moving multiple items that need URL updates, "Update All URLs" / "Keep All URLs" buttons for batch confirmation
- **"Move to..." action**: Right-click context menu option to select destination folder without dragging - useful for large trees
- **Sorting options**: Sort tree by name (A-Z, Z-A), slug, or status (published first). Drag-drop is disabled while sorting is active
- **Folder select modal**: New modal component (`FolderSelectModal`) for selecting destination folders with expandable tree view

### Changed

- **Tree node layout**: Restructured with fixed-width columns for consistent alignment (slug: 180px, status: 70px, actions: 88px)
- **Always-visible actions**: Action buttons (edit, copy, view, delete) now always visible at reduced opacity instead of appearing on hover
- **Nav link grouping**: Page Tree nav link now uses `NavGroup` wrapper with "Manage Pages" label

### Fixed

- **Folder deletion**: Fixed bug where deleting folders returned success but didn't actually delete
- **Delete performance**: Optimized recursive delete with parallel batch operations to avoid database transaction timeouts
- **Page not found handling**: Delete endpoint now returns proper 404 when page isn't found in any collection

---

## [0.2.0] - 2026-01-13

### Added

- **URL history tracking**: Automatic audit trail of previous URLs stored in `slugHistory` field (max 20 entries)
- **Redirects endpoint**: `GET /api/page-tree/redirects?collection=pages` returns old→new URL mappings for redirect setup
- **Restore previous URL**: "URL History" context menu action shows previous URLs with ability to restore any of them
- **Collection-aware tree view**: Dropdown selector to switch between configured collections (Pages, Posts, etc.)
- **URL preservation on move**: When moving folders, users can choose to keep existing URLs or update them
- **Regenerate URLs action**: Right-click a folder to regenerate slugs for all nested pages
- **Migration endpoint**: `/api/page-tree/migrate` to batch-update slugs for existing content
- **Admin view configuration**: Options to enable/disable tree view and customize its path
- **Custom edit URLs**: `getEditUrl` prop on `PageTreeClient` for integrating with visual editors
- **Exported utilities**: `buildTreeStructure` function for building tree data in custom components
- **Default theme CSS**: Import `@delmaredigital/payload-page-tree/theme.css` when using outside Payload admin
- **Auto-detect collections**: Plugin now automatically filters to only collections that exist in your config
- **Folder visual distinction**: Folders now have subtle background and left border to differentiate from pages

### Changed

- **Default collections**: Changed from `['pages']` to `['pages', 'posts']` to match common Payload setups
- **Slug preservation**: Existing pages keep their slugs on update unless explicitly regenerated
- **pathSegment field**: Now optional (was incorrectly marked as required), preventing schema conflicts on existing projects

### Fixed

- Schema push errors when adding plugin to existing projects with folder data
- Slug regeneration no longer triggers unexpectedly on page updates
