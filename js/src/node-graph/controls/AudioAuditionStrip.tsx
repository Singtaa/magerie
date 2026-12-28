// The AI Audio Generator's in-body preview: the take's waveform, Play/Stop
// and its duration.

import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react"
import { View, Text, Pressable, Icon } from "../../components"
import { useColors, useTypography } from "../../theme"
import { useNodeVideoOutput } from "../../pipeline"
import type { PlaybackStore } from "../../pipeline"
import { subscribeAudioPeaks, getCachedPeaks, waveformBarHeights } from "../videoWaveform"
import type { PointerEvent } from "../../styles"

const WAVEFORM_HEIGHT = 48
const BAR_COUNT = 56
const STATUS_POLL_MS = 200

export interface AudioAuditionStripProps {
    nodeId: string
    playbackStore?: PlaybackStore
}

interface Take {
    path: string
    duration: number
    json: string
}

/** Evaluated once: availability is process-constant. */
export function audioPlaybackAvailable(): boolean {
    return !!(magerie.video?.isAvailable?.() && magerie.video?.capabilities?.().playback)
}

export const AudioAuditionStrip = React.memo(function AudioAuditionStrip({ nodeId, playbackStore }: AudioAuditionStripProps) {
    const colors = useColors()
    const typo = useTypography()
    const available = useMemo(() => audioPlaybackAvailable(), [])
    const descriptorJson = useNodeVideoOutput(playbackStore, nodeId)

    const take = useMemo<Take | null>(() => {
        if (!descriptorJson) return null
        try {
            const d = JSON.parse(descriptorJson) as {
                duration?: number
                tracks?: Array<{ clips?: Array<{ sourceRef?: { path?: string }; duration?: number }> }>
            }
            const clip = d.tracks?.[0]?.clips?.[0]
            const path = clip?.sourceRef?.path
            if (!path) return null
            return { path, duration: clip?.duration ?? d.duration ?? 0, json: descriptorJson }
        } catch {
            return null
        }
    }, [descriptorJson])

    const sessionRef = useRef<string>("")
    const [playing, setPlaying] = useState(false)

    const teardown = useCallback(() => {
        if (sessionRef.current) {
            magerie.video?.destroySession(sessionRef.current)
            sessionRef.current = ""
        }
        setPlaying(false)
    }, [])

    useEffect(() => teardown, [teardown])

    // A regenerate mid-audition must not keep playing the old take.
    const pathRef = useRef<string | null>(null)
    useEffect(() => {
        const path = take?.path ?? null
        if (path !== pathRef.current) {
            pathRef.current = path
            teardown()
        }
    }, [take?.path, teardown])

    // A new take is a new temp path, so fresh peaks.
    const [, bump] = useReducer((x: number) => x + 1, 0)
    useEffect(() => {
        if (!take?.path) return
        return subscribeAudioPeaks(take.path, bump)
    }, [take?.path])

    // Polled so the button resets when the take ends.
    useEffect(() => {
        if (!playing) return
        const id = setInterval(() => {
            const st = sessionRef.current ? magerie.video?.getStatus(sessionRef.current) : null
            if (st && !st.playing) setPlaying(false)
        }, STATUS_POLL_MS)
        return () => clearInterval(id)
    }, [playing])

    const onTogglePlay = useCallback(() => {
        if (!take) return
        if (playing) {
            if (sessionRef.current) magerie.video?.pause(sessionRef.current)
            setPlaying(false)
            return
        }
        // Always audible, whatever the stored monitor volume default.
        if (!sessionRef.current) {
            sessionRef.current = magerie.video?.createSession(take.json) ?? ""
            if (sessionRef.current) magerie.video?.setSessionVolume(sessionRef.current, 1)
        }
        if (!sessionRef.current) return
        // seekAndPlay unless resuming mid-clip: a bare play() races the engine
        // tick on a new session and at the end frame (magerie-video.d.ts).
        const st = magerie.video?.getStatus(sessionRef.current)
        const midClip = !!st && st.time > 0.01 && st.time < st.duration - 0.05
        if (midClip) magerie.video?.play(sessionRef.current)
        else magerie.video?.seekAndPlay(sessionRef.current, 0)
        setPlaying(true)
    }, [take, playing])

    if (!available) return null

    const bars = take?.path ? waveformBarHeights(getCachedPeaks(take.path) ?? [], 0, 1, BAR_COUNT) : []

    return (
        <View
            testID={`audio-audition-${nodeId}`}
            style={{ paddingHorizontal: 14, paddingTop: 4, paddingBottom: 8, gap: 6 }}
            onPointerDown={(e: PointerEvent) => e.stopPropagation()}
        >
            {take ? (
                <>
                    <View
                        style={{
                            height: WAVEFORM_HEIGHT,
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "center",
                            gap: 1,
                            backgroundColor: colors.background,
                            borderRadius: 4,
                            paddingHorizontal: 6,
                        }}
                    >
                        {bars.length > 0 ? bars.map((h, i) => (
                            <View
                                key={i}
                                style={{
                                    flex: 1,
                                    height: Math.max(2, h * (WAVEFORM_HEIGHT - 8)),
                                    backgroundColor: colors.accent,
                                    borderRadius: 1,
                                }}
                            />
                        )) : (
                            <Text style={{ color: colors.textSecondary, fontSize: typo.fontSizeXs }}>
                                Loading waveform...
                            </Text>
                        )}
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <Pressable
                            testID={`audio-audition-play-${nodeId}`}
                            onPress={onTogglePlay}
                            onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                            style={({ hovered }) => ({
                                width: 28,
                                height: 28,
                                borderRadius: 4,
                                alignItems: "center",
                                justifyContent: "center",
                                backgroundColor: hovered ? colors.surfaceHover : colors.surface,
                            })}
                        >
                            <Icon name={playing ? "ui-pause" : "ui-play"} size={14} color={colors.text} />
                        </Pressable>
                        <Text
                            testID={`audio-audition-duration-${nodeId}`}
                            style={{ color: colors.textSecondary, fontSize: typo.fontSizeSm }}
                        >
                            {`${take.duration.toFixed(1)}s`}
                        </Text>
                    </View>
                </>
            ) : (
                <Text
                    testID={`audio-audition-placeholder-${nodeId}`}
                    style={{ color: colors.textSecondary, fontSize: typo.fontSizeSm }}
                >
                    Generate to preview
                </Text>
            )}
        </View>
    )
})
