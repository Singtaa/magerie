// The play preview ticks ~30 times a second. The Keyframes panel's needle and
// readout must follow it, but a NodeGraph render per tick must not reach the
// node slots (a 100-member dope sheet costs ~250 ms to render). So the ticker
// publishes on a subscription channel and ONLY the subscribing panel
// re-renders (the `subscribeScale` shape in useViewport). The provider value
// is the stable subscribe function.

import { createContext, useContext, useEffect, useState } from "react"

/** Subscribe to a frame's live preview time (elapsed seconds since play
 *  started); the listener gets `null` when that frame stops. */
export type SubscribePreviewTime = (frameId: string, listener: (t: number | null) => void) => () => void

const PreviewClockContext = createContext<SubscribePreviewTime | null>(null)

export const PreviewClockProvider = PreviewClockContext.Provider

/** The live elapsed preview time for `frameId`, or null while it is not
 *  playing. Re-renders the caller per tick, nothing above it. */
export function usePreviewClock(frameId: string): number | null {
    const subscribe = useContext(PreviewClockContext)
    const [t, setT] = useState<number | null>(null)
    useEffect(() => {
        if (!subscribe) return
        return subscribe(frameId, setT)
    }, [subscribe, frameId])
    return t
}
