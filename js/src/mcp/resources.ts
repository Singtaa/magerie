// Read-only resources; agents subscribe for change notifications.

import { extensionsGuideResource } from "./extensionsGuide"
import type { ResourceHandler, ResourceContent, ResourceDefinition, MCPContext } from "./types"
import { generateScriptAPIDocs, generateAgentScriptGuide, LAYER_BLEND_MODE_MAP } from "../nodes"
import { generateSLDocs } from "../sl"
import { currentInstance } from "./instance"
import { resolveNodeArg, noSuchNode } from "./nodeArg"
import { sceneResource } from "./sceneTool"
import { voiceNotesGuideResource } from "./voiceNotesGuide"

function jsonContent(uri: string, data: unknown): ResourceContent {
    return {
        uri,
        mimeType: "application/json",
        text: JSON.stringify(data, null, 2),
    }
}

/** Extract a path segment from a URI: magerie://window/{id}/graph → id */
function extractSegment(uri: string, pattern: RegExp): string | null {
    const match = uri.match(pattern)
    return match ? match[1] : null
}

const windowsResource: ResourceHandler = {
    resources: [
        {
            uri: "magerie://windows",
            name: "Open Windows",
            description:
                "Which app this is (`instance`: app, version, pid), and the " +
                "list of all open windows with document names, file paths, dirty state, " +
                "and viewport info. Each window carries `graphUri` (its board snapshot: nodes, " +
                "params, connections, selection) and `pipelineUri` (execution state) - read " +
                "those to see what's on a board.",
            mimeType: "application/json",
        },
    ],

    matches(uri: string): boolean {
        return uri === "magerie://windows"
    },

    read(uri: string, ctx: MCPContext): ResourceContent[] {
        const windows = ctx.listWindows().map(w => ({
            ...w,
            graphUri: `magerie://window/${w.id}/graph`,
            pipelineUri: `magerie://window/${w.id}/pipeline`,
        }))
        // Which app this is: several instances can run, sharing one token,
        // and `magerie board` prints this first.
        return [jsonContent(uri, { instance: currentInstance(), windows })]
    },
}

const graphResource: ResourceHandler = {
    templates: [
        {
            uriTemplate: "magerie://window/{windowId}/graph",
            name: "Window Graph (root)",
            description:
                "The ROOT node graph for a window: all nodes (with positions, params, ports), " +
                "all connections, viewport state, which nodes are visible in viewport, " +
                "and which are selected. Always the root board, regardless of where the user " +
                "has navigated (their location is `userGraphPath` on magerie://windows). " +
                "The primary way to understand what's on the board.",
            mimeType: "application/json",
        },
        {
            uriTemplate: "magerie://window/{windowId}/graph/{subgraphPath}",
            name: "Subgraph Interior",
            description:
                "A subgraph node's interior graph. subgraphPath is one or more subgraph node " +
                "ids separated by '/', descending from the root (nested subgraphs chain). " +
                "Viewport/selection fields are only meaningful when this is the level the " +
                "user is viewing (isUserLevel).",
            mimeType: "application/json",
        },
    ],

    // One concrete graph resource per open window, so clients that only call
    // resources/list (and never resources/templates/list) still find the board.
    dynamicResources(ctx: MCPContext): ResourceDefinition[] {
        return ctx.listWindows().map(w => ({
            uri: `magerie://window/${w.id}/graph`,
            name: `Board Graph - ${w.documentName}${w.isActive ? " (active window)" : ""}`,
            description:
                "The root node graph of this window: all nodes (positions, params, ports), " +
                "connections, viewport, visible and selected node ids.",
            mimeType: "application/json",
        }))
    },

    matches(uri: string): boolean {
        return /^magerie:\/\/window\/[^/]+\/graph(\/.+)?$/.test(uri)
    },

    read(uri: string, ctx: MCPContext): ResourceContent[] {
        const match = uri.match(/^magerie:\/\/window\/([^/]+)\/graph(?:\/(.+))?$/)
        if (!match) return []
        const windowId = match[1]
        const graphPath = match[2] ? match[2].split("/").filter(s => s.length > 0) : []

        const graph = ctx.getGraph(windowId, graphPath)
        if (!graph) {
            return [jsonContent(uri, {
                error: graphPath.length > 0
                    ? `Invalid graphPath [${graphPath.join(" > ")}] (window ${windowId})`
                    : `Window not found: ${windowId}`,
            })]
        }

        return [jsonContent(uri, graph)]
    },

    // Agents ask for a subgraph with a query string (`.../graph?graphPath=<id>`,
    // `?path=<id>`); the path is URI segments.
    hint(uri: string): string | null {
        const match = uri.match(/^magerie:\/\/window\/([^/?]+)\/graph\/?\?(.*)$/)
        if (!match) return null
        const windowId = match[1]
        const decode = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }
        // Only a key that names a path fills the ids in (`?graphPath=`,
        // `?path=`); `?windowId=w1` or `?depth=2` would name the wrong graph.
        const value = match[2].split("&").map(p => p.split("="))
            .filter(([k]) => /path/i.test(decode(k ?? ""))).map(([, v]) => decode(v ?? "")).find(v => v.length > 0)
        const ids = value ? value.split(/[,>/\s]+/).filter(s => s.length > 0) : []
        const form = `magerie://window/${windowId}/graph/<subgraphNodeId>`
        return ids.length > 0
            ? `A subgraph's inside is a path, not a query: magerie://window/${windowId}/graph/${ids.join("/")} (${form}; nest as .../graph/<outerId>/<innerId>).`
            : `A subgraph's inside is a path, not a query: ${form} (nest as .../graph/<outerId>/<innerId>).`
    },
}

const nodeResource: ResourceHandler = {
    templates: [
        {
            uriTemplate: "magerie://window/{windowId}/node/{nodeId}",
            name: "Single Node",
            description:
                "One node's full snapshot: type, label, position, dimensions, params, " +
                "ports (with connected flags), visibility, and selection. Cheaper than " +
                "re-reading the whole graph after mutating one node.",
            mimeType: "application/json",
        },
    ],

    matches(uri: string): boolean {
        return /^magerie:\/\/window\/[^/]+\/node\/[^/]+$/.test(uri)
    },

    read(uri: string, ctx: MCPContext): ResourceContent[] {
        const match = uri.match(/^magerie:\/\/window\/([^/]+)\/node\/([^/]+)$/)
        if (!match) return []

        const node = ctx.getNodeSnapshot(match[1], match[2])
        if (!node) return [jsonContent(uri, { error: `Node not found: ${match[2]} (window ${match[1]})` })]

        return [jsonContent(uri, node)]
    },
}

const MESH_URI = /^magerie:\/\/window\/([^/]+)\/mesh\/([^/?]+)(\?full|\?arrays|\?check(?:&symmetry=[xyz])?(?:&hidden=(?:true|false))?|\?poses(?:&(?:template|before|map|floor|hidden)=[A-Za-z0-9_.%+-]+)*|\?posed(?:&clip=[^&]+)?(?:&(?:time=[-+0-9.eE]+|frame=\d+))?|\?bake(?:&[a-z]+=[A-Za-z0-9_.,+-]+)*)?$/

const meshResource: ResourceHandler = {
    templates: [
        {
            uriTemplate: "magerie://window/{windowId}/mesh/{nodeId}",
            name: "Mesh",
            description:
                "A Mesh node's 3D mesh: vertex, edge, face and triangle counts, bounds in metres, the content hash, " +
                "the selection (ids) and the origin (empty, a primitive with its settings, or edited). Add ?full for " +
                "every element: vertices with id and position, edges with their two vertex ids, faces with their vertex ids in order. " +
                "?check answers its health for a game, over the shown parts (&hidden=true counts the hidden ones too; hiddenFaces says how many were left out): triangles, open (border edges), nonManifold, flipped (neighbours wound against each other) and zeroArea, each with its first ids; welded, the same edges with the points at one place joined across parts (a seam fault between two parts shows there); and ok; ?check&symmetry=x adds tolerance (the pairing tolerance, metres), unpaired, the places with no twin across that plane (copies at one place once), unpairedVerts, every such vertex, unpairedFaces, the faces with none (a corner unpaired, or the other side cut differently), and offPlane, centre points off the plane by more than float noise (offPlaneLargest in metres). " +
                "?arrays answers the vertices in bulk as flat lists in one order (ids, positions 3 a vertex, joints and weights 4 a vertex when it has weights, attributes by name, triangles as rows of 3 with triangleFaces their face ids and triangleParts their faces' parts); " +
                "?poses answers the rigged mesh's weight faults by number, posed through a skeleton template's stock poses (&template=<id>: a shipped one, or the template this skeleton carries by its file's name or its own name as a slug, game-humanoid for game-humanoid.json or \"Game humanoid\"; default the carried one, else the shipped one whose poses fit, else humanoid): rest (unweighted, underWeighted, crossSide, far) and per pose flipped, stretched, crushed, spikes, each with its first vertex indices; skipped lists the poses that turn joints this skeleton lacks (so on a body's own skeleton the rest figures still come back); faults sums them; a carried template with no poses uses the shipped one whose poses fit, named in posesFrom. Shown parts only unless &hidden=true; &floor=0.25 counts a fault only a quarter past its line. &before=<nodeId of a Mesh node holding the body as it was before a conform>&map=<the conform's report.from as URL-encoded JSON> poses that body too, and each pose then says which faults the conform added (added, before, by part in parts). " +
                "?posed&clip=<name>&time=<seconds> answers the skin at that moment (positions in the same order, joints a world matrix each, 16 numbers column-major), ?posed alone the rest pose. Use &frame=<index> in place of &time for the exact zero-based sample, including the final sample of a loop. " +
                "?bake&maps=position,normal&size=256 answers the mesh's bake maps as numbers (maps of position, normal, occlusion, island, part; size 16 to 1024, default 256; bleed, samples and distance as the Bake node's): { size, triangles, islands, maps }, each map a base64 of little-endian float32s, 4 a texel, row 0 the top of the picture (v = 1), alpha 0 where no face or bleed covers. Normal is the unit normal and Part the part's number in the first channel.",
            mimeType: "application/json",
        },
    ],

    matches(uri: string): boolean {
        return MESH_URI.test(uri)
    },

    read(uri: string, ctx: MCPContext): ResourceContent[] {
        const found = uri.match(MESH_URI)
        if (!found) return []
        // A label works as picture's does (nodeArg.ts); the URI may carry it
        // encoded (a space is %20).
        let given = found[2]
        try { given = decodeURIComponent(given) } catch { /* kept as sent */ }
        const node = resolveNodeArg(ctx, found[1], given)
        if (!node.ok) return [jsonContent(uri, { error: node.error })]
        if (!node.known) return [jsonContent(uri, { error: noSuchNode(given) })]
        const match = [found[0], found[1], node.id, found[3]] as const
        const query = match[3]
        if (query === undefined || query === "?full") return [jsonContent(uri, ctx.readMesh(match[1], match[2], query !== undefined))]
        if (query === "?arrays") return [jsonContent(uri, ctx.readMeshArrays(match[1], match[2]))]
        if (query.startsWith("?poses")) {
            const asked = new Map(query.split("&").slice(1).map(pair => pair.split("=") as [string, string]))
            let map: Record<string, string> | undefined
            if (asked.has("map")) {
                try {
                    map = JSON.parse(decodeURIComponent(asked.get("map")!)) as Record<string, string>
                } catch {
                    return [jsonContent(uri, { error: "poses: map is not URL-encoded JSON ({ templateJoint: bodyJoint }, the conform's report.from)" })]
                }
            }
            const floor = asked.has("floor") ? Number(asked.get("floor")) : undefined
            if (floor !== undefined && !Number.isFinite(floor)) return [jsonContent(uri, { error: "poses: floor is a number (0.25: a fault a quarter past its line)" })]
            return [jsonContent(uri, ctx.checkMeshPoses(match[1], match[2], asked.get("template"), {
                ...(asked.has("before") ? { before: asked.get("before") } : {}),
                ...(map ? { map } : {}),
                ...(floor !== undefined ? { floor } : {}),
                ...(asked.get("hidden") === "true" ? { hidden: true } : {}),
            }))]
        }
        if (query.startsWith("?check")) return [jsonContent(uri, ctx.checkMesh(match[1], match[2], query.match(/symmetry=([xyz])/)?.[1] as "x" | "y" | "z" | undefined, query.includes("hidden=true")))]
        if (query.startsWith("?bake")) {
            const asked = new Map(query.split("&").slice(1).map(pair => pair.split("=") as [string, string]))
            const unknown = [...asked.keys()].find(key => !["maps", "size", "bleed", "samples", "distance"].includes(key))
            if (unknown !== undefined) return [jsonContent(uri, { error: `bake: unknown setting "${unknown}". Settings: maps, size, bleed, samples, distance.` })]
            const number = (key: string) => (asked.has(key) ? { [key]: Number(asked.get(key)) } : {})
            return [jsonContent(uri, ctx.bakeMeshMaps(match[1], match[2], {
                ...(asked.has("maps") ? { maps: asked.get("maps")!.split(",") } : {}),
                ...number("size"), ...number("bleed"), ...number("samples"), ...number("distance"),
            }))]
        }
        let clip = query.match(/&clip=([^&]+)/)?.[1]
        try { if (clip !== undefined) clip = decodeURIComponent(clip) } catch {
            return [jsonContent(uri, { error: "posed: clip name is not URL-encoded" })]
        }
        const time = query.match(/&time=([^&]+)/)?.[1]
        const frame = query.match(/&frame=(\d+)/)?.[1]
        return [jsonContent(uri, ctx.readMeshArrays(match[1], match[2], {
            ...(clip !== undefined ? { clip } : {}),
            ...(time !== undefined ? { time: Number(time) } : {}),
            ...(frame !== undefined ? { frame: Number(frame) } : {}),
        }))]
    },
}

const pipelineResource: ResourceHandler = {
    templates: [
        {
            uriTemplate: "magerie://window/{windowId}/pipeline",
            name: "Pipeline State",
            description:
                "Pipeline execution state for a window: overall status (idle/executing/error), " +
                "per-node execution state (clean/dirty/executing/error), and error messages.",
            mimeType: "application/json",
        },
    ],

    // Mirror graphResource: one concrete pipeline resource per open window.
    dynamicResources(ctx: MCPContext): ResourceDefinition[] {
        return ctx.listWindows().map(w => ({
            uri: `magerie://window/${w.id}/pipeline`,
            name: `Pipeline State - ${w.documentName}${w.isActive ? " (active window)" : ""}`,
            description:
                "Pipeline execution state for this window: overall status, per-node state, " +
                "and error messages.",
            mimeType: "application/json",
        }))
    },

    matches(uri: string): boolean {
        return /^magerie:\/\/window\/[^/]+\/pipeline$/.test(uri)
    },

    read(uri: string, ctx: MCPContext): ResourceContent[] {
        const windowId = extractSegment(uri, /^magerie:\/\/window\/([^/]+)\/pipeline$/)
        if (!windowId) return []

        const state = ctx.getPipelineState(windowId)
        if (!state) return [jsonContent(uri, { error: `Window not found: ${windowId}` })]

        return [jsonContent(uri, state)]
    },
}

const catalogResource: ResourceHandler = {
    resources: [
        {
            uri: "magerie://nodes/catalog",
            name: "Node Catalog",
            description:
                "All available node types grouped by category, with descriptions, " +
                "port definitions, and parameter schemas. Use this to understand what " +
                "nodes can be added to the graph.",
            mimeType: "application/json",
        },
    ],

    matches(uri: string): boolean {
        return uri === "magerie://nodes/catalog"
    },

    read(uri: string, ctx: MCPContext): ResourceContent[] {
        const all = ctx.searchNodes()

        const byCategory: Record<string, typeof all> = {}
        for (const entry of all) {
            if (!byCategory[entry.category]) {
                byCategory[entry.category] = []
            }
            byCategory[entry.category].push(entry)
        }

        return [jsonContent(uri, { totalCount: all.length, byCategory })]
    },
}

/** Generated once per process on first read — the reference is a pure
 *  function of the registry + spec table, both fixed after startup. */
let scriptApiDocsCache: string | null = null

const scriptApiDocsResource: ResourceHandler = {
    resources: [
        {
            uri: "magerie://docs/script-api",
            name: "Script API Reference",
            description:
                "The authoritative reference for writing JavaScript / Plot node code: " +
                "//@input directives that create tweakable controls (sliders, colors, checkboxes) " +
                "wired as input ports, //@output / //@resolution / //@duration declarations, the " +
                "canvas2d drawing surface (out.draw), onFrame state, magerie.generators textures, " +
                "and the magerie.anim motion helpers (pure functions of the clock, so video bakes " +
                "reproduce Play exactly). READ THIS before writing or editing script node code.",
            mimeType: "text/markdown",
        },
    ],

    matches(uri: string): boolean {
        return uri === "magerie://docs/script-api"
    },

    read(uri: string): ResourceContent[] {
        if (scriptApiDocsCache === null) {
            // Agent guide first (directives, execution model, worked example),
            // then the generated generators/ops/anim reference.
            scriptApiDocsCache = generateAgentScriptGuide() + "\n\n---\n\n" + generateScriptAPIDocs()
        }
        return [{ uri, mimeType: "text/markdown", text: scriptApiDocsCache }]
    },
}

/** A pure function of the pinned onejs-sl package, so generated once. */
let slDocsCache: string | null = null

const slDocsResource: ResourceHandler = {
    resources: [
        {
            uri: "magerie://docs/sl",
            name: "SL Reference (Shader node)",
            description:
                "The reference for writing a Shader node's code in SL, the OneJS shader language: " +
                "the file's shape, the inputs, every built-in with its arity, SDF shapes, the prelude, " +
                "and how a program becomes the node (uniforms as ports and controls, linear light, " +
                "hex colours, straight alpha out, errors). Generated from the pinned " +
                "package's tables. READ THIS before writing or editing Shader (sl) node code.",
            mimeType: "text/markdown",
        },
    ],

    matches(uri: string): boolean {
        return uri === "magerie://docs/sl"
    },

    read(uri: string): ResourceContent[] {
        if (slDocsCache === null) slDocsCache = generateSLDocs()
        return [{ uri, mimeType: "text/markdown", text: slDocsCache }]
    },
}

const PAINT_API_DOCS = `# Painting via MCP (the \`paint\` tool)

Strokes run through Magerie's REAL brush pipeline - the same code path a
human stroke takes. Brush dynamics, lasso masks (a stroke respects an active
selection), layer locks, and undo all behave exactly as they do for the user.
Each stroke in a call is one undo entry.

## Coordinate contract

- Coordinates are **canvas pixels** on the target Image node's texture,
  origin **top-left**, +x right, +y down.
- The tool result reports \`texW\`/\`texH\` (the texture size). Points outside
  the texture are safe: dabs clip at the canvas edge, exactly like painting
  off the edge of the node.
- \`size\` is the brush **radius** in canvas pixels (not a diameter).

## Tools

| tool | behavior | defaults |
|------|----------|----------|
| \`brush\` | normal paint | size 12, opacity 1 |
| \`eraser\` | destination-out | size 30, opacity 1 |
| \`smudge\` | smears existing pixels along the stroke | size 30, opacity 0.1 |

\`color\` is "#rrggbb" (ignored by eraser/smudge). \`pressure\` (0-1 per
point, default 0.5) drives dab size through the brush dynamics; with the
default dynamics the mapping is **effective radius = size x (0.3 + 0.7 x
pressure)**, so pressure 0.5 paints at 65% of \`size\` and pressure 1.0 at
full size. Taper pressure toward 0 at stroke ends for natural lines.

**Per-stroke overrides:** every stroke may carry its own \`tool\`, \`size\`,
\`color\`, \`opacity\`, \`spacing\`, overriding the call-level values. A
multi-color, multi-tool drawing therefore fits in ONE call - never split
calls just to switch colors. An invalid override fails the whole call
before any paint lands (no partial drawings).

## Fills (no more coordinate golf)

Two fill kinds, usable as items in the same \`strokes\` array:

- **Polygon fill** - \`{ points: [...], fill: true, color: ... }\`: points
  define a CLOSED polygon; the interior is filled via an outline pass plus
  scan-line strokes generated server-side, folded into ONE undo entry.
  Fill strokes disable
  jitter/dynamics for uniform coverage; use opacity 1 for solid results
  (lower opacities band where scan lines overlap). Scan lines sit one
  brush radius apart, so fill a large region with a big \`size\`: fewer
  lines for the same coverage. The outline is drawn ON your points with
  the same brush, so the fill spreads one radius past them; inset the
  points by \`size\` when the edge must be exact.
- **Flood fill** - \`{ flood: { x, y }, color: "#rrggbb", threshold?: 0.15 }\`:
  the Color Drop from a canvas-pixel seed. Fills the connected region,
  stopping at edges; raise \`threshold\` (0-1) to cross softer boundaries.
  Requires a color; respects the active layer's alpha lock and any lasso
  selection. One undo entry. Typical flow: draw a closed outline stroke,
  then flood its interior.

The result's \`undoEntries\` counts the undo steps the call created - pass
it to undo_redo \`steps\` to revert the call. undo_redo takes at most 50 steps
per call, so revert a bigger call in chunks.

## Flipbooks: drawing frame by frame

A Flipbook is painted like an Image node, one frame at a time: strokes land
on its ACTIVE frame, and \`frame\` picks the frame first.

- \`frame: "new"\` adds a BLANK frame after the active one, makes it active,
  and paints it. The new frame is one undo entry of its own (counted in
  \`undoEntries\`).
- \`frame: <index>\` (0-based) switches to that frame and paints it.
  Switching is not an undo step.
- No \`frame\`: the active frame.

The result carries \`frame: { index, count, added }\`. Flood fill is refused on
a Flipbook frame: fill a region with \`fill: true\` and its outline instead.
The Flipbook's red/green onion skin shows the neighbouring frames while you
draw, but it is not part of the frames.

A bouncing ball in four calls: frame 0 without \`frame\` (the Flipbook starts
with one blank frame), then three calls with \`frame: "new"\`, each a filled
circle at a new height. To SEE the frames, \`read_output\` the Flipbook with
\`portId: "out-frames"\`: one contact-sheet image, frames in a row-major grid.
(Its default port, out-video, is empty until the Flipbook's Render Video
button bakes a video.) Set the playback rate with the \`fps\` param.

## Workflow

1. Create or find an Image node (graph_action addNode type "image"), or a
   Flipbook to animate (type "flipbook", see Flipbooks above); the
   magerie://window/{windowId}/graph resource lists existing ones. Bring it
   into view with graph_action \`zoomToFit\` BEFORE painting: painting never moves the view,
   and the user only watches a drawing they can see.
2. Call \`paint\` with strokes as polylines of canvas-pixel points. Sample
   curves densely (a point every 2-6 px reads smoothly; the engine
   interpolates dabs between points by \`spacing\`).
3. The result includes a refreshed thumbnail - inspect it, then keep
   painting. State persists between calls. A LIVE call (the app's default)
   takes up to 10000 of your own points (polyline points and polygon
   vertices; fill expansion does not count), so a whole traced drawing, with
   hundreds of fills, fits in ONE call. An instant call (\`pace: "instant"\`,
   tests, headless) takes up to 2000 points with fill scan lines counted.
   Split anything bigger across calls.
   A big drawing need not travel as a tool argument: write the strokes
   array to a .json file and pass its absolute path as \`strokesFile\`
   instead of \`strokes\`. The file holds the array, or
   \`{ "strokes": [...] }\`; the same caps and validation apply. The
   path is jailed like import_images (absolute, no hidden folders or
   system locations).
4. \`undo_redo\` reverts stroke by stroke. \`export_image\` saves the result.

## Live drawing

In the running app the user WATCHES you draw: strokes draw one after another
at about 1200 canvas px/s (each at least 0.15 s; a fill sweeps down in the
time its outline would take; a flood is instant), and the call returns after the last stroke, so
the thumbnail is final. The output is final ONLY then: a \`read_output\`
sent while a call draws can show the node as it was before the call; wait
for the result. Keep the live pace while a person watches: it is the point.
\`pace: "instant"\` lands the whole call at once, for when no one watches or
the user asks for speed; \`speed\` (canvas px/s) changes the rate. Order
strokes the way a person would draw them. If the user takes over mid-call
(a press on the board or a node, or a held control such as a slider) you
yield; a pan or zoom does not count, since the user may move the view to
watch. The result says \`interrupted\` with how many strokes \`landed\`.
Check with the user before painting again; with no one to ask, stop and
report what landed. Tests and headless runs are always instant.

## Example: two-color sketch in ONE call (per-stroke overrides)

\`\`\`json
{
  "nodeId": "<image-node-id>",
  "tool": "brush",
  "size": 6,
  "color": "#e53935",
  "strokes": [
    { "points": [
      { "x": 384, "y": 256, "pressure": 0.3 },
      { "x": 320, "y": 370, "pressure": 0.7 },
      { "x": 192, "y": 370, "pressure": 0.7 },
      { "x": 128, "y": 256, "pressure": 0.7 },
      { "x": 192, "y": 142, "pressure": 0.7 },
      { "x": 320, "y": 142, "pressure": 0.6 },
      { "x": 384, "y": 256, "pressure": 0.3 }
    ]},
    { "color": "#1e88e5", "size": 12,
      "points": [ { "x": 200, "y": 256 }, { "x": 312, "y": 256 } ] },
    { "tool": "eraser", "size": 20,
      "points": [ { "x": 256, "y": 200 }, { "x": 256, "y": 240 } ] }
  ]
}
\`\`\`

(Sample real curves much more densely than this sketch - dozens of points.)

## Caveats

- Paint targets the graph level the user is viewing (same rule as
  triggerButton). The call fails while the user is mid-stroke; retry.
- An Image node fed by an upstream \`in-image\` wire is not paintable
  (pipeline-driven content) unless the node is locked to its own pixels.
- A locked active layer rejects strokes; an alpha-locked layer confines
  paint to existing pixels - both exactly as in the UI.
`

const paintApiDocsResource: ResourceHandler = {
    resources: [
        {
            uri: "magerie://docs/paint-api",
            name: "Paint API Reference",
            description:
                "How to draw with the paint tool: canvas-pixel coordinate contract, " +
                "brush/eraser/smudge behavior and defaults, pressure dynamics, point " +
                "density guidance, worked example, and the caveats (user level, busy " +
                "stroke, upstream-driven images, locked layers). READ THIS before the " +
                "first paint call.",
            mimeType: "text/markdown",
        },
    ],

    matches(uri: string): boolean {
        return uri === "magerie://docs/paint-api"
    },

    read(uri: string): ResourceContent[] {
        return [{ uri, mimeType: "text/markdown", text: PAINT_API_DOCS }]
    },
}

const GRAPH_ACTIONS_DOCS = `# graph_action reference (per-action shapes)

Every action's exact field shape. Unknown keys fail loudly with the allowed
list (and a "did you mean" for common aliases: \`nodeType\` -> \`type\`).
An addNode needs \`type\`. Omit \`position\` for automatic placement, or use
numeric board coordinates to request a spot. Forward refs:
"$N" resolves to the id created by the action at 0-based index N of the same batch (an addNode, or a convertToSubgraph's wrapper).

Undo is one history, shared with the person working on the board: undo_redo
only as many steps as your own calls made (each result's undo count). A step
past those is the person's work.

| action | fields | notes |
|--------|--------|-------|
| addNode | type, position?: {x, y}, params?, label? | Automatic placement fits the node on the visible board when there is room, or adds it to the right of existing nodes. Node params (including script \`code\`) go inside \`params\`. Set \`range: true, min, max\` on a Number node to make its Value drag as a slider over that range. A removed type folded into another (composite, now multiBlend) adds that node, with a warning naming its ports |
| removeNodes | nodeIds: string[] | |
| moveNodes | positions: [{nodeId, x, y}] | absolute positions; one undo step |
| setParams | nodeId, params: {key: value} | multi-key collapses to one undo step; \`code\` writes auto-sync script ports (result carries \`codeSync\`); an Image Exporter's \`filePath\` takes an absolute path of its format in a plain folder (the export_image path rules), stored as resolved; it is a proposal: the person's next Export opens the save dialog on it, and writes straight there once they pick it; other read-only params are refused |
| addConnection | fromNode, fromPort, toNode, toPort | port ids accept the short form ("out-image") or the node-prefixed form, and a renamed port's old id; validated (type/direction/occupancy/cycle). Inputs that grow as they are wired (a Scene's in-object-N and a Skeleton's in-mesh-N to 16, Multi-Blend's in-layerN to 8, Switch's in-a to in-d): any of them wires, shown or not, and the node shows the inputs up to one past it; past the most, the wire is refused. Their counts (objects, meshes, layerCount, inputCount) follow the wires: a setParams write to one is ignored, with a warning |
| removeConnections | connectionIds: string[] | |
| setHidden | nodeIds: string[], hidden: boolean | |
| setExported | nodeIds: string[], exported: boolean | the export badge on the node's title: on, the document's library lists the node (a brush in the picker; an image or subgraph under Library) and other documents can import it; a document saved into the user library shows it in every project. Images, text, numbers, colors, brushes, subgraphs and code nodes have the badge; any other node is refused. The graph resource's \`exported\` reads it |
| triggerButton | nodeId, buttonKey, awaitCompletion?, timeoutSec?, args? | valid keys per node type: search_nodes \`buttons\`; \`args\` only where the button's entry names it (a Frame's exportLottieButton: \`{ "path": "<absolute .json path>" }\`) |
| zoomToFit | nodeIds?: string[] | omit for selection / all; viewport only, no undo entry |
| renameNode | nodeId, label | the field is \`label\`, not \`name\` |
| resizeNode | nodeId, width, height | user-sizable nodes only; clamps to content minimum |
| duplicateNodes | nodeIds: string[], offset?: {x, y} | result carries the new \`ids\` |
| setSelection | nodeIds: string[] | view state only |
| layerAction | nodeId, op | an Image node's layer edit by the board's own layer action, one step in the node's History; \`op\` is { type, ... }: select {layerId} (no undo step), add, duplicate / delete / toggleVisible / toggleLocked / toggleAlphaLock / toggleClippingMask / mergeDown {layerId}, reorder {fromIndex, toIndex} (0 = bottom), rename {layerId, name}, setOpacity {layerId, opacity 0-1}, setBlendMode {layerId, blendMode}, setFilter {layerId, filterNodeId or null}. Blend modes: ${Object.keys(LAYER_BLEND_MODE_MAP).join(", ")}. Layer ids: the node's \`layers\` param, bottom first. Each layerAction is its own undo step; for several layers as ONE step, a run (\`magerie run\`, \`node.layer(op)\`). setParams takes \`layers\` only as they are. Live level only; result carries \`undoSteps\` |
| convertToSubgraph | nodeIds: string[] | wraps the nodes in one Subgraph node (Cmd+G); boundary wires become its ports; result \`id\` = the wrapper ("$N" works); at the user's level, fails while a paint tool is active |
| exportOpenPorts | nodeIds: string[] | a wired interface node per open port (Cmd+Shift+G); inside a subgraph (graphPath [wrapperId]) these become the wrapper's ports: how a wrapper gets outputs; result \`ids\` = the interface nodes |

Parameter names and types for a given node type: the search_nodes tool (its
\`parameters\` map is schema + custom-body params; \`buttons\` lists valid
triggerButton keys). Batches cap at 500 actions.
`

const graphActionsDocsResource: ResourceHandler = {
    resources: [
        {
            uri: "magerie://docs/graph-actions",
            name: "graph_action Reference",
            description:
                "Exact per-action field shapes for the graph_action tool (addNode, " +
                "setParams, addConnection, renameNode, ...) plus forward-ref and " +
                "batching rules. Read to skip the guess-and-retry loop on field names.",
            mimeType: "text/markdown",
        },
    ],

    matches(uri: string): boolean {
        return uri === "magerie://docs/graph-actions"
    },

    read(uri: string): ResourceContent[] {
        return [{ uri, mimeType: "text/markdown", text: GRAPH_ACTIONS_DOCS }]
    },
}

export function getAllResourceHandlers(): ResourceHandler[] {
    return [
        windowsResource,
        graphResource,
        nodeResource,
        meshResource,
        sceneResource,
        pipelineResource,
        catalogResource,
        scriptApiDocsResource,
        slDocsResource,
        paintApiDocsResource,
        graphActionsDocsResource,
        extensionsGuideResource,
        voiceNotesGuideResource,
    ]
}
