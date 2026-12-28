// What keeps a middle press for itself on the board (a middle drag once
// selected and dragged Frame members). The board pans on a middle
// drag wherever it starts, taking the press in its capture phase before a
// member, node or control can (useNodeGraphPointerHandlers). A Video
// Timeline's lanes and ruler, and a Frame keyframe sheet's, pan their time
// instead (#418, useTimelineMiddlePan), so they register here, and the board
// leaves a middle press over them to them.

import { useEffect } from "react"

const owners = new Set<string>()

/** While mounted, the element `testID` takes its own middle drag. */
export function useMiddlePanOwner(testID: string): void {
    useEffect(() => {
        owners.add(testID)
        return () => { owners.delete(testID) }
    }, [testID])
}

/** A press at (x, y), window px, is over an element that takes its own
 *  middle drag. Read at press time, so a moved or resized owner is right. */
export function overMiddlePanOwner(x: number, y: number): boolean {
    for (const id of owners) {
        const r = magerie.findElementByTestId(id)?.getScreenRect?.()
        if (r && x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height) return true
    }
    return false
}
