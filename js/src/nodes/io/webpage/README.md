# Webpage node (#1089)

A read-only render of a URL at the node's size: the page lays out at the
node's width in CSS pixels, so a narrow node shows the phone layout. The
board's body for it (`node-graph`) asks `magerie.webpage.render` for a PNG
when the URL changes, a resize settles or Refresh is pressed, embeds it
through staging (`embedGeneratedFile`), and records it in the `render`
param (the asset, the address and size it shows, when, the page title, and
the latest error), written quietly: no undo entry, but it dirties the
document. The executor only shows that render on its `out-image` port.

Opening a document never fetches: the saved render is what shows until
Refresh. Refresh is also the node's Cmd+R (`keys.ts`) and the board's
Refresh Web Pages (every Webpage node with an address). The one page drawn
without a click is an address the person just pasted (an ask held in the
session, `node-graph/startAsks.ts`, never a param), so no node that arrives
as saved data fetches, whatever its params say (#1384).

The one named exception: a YouTube or Vimeo link's player and poster load
when the board opens, as `webvideo/README.md` records. Only those hosts are
contacted; the file's author is not.

`fullPage` (P2) renders the whole page, its height capped at 16384 device px
(the render's `capped`). The node keeps its size and shows the top; a height
change alone does not re-render. Off by default: at the cap a render is
5-15 MB of PNG in the document (docs/proposals/webpage-node.md section 5). Design, measurements and security: `docs/proposals/webpage-node.md`;
the engine: `src/core/webpage/README.md`.
