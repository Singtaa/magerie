// The Frame's on-board body: fill and gestures, plus the pill's panels.
// Members and the outline render in other layers (BoardVectorContent,
// FrameChromeLayer).

import React, { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react"
import { View, Text, Pressable, Icon, Path, Image, ColorPickerPanel, ColorPickerPopover, computeColorPickerPosition, useAppOverlay, stopUnlessContextClick, isContextClick } from "../../components"
import { Tooltip } from "../../tooltip"
import { translateAnchors, transformAnchors, vectorPathToSvgPath, vectorStyleToPathStyle } from "../../vector"
import { useColors, useNodeGraph, useSizing } from "../../theme"
import { useNodeShell, useResize } from "../hooks"
import { useFrameKeyframesPanel } from "./useFrameKeyframesPanel"
import { useFrameContents } from "./frameContentsSlot"
import { rasterDimensions } from "../../nodes/io/vectorFrame"
import { NodeTitlePill, PILL_BELOW_GAP, NODE_TITLE_PILL_HEIGHT } from "../Node"
import { AnchoredPanel, NodePanel, SidePanel } from "../NodePanelLayer"
import { useFrameChromeHost } from "./FrameChromeLayer"
import { VectorFramePopover, VectorFrameInspectorPanel, FRAME_INSPECTOR_WIDTH, FRAME_INSPECTOR_MAX_HEIGHT, type VectorFramePanel } from "./VectorFramePopover"
import { groupFieldsSnapshot, groupFieldsWrite } from "./frameGroupFields"
import type { StateStripAction } from "../StateStrip"
import type { VectorMask, VectorMaskMode, VectorBlendMode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../../graph-model"
import { frameAnimationMode, memberAuthoringLabel, memberOpacity, setMemberOpacity, opacityEditTarget, animationParamWrite, frameIsAnimated, isKeyframesMode, keyframePlayhead, frameAnimationDuration } from "./frameAnimation"
import { memberEyeOpen, type HideLockItem } from "./frameMemberFlags"
import { convertStatesToKeyframes, nextKeyTime, prevKeyTime, setKeyframePlayhead, memberHasKeys, DEFAULT_KEYFRAME_FPS } from "./frameKeyframes"
import { KEYFRAMES_PANEL_WIDTH } from "./VectorFrameKeyframesPanel"
import type { FrameAnimatePanelProps } from "./VectorFrameAnimatePanel"
import { useScope } from "../../keybindings"
import { CMD, useRunCommand } from "../../commands"
import { useNodeKey } from "../nodeKeys"
import { addFrameState, selectFrameState, deleteFrameState, reorderFrameState, setFrameStateHold, activeStateIndex, computeFrameStatesContentHash } from "./frameStates"
import { buildStateSchedule, DEFAULT_STATE_TRANSITION, elementDrawnOpacity, restDrawnAnchors } from "../../pipeline-core"
import { frameMembersInOrder } from "./vectorFrameTree"
import type { VectorFrameParams, FrameStateTransition } from "../../node-types"
import type { SharedTransform, PointerEvent } from "../../styles"
import { StaleDot } from "../NodeBadges"
import {
    NODE_WIDTH,
    NODE_HEIGHT,
    type GraphNode,
    type NodeChromeHandlers,
    type VectorMemberAction,
    type SelectModifiers,
    type NodeDragStart,
    RESIZE_HANDLE_SIZE,
} from "../types"
import type { ChangePhase } from "../../utils"
import { pressTime } from "../../utils"
import type { NodeBodyProps } from "../graphNodeSlotCtx"
import { useFrameBoard } from "./frameBoardContext"
import { frameSnapPrefs, useSaveFrameSnap } from "./frameSnapPrefs"
import { frameMemberLabels } from "./frameMemberLabels"
import { useFrameMembersSelected } from "./VectorFrameInspector"
import { frameElementSelectionIds, memberSelectionKey, singleSelectedMember } from "./frameElementSelection"
import type { FrameSnapPrefs } from "../../frame-snap"

const DEFAULT_BG = "#ffffff"
/** The Color tab's None swatch. */
const NO_BG = "transparent"
const PILL_ICON = 13

/** `transparent`, `#rgb0` or `#rrggbb00`: the forms the Color tab and
 *  setParams write (rgba() is never written here). */
export function isTransparentColor(c: string): boolean {
    const s = c.trim().toLowerCase()
    return s === "transparent" || /^#[0-9a-f]{3}0$/.test(s) || /^#[0-9a-f]{6}00$/.test(s)
}

/** Matches the Flipbook strip. */
const FRAME_STRIP_THUMB = 40
const DEFAULT_SCALE = () => 1
const POPOVER_GAP = 6
/** Tallest a Frame's panel gets, world px; taller content scrolls inside.
 *  Holds Options with Snapping open (426) and Contents with eight members
 *  and one picked (435). */
const FRAME_PANEL_MAX_HEIGHT = 440

export interface VectorFrameNodeProps {
    node: GraphNode
    isSelected: boolean
    isDragging?: boolean
    isHidden?: boolean
    members?: VectorPath[]
    groups?: VectorGroup[]
    images?: FrameImageElement[]
    /** Asset or live node output, so state thumbnails show images too. */
    getImageTextureId?: (el: FrameImageElement) => string | null
    texts?: TextObject[]
    /** computeFrameUpstreamHash: what its node-sourced images show, for the
     *  bake's stale cue (#869). */
    upstreamHash?: string
    /** Board-wide; filtered to this frame's members before use. */
    selectedMemberId?: string | null
    /** Board-wide, for Contents (`frameElementSelectionKey`). */
    selectedElementKey?: string
    onSelectFrameImage?: (elementId: string, additive?: boolean) => void
    onRemoveFrameImage?: (elementId: string) => void
    onSelectFrameText?: (textId: string, additive?: boolean) => void
    /** A Contents row's ✕: delete the member, as Delete does (#987). */
    onDeleteFrameText?: (textId: string) => void
    chrome: NodeChromeHandlers
    sharedTransform?: SharedTransform
    renameTrigger?: number
    /** `transient`: no history entry (state SELECTION, like Image's
     *  activeLayerId: Cmd+Z must not walk selections). */
    onParamChange?: (nodeId: string, paramId: string, value: unknown, phase?: ChangePhase, transient?: boolean) => void
    getScale?: () => number
    onToggleStatePreview?: (nodeId: string) => void
    /** A member or group is selected: Enter is the member level's, not play. */
    hasMemberSelection?: () => boolean
    /** Null clears. */
    onScrubPlayhead?: (nodeId: string, t: number | null) => void
    onButtonPress?: (nodeId: string, nodeType: string, buttonKey: string) => void
    /** Panel selects MUST open menus through this. */
    onOpenDropdown?: (
        nodeId: string,
        paramKey: string,
        screenPosition: { x: number; y: number },
        width: number,
        options: Array<{ label: string; value: string }>,
        currentValue: string,
        parseValue?: (value: string) => unknown,
        onSelect?: (value: string) => void,
    ) => void
    isStatePreviewing?: boolean
    /** A paint tool is active: stand down so the stroke reaches what is under
     *  the pointer, as every node kind does. */
    disableInteraction?: boolean
    /** Node rect and raster in one undo entry. */
    onSetVectorFrameSize?: (nodeId: string, width: number, height: number, live?: boolean) => void
    /** Frame and members scale; output kept. */
    onScaleVectorFrame?: (nodeId: string, scale: number) => void
    /** Null clears. */
    onFrameScalePreview?: (nodeId: string, scale: number | null) => void
    /** Pixel resolution; board untouched. */
    onSetVectorFrameOutputSize?: (nodeId: string, outputWidth: number, outputHeight: number) => void
    onSelectVectorPath?: (pathId: string, additive?: boolean) => void
    /** A Contents group row selects the group on the board. */
    onSelectFrameGroup?: (groupId: string, additive?: boolean) => void
    /** A Contents row's ✕ on a path: delete it (#987). */
    onDeleteVectorPath?: (pathId: string) => void
    /** Absent: hierarchy edits do nothing, mask rows read-only, no Mode row. */
    onVectorMemberAction?: (action: VectorMemberAction) => void
    memberFields?: import("./types").MemberFieldsChannel
    /** With a member's points open, Alt+drag here boxes its points. */
    pointBox?: React.MutableRefObject<import("./types").PointBoxStart | null>
}

export const VectorFrameNode = memo(function VectorFrameNode({
    node,
    isSelected,
    isDragging: isDraggingProp,
    isHidden,
    members = [],
    groups = [],
    images = [],
    texts = [],
    upstreamHash = "",
    getImageTextureId,
    selectedMemberId,
    selectedElementKey,
    onSelectFrameImage,
    onRemoveFrameImage,
    onSelectFrameText,
    onDeleteFrameText,
    chrome,
    sharedTransform,
    renameTrigger,
    onParamChange,
    getScale,
    onToggleStatePreview,
    hasMemberSelection,
    onScrubPlayhead,
    isStatePreviewing,
    disableInteraction,
    onButtonPress,
    onOpenDropdown,
    onSetVectorFrameSize,
    onScaleVectorFrame,
    onFrameScalePreview,
    onSetVectorFrameOutputSize,
    onSelectVectorPath,
    onSelectFrameGroup,
    onDeleteVectorPath,
    onVectorMemberAction,
    memberFields,
    pointBox,
}: VectorFrameNodeProps) {
    // onResize is live (ports track the gesture); release resets them to the
    // committed size.
    const {
        onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu,
        onHover, onHoverEnd, onRename, onResize, onResizeEnd,
    } = chrome
    const colors = useColors()
    const ng = useNodeGraph()
    const appOverlay = useAppOverlay()
    const committedWidth = node.width ?? NODE_WIDTH
    const committedHeight = node.height ?? NODE_HEIGHT

    // The corner is the SCALE gesture: frame and members scale together,
    // aspect locked to the width delta, output resolution kept. The Size rows
    // are the window resize. The overlay previews the factor; the commit is
    // one action.
    const lastPreviewRef = useRef<number | null>(null)
    const scaleFromWidth = (width: number) => Math.max(32 / Math.max(1, committedWidth), width / Math.max(1, committedWidth))
    const resizeBR = useResize({
        initialX: node.x,
        initialY: node.y,
        initialWidth: committedWidth,
        initialHeight: committedHeight,
        corner: "br",
        getScale: getScale ?? DEFAULT_SCALE,
        minWidth: 32,
        minHeight: 32,
        onResize: (_x: number, _y: number, width: number) => {
            const s = scaleFromWidth(width)
            if (lastPreviewRef.current !== s) {
                lastPreviewRef.current = s
                onFrameScalePreview?.(node.id, s)
                // Ports follow the live rect; no graph writes.
                onResize?.(node.id, Math.round(committedWidth * s), Math.round(committedHeight * s))
            }
        },
        onResizeEnd: (_x: number, _y: number, width: number) => {
            const s = scaleFromWidth(width)
            lastPreviewRef.current = null
            onFrameScalePreview?.(node.id, null)
            // Back to the committed size first (a no-op resize history drops),
            // so the scale action is the one write.
            onResizeEnd?.(node.id, committedWidth, committedHeight)
            if (Math.abs(s - 1) > 1e-6) {
                if (onScaleVectorFrame) onScaleVectorFrame(node.id, s)
                else onSetVectorFrameSize?.(node.id, Math.round(committedWidth * s), Math.round(committedHeight * s))
            }
        },
    })
    const liveScale = resizeBR.isResizing ? scaleFromWidth(resizeBR.currentWidth) : 1
    const nodeWidth = resizeBR.isResizing ? Math.round(committedWidth * liveScale) : committedWidth
    const nodeHeight = resizeBR.isResizing ? Math.round(committedHeight * liveScale) : committedHeight
    const params = (node.params ?? {}) as {
        width?: number; height?: number; clipContents?: boolean; backgroundColor?: string
    }
    const bg = params.backgroundColor ?? DEFAULT_BG
    // No fill keeps the raster transparent, so a Frame's video can sit over
    // other footage on a Timeline.
    const bgIsNone = isTransparentColor(bg)

    const [openPanel, setOpenPanel] = useState<VectorFramePanel | null>(null)
    // The inspector beside the Frame shows while one of its members is picked.
    const membersSelected = useFrameMembersSelected(node.id, memberFields)
    // The rows picked in Contents: a group there shows its own fields.
    const [listSelection, setListSelection] = useState<ReadonlySet<string>>(new Set())

    // The States strip shows once states exist, or while selected (its "+"
    // materializes base + duplicate). activeState rides as interim so states
    // and selection merge into one history entry.
    const fsParams = (node.params ?? {}) as unknown as VectorFrameParams
    const states = fsParams.states ?? []
    const stripEntries = React.useMemo(
        () => states.length > 0 ? states.map(s => ({ id: s.id })) : [{ id: "base-placeholder" }],
        [states],
    )
    const fsParamsRef = useRef(fsParams); fsParamsRef.current = fsParams
    const dispatchStates = useCallback((next: VectorFrameParams) => {
        const cur = fsParamsRef.current
        if (next === cur) return
        const statesChanged = next.states !== cur.states
        if (statesChanged) onParamChange?.(node.id, "states", next.states)
        if (next.activeState !== cur.activeState) {
            // Final + transient: interim writes skip setNodes, and selection is
            // never history. The states write above is the undo entry.
            onParamChange?.(node.id, "activeState", next.activeState, "commit", true)
        }
    }, [onParamChange, node.id])
    // State thumbs: members rebased to frame-local with that state's overrides,
    // one TRS into the thumb, pure <Path>. renderStateThumb reads refs (stable
    // for the strip's memo), so `revision` re-renders the cells.
    const stripRevRef = useRef(0)
    const stripRevision = React.useMemo(
        () => ++stripRevRef.current,
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [states, members, images, node.x, node.y, fsParams.width, fsParams.height],
    )
    const membersRef = useRef(members); membersRef.current = members
    const imagesRef = useRef(images); imagesRef.current = images
    const textsRef = useRef(texts); textsRef.current = texts
    const getImageTexRef = useRef(getImageTextureId); getImageTexRef.current = getImageTextureId
    const groupsRef = useRef(groups); groupsRef.current = groups
    const nodeRef = useRef(node); nodeRef.current = node
    const renderStateThumb = useCallback((id: string, index: number) => {
        const cur = fsParamsRef.current
        const overrides = (cur.states ?? [])[index]?.overrides
        const n = nodeRef.current
        const frameW = cur.width || n.width || NODE_WIDTH
        const frameH = cur.height || n.height || NODE_HEIGHT
        const s = (FRAME_STRIP_THUMB - 4) / Math.max(frameW, frameH, 1)
        const shrink = { pivot: { x: 0, y: 0 }, translate: { x: 0, y: 0 }, scale: { x: s, y: s }, rotation: 0 }
        return (
            <View style={{ position: "absolute", left: 2, top: 2, width: frameW * s, height: frameH * s, overflow: "hidden" }}>
                {frameMembersInOrder(n.id, membersRef.current ?? [], groupsRef.current ?? [], imagesRef.current ?? [], true, textsRef.current ?? []).map(m => {
                    // Point text has no measured box here; a thumb only has to
                    // be recognisable.
                    if (m.kind === "text") {
                        const t = m.text
                        const o = overrides?.[t.id]
                        if (o?.visible === false) return null
                        const tr = o?.transform
                        let x = t.x - n.x
                        let y = t.y - n.y
                        let sc = 1
                        if (tr) {
                            const lx = (x - tr.pivot.x) * tr.scale.x
                            const ly = (y - tr.pivot.y) * tr.scale.y
                            const cos = Math.cos(tr.rotation)
                            const sin = Math.sin(tr.rotation)
                            x = lx * cos - ly * sin + tr.pivot.x + tr.translate.x
                            y = lx * sin + ly * cos + tr.pivot.y + tr.translate.y
                            sc = tr.scale.y
                        }
                        const px = Math.max(1, t.fontSize * sc * s)
                        return (
                            <Text
                                key={t.id}
                                style={{
                                    position: "absolute",
                                    left: x * s,
                                    top: y * s,
                                    color: t.color,
                                    fontSize: px,
                                    fontFamily: t.fontFamily,
                                    fontWeight: t.fontWeight === 700 ? "bold" : undefined,
                                    opacity: elementDrawnOpacity(t, o?.opacity),
                                }}
                                numberOfLines={1}
                            >
                                {t.text}
                            </Text>
                        )
                    }
                    if (m.kind === "image") {
                        const el = m.image
                        const o = overrides?.[el.id]
                        if (o?.visible === false) return null
                        const texId = getImageTexRef.current?.(el)
                        if (!texId) return null
                        const t = o?.transform
                        // Override TRS about the rect centre.
                        let cx = el.x - n.x + el.width / 2
                        let cy = el.y - n.y + el.height / 2
                        let w = el.width
                        let h = el.height
                        if (t) {
                            const lx = (cx - t.pivot.x) * t.scale.x
                            const ly = (cy - t.pivot.y) * t.scale.y
                            const cos = Math.cos(t.rotation)
                            const sin = Math.sin(t.rotation)
                            cx = lx * cos - ly * sin + t.pivot.x + t.translate.x
                            cy = lx * sin + ly * cos + t.pivot.y + t.translate.y
                            w *= Math.abs(t.scale.x)
                            h *= Math.abs(t.scale.y)
                        }
                        // The own mirror and a state's negative scale mirror it.
                        const mx = (el.flipX ? -1 : 1) * (t && t.scale.x < 0 ? -1 : 1)
                        const ops = [
                            ...(t && t.rotation !== 0 ? [{ rotate: `${t.rotation}rad` }] : []),
                            ...(mx < 0 ? [{ scaleX: -1 }] : []),
                            ...(t && t.scale.y < 0 ? [{ scaleY: -1 }] : []),
                        ]
                        return (
                            <Image
                                key={el.id}
                                textureId={texId}
                                style={{
                                    position: "absolute",
                                    left: (cx - w / 2) * s,
                                    top: (cy - h / 2) * s,
                                    width: w * s,
                                    height: h * s,
                                    opacity: elementDrawnOpacity(el, o?.opacity),
                                    transform: ops.length > 0 ? ops : undefined,
                                    pointerEvents: "none",
                                }}
                            />
                        )
                    }
                    const p = m.path
                    const o = overrides?.[p.id]
                    if (o?.visible === false) return null
                    let anchors = translateAnchors(restDrawnAnchors(p), -n.x, -n.y)
                    if (o?.transform) anchors = transformAnchors(anchors, o.transform)
                    anchors = transformAnchors(anchors, shrink)
                    const style = vectorStyleToPathStyle(p)
                    return (
                        <Path
                            key={p.id}
                            d={vectorPathToSvgPath({ ...p, anchors })}
                            style={{
                                position: "absolute", left: 0, top: 0,
                                ...style,
                                strokeWidth: style.strokeWidth !== undefined ? Math.max(0.5, (style.strokeWidth as number) * s) : undefined,
                                opacity: elementDrawnOpacity(p, o?.opacity),
                                pointerEvents: "none",
                            }}
                        />
                    )
                })}
            </View>
        )
    }, [])
    const handleStripAction = useCallback((action: StateStripAction) => {
        const cur = fsParamsRef.current
        switch (action.type) {
            case "select": dispatchStates(selectFrameState(cur, action.index)); return
            case "add": dispatchStates(addFrameState(cur)); return
            case "duplicate": dispatchStates(addFrameState(selectFrameState(cur, action.index))); return
            case "delete": dispatchStates(deleteFrameState(cur, action.index)); return
            case "reorder": dispatchStates(reorderFrameState(cur, action.from, action.to)); return
            default: return
        }
    }, [dispatchStates])

    // Every member's eye and lock (#1009), one hideLockVectorItems each. A
    // still Frame's member stores its own; in an animated Frame the eye writes
    // the selected state's `visible` override, legal in the base too ("build
    // in" is hidden in state 1), or a key at the playhead through THE RULE.
    const memberVisibility = React.useMemo(() => {
        const find = (id: string): { item: HideLockItem; m: { id: string; visible?: boolean; locked?: boolean } } | undefined => {
            const p = members.find(x => x.id === id)
            if (p) return { item: { kind: "path", id }, m: p }
            const e = images.find(x => x.id === id)
            if (e) return { item: { kind: "image", id }, m: e }
            const t = texts.find(x => x.id === id)
            return t ? { item: { kind: "text", id }, m: t } : undefined
        }
        return {
            stateLabel: memberAuthoringLabel(fsParams),
            isVisible: (elementId: string) => { const f = find(elementId); return f ? memberEyeOpen(f.m, fsParamsRef.current) : true },
            onToggle: (elementId: string) => {
                const f = find(elementId)
                if (f) onVectorMemberAction?.({ type: "hideLockVectorItems", items: [f.item], visible: !memberEyeOpen(f.m, fsParamsRef.current) })
            },
            isLocked: (elementId: string) => find(elementId)?.m.locked === true,
            onToggleLock: (elementId: string) => {
                const f = find(elementId)
                if (f) onVectorMemberAction?.({ type: "hideLockVectorItems", items: [f.item], locked: f.m.locked !== true })
            },
        }
    }, [fsParams, members, images, texts, onVectorMemberAction])

    // The partial case of the eye ("half faded in state 2"). Board selection is
    // the source, so the canvas and the panel agree.
    const memberPresentation = React.useMemo(() => {
        if (!frameAnimationMode(fsParams) || !selectedMemberId || !memberVisibility) return undefined
        const pathIdx = members.findIndex(p => p.id === selectedMemberId)
        const imageIdx = pathIdx < 0 ? images.findIndex(el => el.id === selectedMemberId) : -1
        const textIdx = pathIdx < 0 && imageIdx < 0 ? texts.findIndex(t => t.id === selectedMemberId) : -1
        if (pathIdx < 0 && imageIdx < 0 && textIdx < 0) return undefined   // not this frame's
        // The field shows what is drawn, the rest opacity (#998) times the
        // override, and writes the override that draws what was typed.
        const rest = (pathIdx >= 0 ? members[pathIdx] : imageIdx >= 0 ? images[imageIdx] : texts[textIdx]).opacity ?? 1
        return {
            label: frameMemberLabels(members, images, texts, 20).get(selectedMemberId)!,
            stateLabel: memberAuthoringLabel(fsParams),
            isVisible: memberVisibility.isVisible(selectedMemberId),
            opacity: rest * memberOpacity(fsParams, selectedMemberId),
            onToggleVisible: () => memberVisibility.onToggle(selectedMemberId),
            onOpacityChange: (v: number, phase?: ChangePhase) => {
                const cur = fsParamsRef.current
                if (opacityEditTarget(cur, selectedMemberId) === "rest") {
                    // The design: the rest, drawn as the drag goes, one undo
                    // step on release.
                    if (!onVectorMemberAction) return
                    onVectorMemberAction({ type: "setVectorMemberOpacity", opacities: { [selectedMemberId]: v }, ...(phase === "live" ? { live: true } : {}) })
                    return
                }
                const next = setMemberOpacity(cur, selectedMemberId, rest > 0 ? Math.min(1, v / rest) : 1)
                const w = animationParamWrite(cur, next)
                if (w) onParamChange?.(node.id, w.paramKey, w.value, phase ?? "commit")
            },
        }
    }, [fsParams, selectedMemberId, memberVisibility, members, images, texts, onParamChange, onVectorMemberAction, node.id])

    // A group selected in Contents: its rest transform at the design, its
    // own track or override past it (#993, THE RULE).
    const groupFields = React.useMemo(() => {
        const scene = { frame: node, paths: members, groups, images, texts }
        return {
            snapshot: (groupId: string) => groupFieldsSnapshot(scene, groupId),
            // A field's drag: each step on the board, the release the entry.
            set: (groupId: string, patch: Parameters<typeof groupFieldsWrite>[2], phase: ChangePhase = "commit") => {
                const w = groupFieldsWrite(scene, groupId, patch)
                if (!w) return
                if (w.kind === "rest") onVectorMemberAction?.(phase === "live" ? { ...w.action, live: true } : w.action)
                else onParamChange?.(node.id, w.paramKey, w.value, phase)
            },
            header: ["Group", memberAuthoringLabel(fsParams)].filter(Boolean).join(" "),
        }
    }, [node, members, groups, images, texts, fsParams, onVectorMemberAction, onParamChange])

    // A plain member property, not per state: editable on a still frame.
    const memberBlend = React.useMemo(() => {
        if (!selectedMemberId || !onVectorMemberAction) return undefined
        const path = members.find(p => p.id === selectedMemberId)
        const image = path ? undefined : images.find(el => el.id === selectedMemberId)
        const text = path || image ? undefined : texts.find(t => t.id === selectedMemberId)
        const member = path ?? image ?? text
        if (!member) return undefined   // not this frame's
        return {
            label: "Blend",
            mode: member.blendMode ?? ("normal" as VectorBlendMode),
            onSetMode: (mode: VectorBlendMode) => onVectorMemberAction({ type: "setVectorMemberBlend", memberIds: [selectedMemberId], blendMode: mode }),
        }
    }, [selectedMemberId, members, images, texts, onVectorMemberAction])

    // Not board selection: a mask can't be picked on the canvas.
    const [selectedMask, setSelectedMask] = useState<{ groupId: string; maskId: string } | null>(null)
    const maskPresentation = React.useMemo(() => {
        if (!selectedMask) return undefined
        const group = groups.find(g => g.id === selectedMask.groupId)
        const mask = group?.masks?.find(m => m.id === selectedMask.maskId)
        if (!group || !mask) return undefined
        const writeMasks = (next: VectorMask[], live = false) => onVectorMemberAction?.({ type: "setVectorMasks", groupId: group.id, masks: next, ...(live ? { live: true } : {}) })
        const patch = (p: Partial<VectorMask>, live = false) =>
            writeMasks((group.masks ?? []).map(m => m.id === mask.id ? { ...m, ...p } : m), live)
        // THE RULE, as a member's opacity (a mask is an element in the
        // tracks). Unanimated, it writes the mask's own field.
        // A still Frame's mode is undefined, not null.
        const animated = frameAnimationMode(fsParams) !== undefined
        return {
            label: `${mask.mode} mask`,
            mode: mask.mode,
            inverted: mask.inverted === true,
            opacity: animated ? memberOpacity(fsParams, mask.id) : (mask.opacity ?? 1),
            stateLabel: animated ? memberAuthoringLabel(fsParams) : undefined,
            onSetMode: (mode: VectorMaskMode) => patch({ mode }),
            onToggleInverted: () => patch({ inverted: !mask.inverted }),
            onOpacityChange: (v: number, phase?: ChangePhase) => {
                if (!animated) { patch({ opacity: v }, phase === "live"); return }
                const cur = fsParamsRef.current
                const w = animationParamWrite(cur, setMemberOpacity(cur, mask.id, v))
                if (w) onParamChange?.(node.id, w.paramKey, w.value, phase ?? "commit")
            },
        }
    }, [selectedMask, groups, onVectorMemberAction, fsParams, onParamChange, node.id])
    const sz = useSizing()
    // A group alone picked, on the board (Contents closed or not) or by its
    // row: the inspector shows its own fields.
    const boardPicked = frameElementSelectionIds(selectedElementKey ?? "")
    const inspectorGroupId = (boardPicked.length === 1 ? groups.find(g => g.id === boardPicked[0])?.id : undefined)
        ?? (listSelection.size === 1 ? groups.find(g => listSelection.has(g.id))?.id : undefined)
    const inspectorGroup = inspectorGroupId && groupFields ? groupFields.snapshot(inspectorGroupId) : null
    const ownPicked = boardPicked.some(id => members.some(p => p.id === id) || groups.some(g => g.id === id) || images.some(e => e.id === id) || texts.some(t => t.id === id))
    const framePicked = isSelected || membersSelected || ownPicked
    const { shown: contentsShown, toggle: toggleContents } = useFrameContents(node.id, memberFields, framePicked)
    const chromeHost = useFrameChromeHost(node.id)
    useEffect(() => { if (!contentsShown) setListSelection(new Set()) }, [contentsShown])
    // A member or a group picked on the board or in Contents; a mask is
    // picked only in Contents, so it counts while Contents is open.
    const inspectorShown = membersSelected || !!inspectorGroup || (contentsShown && !!maskPresentation)

    // Edits the transition INTO the active state (transitions[active-1]).
    const handleTransitionChange = useCallback((patch: Partial<FrameStateTransition>, phase?: ChangePhase) => {
        const cur = fsParamsRef.current
        const idx = activeStateIndex(cur) - 1
        if (idx < 0) return
        const list = [...(cur.transitions ?? [])]
        while (list.length <= idx) list.push({ ...DEFAULT_STATE_TRANSITION })
        list[idx] = { ...list[idx], ...patch }
        onParamChange?.(node.id, "transitions", list, phase ?? "commit")
    }, [onParamChange, node.id])
    const handleHoldChange = useCallback((holdSec: number, phase?: ChangePhase) => {
        const cur = fsParamsRef.current
        const next = setFrameStateHold(cur, activeStateIndex(cur), holdSec)
        if (next !== cur) onParamChange?.(node.id, "states", next.states, phase ?? "commit")
    }, [onParamChange, node.id])

    // Live content hash vs the one stored at bake; only while the tab is open.
    const bakeState = React.useMemo((): "unbaked" | "fresh" | "stale" => {
        if (openPanel !== "states" || !fsParams.assetRef) return "unbaked"
        return computeFrameStatesContentHash(nodeRef.current, members ?? [], groups ?? [], images ?? [], texts ?? [], upstreamHash) === fsParams.bakeRevision
            ? "fresh" : "stale"
    }, [openPanel, fsParams, members, groups, images, texts, upstreamHash])
    const handleToggleLoop = useCallback(() => {
        onParamChange?.(node.id, "loop", fsParamsRef.current.loop === false)
    }, [onParamChange, node.id])

    const frameStatesPanel = React.useMemo(() => {
        if (openPanel !== "states") return undefined
        const activeIdx = activeStateIndex(fsParams)
        return {
            bakeState,
            loop: fsParams.loop !== false,
            onToggleLoop: handleToggleLoop,
            onRenderVideo: () => onButtonPress?.(node.id, "vectorFrame", "renderButton"),
            onExportLottie: () => onButtonPress?.(node.id, "vectorFrame", "exportLottieButton"),
            // Graph-level menus, committing into the structured params.
            openSelect: onOpenDropdown
                ? (pos: { x: number; y: number }, width: number, opts: Array<{ label: string; value: string }>, cur: string, commit: (v: string) => void) =>
                    onOpenDropdown(node.id, "_frameStates", pos, width, opts, cur, undefined, commit)
                : undefined,
            entries: stripEntries,
            activeIndex: states.length > 0 ? activeIdx : 0,
            statesCount: states.length,
            totalDuration: states.length >= 2 ? buildStateSchedule(states, fsParams.transitions).total : 0,
            renderThumb: states.length > 0 ? renderStateThumb : undefined,
            revision: stripRevision,
            getScale: getScale ?? DEFAULT_SCALE,
            onStripAction: handleStripAction,
            onTogglePreview: () => onToggleStatePreview?.(node.id),
            isPreviewing: isStatePreviewing === true,
            transition: states.length >= 2 && activeIdx >= 1
                ? { ...DEFAULT_STATE_TRANSITION, ...(fsParams.transitions?.[activeIdx - 1] ?? {}) }
                : null,
            holdSec: states[activeIdx]?.holdSec ?? 0.5,
            onTransitionChange: handleTransitionChange,
            onHoldChange: handleHoldChange,
        }
    }, [openPanel, fsParams, states, stripEntries, stripRevision, getScale, handleStripAction,
        handleTransitionChange, handleHoldChange, onToggleStatePreview, onButtonPress, onOpenDropdown,
        node.id, isStatePreviewing, renderStateThumb, bakeState, handleToggleLoop])

    const animateOpen = openPanel === "states"
    const keyframesMode = isKeyframesMode(fsParams)
    const popoverWidth = animateOpen && keyframesMode ? KEYFRAMES_PANEL_WIDTH : undefined
    const handleRenderVideo = useCallback(() => onButtonPress?.(node.id, "vectorFrame", "renderButton"), [onButtonPress, node.id])
    const handleExportLottie = useCallback(() => onButtonPress?.(node.id, "vectorFrame", "exportLottieButton"), [onButtonPress, node.id])
    const handleSelectMemberFromSheet = useCallback((id: string, kind: "path" | "image" | "text") => {
        if (kind === "path") onSelectVectorPath?.(id)
        else if (kind === "image") onSelectFrameImage?.(id)
        else onSelectFrameText?.(id)
    }, [onSelectVectorPath, onSelectFrameImage, onSelectFrameText])
    const keyframesPanel = useFrameKeyframesPanel({
        node, params: fsParams, paramsRef: fsParamsRef, open: animateOpen && keyframesMode,
        width: (popoverWidth ?? 256) - 16, members, groups, images, texts, selectedMemberId, selectedElementKey, bakeState,
        isPreviewing: isStatePreviewing === true, getScale: getScale ?? DEFAULT_SCALE,
        onParamChange, onToggleStatePreview, onScrubPlayhead, onRenderVideo: handleRenderVideo, onExportLottie: handleExportLottie, onSelectMember: handleSelectMemberFromSheet,
        onSelectGroup: onSelectFrameGroup,
    })
    const animatePanel = React.useMemo((): FrameAnimatePanelProps | undefined => {
        if (!animateOpen) return undefined
        return {
            nodeId: node.id,
            width: (popoverWidth ?? 256) - 16,
            mode: frameAnimationMode(fsParams),
            hasStates: states.length > 0,
            hasKeys: Object.keys(fsParams.keyframes?.tracks ?? {}).some(id => memberHasKeys(fsParams, id)),
            onSetMode: (m) => onParamChange?.(node.id, "animationMode", m),
            onConvertToKeyframes: () => {
                const next = convertStatesToKeyframes(fsParamsRef.current)
                onParamChange?.(node.id, "keyframes", next.keyframes)
                onParamChange?.(node.id, "animationMode", "keyframes")
            },
            states: frameStatesPanel,
            keyframes: keyframesPanel,
        }
    }, [animateOpen, node.id, popoverWidth, fsParams, states.length, onParamChange, frameStatesPanel, keyframesPanel])

    // Enter plays; the rest step the Keyframes playhead. Enabled only while
    // selected. Enter at 19 yields to lasso-commit / vector-bake Enter at 20,
    // and passes while a member or group is selected (its level's Enter).
    // The playhead keys run on every selected Frame; Enter does not fan out,
    // because the board previews one Frame at a time.
    const stepPlayhead = useCallback((t: number) => {
        const cur = fsParamsRef.current
        onScrubPlayhead?.(node.id, null)
        onParamChange?.(node.id, "keyframes", setKeyframePlayhead(cur, Math.max(0, t)).keyframes, "commit", true)
    }, [onParamChange, onScrubPlayhead, node.id])
    // A selected Frame is the node:vectorFrame scope: its keys (declared on
    // the definition, remappable) rank above the board's.
    useScope("node:vectorFrame", isSelected)
    const kfKeys = isSelected && keyframesMode
    useNodeKey("vectorFrame", "vectorFrame.play", () => onToggleStatePreview?.(node.id), { enabled: isSelected && frameIsAnimated(fsParams), when: () => !hasMemberSelection?.() })
    useNodeKey("vectorFrame", "vectorFrame.prevFrame", () => stepPlayhead(keyframePlayhead(fsParamsRef.current) - 1 / (fsParamsRef.current.keyframes?.fps ?? DEFAULT_KEYFRAME_FPS)), { enabled: kfKeys })
    useNodeKey("vectorFrame", "vectorFrame.nextFrame", () => stepPlayhead(keyframePlayhead(fsParamsRef.current) + 1 / (fsParamsRef.current.keyframes?.fps ?? DEFAULT_KEYFRAME_FPS)), { enabled: kfKeys })
    useNodeKey("vectorFrame", "vectorFrame.start", () => stepPlayhead(0), { enabled: kfKeys })
    useNodeKey("vectorFrame", "vectorFrame.end", () => stepPlayhead(frameAnimationDuration(fsParamsRef.current)), { enabled: kfKeys })
    // Not in the paint tools, where brackets size the brush.
    useNodeKey("vectorFrame", "vectorFrame.prevKey", () => { const t = prevKeyTime(fsParamsRef.current, keyframePlayhead(fsParamsRef.current)); if (t !== undefined) stepPlayhead(t) }, { enabled: kfKeys && !disableInteraction })
    useNodeKey("vectorFrame", "vectorFrame.nextKey", () => { const t = nextKeyTime(fsParamsRef.current, keyframePlayhead(fsParamsRef.current)); if (t !== undefined) stepPlayhead(t) }, { enabled: kfKeys && !disableInteraction })
    // Figma's tool keys inside a Frame: this one selected, or a member (a
    // lasso alone is not one, so P stays Marker there). Every Frame binds
    // them and one runs. Not in the paint tools.
    const runCommand = useRunCommand()
    const isSelectedRef = useRef(isSelected)
    isSelectedRef.current = isSelected
    const inAFrame = useCallback(() => isSelectedRef.current || !!hasMemberSelection?.(), [hasMemberSelection])
    useNodeKey("vectorFrame", "vectorFrame.toolPen", () => { runCommand(CMD.TOOL_PEN_PATH) }, { enabled: !disableInteraction, when: inAFrame })
    useNodeKey("vectorFrame", "vectorFrame.toolLine", () => { runCommand(CMD.TOOL_LINE) }, { enabled: !disableInteraction, when: inAFrame })
    useNodeKey("vectorFrame", "vectorFrame.toolArrow", () => { runCommand(CMD.TOOL_ARROW) }, { enabled: !disableInteraction, when: inAFrame })

    // An Alt press on the empty area, kept for its up (handleBodyPointerDown).
    // A box from there takes the pointer, so that up may never come: any node
    // press (the label, a plain body press) drops it.
    const bodyPressRef = useRef<SelectModifiers | null>(null)
    const handleDragStart = useCallback((id: string, start?: NodeDragStart) => {
        bodyPressRef.current = null
        onDragStart?.(id, start)
    }, [onDragStart])

    const { dragHandlers, nodeTestId } = useNodeShell({
        nodeId: node.id,
        isSelected,
        onSelect,
        onMove,
        onDragStart: handleDragStart,
        onDragEnd,
        onClickEnd,
        onContextMenu,
        isDragging: isDraggingProp,
    })

    const handleSize = useCallback((w: number, h: number, phase?: ChangePhase) => {
        onSetVectorFrameSize?.(node.id, w, h, phase === "live")
    }, [onSetVectorFrameSize, node.id])
    const handleOutputSize = useCallback((w: number, h: number) => {
        onSetVectorFrameOutputSize?.(node.id, w, h)
    }, [onSetVectorFrameOutputSize, node.id])
    const outputDims = rasterDimensions(fsParams)
    const saveSnap = useSaveFrameSnap(onParamChange)
    const handleSnapChange = useCallback((prefs: FrameSnapPrefs) => saveSnap(node.id, prefs), [saveSnap, node.id])
    const handleToggleClip = useCallback((clip: boolean) => {
        onParamChange?.(node.id, "clipContents", clip)
    }, [onParamChange, node.id])
    const handleBgColor = useCallback((color: string, phase?: ChangePhase) => {
        onParamChange?.(node.id, "backgroundColor", color, phase)
    }, [onParamChange, node.id])
    const handleDeleteMember = useCallback((pathId: string) => {
        onDeleteVectorPath?.(pathId)
    }, [onDeleteVectorPath])

    // The swatch opens the picker directly, in the app overlay slot so it
    // floats over node-graph clipping.
    const bgRef = useRef(bg)
    bgRef.current = bg
    const ownsColorOverlayRef = useRef(false)
    const closeColorPicker = useCallback(() => {
        if (!ownsColorOverlayRef.current) return
        ownsColorOverlayRef.current = false
        appOverlay?.setOverlay(null)
    }, [appOverlay])
    const handleOpenColorPicker = useCallback(() => {
        if (!appOverlay) return
        setOpenPanel(null)
        const swatchTestID = `vector-frame-tab-color-${node.id}`
        const el = magerie.findElementByTestId(swatchTestID) as
            { getScreenRect?: () => { x: number; y: number; width: number; height: number } } | undefined
        const rect = el?.getScreenRect?.() ?? { x: 0, y: 0, width: 0, height: 0 }
        const { left, top } = computeColorPickerPosition(rect, "app-root")
        ownsColorOverlayRef.current = true
        appOverlay.setOverlay(
            <React.Fragment>
                <View
                    testID={`vector-frame-color-backdrop-${node.id}`}
                    style={{ position: "absolute", left: -9999, top: -9999, width: 99999, height: 99999 }}
                    onPointerDown={(e: PointerEvent) => { e.stopPropagation(); closeColorPicker() }}
                />
                <ColorPickerPopover left={left} top={top}>
                    <ColorPickerPanel
                        testID={`vector-frame-color-picker-${node.id}`}
                        color={isTransparentColor(bgRef.current) ? DEFAULT_BG : bgRef.current}
                        isNone={isTransparentColor(bgRef.current)}
                        onNone={() => handleBgColor(NO_BG, "commit")}
                        onChange={(hex) => handleBgColor(hex, "live")}
                        onChangeEnd={(hex) => handleBgColor(hex, "commit")}
                        onClose={closeColorPicker}
                    />
                </ColorPickerPopover>
            </React.Fragment>,
        )
    }, [appOverlay, node.id, handleBgColor, closeColorPicker])
    useEffect(() => () => {
        if (ownsColorOverlayRef.current) {
            ownsColorOverlayRef.current = false
            appOverlay?.setOverlay(null)
        }
    }, [appOverlay])

    // Empty-area presses only (members stop propagation). A plain one is the
    // node press: it drops the member selection and moves the Frame.
    // Alt boxes whatever is being edited: a member's open points (pointBox),
    // else it goes on to the board's selection box and selects the Frame at
    // the up when no box started (the box captures the pointer).
    const handleBodyPointerDown = useCallback((e: PointerEvent) => {
        if (e.altKey && !isContextClick(e) && pointBox?.current?.(node.id, e)) {
            bodyPressRef.current = null
            e.stopPropagation()
            return
        }
        if (!e.altKey || isContextClick(e)) {
            bodyPressRef.current = null
            onSelectVectorPath?.("")
            dragHandlers.onPointerDown(e)
            return
        }
        bodyPressRef.current = { metaKey: e.metaKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: false }
        if (!(e.metaKey || e.ctrlKey || e.shiftKey)) onSelectVectorPath?.("")
    }, [onSelectVectorPath, dragHandlers, pointBox, node.id])
    const handleBodyPointerUp = useCallback((e: PointerEvent) => {
        const mods = bodyPressRef.current
        bodyPressRef.current = null
        // The node drag captures on this body, so a drag from the label ends
        // here too: end a live one first (a no-op without one).
        dragHandlers.onPointerUp(e)
        if (!mods) return
        onSelect(node.id, mods)
        if (!(mods.metaKey || mods.ctrlKey || mods.shiftKey)) onClickEnd?.(node.id, pressTime(e))
    }, [dragHandlers, onSelect, onClickEnd, node.id])

    const toggle = useCallback((p: VectorFramePanel) => {
        if (p === "hierarchy") { toggleContents(); return }
        setOpenPanel(cur => (cur === p ? null : p))
    }, [toggleContents])
    const tabOn = (p: VectorFramePanel) => (p === "hierarchy" ? contentsShown : openPanel === p)

    // Each tab has its own Tooltip, or the pill's title tip is the only one.
    const animateBadge = keyframesMode
        ? Object.keys(fsParams.keyframes?.tracks ?? {}).filter(id => memberHasKeys(fsParams, id)).length
        : states.length
    const tabButton = (panel: VectorFramePanel, icon: string, content?: React.ReactNode) => (
        <Tooltip id={`framePill.${panel === "hierarchy" ? "contents" : panel === "states" ? "animate" : panel}`} testID={`vector-frame-tab-tip-${panel}-${node.id}`}>
        <Pressable
            testID={`vector-frame-tab-${panel}-${node.id}`}
            onPress={() => toggle(panel)}
            onPointerDown={stopUnlessContextClick}
            style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 3,
                height: 22,
                paddingHorizontal: 5,
                borderRadius: 4,
                backgroundColor: tabOn(panel) ? colors.surfaceHover : "transparent",
            }}
        >
            <Icon name={icon} size={PILL_ICON} color={tabOn(panel) ? colors.text : colors.textSecondary} />
            {content}
        </Pressable>
        </Tooltip>
    )

    const colorTab = (
        <Tooltip id="framePill.color" testID={`vector-frame-tab-tip-color-${node.id}`}>
        <Pressable
            testID={`vector-frame-tab-color-${node.id}`}
            onPress={handleOpenColorPicker}
            onPointerDown={stopUnlessContextClick}
            style={{
                width: 22, height: 22, borderRadius: 4, alignItems: "center", justifyContent: "center",
            }}
        >
            <View style={{
                width: 14, height: 14, borderRadius: 3,
                backgroundColor: bg,
                borderWidth: 1,
                borderColor: colors.border,
                alignItems: "center", justifyContent: "center", overflow: "hidden",
            }}>
                {/* eslint-disable-next-line magerie/no-raw-hex-colors -- red "no color" strike is a fixed convention (the style bar's None swatch), not an error-state token */}
                {bgIsNone && <View testID={`vector-frame-color-none-${node.id}`} style={{ position: "absolute", width: 20, height: 1.5, backgroundColor: "#ef4444", transform: [{ rotate: "-45deg" }] }} />}
            </View>
        </Pressable>
        </Tooltip>
    )

    const tabs = (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
            {tabButton("hierarchy", "ui-layers", (
                <Text
                    testID={`vector-frame-badge-count-${node.id}`}
                    style={{ color: tabOn("hierarchy") ? colors.text : colors.textSecondary, fontSize: 11, fontWeight: "medium" }}
                >
                    {String(members.length + images.length + texts.length)}
                </Text>
            ))}
            {colorTab}
            {tabButton("states", "ui-play", animateBadge > 0 ? (
                <Text
                    testID={`frame-states-count-${node.id}`}
                    style={{ color: openPanel === "states" ? colors.text : colors.textSecondary, fontSize: 11, fontWeight: "medium" }}
                >
                    {String(animateBadge)}
                </Text>
            ) : undefined)}
            {tabButton("options", "ui-ellipsis-vertical")}
        </View>
    )

    // One panel's body: Options or Animate south of the pill, or Contents
    // west of the Frame.
    const framePopover = (panel: VectorFramePanel, onClose: () => void) => (
        <VectorFramePopover
            nodeId={node.id}
            panel={panel}
            onClose={onClose}
            width={params.width ?? nodeWidth}
            height={params.height ?? nodeHeight}
            clipContents={params.clipContents ?? true}
            members={members}
            groups={groups}
            images={images}
            texts={texts}
            onSelectText={onSelectFrameText}
            onDeleteText={onDeleteFrameText}
            onSelectImage={onSelectFrameImage}
            onDeleteImage={onRemoveFrameImage}
            memberVisibility={memberVisibility}
            onSelectGroup={onSelectFrameGroup}
            onListSelectionChange={setListSelection}
            onSelectMask={(groupId, maskId) => setSelectedMask({ groupId, maskId })}
            selectedElementKey={selectedElementKey}
            onSize={handleSize}
            outputWidth={outputDims.w}
            outputHeight={outputDims.h}
            onOutputSize={handleOutputSize}
            onToggleClip={handleToggleClip}
            snap={frameSnapPrefs(node)}
            onSnapChange={handleSnapChange}
            onSelectMember={(id, additive) => onSelectVectorPath?.(id, additive)}
            onDeleteMember={handleDeleteMember}
            onVectorMemberAction={onVectorMemberAction}
            animate={animatePanel}
            popoverWidth={popoverWidth}
        />
    )

    return (
        <View
            style={{
                position: "absolute",
                left: node.x,
                top: node.y,
                width: nodeWidth,
                height: nodeHeight,
            }}
            sharedTransform={sharedTransform}
        >
            <View
                testID={nodeTestId}
                style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: nodeWidth,
                    height: nodeHeight,
                    // The outline lives in FrameChromeLayer, above the members:
                    // a container's chrome belongs in front of its contents.
                    // The shadow / selected glow stays here, BEHIND them, where
                    // the fill hides its inner half: from the outline layer it
                    // blurred over the art's edge (#1014).
                    backgroundColor: bg,
                    glow: isSelected
                        ? { radius: ng.nodeSelectedGlowRadius, color: ng.nodeSelectedGlowColor }
                        : { radius: ng.nodeShadowRadius, color: ng.nodeShadowColor },
                    borderRadius: 0,
                    pointerEvents: disableInteraction ? "none" : "auto",
                }}
                onPointerEnter={() => onHover?.(node.id)}
                onPointerLeave={() => onHoverEnd?.(node.id)}
                onPointerDown={handleBodyPointerDown}
                onPointerMove={dragHandlers.onPointerMove}
                onPointerUp={handleBodyPointerUp}
            />
                {isSelected && onSetVectorFrameSize && (
                    <View
                        testID={`resize-handle-${node.id}`}
                        style={{
                            position: "absolute",
                            // Straddles the corner so the outer half stays clear of
                            // the members above and grabbable.
                            right: -RESIZE_HANDLE_SIZE / 2,
                            bottom: -RESIZE_HANDLE_SIZE / 2,
                            width: RESIZE_HANDLE_SIZE,
                            height: RESIZE_HANDLE_SIZE,
                            backgroundColor: colors.nodeSelected,
                        }}
                        onPointerDown={resizeBR.handlers.onPointerDown}
                        onPointerMove={resizeBR.handlers.onPointerMove}
                        onPointerUp={resizeBR.handlers.onPointerUp}
                        onLostPointerCapture={resizeBR.handlers.onLostPointerCapture}
                    />
                )}


            {/* At the outline's z: the Frame's own art never covers its pill. */}
            <NodePanel host={chromeHost} x={node.x} y={node.y} width={nodeWidth} height={nodeHeight} sharedTransform={sharedTransform}>
            <View style={{
                position: "absolute",
                left: 0,
                top: nodeHeight,
                width: nodeWidth,
                alignItems: "center",
                pointerEvents: "box-none",
            }}>
                <NodeTitlePill
                    nodeId={node.id}
                    nodeType={node.type}
                    label={node.label}
                    dragHandlers={dragHandlers}
                    onRename={onRename}
                    editTrigger={renameTrigger}
                    trailingContent={tabs}
                    onContextMenu={onContextMenu ? (pos) => onContextMenu(node.id, pos) : undefined}
                />
                <StaleDot testID={`node-stale-dot-${node.id}`} />
            </View>
            </NodePanel>
            {/* Above the board: in the slot, the Frame's own art covered it. */}
            {openPanel && (
                <AnchoredPanel
                    node={{ x: node.x, y: node.y, width: nodeWidth, height: nodeHeight }}
                    sharedTransform={sharedTransform}
                    anchorTestId={`node-title-pill-${node.id}`}
                    anchorTop={nodeHeight + PILL_BELOW_GAP}
                    anchorHeight={NODE_TITLE_PILL_HEIGHT}
                    gap={POPOVER_GAP}
                    getScale={getScale ?? DEFAULT_SCALE}
                    maxHeight={FRAME_PANEL_MAX_HEIGHT}
                >
                        {framePopover(openPanel, () => setOpenPanel(null))}
                </AnchoredPanel>
            )}
            {contentsShown && (
                <SidePanel
                    side="west"
                    node={{ x: node.x, y: node.y, width: nodeWidth, height: nodeHeight }}
                    sharedTransform={sharedTransform}
                    gap={POPOVER_GAP}
                    getScale={getScale ?? DEFAULT_SCALE}
                    width={FRAME_INSPECTOR_WIDTH}
                    maxHeight={FRAME_INSPECTOR_MAX_HEIGHT}
                    keepShown={sz.controlHeight}
                    testID={`frame-contents-viewport-${node.id}`}
                >
                    {framePopover("hierarchy", () => {})}
                </SidePanel>
            )}
            {inspectorShown && (
                <SidePanel
                    side="east"
                    node={{ x: node.x, y: node.y, width: nodeWidth, height: nodeHeight }}
                    sharedTransform={sharedTransform}
                    gap={POPOVER_GAP}
                    getScale={getScale ?? DEFAULT_SCALE}
                    width={FRAME_INSPECTOR_WIDTH}
                    maxHeight={FRAME_INSPECTOR_MAX_HEIGHT}
                    keepShown={sz.controlHeight}
                    testID={`frame-inspector-viewport-${node.id}`}
                >
                    <VectorFrameInspectorPanel
                        nodeId={node.id}
                        memberBlend={memberBlend}
                        maskState={maskPresentation}
                        groupSnapshot={inspectorGroup}
                        groupFields={groupFields}
                        memberState={memberPresentation}
                        memberFields={memberFields}
                        onOpenDropdown={onOpenDropdown}
                    />
                </SidePanel>
            )}
        </View>
    )
})

// Renders per Frame id: the Frame's body renders on a member selection,
// which reaches no slot fact (frame-board-slot-renders).
const bodyRenderCounts = new Map<string, number>()
/** Test seam. */
export function _getFrameBodyRenderCountsForTests(): ReadonlyMap<string, number> { return bodyRenderCounts }

export function VectorFrameBody({ node, facts, ctx, isSelected, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    bodyRenderCounts.set(node.id, (bodyRenderCounts.get(node.id) ?? 0) + 1)
    const board = useFrameBoard()
    // Strings, so another Frame's pick or a list edit renders nothing here.
    const selectedMemberId = useSyncExternalStore(board.store.subscribe, () => singleSelectedMember(board.store.getSelection()))
    const selectedElementKey = useSyncExternalStore(board.store.subscribe, () => memberSelectionKey(board.store.getSelection()))
    // Its own members' stamp: a member edit renders this body from the store
    // (the host publishes), not through the slot.
    useSyncExternalStore(board.store.memberStamps.subscribe, () => board.store.memberStamps.get(node.id))
    return (
        <VectorFrameNode
            node={node}
            isSelected={isSelected}
            isDragging={isDragging}
            isHidden={isHidden}
            members={board.getVectorFrameMembers(node.id)}
            groups={board.getVectorFrameGroups(node.id)}
            disableInteraction={ctx.isBrushMode} chrome={chrome}
            sharedTransform={sharedTransform}
            renameTrigger={renameTrigger}
            onParamChange={ctx.onParamChange}
            images={board.getVectorFrameImages(node.id)}
            texts={board.getVectorFrameTexts(node.id)}
            upstreamHash={facts.kindStamp}
            onSelectFrameText={board.onSelectFrameText}
            onDeleteFrameText={board.onDeleteFrameText}
            getImageTextureId={board.getFrameImageTextureId}
            selectedMemberId={selectedMemberId}
            selectedElementKey={selectedElementKey}
            onSelectFrameImage={board.onSelectFrameImage}
            onRemoveFrameImage={board.onRemoveFrameImage}
            getScale={ctx.getScale}
            onSetVectorFrameSize={board.onSetVectorFrameSize}
            onScaleVectorFrame={board.onScaleVectorFrame}
            onFrameScalePreview={board.onFrameScalePreview}
            onSetVectorFrameOutputSize={board.onSetVectorFrameOutputSize}
            onSelectVectorPath={board.onSelectVectorPath}
            onSelectFrameGroup={board.onSelectFrameGroup}
            onDeleteVectorPath={board.onDeleteVectorPath}
            onVectorMemberAction={board.onVectorMemberAction} memberFields={board.memberFields} pointBox={board.pointBox}
            onToggleStatePreview={board.onToggleStatePreview} hasMemberSelection={ctx.hasMemberSelection} onScrubPlayhead={board.onScrubPlayhead}
            isStatePreviewing={board.statePreviewFrameId === node.id}
            onButtonPress={ctx.onButtonPress}
            onOpenDropdown={ctx.openDropdown}
        />
    )
}
