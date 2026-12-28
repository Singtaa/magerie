// Action Bar recall into the paint tools (#256): a color slot, a brush slot
// (presetId, or a node:<id> embedded brush) and an Omni Library brush slot
// (assetRef). Each recall loads into whichever paint tool is active; with no
// paint tool active it switches to Brush, so the recalled color or brush is
// usable at once. The same rule decides the Action Bar's active-brush
// highlight: only a paint tool has a brush in hand. "Paint tool" is
// isBrushToolMode, all six: a hand-copied brush / eraser / smudge list here
// switched Clone, Heal and Spot to Brush on every recall (#834).
//
// The handlers are stable (they read refs), so NodeGraph's key handler never
// captures a stale closure.

import { useCallback, useMemo, useRef } from "react"
import { isBrushToolMode, type ActiveTool } from "../document"
import type { AssetRef } from "../assets"
import { parseRef } from "../assets"
import type { BrushSlotSnapshot, ToolSlot, ToolSlotHost } from "../action-bar"
import { toolLabel } from "../panels"
import type { PaintRecall, UsePaintRecallOptions } from "./types"

export function usePaintRecall(options: UsePaintRecallOptions): PaintRecall {
    const optionsRef = useRef(options)
    optionsRef.current = options

    const ensurePaintTool = useCallback(() => {
        const { toolMode, onActivateTool } = optionsRef.current
        if (!isBrushToolMode(toolMode)) onActivateTool("brush")
    }, [])

    const onRecallColor = useCallback((color: { r: number; g: number; b: number }) => {
        optionsRef.current.applyColor(color)
        ensurePaintTool()
    }, [ensurePaintTool])

    const onRecallBrush = useCallback((presetId: string) => {
        optionsRef.current.applyPreset(presetId)
        ensurePaintTool()
    }, [ensurePaintTool])

    const onRecallBrushAsset = useCallback((assetRef: AssetRef, snapshot?: BrushSlotSnapshot) => {
        if (optionsRef.current.applyBrushAsset(assetRef, snapshot)) ensurePaintTool()
    }, [ensurePaintTool])

    const activeBrushPresetId = isBrushToolMode(options.toolMode) ? options.activePresetId : undefined

    // A tool slot (Action Bar 2): after a stroke, Cmd+Alt+digit keeps the
    // tool in hand with its brush and colour; the digit picks them again.
    const toolSlots = useMemo<ToolSlotHost>(() => ({
        capture(): ToolSlot | null {
            const { toolMode, activePresetId, getColor } = optionsRef.current
            if (!isBrushToolMode(toolMode)) return null
            const slot: ToolSlot = { kind: "tool", tool: toolMode, label: toolLabel(toolMode), color: getColor() }
            if (activePresetId) {
                // A library brush's id is its asset ref, recalled through the
                // asset path; any other id is a preset.
                const ref = activePresetId.startsWith("mal:") || activePresetId.startsWith("userLib:") ? parseRef(activePresetId) : null
                slot.brush = ref ? { assetRef: ref } : { presetId: activePresetId }
            }
            return slot
        },
        recall(slot: ToolSlot) {
            const { onActivateTool, applyPreset, applyBrushAsset, applyColor } = optionsRef.current
            const tool = slot.tool
            if (!isBrushToolMode(tool)) return
            const brush = slot.brush
            if (brush?.presetId) applyPreset(brush.presetId, tool)
            else if (brush?.assetRef?.kind === "embedded") applyPreset(`node:${brush.assetRef.id}`, tool)
            else if (brush?.assetRef) applyBrushAsset(brush.assetRef, brush.snapshot, tool)
            if (slot.color) applyColor(slot.color)
            onActivateTool(tool)
        },
    }), [])

    return { onRecallColor, onRecallBrush, onRecallBrushAsset, activeBrushPresetId, toolSlots }
}
