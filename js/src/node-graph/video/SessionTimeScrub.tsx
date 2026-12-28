// A playback session's scrub slider and timecode: the only parts of a
// transport bar that move per status poll, so they follow the session's clock
// themselves and the node around them does not re-render (#1056).

import React from "react"
import { View, Text, Slider } from "../../components"
import { formatVideoTime } from "../../video"
import { useLiveValue } from "./liveValue"
import type { LiveValue } from "./liveValue"
import type { VideoSessionStatus } from "./useVideoPlaybackSession"

export function SessionTimeScrub({ clock, timeTestID, sliderHeight, disabled, fillColor, onScrub, onScrubEnd }: {
    clock: LiveValue<VideoSessionStatus | null>
    timeTestID: string
    sliderHeight: number
    disabled?: boolean
    fillColor: string
    onScrub: (timeSec: number) => void
    onScrubEnd: () => void
}) {
    const st = useLiveValue(clock)
    const time = st?.time ?? 0
    const duration = st?.duration ?? 0
    return (
        <>
            <View style={{ flex: 1 }}>
                <Slider
                    value={time}
                    min={0}
                    max={Math.max(duration, 0.001)}
                    step={0.001}
                    height={sliderHeight}
                    disabled={disabled}
                    formatValue={() => ""}
                    // Identity `accent`, not `accentFill`: nothing is drawn
                    // on these fills (no value text, no thumb), and fill
                    // tokens read muddy alone. Pinned by
                    // video-monitor-transport-accent.test.tsx.
                    //
                    // No testID on purpose: Slider would stamp a `-fill`
                    // child that is legitimately 0 wide when idle, which
                    // auditLayout can't tell from a flex collapse. The test
                    // reads this fill from the framebuffer.
                    fillColor={fillColor}
                    onChange={(v) => { if (typeof v === "number") onScrub(v) }}
                    onChangeEnd={onScrubEnd}
                />
            </View>
            {/* eslint-disable-next-line magerie/no-raw-hex-colors -- timecode on a transport bar over video, theme-independent */}
            <Text testID={timeTestID} style={{ fontSize: 10, color: "#ffffff" }}>
                {`${formatVideoTime(time)} / ${formatVideoTime(duration)}`}
            </Text>
        </>
    )
}
