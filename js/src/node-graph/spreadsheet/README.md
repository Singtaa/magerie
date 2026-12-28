# node-graph/spreadsheet/

The Spreadsheet node's body (#1088). `SpreadsheetNode.tsx` puts the native
grid (`spreadsheet/SpreadsheetGrid`) in node chrome: a formula bar, the
title pill, the resize handle (user-sized, a floor like Image), the Sheets /
Excel pointer and keys, and the in-cell editor. Each edit is one undo step
(`commitSheetChange`, `spreadsheet/sheetHistory.ts`).

- **Workbook:** one per node from `sheet/sheetDirectory.ts`, not tied to
  the mount, so a remount or an undone delete finds it again.
- **Pointer:** two-click, as the Terminal. Unselected, the grid is hit-test
  transparent (a click selects the node, a drag moves it); selected, a press
  selects a cell (Shift extends), a header its row or column, the corner the
  sheet, and a drag extends. A selection or fill-handle drag held past the
  cells scrolls toward the pointer, faster the farther past (a timer that
  runs only while it is past an edge; a header drag scrolls its own axis).
  Under a paint tool it registers no press handler (#912).
- **Keys:** as the sole selection the grid takes focus, and while it has it
  the text-input flag holds the board's single-key tools off, so every key
  reaches the grid: arrows, Shift to extend, Cmd (Ctrl) to the data's edge,
  Page keys. Cmd+Z / Cmd+Shift+Z run the app's undo and redo.
- **Editing:** a character replaces the active cell, Enter or F2 or a double
  press edits what it holds, in a `TextInput` over the cell; Enter writes it
  and moves down (Shift up), Tab right (Shift left), Escape cancels, a press
  elsewhere writes it. Delete and Backspace clear the selection. The formula
  bar shows the active cell's address and what was typed in it.
- **Undo:** `commitSheetChange` makes the change and appends one
  `sheet-edit` action in the node's scope whose revert is the workbook's undo
  and whose redo its redo, so the workbook's history and the ActionLog move
  together (only an action calls them). It finds the workbook by node id when
  it runs, so it survives a board remount (#823).
- **Scroll:** smooth, by the points a trackpad sends (with its momentum),
  part rows and columns included, as Numbers and Excel on the Mac
  (`magerie.sheet.scrollBy`); a mouse wheel's notch (the event's `wheel`)
  moves three rows. The engine keeps the part-track offset beside IronCalc's
  whole top row and left column, so its navigation still scrolls whole
  tracks and an arrow onto a part-hidden top row shows all of it.
- **Menus:** a right-click on the grid (`sheetMenu.ts`) first selects what it
  hit unless that lies in the selection, then offers cut, copy, paste,
  inserting rows or columns on either side, deleting them and clearing;
  one on a tab (`SheetTabs.tsx`) offers rename and delete. The menu opens
  through the app's `ContextMenuProvider`; each change is one undo step.
- **Formatting:** the cell menu starts with a Format part
  (`sheetFormatMenu.tsx`): chip rows for bold, italic and underline beside
  the alignment, text colour and fill, the number format as a sample
  opening a submenu of samples, then Merge cells (Unmerge cells on a
  merged one; none on whole rows or columns). The chips the active cell
  has are ringed; each choice styles the selection
  (`setRangeStyle`). A colour row's "…" opens the app's colour picker
  through `useAppOverlay`. Bold, italic, underline and four number formats
  are also on keys. Nothing formatting sits on the node itself.
- **Markdown:** the cell editor opens on the cell's rich text as Markdown
  (`magerie.sheet.editText`) and commits through `setEditText`, which reads
  the marks back as the cell's runs; the bar above the grid shows the same
  text. Cmd+B / I / U while editing wrap or unwrap the selected words
  (`markdownKeys.ts`, pure). A selected cell's links show as chips under it
  (`cellLinks`) that open them; Cmd/Ctrl+click is left to the selection.
- **Several ranges:** Cmd/Ctrl+press adds a cell, a row or a column
  (`magerie.sheet.addRange`; the drag after it grows it), and
  `sheetRange.onEachRange` runs a style, a format key or Clear on every
  range as one undo step. A copy of ranges sharing rows or columns joins
  them (the engine); any other copy, or a cut, takes the last range and
  shows a toast in the bar. Merge and the fill handle need one range;
  insert and delete act on the active one.
- **Line breaks:** the cell editor is multiline with `newlineOnAltEnter`:
  Option+Enter (Alt+Enter on Windows) breaks the line, Enter still keeps
  the edit, and the field grows a line at a time (`editorLines`: the grid's first line, stride and margin, and where the grid starts the cell's text, `textTop`, so its lines sit where the cell draws them). The
  bar above the grid stays one line and shows a break as ↵. The grid
  draws and fits the lines natively (engine README).
- **Shapes:** `sheetRange.ts` holds the sheet's last row and column and
  which whole rows or columns a selection covers; `sheetPaste.ts` picks the
  clipboard flavour a paste imports.

The selection and scroll live in the workbook, so none of this renders React.

## Dependencies

`spreadsheet` (grid, workbooks), node-graph's shell hooks (`useNodeShell`,
`useResize`), `keybindings` (text-input flag), `commands` (undo, redo),
`components` (context menu, colour picker, app overlay), `paste` (the
table readers).
