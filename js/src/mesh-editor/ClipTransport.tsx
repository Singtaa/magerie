// The 3D editor's clip transport (the scene stage design, the rig
// half): play one of the mesh's clips in the viewport, pause, scrub, step a
// frame, loop, and set the speed. A pose shown and never kept: the viewport
// poses a copy each frame (MeshViewElementPlay.cpp), so nothing here is a
// step. The clock lives native; this bar only sends what the person asks
// and shows what the viewport says back ("playback" actions).

import React, { useCallback, useEffect, useRef, useState } from "react"
import { GlassPill, Icon, Pressable, Select, Slider, Text, View } from "../components"
import { Tooltip } from "../tooltip"
import { useColors, useOverlay, useSizing, useSpacing, useTypography } from "../theme"
import type { MeshViewAction, MeshViewElement } from "../magerie"

type PlaybackAction = Extract<MeshViewAction, { type: "playback" }>

const SPEEDS = [1, 0.5, 0.25, 2]

/** The clips the transport offers, by name. */
export function meshClips(meshId: string): string[] {
    return (magerie.mesh?.info(meshId)?.clips ?? []).map(c => c.name)
}

export interface ClipTransportProps {
    meshId: string
    view: React.RefObject<MeshViewElement | null>
    /** The editor hands the viewport's "playback" actions here. */
    sink: React.MutableRefObject<((action: PlaybackAction) => void) | null>
    /** The clips (meshClips), passed so the editor decides when it shows. */
    clips: string[]
    right: number
    preferred?: string
}

export function ClipTransport({ meshId, view, sink, clips, right, preferred }: ClipTransportProps) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const spacing = useSpacing()
    const typography = useTypography()
    const [clip, setClip] = useState(preferred ?? clips[0] ?? "")
    const [status, setStatus] = useState<PlaybackAction | null>(null)
    const [loop, setLoop] = useState(true)
    const [speed, setSpeed] = useState(1)
    const shown = clips.includes(clip) ? clip : clips[0] ?? ""
    const live = useRef({ loop, speed })
    live.current = { loop, speed }

    useEffect(() => { if (preferred) setClip(preferred) }, [preferred])

    useEffect(() => {
        sink.current = a => setStatus(a.clip === null ? null : a)
        return () => { sink.current = null }
    }, [sink])
    // Leaving (or the clip going) puts the mesh back at rest.
    useEffect(() => () => { view.current?.setPlayback(null) }, [view, meshId])

    const send = useCallback((patch: { playing?: boolean; time?: number; clip?: string }) => {
        const name = patch.clip ?? shown
        if (!name) return
        view.current?.setPlayback({
            clip: name,
            playing: patch.playing ?? status?.playing ?? false,
            loop: live.current.loop,
            speed: live.current.speed,
            ...(patch.time !== undefined ? { time: patch.time } : {}),
        })
    }, [view, shown, status])

    const playing = status?.playing === true && status.clip === shown
    const length = status?.clip === shown ? status.length : (magerie.mesh?.info(meshId)?.clips?.find(c => c.name === shown)?.length ?? 0)
    const time = status?.clip === shown ? status.time : 0
    const frame = status?.clip === shown ? status.frame : 0
    const frames = status?.clip === shown ? status.frames : (magerie.mesh?.info(meshId)?.clips?.find(c => c.name === shown)?.frames ?? 0)
    const button = { width: sizing.controlHeight, height: sizing.controlHeight, alignItems: "center" as const, justifyContent: "center" as const }

    return (
        <View style={{ position: "absolute", right, bottom: spacing.xl, pointerEvents: "box-none" }}>
            <GlassPill testID="mesh-editor-transport" borderRadius={sizing.radiusLg} boxShadow={overlay.omniShadow}
                       style={{ paddingHorizontal: spacing.sm, paddingVertical: spacing.xs }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.xs }}>
                    {clips.length > 1 ? (
                        <View style={{ width: 140 }}>
                            <Select testID="mesh-editor-transport-clip" value={shown} options={clips.map(c => ({ value: c, label: c }))}
                                    onChange={c => { setClip(c); send({ clip: c, playing: false, time: 0 }) }} />
                        </View>
                    ) : (
                        <Text testID="mesh-editor-transport-clip" style={{ fontSize: typography.fontSizeMd, color: colors.text, paddingHorizontal: spacing.xs }}>{shown}</Text>
                    )}
                    <Tooltip description="Back a Frame" testID="mesh-editor-transport-back-tip">
                        <Pressable testID="mesh-editor-transport-back" style={button}
                                   onPress={() => { if (status?.clip === shown) view.current?.stepPlayback(-1); else send({ playing: false, time: 0 }) }}>
                            <Icon name="ui-skip-back" size={sizing.iconSizeSm} color={colors.text} />
                        </Pressable>
                    </Tooltip>
                    <Pressable testID="mesh-editor-transport-play" style={button} onPress={() => send({ playing: !playing })}>
                        <Icon name={playing ? "ui-pause" : "ui-play"} size={sizing.iconSizeSm} color={colors.text} />
                    </Pressable>
                    <Tooltip description="Forward a Frame" testID="mesh-editor-transport-forward-tip">
                        <Pressable testID="mesh-editor-transport-forward" style={button}
                                   onPress={() => { if (status?.clip === shown) view.current?.stepPlayback(1); else send({ playing: false, time: 0 }) }}>
                            <Icon name="ui-skip-forward" size={sizing.iconSizeSm} color={colors.text} />
                        </Pressable>
                    </Tooltip>
                    <View testID="mesh-editor-transport-scrub" style={{ width: 160 }}>
                        <Slider testID="mesh-editor-transport-slider" value={time} min={0} max={Math.max(length, 1e-6)} step={0}
                                formatValue={() => ""} fillColor={colors.accent} height={16}
                                onChange={v => send({ playing: false, time: v as number })} />
                    </View>
                    <Text testID="mesh-editor-transport-frame" style={{ fontSize: typography.fontSizeSm, color: colors.textSecondary, minWidth: 56 }}>
                        {`${frame} / ${Math.max(frames - 1, 0)}`}
                    </Text>
                    <Tooltip description="Loop" testID="mesh-editor-transport-loop-tip">
                        <Pressable testID="mesh-editor-transport-loop" style={button}
                                   onPress={() => { live.current = { ...live.current, loop: !loop }; setLoop(!loop); if (status) send({}) }}>
                            <Icon name="ui-repeat" size={sizing.iconSizeSm} color={loop ? colors.accent : colors.textSecondary} />
                        </Pressable>
                    </Tooltip>
                    <Tooltip description="Speed" testID="mesh-editor-transport-speed-tip">
                        <Pressable testID="mesh-editor-transport-speed" style={{ ...button, width: 40 }}
                                   onPress={() => {
                                       const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]
                                       live.current = { ...live.current, speed: next }
                                       setSpeed(next)
                                       if (status) send({})
                                   }}>
                            <Text testID="mesh-editor-transport-speed-text" style={{ fontSize: typography.fontSizeSm, color: colors.text }}>{`${speed}x`}</Text>
                        </Pressable>
                    </Tooltip>
                </View>
            </GlassPill>
        </View>
    )
}
