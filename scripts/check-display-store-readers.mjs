#!/usr/bin/env node
// check-display-store-readers.mjs: nothing that writes reads the display store (#1362).
//
// The playback store (usePipeline's PlaybackStore) is what the board shows: it updates on a
// 32 ms flush, so right after a change it holds the picture from before it. Showing that is
// fine. Writing it (a file, the clipboard, a bake into the document) writes the old picture
// with no error, which is how the Image and Video Exporters' presses went wrong: they now
// bring the node up to date (bringUpToDate) and read the pipeline (getNodeOutput).
//
// Every file under js/src (js/src/pipeline/ aside, the store's home) whose code names one of
// the store's output maps is listed below, with what it does with what it reads. A new
// reader fails until it is listed; a listed file that stops reading fails too, so the list
// stays true. Comments are not counted.
//
//   node scripts/check-display-store-readers.mjs --check

import { execFileSync } from "node:child_process"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { existsSync } from "node:fs"
import { readText } from "./read-text.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const MAPS = /\b(nodeOutputTextures|nodeVideoOutputs|nodeMaterialChannels|nodeMeshSlotTextures)\b/

// Shows, sizes or points at what the board shows: one frame late is what a person sees.
const DISPLAY = {
    "js/src/node-graph/ImageNode.tsx": "the node's preview",
    "js/src/node-graph/Renderer2DNode.tsx": "the node's preview",
    "js/src/node-graph/controls/NodePreview.tsx": "a node preview",
    "js/src/node-graph/controls/MeshOutputPreview.tsx": "a mesh-building node's preview",
    "js/src/node-graph/mesh/MeshNode.tsx": "the Mesh node's preview",
    "js/src/node-graph/hooks/useMeshPicture.ts": "the mesh previews, each play tick",
    "js/src/node-graph/frame/BoardVectorContent.tsx": "a Frame's picture members, each play tick",
    "js/src/node-graph/flipbook/FlipbookNode.tsx": "the Flipbook's filter drop preview",
    "js/src/node-graph/brush/BrushNode.tsx": "the Brush node's shape and grain previews",
    "js/src/node-graph/video/VideoTimelineNode.tsx": "the Timeline's wired sources",
    "js/src/node-graph/video/timelineChrome.tsx": "the Timeline's wired sources",
    "js/src/video/timelineWiring.ts": "the Timeline's wired sources",
    "js/src/node-graph/hooks/useGraphFraming.ts": "framing a node on screen",
    "js/src/node-graph/hooks/imageCanvasDims.ts": "a node's size on the board",
    "js/src/node-graph/frame/useFrameVectorEditing.ts": "a Frame's image members on screen",
    "js/src/examples/node-graph/node-graph.tsx": "an example board",
    "js/src/node-graph/hooks/usePainting.ts": "the eyedropper and paint targets: what a person points at",
    "js/src/app/GraphContentArea.tsx": "a Brush node's settings for the paint tool",
    "js/src/app/useBrushShapeTextures.ts": "brush shapes for the paint tool",
    "js/src/brush/discoverBrushNodes.ts": "brush shapes for the paint tool",
}

// Writes into the document from what it read: listed on #1362, to move to the pipeline as the
// exporters did. A person does each by hand, a frame after the change; an agent reaches them
// only through ui clicks.
const WRITES_KNOWN = {
    "js/src/node-graph/NodeGraph.tsx": "getInDocTextureId into the Frame host's embed (and node sizes, display)",
    "js/src/node-graph/hooks/useImageLayerSession.tsx": "a node dropped in as a layer",
    "js/src/node-graph/hooks/useNodeMenuHandlers.ts": "Split Sheet",
    "js/src/app/useAppMeshEditor.ts": "a UV layout drawn into a picture (and the mesh editor's view, display)",
}

const strip = t => t.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, " ")).replace(/\/\/[^\n]*/g, "")
const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "js/src"], { cwd: ROOT, encoding: "utf8" })
    .split("\n").filter(f => /\.(ts|tsx)$/.test(f) && !f.startsWith("js/src/pipeline/") && existsSync(join(ROOT, f)))

const listed = { ...DISPLAY, ...WRITES_KNOWN }
const failures = []
const readers = new Set()
for (const f of files) {
    const lines = strip(readText(join(ROOT, f))).split("\n")
    const at = lines.findIndex(l => MAPS.test(l))
    if (at < 0) continue
    readers.add(f)
    if (!listed[f]) failures.push(`${f}:${at + 1} ${lines[at].trim()}\n    Fix: a press, export, copy or bake brings the node up to date (bringUpToDate) and reads getNodeOutput; a reader that only shows what the board shows goes in DISPLAY here, with what it shows.`)
}
for (const f of Object.keys(listed)) {
    if (!readers.has(f)) failures.push(`${f} is listed but no longer reads the display store\n    Fix: drop it from the list in scripts/check-display-store-readers.mjs.`)
}
if (failures.length) {
    for (const f of failures) console.error(`✗ ${f}`)
    process.exit(1)
}
console.log(`✓ display store: ${Object.keys(DISPLAY).length} readers show it, ${Object.keys(WRITES_KNOWN).length} known writers listed on #1362, no new reader`)
