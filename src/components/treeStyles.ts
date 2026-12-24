/** What inline styles can't do: hover, focus and narrow screens. */
export const TREE_CSS = `
.page-tree__toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-bottom: 16px; }
.page-tree__toolbar > button, .page-tree__toolbar > select, .page-tree__search input {
  box-sizing: border-box; height: 38px; padding: 0 12px; border: 1px solid var(--theme-elevation-150); border-radius: 4px;
  background: var(--theme-input-bg); color: var(--theme-elevation-800); font-size: 14px;
}
.page-tree__toolbar > button { display: flex; align-items: center; gap: 6px; font-size: 13px; cursor: pointer; }
.page-tree__toolbar > button:hover { background: var(--theme-elevation-50); }
.page-tree__toolbar > button.page-tree__primary { border-color: transparent; background: var(--theme-success-500, #22c55e); color: white; }
.page-tree__search { position: relative; flex: 1 1 200px; }
.page-tree__search input { width: 100%; padding-left: 40px; }
.page-tree__hints { display: flex; flex-wrap: wrap; gap: 4px 16px; margin-top: 12px; font-size: 12px; color: var(--theme-elevation-600); }

/* The row takes the width of the list instead of growing with a long title */
.page-tree__row { width: 0; min-width: 100%; }
.page-tree__row:hover, .page-tree__option:not(:disabled):hover { background: var(--theme-elevation-50); }
.page-tree__row[data-selected] { background: var(--theme-elevation-100); }
.page-tree [role="treeitem"]:focus-visible { outline: none; }
.page-tree [role="treeitem"]:focus-visible .page-tree__row { box-shadow: inset 0 0 0 2px var(--theme-elevation-400); }
.page-tree .page-tree__row[data-drop] { box-shadow: inset 0 0 0 2px var(--theme-success-500, #22c55e); background: var(--theme-elevation-100); }
.page-tree__title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--theme-elevation-800); text-decoration: none; }
a.page-tree__title:hover { text-decoration: underline; }
.page-tree__url { flex: 0 1 auto; max-width: 45%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: monospace; font-size: 12px; color: var(--theme-elevation-600); }
.page-tree__more { display: flex; align-items: center; justify-content: center; flex-shrink: 0; width: 28px; height: 28px; padding: 0; border: none; border-radius: 4px; background: transparent; color: var(--theme-elevation-600); cursor: pointer; }
.page-tree__more:hover { background: var(--theme-elevation-150); color: var(--theme-elevation-800); }
.page-tree__menu button { background: transparent; }
.page-tree__menu button:hover, .page-tree__menu button:focus { background: var(--theme-elevation-100); outline: none; }

@media (max-width: 768px) {
  .page-tree__url, .page-tree__wide, .page-tree__hints { display: none !important; }
  .page-tree__toolbar { gap: 8px; }
  .page-tree__toolbar > select { min-width: 0; flex: 1 1 90px; }
  .page-tree__toolbar > button { flex: 1 1 auto; justify-content: center; }
  /* Wide enough to start the second row, with the order next to it */
  .page-tree__search { order: 1; flex-basis: calc(100% - 160px); }
  .page-tree__toolbar > select.page-tree__sort { order: 2; flex: none; }
}
`.trim()
