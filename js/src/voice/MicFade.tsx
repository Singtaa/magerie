// What follows the mic's level: it swells with the voice, so a glance says it
// hears. The only part of the panel that reads the level, so nothing else
// renders for it.

import React, { useSyncExternalStore, type ReactNode } from "react"
import { View } from "../components"
import { getVoiceLevel, subscribeVoiceLevel } from "./session"

/** `children` as bright as the voice while `on`, else whole. */
export function MicFade({ testID, on, children }: { testID?: string; on: boolean; children: ReactNode }) {
    const level = useSyncExternalStore(subscribeVoiceLevel, getVoiceLevel)
    return <View testID={testID} style={{ opacity: on ? 0.5 + 0.5 * level : 1 }}>{children}</View>
}
