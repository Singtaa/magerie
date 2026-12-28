// The 3D editor's rig rows: Use Template Skeleton puts a body rigged
// elsewhere onto the template that fits it in one step, through a shipped
// map the body's names fit or else one proposed from its joints
// (js/src/mesh mapForBody), two lines of result with the whole card under
// Details. Preparing a map by hand is an agent's work (the conform_skeleton
// tool), so there are no map or template pickers here. Pose Check shows the
// body in a stock pose with the vertices at fault marked, and Escape
// returns to rest. After a Conform here it compares: a copy of the body as
// it was is kept, the pose is put on it through the conform's joint map,
// and the faults the conform added show red, the ones the body had already
// amber. Shown parts only, a quarter past the line. Show Joints draws the
// mesh's own joints over it, on by itself after a Conform: a click selects
// one and names it, and with Rotate (E) a drag bends the body there, shown
// and never kept. The Skeleton editor's Conform takes a wearer's own
// skeleton as the body and fits the Skeleton node's joints to it.

import React, { useCallback, useEffect, useRef, useState } from "react"
import { BodyText, Button, GlassPill, Popover, Text, View } from "../components"
import type { MenuItem, MenuItemOrSeparator } from "../components"
import { useColors, useOverlay, useSizing, useSpacing, useTypography } from "../theme"
import type { MeshConformReport, MeshOp, MeshPosePreview, MeshViewAction } from "../magerie"
import { POSE_FLOOR, bindCard, conformHeadline, conformSummary, conformToTemplate, listSkeletonTemplates, mapForBody, meshViewLook, readSkeletonTemplateFile, templateChoices, templateForBody, toggleMeshShading } from "../mesh"
import type { SkeletonMap, SkeletonTemplate } from "../mesh"
import { useSettingsOptional } from "../settings"

const REPORT_WIDTH = 340

/** A conform's outcome to show: the title, its two lines, and the whole
 *  card under Details. */
export interface ConformShown {
    title: string
    lines: string[]
    details: string[]
    at: { x: number; y: number }
}

function templateOf(id: string): SkeletonTemplate | undefined {
    return listSkeletonTemplates().find(t => t.id === id)
}

const TEMPLATE_FILES = 5

/** Template files of the person's own (the `skeletonTemplateFiles` setting):
 *  the list, the choices with the shipped ones and the one `meshId`'s
 *  skeleton carries, and the picker, which remembers the file and hands its
 *  template to `picked`. */
export function useTemplateFiles(error: (text: string) => void) {
    const settings = useSettingsOptional()
    const files = settings?.settings.skeletonTemplateFiles
    const update = settings?.updateSettings
    const errorRef = useRef(error)
    errorRef.current = error
    const choices = useCallback((meshId?: string) => templateChoices(files ?? [], meshId), [files])
    const pick = useCallback((picked: (template: SkeletonTemplate) => void) => {
        magerie.dialog.showOpenDialog({ title: "Skeleton template", filters: [{ name: "Skeleton template", extensions: ["json"] }] }, paths => {
            if (paths.length === 0) return
            const read = readSkeletonTemplateFile(paths[0])
            if ("error" in read) {
                errorRef.current(read.error)
                return
            }
            update?.({ skeletonTemplateFiles: [paths[0], ...(files ?? []).filter(p => p !== paths[0])].slice(0, TEMPLATE_FILES) })
            picked(read.template)
        })
    }, [files, update])
    return { choices, pick }
}

/** The template and map Use Template Skeleton takes for `body`: the
 *  template its skeleton carries or fits, else the shipped humanoid; the
 *  map from mapForBody. */
function templateChoice(body: string): { template: SkeletonTemplate; map: SkeletonMap; shipped: string | null } | { error: string } {
    const template = templateForBody(body) ?? templateOf("humanoid") ?? listSkeletonTemplates()[0]
    if (!template) return { error: "No skeleton template is installed." }
    const chosen = mapForBody(body, template)
    return "error" in chosen ? chosen : { template, ...chosen }
}

/** The 3D editor's Rig rows and Pose Check. `meshId` is the node's mesh;
 *  `viewMeshId` is what the viewport draws (the posed copy while a pose
 *  shows), with `marks` over it. */
export function useRigTools(options: {
    meshId: string
    /** The node, whose view look Show Weights sets (mesh/viewLook.ts). */
    nodeId?: string
    /** The node's name, for the Bind card's title. */
    label?: string
    recordEdit: (label: string) => void
    edited: () => void
    notice: (text: string) => void
}) {
    const { meshId } = options
    const opts = useRef(options)
    opts.current = options
    const [report, setReport] = useState<ConformShown | null>(null)
    const [pose, setPose] = useState<MeshPosePreview | null>(null)
    const poseRef = useRef<MeshPosePreview | null>(null)
    poseRef.current = pose
    const menuAt = useRef({ x: 0, y: 0 })
    // Show Joints: the joint selected (the last clicked) and the one hovered.
    const [showJoints, setShowJoints] = useState(false)
    const [selectedJoint, setSelectedJoint] = useState<number | null>(null)
    const [hoverJoint, setHoverJoint] = useState<JointHover | null>(null)

    const showPose = useCallback((next: MeshPosePreview | null) => {
        const old = poseRef.current
        if (old) magerie.mesh?.release(old.mesh)
        poseRef.current = next
        setPose(next)
    }, [])
    useEffect(() => () => { if (poseRef.current) magerie.mesh?.release(poseRef.current.mesh) }, [])
    // The body as it was before the last Conform here, and the conform's
    // joint map: Pose Check's comparison. Kept while the editor is open on
    // this mesh.
    const beforeRef = useRef<{ mesh: string; map: Record<string, string> } | null>(null)
    const keepBefore = useCallback((next: { mesh: string; map: Record<string, string> } | null) => {
        if (beforeRef.current) magerie.mesh?.release(beforeRef.current.mesh)
        beforeRef.current = next
    }, [])
    useEffect(() => () => keepBefore(null), [meshId, keepBefore])

    const conform = useCallback(() => {
        const choice = templateChoice(meshId)
        if ("error" in choice) {
            opts.current.notice(choice.error)
            return
        }
        const { template, map, shipped } = choice
        showPose(null)
        const engine = magerie.mesh
        const bytes = engine?.toBytes(meshId)
        const copy = bytes ? engine?.create() : null
        if (copy) engine!.load(copy, bytes!)
        const result = conformToTemplate(meshId, map, { template })
        if (!result.ok) {
            if (copy) engine!.release(copy)
            opts.current.notice(result.error)
            return
        }
        keepBefore(copy ? { mesh: copy, map: result.report.from } : null)
        opts.current.recordEdit(magerie.mesh?.history(meshId)?.undoLabel ?? "Conform Skeleton")
        opts.current.edited()
        // The result seen at once.
        setShowJoints(true)
        setReport({ title: `On the ${template.name} skeleton`, lines: conformHeadline(result.report, shipped), details: conformSummary(result.report), at: menuAt.current })
    }, [meshId, showPose, keepBefore])

    // Bind: weights for this mesh against its skeleton, one step, the report
    // where the menu opened.
    const bind = useCallback(() => {
        showPose(null)
        const out = magerie.mesh?.apply(meshId, { op: "bind" })
        if (!out || !out.bind) {
            opts.current.notice(magerie.mesh?.lastError() || "Bind did not work.")
            return
        }
        opts.current.recordEdit(out.label)
        opts.current.edited()
        setReport({ ...bindCard([{ label: opts.current.label || "the mesh", report: out.bind }]), at: menuAt.current })
    }, [meshId, showPose])

    const poseRows = useCallback((): MenuItem[] => {
        const template = templateForBody(meshId)
        if (!template) return []
        return template.poses.map(p => ({
            label: p.name,
            checked: poseRef.current?.name === p.name,
            onSelect: () => {
                const before = beforeRef.current
                const preview = magerie.mesh?.posePreview(meshId, p, { floor: POSE_FLOOR, ...(before ? { before } : {}) }) ?? null
                if (!preview) opts.current.notice(magerie.mesh?.lastError() || "That pose did not work.")
                showPose(preview)
            },
        }))
    }, [meshId, showPose])

    /** The menu's rig rows: Use Template Skeleton, Pose Check > a
     *  stock pose each, Back to Rest Pose while one shows. None without a
     *  skeleton. */
    const rows = useCallback((at: { x: number; y: number }): MenuItemOrSeparator[] => {
        menuAt.current = at
        const rig = magerie.mesh?.info(meshId)?.skeleton ?? []
        if (rig.length === 0) return []
        const poses = poseRows()
        const nodeId = opts.current.nodeId
        const weights = nodeId !== undefined && meshViewLook(nodeId).shading === "weights"
        const out: MenuItemOrSeparator[] = [
            { label: "Show Joints", checked: showJoints, onSelect: () => setShowJoints(!showJoints) },
            // Each vertex's weight on the selected joints, as a heat ramp:
            // the joints show too, to pick from.
            ...(nodeId === undefined ? [] : [{ label: "Show Weights", checked: weights, onSelect: () => {
                if (!weights) setShowJoints(true)
                toggleMeshShading(nodeId, "weights")
            } }]),
            { label: "Use Template Skeleton", onSelect: conform },
            { label: "Bind", onSelect: bind },
        ]
        if (poses.length > 0) out.push({ label: "Pose Check", submenu: poses })
        if (poseRef.current) out.push({ label: "Back to Rest Pose", shortcut: "Escape", onSelect: () => showPose(null) })
        return out
    }, [meshId, conform, bind, poseRows, showPose, showJoints])

    /** The viewport's joint words; true when taken. */
    const onJointsAction = useCallback((action: MeshViewAction): boolean => {
        if (action.type === "joints") {
            setSelectedJoint(action.ids.length > 0 ? action.ids[action.ids.length - 1] : null)
            return true
        }
        if (action.type === "jointHover") {
            setHoverJoint(action.id && action.name !== undefined ? { id: action.id, name: action.name, x: action.x ?? 0, y: action.y ?? 0 } : null)
            return true
        }
        return false
    }, [])
    useEffect(() => {
        if (showJoints) return
        setSelectedJoint(null)
        setHoverJoint(null)
    }, [showJoints])

    /** Escape: a pose shown goes back to rest first. */
    const escape = useCallback((): boolean => {
        if (!poseRef.current) return false
        showPose(null)
        return true
    }, [showPose])

    return {
        rows,
        escape,
        posing: pose !== null,
        showJoints,
        setShowJoints,
        selectedJoint: showJoints ? selectedJoint : null,
        hoverJoint: showJoints ? hoverJoint : null,
        onJointsAction,
        viewMeshId: pose?.mesh ?? meshId,
        marks: pose?.marks,
        keptMarks: pose?.kept,
        pose,
        report,
        closeReport: () => setReport(null),
    }
}

/** A conform's report, where the menu opened, until closed: two lines, and
 *  the whole card under Details. */
export function ConformReport({ shown, onClose }: { shown: ConformShown; onClose: () => void }) {
    const colors = useColors()
    const spacing = useSpacing()
    const sizing = useSizing()
    const typography = useTypography()
    const [open, setOpen] = useState(false)
    return (
        <Popover testID="mesh-editor-conform-report" onClose={onClose} position={shown.at} minWidth={REPORT_WIDTH} maxWidth={REPORT_WIDTH}>
            <View style={{ paddingHorizontal: spacing.md, gap: spacing.xs }}>
                <Text testID="mesh-editor-conform-title" style={{ fontSize: typography.fontSizeMd, fontWeight: typography.fontWeightMedium, color: colors.text }}>{shown.title}</Text>
                {shown.lines.map((line, i) => (
                    <BodyText key={i} testID={`mesh-editor-conform-line-${i}`} style={{ fontSize: typography.fontSizeMd, color: colors.textSecondary }}>{line}</BodyText>
                ))}
                {open && shown.details.map((line, i) => (
                    <BodyText key={`d${i}`} testID={`mesh-editor-conform-detail-${i}`} style={{ fontSize: typography.fontSizeSm, color: colors.textSecondary }}>{line}</BodyText>
                ))}
            </View>
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: spacing.sm, paddingHorizontal: spacing.md, paddingTop: spacing.sm }}>
                <Button testID="mesh-editor-conform-details" label={open ? "Less" : "Details"} variant="ghost" size="sm" height={sizing.controlHeight} onPress={() => setOpen(!open)} />
                <Button testID="mesh-editor-conform-ok" label="OK" variant="solid" intent="primary" size="sm" height={sizing.controlHeight} onPress={onClose} />
            </View>
        </Popover>
    )
}

/** The joint under the pointer: its name, where it is in the viewport. */
export interface JointHover {
    id: number
    name: string
    x: number
    y: number
}

// eslint-disable-next-line magerie/no-raw-hex-colors -- the title bar's legibility shadow under text over the 3D view (TitleBar.tsx ICON_SHADOW)
const NAME_SHADOW = { offsetX: 0, offsetY: 1, color: "rgba(0,0,0,0.6)" }
const HOVER_WIDTH = 200

/** Show Joints: the hovered joint's name just above it. */
export function JointHoverName({ hover }: { hover: JointHover }) {
    const colors = useColors()
    const typography = useTypography()
    return (
        <View style={{ position: "absolute", left: hover.x - HOVER_WIDTH / 2, top: hover.y - 30, width: HOVER_WIDTH, alignItems: "center", pointerEvents: "none" }}>
            <Text testID="mesh-editor-joint-hover" style={{ fontSize: typography.fontSizeSm, fontWeight: typography.fontWeightMedium, color: colors.text, textShadow: NAME_SHADOW }}>
                {hover.name}
            </Text>
        </View>
    )
}

/** Show Joints, low left: the selected joint's name and how to bend it
 *  (above the pose card when a pose shows, and above the view chip from
 *  `floor`, a distance up from the viewport's bottom, when it shows). */
export function JointCard({ meshId, jointId, raised, floor }: { meshId: string; jointId: number; raised: boolean; floor?: number }) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const spacing = useSpacing()
    const typography = useTypography()
    const joint = magerie.mesh?.info(meshId)?.skeleton?.find(j => j.id === jointId)
    if (!joint) return null
    const parent = joint.parent ? `, under ${joint.parent}` : ""
    return (
        <View style={{ position: "absolute", left: spacing.xl, bottom: Math.max(spacing.xl, floor ?? 0) + (raised ? 112 : 0), maxWidth: 460, pointerEvents: "box-none" }}>
            <GlassPill testID="mesh-editor-joint-card" borderRadius={sizing.radiusLg} boxShadow={overlay.omniShadow}
                       style={{ paddingHorizontal: spacing.md, paddingVertical: spacing.sm }}>
                <BodyText testID="mesh-editor-joint-name" style={{ fontSize: typography.fontSizeMd, color: colors.text }}>{`${joint.name}${parent}`}</BodyText>
                <BodyText testID="mesh-editor-joint-hint" style={{ fontSize: typography.fontSizeSm, color: colors.textSecondary }}>Rotate (E) and drag a ring to bend here. Escape returns to rest; the bend is never kept.</BodyText>
            </GlassPill>
        </View>
    )
}

/** A pose's card lines: the faults (compared: the ones the conform added,
 *  then the body's own), then where by part. */
function poseCardLines(pose: MeshPosePreview): { text: string; parts: string } {
    const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
    const kinds = (k: { flipped: number; stretched: number; crushed: number; spikes: number }) => [
        [k.flipped, "flipped"], [k.stretched, "stretched"], [k.crushed, "crushed"], [k.spikes, "pulled out"],
    ].filter(([n]) => (n as number) > 0).map(([n, what]) => `${n} ${what}`).join(", ")
    let text: string
    if (pose.added && pose.before) {
        const kept = pose.vertices - pose.added.vertices
        text = pose.added.vertices === 0
            ? `${pose.name}: the conform added no faults`
            : `${pose.name}: the conform added faults at ${count(pose.added.vertices, "vertex", "vertices")} (${kinds(pose.added)}), marked red`
        text += kept > 0 ? `; ${count(kept, "vertex", "vertices")} at fault before it too, amber.` : "."
    } else {
        text = pose.faults === 0
            ? `${pose.name}: no faults.`
            : `${pose.name}: ${count(pose.faults, "fault", "faults")} (${kinds(pose)}), ${count(pose.vertices, "vertex", "vertices")} marked.`
    }
    const top = [...pose.parts].sort((a, b) => (b.added ?? b.vertices) - (a.added ?? a.vertices) || b.vertices - a.vertices).slice(0, 4)
    const parts = top.length === 0 ? "" : `By part: ${top.map(p => p.added !== undefined ? `${p.name} ${p.added} added, ${p.vertices - p.added} before` : `${p.name} ${p.vertices}`).join("; ")}${pose.parts.length > 4 ? `; ${pose.parts.length - 4} more` : ""}.`
    return { text, parts }
}

/** Low left while a pose shows: its name, the faults by kind and by part,
 *  what counts, the way back. */
export function PoseCard({ pose }: { pose: MeshPosePreview }) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const spacing = useSpacing()
    const typography = useTypography()
    const { text, parts } = poseCardLines(pose)
    return (
        <View style={{ position: "absolute", left: spacing.xl, bottom: spacing.xl, maxWidth: 460, pointerEvents: "box-none" }}>
            <GlassPill testID="mesh-editor-pose-card" borderRadius={sizing.radiusLg} boxShadow={overlay.omniShadow}
                       style={{ paddingHorizontal: spacing.md, paddingVertical: spacing.sm }}>
                <BodyText testID="mesh-editor-pose-text" style={{ fontSize: typography.fontSizeMd, color: colors.text }}>{text}</BodyText>
                {parts !== "" && <BodyText testID="mesh-editor-pose-parts" style={{ fontSize: typography.fontSizeSm, color: colors.textSecondary }}>{parts}</BodyText>}
                <BodyText testID="mesh-editor-pose-hint" style={{ fontSize: typography.fontSizeSm, color: colors.textSecondary }}>{`${pose.hidden ? "Hidden parts counted" : "Shown parts only"}; a fault counts ${pose.floor > 0 ? `${Math.round(pose.floor * 100)}% past` : "at"} its line. Escape returns to rest. The pose is only shown, never kept.`}</BodyText>
            </GlassPill>
        </View>
    )
}

/** The Skeleton editor's Conform: the first wearer with a skeleton of its
 *  own is the body; the template is fitted to it on a copy (the body itself
 *  is left alone), and the Skeleton node's joints become the fitted ones,
 *  frames and all, as one op. Null when no wearer has a skeleton; else the
 *  op, or the reason it cannot. */
export function conformSkeletonNode(bodyMeshIds: string[]): { op: MeshOp; report: MeshConformReport; template: string; shipped: string | null } | { error: string } | null {
    const engine = magerie.mesh
    if (!engine) return null
    const body = bodyMeshIds.find(id => (engine.info(id)?.skeleton?.length ?? 0) > 0)
    if (!body) return null
    const choice = templateChoice(body)
    if ("error" in choice) return choice
    const { map, shipped } = choice
    const chosen = choice.template
    const bytes = engine.toBytes(body)
    const copy = engine.create()
    if (!bytes || !copy) return { error: "could not copy the body" }
    try {
        engine.load(copy, bytes)
        const result = conformToTemplate(copy, map, { template: chosen })
        if (!result.ok) return { error: result.error }
        const joints = engine.info(copy)?.skeleton ?? []
        const name = (id: number | null) => joints.find(j => j.id === id)?.name
        const template = chosen
        return {
            template: template.name,
            shipped,
            report: result.report,
            op: {
                op: "skeletonTemplate",
                name: template.name,
                height: 1,
                mirror: false,
                replace: true,
                joints: joints.map(j => ({ name: j.name, parent: name(j.parentId) ?? undefined, at: j.at, orient: j.orient, rotateOrder: j.rotateOrder, ...(j.twist ? { twist: j.twist } : {}) })),
                settings: engine.info(copy)?.settings ?? "",
            },
        }
    } finally {
        engine.release(copy)
    }
}
