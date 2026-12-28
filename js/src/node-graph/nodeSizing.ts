// Resize floor and content height of every node kind, outside React (spawn,
// param commits, resize clamps, MCP).

import { BRUSH_PREVIEW_HEIGHT } from "./types"
import { getNodeRegistry } from "../nodes"
import type { NodeDefinition, NodeSizing, ParameterSchema } from "../nodes"
import { nodeHasPreview, nodeCanCollapse, getNodePreviewLayout, getMinimalGeometryFor } from "./nodePreviewLayout"
import { frameBakerHeight } from "./frameBakerChrome"
import { hasNodeBody, getNodeBodySize } from "./nodeBodyRegistry"
import { RANGE_SLIDER_HIT_HEIGHT } from "./controls/BrushRangeSlider"
import { GRADIENT_EDITOR_LABEL_GAP, GRADIENT_EDITOR_BAR_HEIGHT } from "./controls/GradientStopsEditor"
import { CURVE_EDITOR_CANVAS_HEIGHT } from "./controls/CurvePointsEditor"
import { MULTILINE_MIN_HEIGHT } from "./controls/TextControl"
import {
    nodeSectionHeaderHeight,
    NODE_SECTION_HEADER_ICON_SIZE,
    NODE_SECTION_HEADER_TEXT_MARGIN_TOP,
    NODE_SECTION_HEADER_EXPANDED_MARGIN_BOTTOM,
    NODE_SECTION_HEADER_FONT_SIZE,
    SLIDER_HIT_HEIGHT,
    SLIDER_ENDPOINT_ROW_HEIGHT,
} from "../components"
import {
    NODE_WIDTH,
    NODE_HEIGHT,
    HEADER_HEIGHT,
    PORT_SIZE,
    PORT_ROW_HEIGHT,
    PORT_SECTION_PADDING,
    CONTROL_HEIGHTS,
    PARAM_CONTAINER_PADDING,
    isPortVisibleForParams,
    MIN_NODE_WIDTH,
    MIN_NODE_HEIGHT,
} from "../graph-model"

// Font metrics are an FFI round-trip, constant per fontSize, and
// calculateNodeMinSize runs per node per render (every interim slider frame).
type CachedFontMetrics = { ascent: number; descent: number; capHeight: number; xHeight: number }
const fontMetricsByFontSize = new Map<number, CachedFontMetrics>()
export function getCachedFontMetrics(fontSize: number): CachedFontMetrics {
    const hit = fontMetricsByFontSize.get(fontSize)
    if (hit) return hit
    const m = magerie.getFontMetrics({ fontSize, osTextScale: false })
    // Native answers zeros for a font it can't resolve: keep only an answer,
    // so the next call asks again (#937).
    if (m.ascent + m.descent > 0) fontMetricsByFontSize.set(fontSize, m)
    return m
}

/** The param controls' label font (typo.fontSizeLg), hardcoded: this module
 *  runs outside React. */
const SLIDER_LABEL_FONT_SIZE = 15

/** SectionLabel's font (typo.fontSizeXs): a flat group's label row. */
const SECTION_LABEL_FONT_SIZE = 11

/** The lock toggle on a linked slider's label row (NodeParameters): a 20x20
 *  hit target, taller than the label it sits beside. */
export const PARAM_LOCK_TOGGLE_SIZE = 20

/** Node.tsx's bodyHint: BodyText at fontSizeXs, padded 10 each side, 2 above
 *  and 8 below. */
const BODY_HINT_FONT_SIZE = 11
const BODY_HINT_PADDING_H = 10
const BODY_HINT_PADDING_TOP = 2
const BODY_HINT_PADDING_BOTTOM = 8

/** The subgraph's "Double-click to Enter" placeholder (Node.tsx). */
export const SUBGRAPH_EMPTY_MIN_HEIGHT = 56

function labelCapHeight(fontSize = SLIDER_LABEL_FONT_SIZE): number {
    return Math.round(getCachedFontMetrics(fontSize).capHeight)
}

/** BrushRangeSlider row: the min / label / max line (cap-trim fontSizeLg) +
 *  rail + marginBottom 8. */
export function rangeSliderRowHeight(): number {
    return labelCapHeight() + RANGE_SLIDER_HIT_HEIGHT + 8
}

/** Rendered flow height of one param row, as NodeParameters draws it at
 *  spawn. The slider shell is label row (paddingTop 6 + cap-trim fontSizeLg,
 *  or the lock toggle on a linked slider, + paddingBottom 2) + hit area +
 *  marginBottom 8: font-dependent, so not a CONTROL_HEIGHTS entry. `number`
 *  draws it only with both min and max. The gradient and curve editors carry
 *  the same label font. */
export function getControlRowHeight(schema: {
    type: string
    min?: number
    max?: number
    link?: unknown
    hideLabel?: boolean
    multiline?: boolean
}): number {
    const rendersSliderShell = schema.type === "slider"
        || (schema.type === "number" && schema.min !== undefined && schema.max !== undefined)
    if (rendersSliderShell) {
        const labelRow = schema.type === "slider" && schema.link
            ? Math.max(labelCapHeight(), PARAM_LOCK_TOGGLE_SIZE)
            : labelCapHeight()
        return 6 + labelRow + 2 + SLIDER_HIT_HEIGHT + 8
    }
    if (schema.type === "gradient") {
        return labelCapHeight() + GRADIENT_EDITOR_LABEL_GAP + GRADIENT_EDITOR_BAR_HEIGHT + 8
    }
    if (schema.type === "curve") {
        const labelRow = schema.hideLabel ? 0 : 6 + labelCapHeight() + 2
        return labelRow + CURVE_EDITOR_CANVAS_HEIGHT + 8
    }
    if (schema.type === "text" && schema.multiline) {
        return MULTILINE_MIN_HEIGHT + 8
    }
    return CONTROL_HEIGHTS[schema.type] ?? 36
}

/** A flat group's SectionLabel (NodeParameters): marginTop 10 unless it is
 *  the first row, the cap-trim label, marginBottom 6. */
function sectionLabelHeight(first: boolean): number {
    return (first ? 0 : 10) + labelCapHeight(SECTION_LABEL_FONT_SIZE) + 6
}

/** Wrapped hint heights by width and text: an FFI measure, constant per pair,
 *  as the font metrics above. */
const bodyHintTextHeights = new Map<string, number>()

/** Node.tsx's bodyHint strip, drawn while no input is wired (a spawn): the
 *  hint wraps at the node's width, measured by the engine that lays it out. */
function bodyHintHeight(definition: NodeDefinition, width: number): number {
    const hint = definition.bodyHint
    if (!hint) return 0
    const key = `${width}|${hint}`
    let textHeight = bodyHintTextHeights.get(key)
    if (textHeight === undefined) {
        const m = magerie.measureText(hint, {
            fontSize: BODY_HINT_FONT_SIZE,
            osTextScale: false,
            maxWidth: width - 2 * BODY_HINT_PADDING_H,
        })
        // Null pre-init: keep only an answer, so the next call asks again.
        if (!m) return 0
        textHeight = Math.ceil(m.height)
        bodyHintTextHeights.set(key, textHeight)
    }
    return BODY_HINT_PADDING_TOP + textHeight + BODY_HINT_PADDING_BOTTOM
}

/**
 * THE param-row visibility predicate. NodeParameters (what renders),
 * calculateNodeMinSize (spawn height) and usePortPositions (aligned-port
 * diamonds) must agree, so none keeps its own copy.
 *
 * Excludes group-collapse on purpose: that is a sizing question, not whether
 * the row exists.
 */
export function isParamRowRendered(
    key: string,
    schema: ParameterSchema,
    params: Record<string, unknown>,
): boolean {
    // Retired: stays in `parameters` so saved docs and scripts keep the key.
    if (schema.deprecated) return false

    // Live, but another control carries it (a slider pair's lock flag).
    if (schema.hidden) return false

    if (schema.type === "text" && (schema as { hideWhenEmpty?: boolean }).hideWhenEmpty) {
        const v = params[key]
        if (typeof v !== "string" || v.length === 0) return false
    }

    if (!schema.visibleWhen) return true
    const conds = Array.isArray(schema.visibleWhen) ? schema.visibleWhen : [schema.visibleWhen]
    return conds.every(c => c.values.includes(params[c.param]))
}

/** Give each visible aligned param a slot on its folded group's header, in
 *  schema order. Input and output ports on the same row share its Y. */
export function groupedParamPortKeys(
    definition: NodeDefinition,
    params: Record<string, unknown>,
    entries: ReadonlyArray<readonly [string, ParameterSchema]>,
    visibleKeys?: ReadonlySet<string>,
): Map<string, string[]> {
    const groups = new Map<string, string[]>()
    if (!definition.parameterGroups) return groups
    const keys = new Set([...definition.ports.inputs, ...definition.ports.outputs]
        .filter(port => port.alignWithParam && isPortVisibleForParams(port, params))
        .map(port => port.alignWithParam))
    for (const [key, schema] of entries) {
        const group = schema.group
        if (!group || !definition.parameterGroups[group] || !keys.has(key)) continue
        if ((visibleKeys && !visibleKeys.has(key)) || !isParamRowRendered(key, schema, params)) continue
        const members = groups.get(group)
        if (members) members.push(key)
        else groups.set(group, [key])
    }
    return groups
}

export function groupPortCenterY(headerHeight: number, count: number, index: number): number {
    return headerHeight / 2 + (index - (count - 1) / 2) * PORT_ROW_HEIGHT
}

export function parameterGroupHeaderHeight(portCount = 0): number {
    const capHeight = getCachedFontMetrics(NODE_SECTION_HEADER_FONT_SIZE).capHeight
    return Math.max(nodeSectionHeaderHeight(capHeight), portCount * PORT_ROW_HEIGHT)
}

/**
 * Spawn height of the param rows as NodeParameters draws them: rowWith and
 * range pairs as one row, default-collapsed groups as their header alone.
 * `entries` is `parameters`, except a code node's controls block.
 */
function parameterRowsHeight(
    definition: NodeDefinition,
    entries: ReadonlyArray<[string, ParameterSchema]>,
    currentParams: Record<string, unknown>,
): number {
    let paramHeight = 0
    const paramEntries = entries
    const rowCounted = new Set<string>()
    let visibleCount = 0
    // Default-collapsed groups spawn folded (fold state always starts from
    // the schema), which keeps long nodes at a sane creation height;
    // expanding later grows the body via measured heights.
    const countedGroupHeaders = new Set<string>()
    const portsByGroup = groupedParamPortKeys(definition, currentParams, entries)
    // NodeParameters labels a group where its run of rows starts: a
    // collapsible group with its header (once), any other with a flat label.
    let lastGroup: string | undefined
    for (const [key, schema] of paramEntries) {
        if (!isParamRowRendered(key, schema, currentParams)) continue

        const groupCfg = schema.group ? definition.parameterGroups?.[schema.group] : undefined
        if (schema.group && schema.group !== lastGroup) {
            lastGroup = schema.group
            if (!groupCfg) {
                paramHeight += sectionLabelHeight(visibleCount === 0)
                visibleCount++
            }
        }
        if (rowCounted.has(key)) continue

        if (groupCfg) {
            if (!countedGroupHeaders.has(schema.group!)) {
                countedGroupHeaders.add(schema.group!)
                const foldedPortCount = groupCfg.collapsed === false ? 0 : portsByGroup.get(schema.group!)?.length
                paramHeight += parameterGroupHeaderHeight(foldedPortCount)
                // NodeSectionHeader's marginBottom: collapsed ones stack flush.
                if (groupCfg.collapsed === false) {
                    paramHeight += NODE_SECTION_HEADER_EXPANDED_MARGIN_BOTTOM
                }
                visibleCount++
            }
            if (groupCfg.collapsed !== false) continue
        }

        const rowWith = (schema as { rowWith?: string }).rowWith
        if (rowWith) rowCounted.add(rowWith)

        // The MIN param draws one two-handle slider; the MAX param has no row.
        const rangeWith = (schema as { rangeWith?: string }).rangeWith
        if (rangeWith) {
            rowCounted.add(rangeWith)
            paramHeight += rangeSliderRowHeight()
            visibleCount++
            continue
        }

        paramHeight += getControlRowHeight(schema as Parameters<typeof getControlRowHeight>[0])
        visibleCount++
    }
    if (visibleCount > 0) {
        paramHeight += PARAM_CONTAINER_PADDING
    }
    return paramHeight
}

type NodeSize = { width: number; height: number }

type Sizer<K extends NodeSizing["kind"]> = (
    definition: NodeDefinition,
    sizing: Extract<NodeSizing, { kind: K }>,
    params: Record<string, unknown> | undefined,
) => NodeSize

/** Mapped type: a NodeSizing kind without a sizer is a type error. */
const SIZERS: { [K in NodeSizing["kind"]]: Sizer<K> } = {
    // The generic <Node> draws its content and nothing else (no resize, no
    // floor), so this is the drawn height exactly: placement reads it. A
    // body that declares `auto` (Markdown) is drawn at its stored height and
    // keeps the floor.
    auto: (definition, _sizing, params) => {
        const width = contentWidth(definition)
        return contentSize(definition, HEADER_HEIGHT
            + (autoPortsFloat(definition) ? 0 : portSectionHeight(definition, params))
            + bodyHintHeight(definition, width)
            + autoParamHeight(definition, params), { floor: hasNodeBody(definition.type) })
    },
    resizable: (definition, sizing, params) => {
        const inputs = sizing.portManifestFloor
            ? ((params?.portManifest ?? []) as unknown[]).length
            : 0
        const portsMinHeight = inputs > 0
            ? inputs * PORT_SIZE + (inputs - 1) * 10 + 24
            : 0
        return {
            width: definition.minWidth ?? Math.max(MIN_NODE_WIDTH, definition.width ?? NODE_WIDTH),
            height: Math.max(definition.minHeight ?? definition.height ?? NODE_HEIGHT, portsMinHeight, MIN_NODE_HEIGHT),
        }
    },
    fixed: (definition) => ({ width: definition.width ?? NODE_WIDTH, height: definition.height ?? NODE_HEIGHT }),
    body: (definition, _sizing, params) => {
        const size = getNodeBodySize(definition.type)
        // Loud: a "body" kind with no registered size has no floor at all.
        // node-body-sizes.test checks every one is registered on the app's
        // boot path.
        if (!size) throw new Error(`calculateNodeMinSize: "${definition.type}" is sized by its body, and its registration carries no size`)
        return size(definition, params)
    },
    filterChain: (definition, _sizing, params) => {
        const p = (params ?? definition.getDefaultParams()) as { filters?: unknown[] }
        const filterCount = Array.isArray(p.filters) ? p.filters.length : 0
        return {
            width: definition.width ?? NODE_WIDTH,
            height: frameBakerHeight(filterCount),
        }
    },
    sizeParams: (definition, _sizing, params) => {
        const p = (params ?? definition.getDefaultParams()) as Record<string, unknown>
        const w = typeof p.width === "number" ? p.width : (definition.width ?? NODE_WIDTH)
        const h = typeof p.height === "number" ? p.height : (definition.height ?? NODE_HEIGHT)
        return {
            width: Math.max(definition.minWidth ?? MIN_NODE_WIDTH, w),
            height: Math.max(definition.minHeight ?? MIN_NODE_HEIGHT, h),
        }
    },
    // Containers skip the HEADER_HEIGHT pad (Node.tsx). The "Double-click to
    // Enter" placeholder shows only with no port and no asset row.
    portSlots: (definition, _sizing, params) => {
        const portSlots = (params?.portSlots ?? []) as Array<{ direction: string }>
        const assetSlots = (params?.assetSlots ?? []) as Array<{ nodeId: string }>
        const inputCount = portSlots.filter(p => p.direction === "input").length
        const outputCount = portSlots.filter(p => p.direction === "output").length
        const maxPorts = Math.max(inputCount, outputCount)
        const hasContent = maxPorts > 0 || assetSlots.length > 0
        const portsHeight = maxPorts > 0
            ? PORT_SECTION_PADDING * 2 + maxPorts * PORT_ROW_HEIGHT
            : 0
        // Same row height as ports, plus a sliver above the first asset row
        // when ports sit above it.
        const ASSET_ROW_HEIGHT = 28
        const ASSET_SECTION_GAP = 6
        const assetsHeight = assetSlots.length > 0
            ? (portsHeight > 0 ? ASSET_SECTION_GAP : PORT_SECTION_PADDING)
              + assetSlots.length * ASSET_ROW_HEIGHT
              + PORT_SECTION_PADDING
            : 0
        const emptyHeight = hasContent ? 0 : SUBGRAPH_EMPTY_MIN_HEIGHT
        // Drawn by the generic <Node> at its content: no floor.
        const bodyHeight = portsHeight + assetsHeight + emptyHeight
        return {
            width: definition.minWidth ?? Math.max(MIN_NODE_WIDTH, definition.width ?? NODE_WIDTH),
            height: definition.minHeight ?? bodyHeight,
        }
    },
    floor: (definition) => {
        const sideInputs = definition.ports.inputs.filter(p => !p.side || p.side === "left")
        const sideOutputs = definition.ports.outputs.filter(p => !p.side || p.side === "right")
        const maxPorts = Math.max(sideInputs.length, sideOutputs.length)
        const portAreaHeight = maxPorts > 0
            ? maxPorts * PORT_SIZE + (maxPorts - 1) * 10
            : 0
        return {
            width: definition.minWidth ?? definition.width ?? NODE_WIDTH,
            height: definition.minHeight ?? definition.height ?? (HEADER_HEIGHT + portAreaHeight + 16),
        }
    },
}

const AUTO_SIZING: NodeSizing = { kind: "auto" }
const RESIZABLE_SIZING: NodeSizing = { kind: "resizable" }

/** Declared rule, else: registered body -> `resizable` (the row count cannot
 *  see a custom body), generic <Node> -> `auto`. */
export function resolveNodeSizing(definition: NodeDefinition): NodeSizing {
    const declared = definition.capabilities?.sizing
    if (declared) return declared
    return hasNodeBody(definition.type) ? RESIZABLE_SIZING : AUTO_SIZING
}

function runSizer(definition: NodeDefinition, sizing: NodeSizing, params: Record<string, unknown> | undefined): NodeSize {
    return (SIZERS[sizing.kind] as Sizer<NodeSizing["kind"]>)(definition, sizing, params)
}

/** The generic <Node> draws these at their content height: nothing reads
 *  their stored height back, so it is the content's, never larger. A
 *  registered body is drawn at its stored height. */
export function drawnAtContentHeight(definition: NodeDefinition): boolean {
    if (hasNodeBody(definition.type)) return false
    const kind = resolveNodeSizing(definition).kind
    return kind === "auto" || kind === "portSlots"
}

/** A generic (auto-sized) node whose ports float at its sides with no label
 *  rows (capabilities.sideFloatingPorts and noPortRows, the body nodes): the
 *  ports take no height; portPosition.ts places the circles. Any other node
 *  keeps its rows as it draws them (Frames to Video floats its ports and
 *  keeps its rows). */
export function autoPortsFloat(definition: NodeDefinition | undefined): boolean {
    const caps = definition?.capabilities
    return !!caps?.sideFloatingPorts && !!caps.noPortRows && resolveNodeSizing(definition!).kind === "auto"
}

/** Parameter-aligned and visibleWhen-hidden ports take no row. */
function portSectionHeight(definition: NodeDefinition, params: Record<string, unknown> | undefined): number {
    const portParams = params ?? (definition.getDefaultParams() as Record<string, unknown>)
    const isPortVisible = (p: { alignWithParam?: string; visibleWhen?: { param: string; values?: unknown[]; min?: number } }) => {
        if (p.alignWithParam) return false
        if (!p.visibleWhen) return true
        const val = portParams[p.visibleWhen.param]
        if (p.visibleWhen.min !== undefined) {
            const num = typeof val === "number" ? val : typeof val === "string" ? Number(val) : NaN
            return !isNaN(num) && num >= p.visibleWhen.min
        }
        return p.visibleWhen.values ? p.visibleWhen.values.includes(val) : true
    }
    const primaryInputCount = definition.ports.inputs.filter(isPortVisible).length
    const primaryOutputCount = definition.ports.outputs.filter(isPortVisible).length
    const maxPorts = Math.max(primaryInputCount, primaryOutputCount)
    return maxPorts > 0
        ? PORT_SECTION_PADDING * 2 + maxPorts * PORT_ROW_HEIGHT
        : 0
}

/** The parameter rows and the strips above them. */
function autoParamHeight(definition: NodeDefinition, params: Record<string, unknown> | undefined): number {
    const paramEntries = Object.entries(definition.parameters)
    if (paramEntries.length === 0) return 0
    const currentParams = params ?? (definition.getDefaultParams() as Record<string, unknown>)
    let paramHeight = parameterRowsHeight(definition, paramEntries, currentParams)

    // HistogramStrip: 56px well + 6px margin.
    if (definition.capabilities?.inputHistogram) {
        paramHeight += 56 + 6
    }

    // HueBandStrip: 24px spectrum + 14px lane + 6px margin.
    if (definition.capabilities?.hueBand) {
        paramHeight += 24 + 14 + 6
    }
    return paramHeight
}

/** A "body"-sized node's floor around a body of `bodyHeight`: the header,
 *  the port section and the floors `contentSize` applies. */
export function bodyContentSize(definition: NodeDefinition, params: Record<string, unknown> | undefined, bodyHeight: number): NodeSize {
    return contentSize(definition, HEADER_HEIGHT + portSectionHeight(definition, params) + bodyHeight, { floor: true })
}

function contentWidth(definition: NodeDefinition): number {
    return definition.minWidth ?? Math.max(MIN_NODE_WIDTH, definition.width ?? NODE_WIDTH)
}

/** Adds the in-body square preview (between header pad and ports);
 *  definition.minWidth / minHeight, when set, bypass the global floors.
 *  `floor`: MIN_NODE_HEIGHT, for a body that can be sized below its
 *  content; a generic node is drawn at its content and takes none. */
function contentSize(definition: NodeDefinition, contentHeight: number, { floor }: { floor: boolean }): NodeSize {
    const baseWidth = definition.width ?? NODE_WIDTH
    let minHeight = contentHeight
    if (nodeHasPreview(definition)) {
        minHeight += getNodePreviewLayout(baseWidth).totalHeight
    }
    return {
        width: contentWidth(definition),
        height: definition.minHeight ?? (floor ? Math.max(minHeight, MIN_NODE_HEIGHT) : minHeight),
    }
}

/**
 * The resize floor. `minimal`: a preview-eligible node is exactly its preview
 * rect, everything else hidden and ports floating on the sides. Otherwise the
 * definition's sizing rule (see NodeSizing).
 */
export function calculateNodeMinSize(
    type: string,
    params?: Record<string, unknown>,
    minimal?: boolean,
): { width: number; height: number } {
    const definition = getNodeRegistry().get(type)

    if (!definition) {
        return { width: Math.max(MIN_NODE_WIDTH, NODE_WIDTH), height: Math.max(HEADER_HEIGHT, MIN_NODE_HEIGHT) }
    }

    // The rect covers the pixels the preview held, so toggling reads as the
    // chrome imploding; the caller shifts x/y (handleToggleMinimal).
    if (minimal && nodeCanCollapse(definition)) {
        const fullSide = Math.max(MIN_NODE_WIDTH, definition.width ?? NODE_WIDTH)
        const { width, height } = getMinimalGeometryFor(definition, fullSide, HEADER_HEIGHT)
        return { width, height }
    }

    return runSizer(definition, resolveNodeSizing(definition), params)
}
