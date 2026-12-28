# editor3d/

Pieces the 3D editors share (the Scene node design, section 11, on Mac
003's scene branch): the Mesh editor's parts and the Scene editor's nodes. Tier 7, a
feature. Depends on `components/`, `theme/` and `voice/` only; it knows nothing of
meshes or scenes.

## Voice Notes

`useVoiceSurface(options)` (`voiceSurface.ts`): while the editor is mounted, a
Voice Note's acts and strokes in there are its own (`voice/`'s
`setVoiceSurface`, docs/design/voice-notes.md 10.2i). The editor gives its
node, its name, the tool in hand, its panes and, when it can name what is under
a stroke, `pick`. It puts the handlers returned on its views and on the
laser's overlay, whose events reach nothing under it.

## View menu

`viewMenuItems(view)` (`viewMenu.ts`): Front 1, Side 3, Top 7, Flat 5, the
rows the 3D, Skeleton and Scene editors open on backtick (the number row is
the Action Bar's there; the digits pick inside the open menu).

## Hierarchy panel

`HierarchyPanel` (`HierarchyPanel.tsx`, its rows `HierarchyRow.tsx`, the pure
tree `hierarchyTree.ts`, public types `types.ts`) shows the caller's items
(`HierarchyItem`: key, name, folder path, count text, optional detail) as a
tree. At each level the items come first, then the folders in the order
their first item comes. A folder's row stands for everything under it: its
eye, lock, lit state and `shown/total` count cover them all.

The caller owns the data and answers through `onAction` (`HierarchyAction`):

- `eye`: one change for a click, a drag down the eyes (every row crossed,
  painted one way) or an Alt-click solo (only that row shown; again, every
  item). Apply it as one undo step.
- `select` (click, `shift` for Shift-click) and `hover`, with the row's keys.
- `lock`, `rename`, `menu`, `move` (a drag of the grip; `moveResult` says the
  new order and folders). Return true for an accepted `rename` or `move` of
  a folder and the panel's folds follow it.

The panel owns the search (by name, folder or detail) and the folds (kept
under `foldMemory` while the app runs). `shown(key)` and `lit(key)` come from
the caller each render. `readOnly` drops the grip, lock, rename and row menu;
eyes, select, hover, search and fold still work. `eyes={false}` drops the
eye column, and the header counts the items ("4 parts"); a read-only row's
name is `-name-<key>-text`. `renameRequest` opens a
row's rename (a folder's opens it). `detail` (the selected item's inspector)
and `footer` sit below the rows, each behind a line, the rows taking what
is left; the footer's buttons are `HierarchyBarButton`s (an icon, its tooltip id, a
press that gets the button's top left for a menu opening upward). Test ids: the shell's are `${testID}-panel`, `-title`, `-shown`,
`-search`, `-rows`, `-list`, `-none`, `-no-match`; a row's are
`${rowTestID}-${itemWord}-<key>` (`-eye-`, `-name-`, `-rename-`, `-detail-`,
and `-count`, `-lock`, `-grip` after the key), and a folder's
`${rowTestID}-group-<path>` (`-fold`, `-name`, `-count`, `-lock`) and
`${rowTestID}-group-eye-<path>`.

`HierarchyDock` places it at an editor's right, `HIERARCHY_PANEL_WIDTH` wide.

Usage: `mesh-editor/MeshPartsPanel.tsx` is the mesh adapter (parts as items,
its op calls behind the actions, its buttons in the footer).

Tests: `js/tests/mesh-editor-parts.test.tsx` (through the Mesh editor) and
`js/tests/hierarchy-panel.test.tsx` (the read-only switch on made items).
