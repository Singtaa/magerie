// Brush Library Hook
// Manages the brush preset collection state.
// Uses useReducer for state management with action-based API.

import { useReducer, useCallback, useMemo } from "react"
import type { BrushPreset, BrushLibraryAction, BrushLibraryState, UseBrushLibraryOptions, UseBrushLibraryResult } from "./types"
import type { BrushSettings, BrushDynamics, BrushDefinition } from "../brush"
import type { BrushNodeParams } from "../document"
import { createDefaultPreset } from "./defaults"

function generateId(): string {
    return Math.random().toString(36).slice(2)
}

function deriveCategories(presets: BrushPreset[]): string[] {
    const seen = new Set<string>()
    const result: string[] = []
    for (const preset of presets) {
        if (!seen.has(preset.category)) {
            seen.add(preset.category)
            result.push(preset.category)
        }
    }
    return result
}

type LibraryAction =
    | BrushLibraryAction
    | { type: "setActiveCategory"; category: string | null }

interface ReducerState {
    presets: BrushPreset[]
    selectedPresetId: string | null
    activeCategory: string | null
}

function reducer(state: ReducerState, action: LibraryAction): ReducerState {
    switch (action.type) {
        case "select": {
            return { ...state, selectedPresetId: action.presetId }
        }

        case "update": {
            // `changes` is a partial BrushDefinition — merge into the preset's
            // definition. Envelope fields have dedicated actions (rename /
            // togglePublic) and are unreachable here by construction.
            return {
                ...state,
                presets: state.presets.map(p =>
                    p.id === action.presetId
                        ? { ...p, definition: { ...p.definition, ...action.changes } }
                        : p
                ),
            }
        }

        case "create": {
            const id = generateId()
            const newPreset = createDefaultPreset(id)
            // Place new presets at the end with a sortOrder after the highest existing one
            const maxSort = state.presets.reduce((max, p) => Math.max(max, p.sortOrder), -1)
            newPreset.sortOrder = maxSort + 1
            return {
                ...state,
                presets: [...state.presets, newPreset],
                selectedPresetId: id,
            }
        }

        case "duplicate": {
            const source = state.presets.find(p => p.id === action.sourceId)
            if (!source) return state
            const id = generateId()
            const maxSort = state.presets.reduce((max, p) => Math.max(max, p.sortOrder), -1)
            const duplicate: BrushPreset = {
                ...source,
                id,
                name: source.name + " Copy",
                isBuiltIn: false,
                isPublic: false,
                source: "custom",
                importedFrom: undefined,
                sortOrder: maxSort + 1,
            }
            return {
                ...state,
                presets: [...state.presets, duplicate],
                selectedPresetId: id,
            }
        }

        case "delete": {
            const target = state.presets.find(p => p.id === action.presetId)
            if (!target || target.isBuiltIn) return state

            const index = state.presets.indexOf(target)
            const remaining = state.presets.filter(p => p.id !== action.presetId)

            // Select the previous preset, or the next one, or null
            let newSelectedId: string | null = state.selectedPresetId
            if (state.selectedPresetId === action.presetId) {
                if (remaining.length === 0) {
                    newSelectedId = null
                } else {
                    const prevIndex = Math.min(index - 1, remaining.length - 1)
                    newSelectedId = remaining[Math.max(0, prevIndex)].id
                }
            }

            return {
                ...state,
                presets: remaining,
                selectedPresetId: newSelectedId,
            }
        }

        case "rename": {
            return {
                ...state,
                presets: state.presets.map(p =>
                    p.id === action.presetId ? { ...p, name: action.name } : p
                ),
            }
        }

        case "import": {
            const maxSort = state.presets.reduce((max, p) => Math.max(max, p.sortOrder), -1)
            const imported = action.presets.map((preset, i) => ({
                ...preset,
                sortOrder: maxSort + 1 + i,
            }))
            return {
                ...state,
                presets: [...state.presets, ...imported],
            }
        }

        case "togglePublic": {
            return {
                ...state,
                presets: state.presets.map(p =>
                    p.id === action.presetId ? { ...p, isPublic: !p.isPublic } : p
                ),
            }
        }

        case "setActiveCategory": {
            return { ...state, activeCategory: action.category }
        }

        default:
            return state
    }
}

export function useBrushLibrary(options: UseBrushLibraryOptions): UseBrushLibraryResult {
    const [reducerState, rawDispatch] = useReducer(reducer, {
        presets: options.initialPresets,
        selectedPresetId: options.selectedPresetId ?? null,
        activeCategory: null,
    })

    const dispatch = useCallback((action: BrushLibraryAction) => {
        rawDispatch(action)
    }, [])

    const setActiveCategory = useCallback((category: string | null) => {
        rawDispatch({ type: "setActiveCategory", category })
    }, [])

    const state: BrushLibraryState = useMemo(() => {
        const categories = deriveCategories(reducerState.presets)
        const filteredPresets = reducerState.activeCategory === null
            ? reducerState.presets
            : reducerState.presets.filter(p => p.category === reducerState.activeCategory)

        return {
            presets: filteredPresets,
            selectedPresetId: reducerState.selectedPresetId,
            categories,
            activeCategory: reducerState.activeCategory,
        }
    }, [reducerState])

    return { state, dispatch, setActiveCategory }
}

/**
 * Hydrate a stored {@link BrushDefinition} into a runtime {@link BrushSettings}
 * for the brush engine. The definition carries the persistent brush config
 * (shape, stroke path, dynamics, wet-mix, grain); `size`, `color`, `opacity`
 * are ephemeral tool state supplied by the toolbar at paint time.
 *
 * This is the single hydrate path — `presetToBrushSettings` and
 * `brushNodeParamsToBrushSettings` are thin wrappers over it.
 */
export function brushDefinitionToSettings(
    def: BrushDefinition,
    size: number,
    color: { r: number; g: number; b: number },
    opacity: number,
): BrushSettings {
    // Flat pressure-dynamics fields → the engine's structured mapping. An
    // identity range (min === max === 1) resolves to a no-op in the
    // StrokeCoordinator, so building all three unconditionally is
    // behavior-equivalent to the pre-0a gated preset path.
    const dynamics: BrushDynamics = {
        size: { min: def.sizeMin, max: def.sizeMax, curve: def.sizeCurve },
        opacity: { min: def.opacityMin, max: def.opacityMax, curve: def.opacityCurve },
        // Flow is a static scalar fed through the dynamics path (min === max)
        // so the engine folds it into per-dab alpha. Top-level
        // BrushSettings.flow stays unset so native opts still receive flow = 1.
        flow: { min: def.flow, max: def.flow, curve: 1 },
    }
    return {
        size,
        color,
        opacity,
        spacing: def.spacing,
        blendMode: def.blendMode,
        dynamics,
        smoothing: def.smoothing,
        pressureSmoothing: def.pressureSmoothing,
        shapeTexturePath: def.shapeAssetPath,
        rotationMode: def.rotationMode,
        // Definition stores the base angle in degrees (user-facing); the
        // engine wants radians. This is the single deg→rad boundary.
        rotation: (def.rotation ?? 0) * Math.PI / 180,
        rotationScatter: def.rotationScatter,
        rotationFollowStroke: def.rotationFollowStroke,
        rotationRandomized: def.rotationRandomized,
        count: def.count,
        countJitter: def.countJitter,
        roundness: def.roundness,
        flipX: def.flipX,
        flipY: def.flipY,
        pixelShape: def.pixelShape === "round" || def.pixelShape === "square" ? def.pixelShape : undefined,
        previewBackdrop: def.previewBackdrop,
        spacingJitter: def.spacingJitter,
        jitterLateral: def.jitterLateral,
        jitterLinear: def.jitterLinear,
        fallOff: def.fallOff,
        flowSizeFrom: def.flowSizeFrom,
        flowSizeTo: def.flowSizeTo,
        flowSizeGain: def.flowSizeGain,
        renderingMode: def.renderingMode,
        dilution: def.dilution,
        charge: def.charge,
        wetnessJitter: def.wetnessJitter,
        pull: def.pull,
        grade: def.grade,
        wetMixBlur: def.wetMixBlur,
        wetMixBlurJitter: def.wetMixBlurJitter,
        grainTexturePath: def.grainAssetPath,
        grainMode: def.grainMode,
        grainApply: def.grainApply,
        grainDetail: def.grainDetail,
        grainDepthMin: def.grainDepthMin,
        grainMovement: def.grainMovement,
        grainDepth: def.grainDepth,
        grainScale: def.grainScale,
        buildup: def.buildup,
        wetEdges: def.wetEdges,
        burntEdges: def.burntEdges,
        burntEdgesBlendMode: def.burntEdgesBlendMode,
        wetBlur: def.wetBlur,
        taperStartLength: def.taperStartLength,
        taperEndLength: def.taperEndLength,
        taperSize: def.taperSize,
        taperOpacity: def.taperOpacity,
        taperPressure: def.taperPressure,
        taperTip: def.taperTip,
        pressureCurve: def.pressureCurve,
        tiltAngle: def.tiltAngle,
        tiltSize: def.tiltSize,
        tiltOpacity: def.tiltOpacity,
        tiltGradation: def.tiltGradation,
        tiltRoundness: def.tiltRoundness,
        rotationFollowTilt: def.rotationFollowTilt,
    }
}

/**
 * Convert a MAL preset to BrushSettings. Thin wrapper over
 * {@link brushDefinitionToSettings}; size / color / opacity are toolbar state.
 */
export function presetToBrushSettings(
    preset: BrushPreset,
    size: number,
    color: { r: number; g: number; b: number },
    opacity: number
): BrushSettings {
    return brushDefinitionToSettings(preset.definition, size, color, opacity)
}

/**
 * Convert a Brush node's params to BrushSettings for the built-in preview
 * canvas. Params ARE a {@link BrushDefinition} (+ preview cache), so this just
 * hydrates with the preview scratchpad's tool state: black, base preview
 * size, full opacity. Lateral spread comes from `jitterLateral` alone (the
 * legacy duplicate `scatter` field was folded into it and removed), so the
 * preview matches a MAL preset with identical params.
 */
export function brushNodeParamsToBrushSettings(params: BrushNodeParams): BrushSettings {
    return brushDefinitionToSettings(params, 12, { r: 0, g: 0, b: 0 }, 1)
}

/**
 * Hydrate a brush node's *current* params into runtime BrushSettings,
 * resolving its shape + grain textures from upstream connections. `textureFor`
 * maps an upstream node id to its live output texture id (or undefined).
 * Connections are typed structurally so brush-library stays decoupled from the
 * graph-model module. Shared by initial brush selection and the live re-sync
 * that keeps an already-picked brush in step with in-place param edits.
 */
export function hydrateBrushNodeFromConnections(
    nodeId: string,
    params: BrushNodeParams,
    connections: ReadonlyArray<{ toNodeId: string; toPortId: string; fromNodeId: string }>,
    textureFor: (fromNodeId: string) => string | undefined,
): BrushSettings {
    const settings = brushNodeParamsToBrushSettings(params)
    const shapeConn = connections.find(c =>
        c.toNodeId === nodeId && (c.toPortId === "in-shape" || c.toPortId === `${nodeId}-in-shape`)
    )
    if (shapeConn) {
        const id = textureFor(shapeConn.fromNodeId)
        if (id) settings.shapeTextureId = id
    }
    const grainConn = connections.find(c =>
        c.toNodeId === nodeId && (c.toPortId === "in-grain" || c.toPortId === `${nodeId}-in-grain`)
    )
    if (grainConn) {
        const id = textureFor(grainConn.fromNodeId)
        if (id) settings.grainTextureId = id
    }
    return settings
}

/** A brush node's params as its BrushDefinition: without the node-only
 *  preview cache and Simple-mode UI state. */
function presetDefinition(params: BrushNodeParams): BrushNodeParams {
    const definition: BrushNodeParams = { ...params }
    delete definition.previewStroke
    delete definition.previewThumbnail
    delete definition.uiMode
    delete definition.simpleCategory
    delete definition.simpleMacros
    return definition
}

/**
 * Memo key for the picker's document-brush preset list: everything
 * `brushNodeToPreset` reads (id, label, the definition), so a rename re-keys
 * it and a pad stroke or a thumbnail save does not (#922).
 */
export function brushNodesPresetKey(nodes: ReadonlyArray<{ id: string; params?: unknown; label?: string }>): string {
    return nodes.map(n => `${n.id}:${n.label ?? ""}:${JSON.stringify(presetDefinition((n.params ?? {}) as BrushNodeParams))}`).join("|")
}

/**
 * Convert a Brush node to a MAL preset for the PaintToolbar. The node's
 * definition becomes the preset definition verbatim; the ID is prefixed
 * "node:" to avoid colliding with library presets. The display name comes
 * from `node.label` (the single source of truth), so callers pass it
 * explicitly.
 */
export function brushNodeToPreset(nodeId: string, params: BrushNodeParams, label: string): BrushPreset {
    const definition = presetDefinition(params)
    return {
        id: `node:${nodeId}`,
        name: label || "Unnamed",
        category: "Document",
        isBuiltIn: false,
        sortOrder: 0,
        isPublic: false,
        source: "custom",
        definition,
    }
}
