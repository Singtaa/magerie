# paste: what a paste becomes (#1090)

The board's paste classifier. One snapshot of the clipboard
(`readClipboardSnapshot`) goes through `classifyPaste`, which returns every
intent the paste matches, best first: a node package, files, a table, the
image, URLs (a page, or media by extension), SVG markup, a colour, text. The
board (`node-graph/hooks/usePasteNodes.ts`) acts on the first intent it has a
handler for; the others are the alternatives a "Paste as" menu can offer.
Design and rule list: `docs/proposals/smart-paste.md`.

- `types.ts`: the shape (snapshot, intents, the spreadsheet hand-over).
- `classify.ts`: the ranked rules, URL / colour / SVG / Lottie detection,
  the decision log line (`describePaste`) and each intent's "Paste as" menu
  label (`pasteIntentLabel`).
- `table.ts`: is this a table? The rules
  (the Spreadsheet node proposal, #1088, section 6): the TSV and HTML table
  flavours, then JSON, Markdown, tab, comma, semicolon and pipe text with
  RFC 4180 quotes and a prose guard. Only a sample is split into rows; the
  Spreadsheet node parses the whole text natively.
- `snapshot.ts`: reads the clipboard bindings (`getClipboardText`,
  `getClipboardFilePaths`, `hasClipboardImage`, `getClipboardFlavors`).

Pure apart from `snapshot.ts`: no React, no document, no native state, so
`js/tests/paste-classifier.test.tsx` pins the rules as a table.

Depends on: the native clipboard contract (`magerie.d.ts`), `webvideo`
(`videoLinkOf`) and `lottie` (`isLottieJson`).
