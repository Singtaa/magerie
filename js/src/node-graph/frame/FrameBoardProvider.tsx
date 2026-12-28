// The board's Frame host (#926 A10 step 6b-4): the Frame hooks run here,
// below NodeGraph (the early ones in useFrameMembers since 7-4c, then
// useMemberSelection, then useFrameBoard), and their values
// go out as the board's Frame contexts: the snap (FrameSnapContext), the
// Frame bodies' FrameBoard, the Frame layers' FrameOverlays,
// BoardVectorContent's FrameContent, the preview clock and each Frame's
// chrome host (FrameChromeLayer), where its title pill portals. NodeGraph wraps
// its board in it, with its services as props and the board's elements as
// children, so a member selection change or a member edit renders this host
// and the readers of its contexts, and NodeGraph's elements stay as they
// were (the member lists' subscriptions are here, useFrameMembers). The board View
// reaches the hooks' handlers through the Frame port (createFrameBoardPort).

import React, { useState } from "react"
import { FrameChromeHostsContext, createFrameChromeHosts } from "./FrameChromeLayer"
import { FrameSnapContext } from "./useFrameSnap"
import { FrameBoardContext, FrameContentContext, FrameOverlaysContext } from "./frameBoardContext"
import { useFrameBoard, type UseFrameBoardOptions } from "./useFrameBoard"
import { useMemberSelection, type UseMemberSelectionOptions } from "./useMemberSelection"
import { useFrameMembers, type UseFrameMembersOptions } from "./useFrameMembers"
import { PreviewClockProvider } from "../PreviewClockContext"

interface FrameBoardProviderProps {
    /** useFrameBoard's options but the early hooks' results: the store and
     *  the board's services. */
    board: Omit<UseFrameBoardOptions, "textTool" | "vectorEditing" | "imageMembers">
    /** What only the early Frame hooks take (useFrameMembers). */
    members: UseFrameMembersOptions
    /** useMemberSelection's own: the lasso's selection and delete. */
    selection: Pick<UseMemberSelectionOptions, "hasLassoSelection" | "deleteLassoSelection">
    children: React.ReactNode
}

let hostRenders = 0
/** Test seam: the host's renders. */
export function _getFrameHostRenderCountForTests(): number { return hostRenders }

export function FrameBoardProvider({ board: options, members, selection, children }: FrameBoardProviderProps) {
    hostRenders++
    const { memberStore, emitAction, activeDesignTool } = options
    // The early hooks first: the selection hands their deletes off.
    const early = useFrameMembers(options, members)
    // Then, as in NodeGraph before: its scope and Delete register before the
    // board's member keys.
    useMemberSelection({
        memberStore, emitAction, activeDesignTool, ...selection,
        handleTextDelete: early.textTool.handleTextDelete,
        handleRemoveFrameImage: early.imageMembers.handleRemoveFrameImage,
        removeVectorGroups: early.vectorEditing.removeVectorGroups,
    })
    const board = useFrameBoard({ ...options, ...early })
    // Each Frame's title pill portals to its chrome host, above its own art.
    const [chromeHosts] = useState(createFrameChromeHosts)
    return (
        <FrameChromeHostsContext.Provider value={chromeHosts}>
        <FrameSnapContext.Provider value={board.frameSnap}>
            <FrameBoardContext.Provider value={board.frameBoard}>
                <FrameOverlaysContext.Provider value={board.overlays}>
                    <FrameContentContext.Provider value={board.content}>
                        <PreviewClockProvider value={board.subscribePreviewTime}>
                            {children}
                            {board.groupKeys}
                        </PreviewClockProvider>
                    </FrameContentContext.Provider>
                </FrameOverlaysContext.Provider>
            </FrameBoardContext.Provider>
        </FrameSnapContext.Provider>
        </FrameChromeHostsContext.Provider>
    )
}
