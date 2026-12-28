// A running take's time, 0:07. The one owner of the clock: mounted only
// where the time shows (the panel, or the titlebar dot while the pointer is
// on it), and its text changes once a second, so it draws one frame a
// second and nothing between; with neither shown, an idle take draws none.

import React from "react"
import { Text } from "../components"
import { formatElapsed, useElapsedSeconds } from "./useRecordState"

export function RecordClock({ startedAt, testID, fontSize, color }: { startedAt: number; testID: string; fontSize: number; color: string }) {
    const seconds = useElapsedSeconds(startedAt)
    return (
        <Text testID={testID} style={{ fontSize, color }}>
            {formatElapsed(seconds)}
        </Text>
    )
}
