// The board's commands as Action Bar commands (docs/design/action-bar-2.md
// section 2): each one that takes its parameters and acts on what is
// selected is noted, where every entry to it passes (a key, a menu, a
// panel), with the undo step it made; a replay runs it again through the
// same function, on the selection then, as one step. Ops placed by the
// pointer (a drag, a lasso) are not commands.

import type { ReplayableCommand } from "../action-bar"
import { commandMemoryFor } from "../action-bar"
import type { ActionLog } from "../actions"
import { appendedBy, runAsOneStep } from "../actions"
import type { AlignMode, DistributeAxis } from "../frame-snap"
import type { LayerAction } from "../nodes"
import type { ImageAction } from "./types"
import type { BoardCommandTarget, BoardReplayResult } from "./types"

const ALIGN_TITLES: Record<AlignMode, string> = {
    left: "Align Left", hcenter: "Align Horizontal Centers", right: "Align Right",
    top: "Align Top", vcenter: "Align Vertical Centers", bottom: "Align Bottom",
}

const DISTRIBUTE_TITLES: Record<DistributeAxis, string> = {
    horizontal: "Distribute Horizontal Spacing", vertical: "Distribute Vertical Spacing",
}

function command(name: string, title: string, params: Record<string, unknown>, needs: ReplayableCommand["needs"], detail?: string): ReplayableCommand {
    return { view: "board", name, label: detail ? `${title} ${detail}` : title, title, detail, params, needs }
}

/** Align, on members or nodes: `on` says which it ran on, for its words. */
export function alignCommand(mode: AlignMode, on: "members" | "nodes"): ReplayableCommand {
    return command("board.align", ALIGN_TITLES[mode], { mode }, on)
}

export function distributeCommand(axis: DistributeAxis, on: "members" | "nodes"): ReplayableCommand {
    return command("board.distribute", DISTRIBUTE_TITLES[axis], { axis }, on)
}

export function tidyCommand(): ReplayableCommand {
    return command("board.tidy", "Tidy Up", {}, "members")
}

export function fitRatioCommand(): ReplayableCommand {
    return command("board.fitRatio", "Fit Node to Content", {}, "nodes")
}

export function realSizeCommand(): ReplayableCommand {
    return command("board.realSize", "Image Real Size", {}, "nodes")
}

export function toSubgraphCommand(): ReplayableCommand {
    return command("board.toSubgraph", "Convert to Subgraph", {}, "nodes")
}

function hex(c: { r: number; g: number; b: number }): string {
    const h = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")
    return `#${h(c.r)}${h(c.g)}${h(c.b)}`
}

/** An Image node op as a command; null for one that is not (a toggle, a
 *  dialog, Content-Aware Fill, which needs a lasso and finishes later). */
export function imageCommand(action: ImageAction): ReplayableCommand | null {
    switch (action.type) {
        case "flipH": return command("image.flipH", "Flip Horizontal", {}, "imageNode")
        case "flipV": return command("image.flipV", "Flip Vertical", {}, "imageNode")
        case "rotate90": return command("image.rotate90", "Rotate 90°", {}, "imageNode")
        case "fill": return command("image.fill", "Fill", { color: action.color, layer: action.layerId ? "active" : "all" }, "imageNode", hex(action.color))
        case "resize": return command("image.resize", "Resize Canvas", { width: action.width, height: action.height }, "imageNode", `${action.width}×${action.height}`)
        case "crop": return command("image.crop", "Crop", { width: action.width, height: action.height, anchorX: action.anchorX, anchorY: action.anchorY }, "imageNode", `${action.width}×${action.height}`)
        default: return null
    }
}

/** A layer op as a command, on the active layer when replayed; null for one
 *  that names a particular layer's place or content (reorder, rename, a
 *  filter node, a picture) or is a drag's interim value. */
export function layerCommand(action: LayerAction): ReplayableCommand | null {
    switch (action.type) {
        case "setBlendMode": return command("layer.blendMode", "Layer Blend", { blendMode: action.blendMode }, "imageNode", action.blendMode)
        case "setOpacity": return action.interim ? null : command("layer.opacity", "Layer Opacity", { opacity: action.opacity }, "imageNode", `${Math.round(action.opacity * 100)}%`)
        case "duplicate": return command("layer.duplicate", "Duplicate Layer", {}, "imageNode")
        case "mergeDown": return command("layer.mergeDown", "Merge Down", {}, "imageNode")
        default: return null
    }
}

/** Runs `fn` as one step and notes `cmd` with it as the last command; with
 *  no log, or no command, it only runs. */
export function noteBoardCommand(log: ActionLog | undefined, cmd: ReplayableCommand | null, fn: () => void): void {
    if (!log || !cmd) {
        fn()
        return
    }
    const step = appendedBy(log, () => runAsOneStep(fn))
    commandMemoryFor(log).note(cmd, step)
}

const REFUSALS: Record<string, string> = {
    "board.align": "needs a selected member or two selected nodes",
    "board.distribute": "needs three selected members or nodes",
    "board.tidy": "needs selected members",
    "board.fitRatio": "needs a selected node",
    "board.realSize": "needs a selected node",
    "board.toSubgraph": "needs selected nodes",
}

function imageActionOf(cmd: ReplayableCommand, activeLayerId: string | undefined): ImageAction | null {
    const p = cmd.params
    switch (cmd.name) {
        case "image.flipH": return { type: "flipH" }
        case "image.flipV": return { type: "flipV" }
        case "image.rotate90": return { type: "rotate90" }
        case "image.fill": {
            const color = p.color as { r: number; g: number; b: number }
            return p.layer === "active" && activeLayerId ? { type: "fill", color, layerId: activeLayerId } : { type: "fill", color }
        }
        case "image.resize": return { type: "resize", width: p.width as number, height: p.height as number }
        case "image.crop": return { type: "crop", width: p.width as number, height: p.height as number, anchorX: p.anchorX as -1 | 0 | 1, anchorY: p.anchorY as -1 | 0 | 1 }
        default: return null
    }
}

function layerActionOf(cmd: ReplayableCommand, layerId: string): LayerAction | null {
    const p = cmd.params
    switch (cmd.name) {
        case "layer.blendMode": return { type: "setBlendMode", layerId, blendMode: p.blendMode as Extract<LayerAction, { type: "setBlendMode" }>["blendMode"] }
        case "layer.opacity": return { type: "setOpacity", layerId, opacity: p.opacity as number }
        case "layer.duplicate": return { type: "duplicate", layerId }
        case "layer.mergeDown": return { type: "mergeDown", layerId }
        default: return null
    }
}

/** Runs a board command on `target`'s selection now, as one step. Not ok
 *  when it made no step: nothing it could act on is selected, or the op had
 *  nothing to do; `refusal` says so in a line. */
export function replayBoardCommand(target: BoardCommandTarget, cmd: ReplayableCommand): BoardReplayResult {
    const run = (fn: () => void): boolean => appendedBy(target.log, () => runAsOneStep(fn)) !== null
    const p = cmd.params
    let ok = false
    if (cmd.name.startsWith("image.") || cmd.name.startsWith("layer.")) {
        const images = target.selectedImageNodes()
        if (images.length === 0) return { ok: false, refusal: `${cmd.title} needs a selected Image node.` }
        ok = run(() => {
            for (const image of images) {
                if (cmd.name.startsWith("image.")) {
                    const action = imageActionOf(cmd, image.activeLayerId)
                    if (action) target.imageAction(image.id, action)
                } else if (image.activeLayerId) {
                    const action = layerActionOf(cmd, image.activeLayerId)
                    if (action) target.layerAction(image.id, action)
                }
            }
        })
        return { ok, refusal: ok ? "" : `${cmd.title} had nothing to change.` }
    }
    switch (cmd.name) {
        case "board.align": ok = run(() => target.align(p.mode as AlignMode)); break
        case "board.distribute": ok = run(() => target.distribute(p.axis as DistributeAxis)); break
        case "board.tidy": ok = run(() => target.tidy()); break
        case "board.fitRatio": ok = run(() => target.fitRatio()); break
        case "board.realSize": ok = run(() => target.realSize()); break
        case "board.toSubgraph": ok = run(() => target.toSubgraph()); break
        default: return target.other?.(cmd) ?? { ok: false, refusal: `${cmd.title} can't run on the board.` }
    }
    return { ok, refusal: ok ? "" : `${cmd.title} ${REFUSALS[cmd.name]}.` }
}
