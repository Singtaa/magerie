// Over a node's video preview when its session gave up on a frame (#1476):
// the picture below is blank or old, and this says so. A seek, a play, a pause
// or an edit asks for the frame again, and the note goes when one lands.

import React from "react"
import { View, Text } from "../../components"
import { useColors, useTypography } from "../../theme"

export function FrameFailureNote({ nodeId, failure }: { nodeId: string; failure: string }) {
    const colors = useColors()
    const typo = useTypography()
    if (!failure) return null
    return (
        <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", padding: 8, pointerEvents: "none" }}>
            <View
                testID={`video-frame-failure-${nodeId}`}
                // eslint-disable-next-line magerie/no-raw-hex-colors -- a note over arbitrary video frames, stays dark regardless of theme
                style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 4, backgroundColor: "rgba(0, 0, 0, 0.8)" }}
            >
                <Text testID={`video-frame-failure-text-${nodeId}`} style={{ fontSize: typo.fontSizeXs, color: colors.errorText, textAlign: "center" }}>
                    Frame could not be read
                </Text>
            </View>
        </View>
    )
}
