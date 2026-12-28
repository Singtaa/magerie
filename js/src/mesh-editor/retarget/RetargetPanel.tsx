import React, { useEffect, useRef, useState } from "react"
import { Button, Popover, PropertyNumber, PropertyPercent, PropertyRow, PropertySwitch, PropertyTitle, Select, Text, View } from "../../components"
import { useColors, useSizing, useSpacing, useTypography } from "../../theme"
import { meshForNode, retargetClip } from "../../mesh"
import type { MeshRetargetChain, MeshRetargetProfile, MeshRetargetReport, MeshViewAction } from "../../magerie"
import { RetargetErrorChart } from "./RetargetErrorChart"

type Playback = Extract<MeshViewAction, { type: "playback" }>

export const RETARGET_PANEL_WIDTH = 280

const CHAIN_LABELS: Record<string, string> = {
    body: "Body", head: "Head", "arm.L": "Left Arm", "arm.R": "Right Arm", "leg.L": "Left Leg", "leg.R": "Right Leg",
}

interface Props {
    targetId: string
    sources: Array<{ id: string; label: string }>
    saved?: MeshRetargetProfile
    position: { x: number; y: number }
    playback: React.RefObject<Playback | null>
    sink: React.MutableRefObject<((action: Playback) => void) | null>
    onPreview: (report: MeshRetargetReport) => void
    onApply: (profile: MeshRetargetProfile & { sourceNode: string }) => { report?: MeshRetargetReport; error?: string }
    onClose: () => void
}

export function RetargetPanel({ targetId, sources, saved, position, playback, sink, onPreview, onApply, onClose }: Props) {
    const colors = useColors()
    const spacing = useSpacing()
    const sizing = useSizing()
    const typography = useTypography()
    const [profile, setProfile] = useState<MeshRetargetProfile>(saved ?? { clip: "" })
    const [chain, setChain] = useState("arm.L")
    const [report, setReport] = useState<MeshRetargetReport>()
    const [problem, setProblem] = useState("")
    const pending = useRef<ReturnType<typeof setTimeout> | null>(null)
    const queued = useRef(profile)
    const available = sources.some(n => n.id === profile.sourceNode)
    const sourceId = available && profile.sourceNode ? meshForNode(profile.sourceNode) : null
    const clips = sourceId ? (magerie.mesh?.info(sourceId)?.clips ?? []) : []
    const eligible = available && clips.some(c => c.name === profile.clip)

    const preview = (next: MeshRetargetProfile) => {
        const result = retargetClip(targetId, next, "preview")
        if (result.report) {
            setReport(result.report)
            onPreview(result.report)
        } else setProblem(result.error)
    }

    useEffect(() => {
        if (!saved?.sourceNode || !sources.some(node => node.id === saved.sourceNode)) return
        preview(saved)
    // The loaded recipe seeds the preview. The panel owns subsequent edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [targetId])

    useEffect(() => () => {
        if (pending.current !== null) clearTimeout(pending.current)
        magerie.mesh?.retargetClip(targetId, null)
    }, [targetId])

    const update = (next: MeshRetargetProfile) => {
        setProfile(next)
        setProblem("")
        queued.current = next
        if (pending.current !== null || !next.sourceNode || !next.clip) return
        // Coalesce a drag into one solve per display interval.
        pending.current = setTimeout(() => {
            pending.current = null
            if (queued.current.sourceNode && queued.current.clip) preview(queued.current)
        }, 16)
    }

    const writeChain = (key: keyof Omit<MeshRetargetChain, "offset">, value: number) =>
        update({ ...profile, chains: { ...profile.chains, [chain]: { ...profile.chains?.[chain], [key]: value } } })
    const row = (key: keyof Omit<MeshRetargetChain, "offset" | "swivel">, label: string) => (
        <PropertyRow keySlot={false} label={label}>
            <PropertyPercent testID={`mesh-retarget-${key}`} value={profile.chains?.[chain]?.[key] ?? 1} onChange={v => writeChain(key, v)} />
        </PropertyRow>
    )
    const data = report?.chains[chain]
    const ik = data?.ik ?? (chain.startsWith("arm.") || chain.startsWith("leg."))
    const toolGrip = !!profile.toolGrip && chain === "arm.L"
    const handPose = profile.handPose === true && chain === "arm.L"
    const hasContact = report?.handContactErrorMm.some(gap => gap !== null)
    const handComparison = hasContact ? { label: "Hand contact", errors: report?.handContactErrorMm }
        : { label: "Hand spacing", errors: report?.gripFrameErrorMm }
    const comparison = handPose ? handComparison : toolGrip ? { label: "Tool grip", errors: data?.errorMm } : undefined

    return (
        <Popover testID="mesh-retarget-panel" onClose={onClose} position={position} backdrop={false}
                 minWidth={RETARGET_PANEL_WIDTH} maxWidth={RETARGET_PANEL_WIDTH}
                 paddingVertical={spacing.md} paddingHorizontal={spacing.md}>
            <PropertyTitle title="Retarget Animation" />
            <View style={{ gap: spacing.xs, paddingBottom: spacing.xs }}>
                <Text style={{ color: colors.textSecondary, fontSize: typography.fontSizeMd }}>Source</Text>
                <Select testID="mesh-retarget-source" value={available ? profile.sourceNode ?? "" : ""} placeholder="Choose Mesh"
                        options={sources.map(s => ({ value: s.id, label: s.label }))}
                        onChange={id => {
                            const mesh = meshForNode(id)
                            const clip = mesh ? magerie.mesh?.info(mesh)?.clips?.[0]?.name ?? "" : ""
                            setReport(undefined)
                            update({ ...profile, sourceNode: id, clip, name: clip ? `${clip.slice(0, 53)}-retargeted` : undefined })
                        }} />
            </View>
            {clips.length > 0 && <PropertyRow keySlot={false} label="Clip">
                <View style={{ flex: 1 }}>
                    <Select testID="mesh-retarget-clip" value={profile.clip} options={clips.map(c => ({ value: c.name, label: c.name }))}
                            onChange={clip => {
                                setReport(undefined)
                                update({ ...profile, clip, name: `${clip.slice(0, 53)}-retargeted` })
                            }} />
                </View>
            </PropertyRow>}
            {eligible && <>
                <PropertyRow keySlot={false} label="Chain">
                    <View style={{ flex: 1 }}>
                        <Select testID="mesh-retarget-chain" value={chain}
                                options={Object.entries(CHAIN_LABELS).map(([value, label]) => ({ value, label }))} onChange={setChain} />
                    </View>
                </PropertyRow>
                {row("fk", "FK motion")}
                {ik && row("reach", "IK reach")}
                {ik && !toolGrip && !handPose && row("matchSource", "Match source")}
                {ik && row("orientation", "IK orientation")}
                {ik && <PropertyRow keySlot={false} label={chain.startsWith("arm.") ? "Elbow swivel" : "Knee swivel"}>
                    <PropertyNumber testID="mesh-retarget-swivel" value={profile.chains?.[chain]?.swivel ?? 0}
                        step={1} min={-180} max={180} format={value => `${Math.round(value)}°`}
                        parse={value => parseFloat(value.replace("°", ""))} onChange={value => writeChain("swivel", value)} />
                </PropertyRow>}
                {!profile.toolGrip && chain.startsWith("arm.") && <PropertySwitch testID="mesh-retarget-hold-grip" label="Link hands"
                    value={profile.holdGrip === true} onChange={holdGrip => update({ ...profile, holdGrip, handPose: false })} />}
                {!profile.toolGrip && chain === "arm.L" && <PropertySwitch testID="mesh-retarget-hand-pose" label="Copy hand pose"
                    value={handPose} onChange={handPose => update({ ...profile, handPose, holdGrip: false })} />}
                {report && data && <RetargetErrorChart clip={report.clip} data={data}
                    comparison={comparison} playback={playback} sink={sink} />}
            </>}
            {problem !== "" && <Text testID="mesh-retarget-problem" style={{ color: colors.text, fontSize: typography.fontSizeSm }}>{problem}</Text>}
            <View style={{ flexDirection: "row", justifyContent: "flex-end", paddingTop: spacing.sm }}>
                <Button testID="mesh-retarget-apply" label="Apply Retarget" variant="solid" intent="primary" size="sm" height={sizing.controlHeight}
                        disabled={!eligible} onPress={() => {
                            if (!profile.sourceNode) return
                            if (pending.current !== null) {
                                clearTimeout(pending.current)
                                pending.current = null
                            }
                            const result = onApply({ ...profile, sourceNode: profile.sourceNode })
                            if (result.report) setReport(result.report)
                            setProblem(result.error ?? "")
                        }} />
            </View>
        </Popover>
    )
}
