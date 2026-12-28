// A contact sheet (docs/design/3d-character-gap.md section 21): several
// pictures in one PNG, a grid of square cells, each with a label under it.
// A Mesh node's cell is drawn as `picture` draws it (pictureMesh.ts), so a
// view, a frame box, oversample, wire, checker and a pose mean here what
// they mean there; an image's (a texture, a drawing) is the picture itself,
// fitted into its square. A picture file is a cell too, and a picture's cell
// may show a crop of it, zoomed pixel for pixel (2x crops).
// blind shuffles the cells, letters them A, B, C and answers the key, which
// the sheet does not show. A read: the board does not change.

import type { MeshCamera } from "../magerie-mesh"
import { base64Decode } from "../document"
import { drawMesh, MESH_OVERSAMPLES, type MeshPictureLook, type MeshPictureTextures } from "./pictureMesh"
import { access } from "./pathPolicy"
import { noPictureOf, resolveNodeArg, noSuchNode } from "./nodeArg"
import { jsonResult, errorResult, resolveWindowId } from "./toolResults"
import type { ToolHandler, ToolCallResult, MCPContext } from "./types"

/** A line of a label, in its own colour (each 0 to 1) or the sheet's ink. */
export interface SheetLabelLine {
    text: string
    colour?: [number, number, number]
}

/** A part of a picture, in its pixels from the top left. */
export interface SheetCrop { x: number; y: number; width: number; height: number }

/** One picture of the sheet. */
export interface SheetCell {
    /** "" for a picture file's cell. */
    nodeId: string
    /** A picture file (a full path, already allowed): its picture. */
    file?: string
    /** A picture's part to show, in place of the whole of it. */
    crop?: SheetCrop
    /** Each pixel (of the crop) shown as a zoom x zoom block, centred, not
     *  fitted: the cell must hold it. */
    zoom?: number
    /** One output of the node, as asked (an id or a label): its picture,
     *  fitted into the cell, whatever the node's first output is. */
    portId?: string
    view?: unknown
    /** Its lines, top to bottom. */
    label?: SheetLabelLine[]
    look: MeshPictureLook
    textures?: MeshPictureTextures
    /** A Modifier's output snapshot, drawn in place of a Mesh node's own mesh. */
    snapshot?: string
    /** Not a mesh: the node's picture, fitted into the cell, centred. */
    image?: { textureId: string; width: number; height: number }
}

/** Where a cell landed; a Mesh node's has the camera it was drawn from. */
export interface SheetPlaced { nodeId?: string; file?: string; portId?: string; x: number; y: number; size: number; camera?: MeshCamera }

export interface SheetRequest {
    /** Row by row; null leaves a cell empty. */
    rows: Array<Array<SheetCell | null>>
    /** A cell's side in pixels. */
    size: number
    /** Pixels between cells and round the sheet. */
    gap: number
    /** Behind the cells, each 0 to 1. */
    background: [number, number, number]
    /** Every label's lines from its cell's left, or each centred under its
     *  cell; the same for every cell, so rows of labels line up. */
    labelAlign: SheetLabelAlign
}

export type SheetLabelAlign = "left" | "centre"

export type MeshSheet =
    | { ok: true; base64: string; mime: string; width: number; height: number; cells: Array<Array<SheetPlaced | null>> }
    | { ok: false; error: string }

type Encode = (textureId: string, width: number, height: number, maxSize: number, format?: "jpeg" | "png") => { base64: string; mime: string } | undefined

/** The widest and tallest sheet. */
const SHEET_MAX = 4096
/** The strip a label sits in, and its text. */
const LABEL_HEIGHT = 24
const LABEL_FONT = 13
const LABEL_LINE = 16

/** What a sheet reads from the board. */
export interface SheetBoard {
    /** Runs what the node needs; the reason when it cannot. */
    bringUpToDate(nodeId: string): string | null
    /** What a mesh cell draws (pictureMesh.ts meshToDraw): undefined for a
     *  node's own mesh, a Modifier's snapshot, null for a node that is no mesh. */
    mesh(nodeId: string): string | undefined | null
    meshTextures(nodeId: string): MeshPictureTextures
    /** The node's first output, or the port's. */
    output(nodeId: string, portId?: string): Record<string, unknown> | null
    /** The output port a cell names, as the node calls it now, and whether
     *  it is the node's first; else why not. */
    outputPort(nodeId: string, asked: string): { id: string; first: boolean } | { error: string }
    /** A drawing (a renderer2d output) as a texture the caller releases. */
    render(renderable: unknown, metadata: unknown): { textureId: string; width: number; height: number } | null
    release(textureId: string): void
    /** Why an empty output is empty, when code feeding it is the cause. */
    whyEmpty(nodeId: string): string | null
    /** A code node's run error. */
    failed(nodeId: string): string | null
    encode: Encode | undefined
}

/** The sheet of the board's nodes: a Mesh node or a Modifier drawn as a
 *  mesh, any other node as its picture (an image's own texture, or a
 *  drawing rendered here and released after). */
export function pictureSheet(request: SheetRequest, board: SheetBoard): MeshSheet {
    const late = new Set<string>()
    const seen = new Set<string>()
    // By node, or by node and port for a cell that names one (a split's R
    // beside its G).
    const images = new Map<string, NonNullable<SheetCell["image"]>>()
    const ports = new Map<SheetCell, string>()
    const keyOf = (cell: SheetCell) => cell.file !== undefined ? `\n${cell.file}` : ports.has(cell) ? `${cell.nodeId}\n${ports.get(cell)}` : cell.nodeId
    const rendered: string[] = []
    const loaded: string[] = []
    try {
        for (const cell of request.rows.flat()) {
            if (!cell) continue
            if (cell.file !== undefined) {
                const key = keyOf(cell)
                if (!images.has(key)) {
                    const read = filePicture(cell.file, loaded)
                    if (typeof read === "string") return { ok: false, error: read }
                    images.set(key, read)
                }
                continue
            }
            if (!late.has(cell.nodeId)) {
                const why = board.bringUpToDate(cell.nodeId)
                if (why) return { ok: false, error: why }
                late.add(cell.nodeId)
            }
            if (cell.portId !== undefined) {
                const port = board.outputPort(cell.nodeId, cell.portId)
                if ("error" in port) return { ok: false, error: port.error }
                // The first output is the cell with no port: a Mesh node's
                // "out-mesh" is still drawn as a mesh.
                if (!port.first) ports.set(cell, port.id)
            }
            const key = keyOf(cell)
            if (!seen.has(key)) {
                seen.add(key)
                if (ports.has(cell) || board.mesh(cell.nodeId) === null) {
                    const flat = flatPicture(board, cell.nodeId, rendered, ports.get(cell))
                    if (typeof flat === "string") return { ok: false, error: flat }
                    images.set(key, flat)
                }
            }
            if (!images.has(key)) {
                const pictureOnly = cell.crop !== undefined ? "crop" : cell.zoom !== undefined ? "zoom" : null
                if (pictureOnly) return { ok: false, error: `${pictureOnly} is for a picture's cell; node "${cell.nodeId}" is a mesh: frame it with view.` }
                continue
            }
            const { look } = cell
            const meshOnly = cell.view !== undefined ? "view" : look.wire ? "wire" : look.checker ? "checker" : look.clip !== undefined ? "clip" : look.oversample !== undefined ? "oversample" : null
            if (meshOnly) return { ok: false, error: `${meshOnly} is for a Mesh node's cell; ${ports.has(cell) ? `port "${ports.get(cell)}" of node "${cell.nodeId}"` : `node "${cell.nodeId}"`} is a picture, drawn as it is.` }
        }
        const rows = request.rows.map(row => row.map(cell => {
            if (!cell) return null
            const image = images.get(keyOf(cell))
            const portId = ports.get(cell)
            const named = portId === undefined ? { ...cell } : { ...cell, portId }
            return image ? { ...named, image } : { ...named, textures: board.meshTextures(cell.nodeId), snapshot: board.mesh(cell.nodeId) || undefined }
        }))
        return drawSheet({ ...request, rows }, board.encode)
    } finally {
        for (const id of rendered) board.release(id)
        for (const id of loaded) magerie.gpu?.releaseTexture(id)
    }
}

/** A picture file's picture, as an Image node shows it (its texture pushed
 *  onto `loaded`); else why not. The path is allowed already. */
function filePicture(path: string, loaded: string[]): NonNullable<SheetCell["image"]> | string {
    const gpu = magerie.gpu
    if (!gpu) return "A contact sheet is unavailable here."
    const bytes = magerie.fs.readFileBuffer(path)
    if (!bytes.ok) return `Could not read ${path}: ${bytes.error.message}`
    const image = gpu.loadImageFromBytes(bytes.value)
    if (!image) return `${path} is not a picture Magerie reads.`
    loaded.push(image.textureId)
    return { textureId: image.textureId, width: image.width, height: image.height }
}

/** A node's picture for a cell: an image output's texture, or a drawing
 *  rendered (its texture pushed onto `rendered`); else why not. */
function flatPicture(board: SheetBoard, nodeId: string, rendered: string[], portId?: string): NonNullable<SheetCell["image"]> | string {
    const raw = board.output(nodeId, portId)
    const name = portId === undefined ? `Node "${nodeId}"` : `Node "${nodeId}" port "${portId}"`
    if (!raw) return `${name} has no output to picture.`
    if (raw.type === "empty") return board.whyEmpty(nodeId) ?? `${name} has nothing to show yet: wire an input into it.`
    if (raw.type === "error") return `${name} failed: ${String(raw.message ?? "it gave no reason")}`
    if (raw.type === "image") {
        const handle = raw.handle as { textureId?: string; width?: number; height?: number } | undefined
        if (handle?.textureId && handle.width && handle.height) return { textureId: handle.textureId, width: handle.width, height: handle.height }
        return `${name}'s picture is not on the GPU.`
    }
    if (raw.type === "renderer2d") {
        const drawn = board.render(raw.renderable, raw.metadata)
        if (!drawn) return board.failed(nodeId) ?? `${name}'s drawing could not be rendered.`
        rendered.push(drawn.textureId)
        return drawn
    }
    return `${name}'s output is ${String(raw.type)}, which has no picture: a sheet's cell is a Mesh node, a Modifier, an image or a drawing.`
}

function drawSheet(req: SheetRequest, encode: Encode | undefined): MeshSheet {
    const gpu = magerie.gpu
    if (!gpu || !encode) return { ok: false, error: "A contact sheet is unavailable here." }
    const { rows, size, gap } = req
    const columns = Math.max(0, ...rows.map(r => r.length))
    if (rows.length === 0 || columns === 0) return { ok: false, error: "A sheet needs a cell." }
    // The strip holds the longest label: a line more for each line past one.
    const lines = Math.max(0, ...rows.flat().map(c => c?.label?.length ?? 0))
    const strip = lines === 0 ? 0 : LABEL_HEIGHT + (lines - 1) * LABEL_LINE
    const width = columns * size + (columns + 1) * gap
    const height = rows.length * (size + strip) + (rows.length + 1) * gap
    if (width > SHEET_MAX || height > SHEET_MAX) {
        return { ok: false, error: `${rows.length} by ${columns} cells of ${size} px make a sheet ${width} by ${height} px; the most is ${SHEET_MAX} a side. Ask for smaller cells or fewer of them.` }
    }
    const sheet = gpu.createTextureFromRGBA(new Uint8Array(width * height * 4), width, height)
    if (!sheet) return { ok: false, error: "The sheet could not be made." }
    try {
        gpu.clearTexture(sheet, req.background[0], req.background[1], req.background[2], 1)
        // Labels read on any ground: white on a dark one, black on a light one.
        const ink = 0.2126 * req.background[0] + 0.7152 * req.background[1] + 0.0722 * req.background[2] > 0.45 ? 0 : 1
        const cells: Array<Array<SheetPlaced | null>> = []
        for (let r = 0; r < rows.length; r++) {
            const placed: Array<SheetPlaced | null> = []
            for (let c = 0; c < rows[r].length; c++) {
                const cell = rows[r][c]
                if (!cell) {
                    placed.push(null)
                    continue
                }
                const x = gap + c * (size + gap), y = gap + r * (size + strip + gap)
                if (cell.image) {
                    const made: string[] = []
                    try {
                        const shown = shownImage(gpu, cell, cell.image, size, made)
                        if (typeof shown === "string") return { ok: false, error: `Row ${r + 1}, cell ${c + 1}: ${shown}` }
                        gpu.blitTexture(sheet, shown.textureId, x + Math.floor((size - shown.width) / 2), y + Math.floor((size - shown.height) / 2), 0, 0, shown.width, shown.height, 0, 1)
                    } finally {
                        for (const id of made) gpu.releaseTexture(id)
                    }
                    placed.push({ ...(cell.file !== undefined ? { file: cell.file } : { nodeId: cell.nodeId }), ...(cell.portId !== undefined ? { portId: cell.portId } : {}), x, y, size })
                } else {
                    const drawn = drawMesh(cell.nodeId, size, cell.view, cell.textures, cell.look, cell.snapshot)
                    if (!drawn.ok) return { ok: false, error: `Row ${r + 1}, cell ${c + 1}: ${drawn.error}` }
                    gpu.blitTexture(sheet, drawn.textureId, x, y, 0, 0, size, size, 0, 1)
                    gpu.releaseTexture(drawn.textureId)
                    placed.push({ nodeId: cell.nodeId, x, y, size, camera: drawn.camera })
                }
                if (!cell.label) continue
                // A line may run on past its cell, over the gap and the
                // strips of label-less cells, to the next label in its row
                // or the sheet's edge (#1245: one longer than its cell lost
                // its end).
                let next = c + 1
                while (next < rows[r].length && !rows[r][next]?.label) next++
                const room = (next < rows[r].length ? next * (size + gap) : width - gap) - x
                for (const [i, line] of cell.label.entries()) {
                    if (line.text.length === 0) continue
                    const [cr, cg, cb] = line.colour ?? [ink, ink, ink]
                    const text = gpu.renderTextToTexture(line.text, { fontSize: LABEL_FONT, color: { r: cr, g: cg, b: cb, a: 1 }, padding: 0, lineHeight: LABEL_LINE, align: "left" })
                    if (!text) continue
                    // Centred under its cell when it fits there; a longer one
                    // starts at the cell's left, as a left one does.
                    const w = Math.min(text.width, room), h = Math.min(text.height, LABEL_LINE)
                    const left = req.labelAlign === "centre" && w <= size ? Math.round((size - w) / 2) : 0
                    const top = (LABEL_HEIGHT - LABEL_LINE) / 2 + i * LABEL_LINE
                    gpu.blitTexture(sheet, text.textureId, x + left, y + size + top, 0, 0, w, h, 0, 1)
                    gpu.releaseTexture(text.textureId)
                }
            }
            cells.push(placed)
        }
        const png = encode(sheet, width, height, Math.max(width, height), "png")
        if (!png) return { ok: false, error: "The sheet could not be encoded." }
        return { ok: true, base64: png.base64, mime: png.mime, width, height, cells }
    } finally {
        gpu.releaseTexture(sheet)
    }
}

/** What a picture's cell shows: its crop, if it has one, then zoomed pixel
 *  for pixel (nearest, on the CPU: the GPU's resize is bilinear) or fitted
 *  into the square. Each texture made is pushed onto `made`. */
function shownImage(gpu: NonNullable<typeof magerie.gpu>, cell: SheetCell, image: NonNullable<SheetCell["image"]>, size: number,
    made: string[]): { textureId: string; width: number; height: number } | string {
    let at = image
    const { crop, zoom } = cell
    if (crop) {
        if (crop.x + crop.width > image.width || crop.y + crop.height > image.height) {
            return `its crop ${crop.width}x${crop.height} at ${crop.x}, ${crop.y} runs past the picture, ${image.width}x${image.height}.`
        }
        const part = gpu.createTextureFromRGBA(new Uint8Array(crop.width * crop.height * 4), crop.width, crop.height)
        if (!part) return "its crop could not be made."
        made.push(part)
        // Over clear, so the crop is the picture's own pixels.
        gpu.blitTexture(part, image.textureId, 0, 0, crop.x, crop.y, crop.width, crop.height, 0, 1)
        at = { textureId: part, width: crop.width, height: crop.height }
    }
    if (zoom === undefined) {
        const fitted = fitImage(gpu, at, size)
        if (!fitted) return "its picture could not be scaled."
        if (fitted.textureId !== at.textureId) made.push(fitted.textureId)
        return fitted
    }
    const width = at.width * zoom, height = at.height * zoom
    if (width > size || height > size) {
        return `${at.width}x${at.height} at zoom ${zoom} is ${width}x${height} px, past the cell's ${size}: ask size ${Math.max(width, height)}${crop ? " or a smaller crop" : " or a crop"}.`
    }
    if (zoom === 1) return at
    const read = gpu.readbackTexture(at.textureId)
    const big = read ? magerie.imaging?.zoomNearest(read.data, read.width, read.height, zoom) : undefined
    if (!big) return "its zoom is unavailable here."
    const zoomed = gpu.createTextureFromRGBA(new Uint8Array(big), width, height)
    if (!zoomed) return "its zoom could not be made."
    made.push(zoomed)
    return { textureId: zoomed, width, height }
}

/** A picture at the size that fits a cell's square, its shape kept: the
 *  picture itself when it already fits exactly, else a bilinear copy. */
function fitImage(gpu: NonNullable<typeof magerie.gpu>, image: NonNullable<SheetCell["image"]>, size: number): { textureId: string; width: number; height: number } | null {
    const scale = size / Math.max(image.width, image.height)
    const width = Math.max(1, Math.round(image.width * scale)), height = Math.max(1, Math.round(image.height * scale))
    if (width === image.width && height === image.height) return image
    const textureId = gpu.resizeTexture(image.textureId, width, height)
    return textureId ? { textureId, width, height } : null
}

const SHEET_LOOK_KEYS = ["nodeId", "file", "portId", "view", "label", "crop", "zoom", "wire", "checker", "clip", "time", "oversample"]

/** Letters for blind cells: A to Z, then AA, AB. */
const letterOf = (i: number): string => (i >= 26 ? letterOf(Math.floor(i / 26) - 1) : "") + String.fromCharCode(65 + (i % 26))

/** A seeded draw in [0, 1) (mulberry32), or Math.random with no seed. */
function drawOf(seed: number | undefined): () => number {
    if (seed === undefined) return Math.random
    let t = seed >>> 0
    return () => {
        t = (t + 0x6d2b79f5) >>> 0
        let v = Math.imul(t ^ (t >>> 15), 1 | t)
        v = (v + Math.imul(v ^ (v >>> 7), 61 | v)) ^ v
        return ((v ^ (v >>> 14)) >>> 0) / 4294967296
    }
}

/** A cell's crop: whole pixels, inside the picture's top left; else why not. */
function cropOf(raw: unknown, where: string): SheetCrop | string {
    const wrong = `${where}.crop is { x, y, width, height } in the picture's pixels from its top left, whole numbers, width and height at least 1.`
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return wrong
    const crop = raw as Record<string, unknown>
    const unknown = Object.keys(crop).find(k => !["x", "y", "width", "height"].includes(k))
    if (unknown !== undefined) return wrong
    const [x, y, width, height] = [crop.x, crop.y, crop.width, crop.height]
    const whole = (v: unknown, least: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= least
    if (!whole(x, 0) || !whole(y, 0) || !whole(width, 1) || !whole(height, 1)) return wrong
    return { x, y, width, height }
}

const HEX = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i
const hexColour = (v: unknown): [number, number, number] | null => {
    const m = typeof v === "string" ? HEX.exec(v) : null
    return m ? [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255] : null
}

/** A cell's label as its lines: text (line breaks split it), or a list of
 *  lines, each text or { text, colour: "#rrggbb" }. */
function labelLines(raw: unknown, where: string): SheetLabelLine[] | string {
    const wrong = `${where}.label is text, or a list of lines, each text or { text, colour: "#rrggbb" }.`
    if (typeof raw === "string") return raw.split("\n").map(text => ({ text }))
    if (!Array.isArray(raw)) return wrong
    const lines: SheetLabelLine[] = []
    for (const line of raw) {
        if (typeof line === "string") {
            lines.push(...line.split("\n").map(text => ({ text })))
            continue
        }
        if (typeof line !== "object" || line === null || typeof (line as { text?: unknown }).text !== "string") return wrong
        const { text, colour } = line as { text: string; colour?: unknown }
        const unknown = Object.keys(line).find(k => k !== "text" && k !== "colour")
        if (unknown !== undefined) return `${where}.label has a line with an unknown member "${unknown}". A line is text or { text, colour }.`
        const rgb = colour === undefined ? undefined : hexColour(colour)
        if (rgb === null) return `${where}.label's line colour is "#rrggbb".`
        lines.push(...text.split("\n").map(t => ({ text: t, ...(rgb ? { colour: rgb } : {}) })))
    }
    return lines
}

/** blind: the cells shuffled among their places, lettered A, B, C in
 *  reading order, each letter's key what the cell was (its label as asked,
 *  else its node or file as asked). In place; the key back. */
function blindRows(rows: SheetRequest["rows"], draw: () => number, asked: unknown[][]): Record<string, string> {
    const places: Array<[number, number]> = []
    const named: Array<{ cell: SheetCell; name: string }> = []
    rows.forEach((row, r) => row.forEach((cell, c) => {
        if (!cell) return
        places.push([r, c])
        const raw = asked[r][c] as { nodeId?: unknown; file?: unknown }
        const name = cell.label ? cell.label.map(l => l.text).filter(t => t.length > 0).join(" ") : String(raw.file ?? raw.nodeId)
        named.push({ cell, name })
    }))
    // Fisher-Yates.
    for (let i = named.length - 1; i > 0; i--) {
        const j = Math.floor(draw() * (i + 1))
        const t = named[i]
        named[i] = named[j]
        named[j] = t
    }
    const key: Record<string, string> = {}
    places.forEach(([r, c], i) => {
        const letter = letterOf(i)
        key[letter] = named[i].name
        rows[r][c] = { ...named[i].cell, label: [{ text: letter }] }
    })
    return key
}

export const pictureSheetTool: ToolHandler = {
    definition: {
        name: "picture_sheet",
        title: "Contact Sheet",
        description:
            "Several pictures in ONE PNG, to compare them side by side: a grid of square cells, each with its label under it. " +
            "A Mesh node's cell is drawn as picture draws it (view, a camera with frame, oversample, wire, checker, clip and time " +
            "mean what they mean there); any other node's is its picture (a texture, a drawing) fitted into the square, and takes none of those. A label is text (line breaks make several lines) or a list of lines, " +
            "each text or {text, colour: \"#rrggbb\"}; a line too long for its cell runs on to the next label in its row. labelAlign " +
            "(\"left\", the default, or \"centre\") is every label's. cells is the rows: [[cell, cell, ...], ...], a cell " +
            "{nodeId (a node's id or name), portId?, view?, label?, oversample?, wire?, checker?, clip?, time?} or null for an empty place; portId " +
            "pictures that output of the node (a Channel Split's \"out-r\" beside its \"out-g\"), not its first. A cell may be a picture " +
            "file in place of a node: {file (a full path), label?, crop?, zoom?}. A picture's cell (a node's picture or a file) may show crop " +
            "{x, y, width, height}, a part of it in its pixels, and zoom (1-16), each pixel a zoom x zoom block, unblurred (a 2x crop), " +
            "centred and not fitted: the cell must hold it. blind: true shuffles the cells among their places, labels them A, B, C and " +
            "answers key, each letter's label or node, which the sheet does not show (seed makes the shuffle repeatable). Returns the " +
            "image inline, or writes it to filePath, and says where each cell landed.",
        inputSchema: {
            type: "object",
            properties: {
                windowId: { type: "string", description: "Target window ID. Omit to use the active window." },
                cells: { type: "array", description: "The rows, each an array of cells: {nodeId, portId?, view?, label?, crop?, zoom?, oversample?, wire?, checker?, clip?, time?}, {file, label?, crop?, zoom?} or null." },
                blind: { type: "boolean", description: "Shuffle the cells, label them A, B, C, and answer the key (not drawn)." },
                seed: { type: "number", description: "With blind: the same seed shuffles the same way. Default: a new shuffle each time." },
                size: { type: "number", description: `A cell's side in pixels, 16-1024. Default 256. The whole sheet is at most ${SHEET_MAX} px a side.` },
                gap: { type: "number", description: "Pixels between cells and round the sheet, 0-64. Default 8." },
                background: { type: "string", description: "The colour behind the cells, \"#rrggbb\". Default \"#262626\". Labels are white on a dark one, black on a light one, unless a line names its colour." },
                labelAlign: { type: "string", enum: ["left", "centre", "center"], description: "Every label's lines from its cell's left (default) or centred under it." },
                filePath: { type: "string", description: "Write the PNG here (an absolute path ending in .png) instead of returning it inline." },
            },
            required: ["cells"],
        },
        outputSchema: {
            type: "object",
            properties: {
                width: { type: "number" },
                height: { type: "number" },
                filePath: { type: "string", description: "Where the PNG went, with filePath." },
                cells: { type: "array", description: "Row by row: each cell's nodeId (or file), its x, y and size in the sheet (pixels from the top left), and, for a Mesh node, the camera it was drawn from; null for an empty place." },
                key: { type: "object", description: "With blind: each letter's cell, its label or node or file as asked." },
            },
        },
        annotations: { readOnlyHint: true },
    },

    handle(args: Record<string, unknown>, ctx: MCPContext): ToolCallResult {
        const windowId = resolveWindowId(args, ctx)
        if (!Array.isArray(args.cells) || args.cells.length === 0) return errorResult("cells is the rows: [[{nodeId, view, label}, ...], ...].")
        const rows: SheetRequest["rows"] = []
        for (const [r, row] of args.cells.entries()) {
            if (!Array.isArray(row)) return errorResult(`cells[${r}] is a row: an array of cells.`)
            const out: typeof rows[number] = []
            for (const [c, raw] of row.entries()) {
                const where = `cells[${r}][${c}]`
                if (raw === null) {
                    out.push(null)
                    continue
                }
                if (typeof raw !== "object" || Array.isArray(raw)) return errorResult(`${where} is a cell {nodeId, view?, label?} or null.`)
                const cell = raw as Record<string, unknown>
                const unknown = Object.keys(cell).find(k => !SHEET_LOOK_KEYS.includes(k))
                if (unknown !== undefined) return errorResult(`${where} has an unknown member "${unknown}". Members: ${SHEET_LOOK_KEYS.join(", ")}.`)
                const label = cell.label === undefined ? undefined : labelLines(cell.label, where)
                if (typeof label === "string") return errorResult(label)
                const crop = cell.crop === undefined ? undefined : cropOf(cell.crop, where)
                if (typeof crop === "string") return errorResult(crop)
                if (cell.zoom !== undefined && (typeof cell.zoom !== "number" || !Number.isInteger(cell.zoom) || cell.zoom < 1 || cell.zoom > 16)) {
                    return errorResult(`${where}.zoom is a whole number 1-16: each pixel shown as a zoom x zoom block.`)
                }
                const shown = {
                    ...(label && label.some(l => l.text.length > 0) ? { label } : {}),
                    ...(crop ? { crop } : {}),
                    ...(typeof cell.zoom === "number" ? { zoom: cell.zoom } : {}),
                }
                if (cell.file !== undefined) {
                    if (cell.nodeId !== undefined) return errorResult(`${where} has nodeId and file: a cell is one picture, a node or a picture file.`)
                    if (typeof cell.file !== "string" || cell.file.length === 0) return errorResult(`${where}.file is a picture file's full path.`)
                    const meshOnly = ["portId", "view", "wire", "checker", "clip", "time", "oversample"].find(k => cell[k] !== undefined)
                    if (meshOnly) return errorResult(`${where}.${meshOnly} is for a node's cell; a picture file is drawn as it is.`)
                    const check = access(cell.file, "read")
                    if (!check.ok || !check.path) return errorResult(`${where}: ${check.error ?? "Path not allowed."}`)
                    if (!magerie.fs.exists(check.path)) return errorResult(`${where}: there is no file at ${cell.file}.`)
                    out.push({ nodeId: "", file: check.path, ...shown, look: { wire: false, checker: false } })
                    continue
                }
                if (typeof cell.nodeId !== "string" || cell.nodeId.length === 0) return errorResult(`${where} needs nodeId, a node's id or name, or file, a picture file.`)
                // An id or a label, as picture takes it (try D11 rerun, 24 Nov 2026).
                const node = resolveNodeArg(ctx, windowId, cell.nodeId)
                if (!node.ok) return errorResult(`${where}: ${node.error}`)
                if (!node.known) return errorResult(`${where}: ${noSuchNode(cell.nodeId)}`)
                const never = noPictureOf(ctx, windowId, node.id)
                if (never) return errorResult(never)
                for (const key of ["wire", "checker"]) {
                    if (cell[key] !== undefined && typeof cell[key] !== "boolean") return errorResult(`${where}.${key} is true or false.`)
                }
                if (cell.clip !== undefined && (typeof cell.clip !== "string" || cell.clip.length === 0)) return errorResult(`${where}.clip is a clip's name.`)
                if (cell.portId !== undefined && (typeof cell.portId !== "string" || cell.portId.length === 0)) return errorResult(`${where}.portId is one of the node's output ports, such as "out-r".`)
                if (cell.oversample !== undefined && typeof cell.oversample !== "number") return errorResult(`${where}.oversample is one of ${MESH_OVERSAMPLES.join(", ")}.`)
                out.push({
                    nodeId: node.id,
                    ...(typeof cell.portId === "string" ? { portId: cell.portId } : {}),
                    view: cell.view,
                    ...shown,
                    look: {
                        wire: cell.wire === true,
                        checker: cell.checker === true,
                        ...(typeof cell.clip === "string" ? { clip: cell.clip, time: typeof cell.time === "number" ? cell.time : 0 } : {}),
                        ...(typeof cell.oversample === "number" ? { oversample: cell.oversample } : {}),
                    },
                })
            }
            rows.push(out)
        }
        const whole = (key: string, low: number, high: number, fallback: number): number =>
            typeof args[key] === "number" && Number.isFinite(args[key]) ? Math.min(high, Math.max(low, Math.round(args[key] as number))) : fallback
        const background = hexColour(args.background === undefined ? "#262626" : args.background)
        if (!background) return errorResult("background is a colour as \"#rrggbb\".")
        const align = args.labelAlign === undefined ? "left" : args.labelAlign === "center" ? "centre" : args.labelAlign
        if (align !== "left" && align !== "centre") return errorResult("labelAlign is \"left\" or \"centre\".")
        const filePath = typeof args.filePath === "string" && args.filePath.length > 0 ? args.filePath : undefined
        if (filePath) {
            const check = access(filePath, "write", { extensions: ["png"] })
            if (!check.ok) return errorResult(check.error ?? "Path not allowed.")
        }
        if (args.blind !== undefined && typeof args.blind !== "boolean") return errorResult("blind is true or false.")
        if (args.seed !== undefined && (typeof args.seed !== "number" || !Number.isInteger(args.seed))) return errorResult("seed is a whole number: the same seed shuffles the same way.")
        const key = args.blind === true ? blindRows(rows, drawOf(args.seed as number | undefined), args.cells as unknown[][]) : null
        const sheet = ctx.pictureSheet(windowId, {
            rows, size: whole("size", 16, 1024, 256), gap: whole("gap", 0, 64, 8), background, labelAlign: align,
        })
        if (!sheet.ok) return errorResult(sheet.error)
        const facts: Record<string, unknown> = { width: sheet.width, height: sheet.height, cells: sheet.cells, ...(key ? { key } : {}) }
        if (filePath) {
            const bytes = base64Decode(sheet.base64)
            const written = bytes ? magerie.fs.writeFileBuffer(filePath, bytes) : null
            if (!written || !written.ok) return errorResult(`Could not write ${filePath}${written && !written.ok ? `: ${written.error.message}` : "."}`)
            return jsonResult({ ...facts, filePath })
        }
        return {
            content: [
                { type: "text", text: JSON.stringify(facts, null, 2) },
                { type: "image", data: sheet.base64, mimeType: sheet.mime },
            ],
            structuredContent: facts,
        }
    },
}
