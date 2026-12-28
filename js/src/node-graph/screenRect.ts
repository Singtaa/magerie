// An element's screen rect by testID, zero when it is not mounted. Shared by
// the Timeline's lanes and the Material light panel.

/** 0-rect when unmounted. */
export function screenRectOf(testId: string): { x: number; y: number; width: number; height: number } {
    const el = magerie.findElementByTestId(testId) as
        { getScreenRect?: () => { x: number; y: number; width: number; height: number } } | undefined
    return el?.getScreenRect?.() ?? { x: 0, y: 0, width: 0, height: 0 }
}
