// The Webpage node's address panel: opened from the Address button in its
// title pill, under the pill, the same panel as a Frame's pill tabs open
// (AnchoredPanel + Popover). One way to change a node's address in both
// modes: Enter commits and closes, Escape closes (the Popover's own). A page also has its Full
// page toggle here; a video has nothing more.

import React, { memo, useEffect, useState } from "react"
import { View, Text, TextInput, Popover, Pressable, Icon } from "../components"
import { Tooltip } from "../tooltip"
import { useColors, useSizing, useSpacing, useTypography } from "../theme"

const PANEL_WIDTH = 320
const PANEL_PADDING = 8

interface WebpageAddressPanelProps {
    nodeId: string
    url: string
    /** A page (not a video): the Full page toggle shows. */
    isPage: boolean
    fullPage: boolean
    onCommit: (typed: string) => void
    onToggleFullPage: () => void
    onClose: () => void
}

export const WebpageAddressPanel = memo(function WebpageAddressPanel({ nodeId, url, isPage, fullPage, onCommit, onToggleFullPage, onClose }: WebpageAddressPanelProps) {
    const colors = useColors()
    const sizing = useSizing()
    const sp = useSpacing()
    const type = useTypography()
    const [draft, setDraft] = useState(url)
    useEffect(() => { setDraft(url) }, [url])
    return (
        <Popover
            testID={`webpage-address-panel-${nodeId}`}
            onClose={onClose}
            minWidth={PANEL_WIDTH}
            maxWidth={PANEL_WIDTH}
            paddingVertical={PANEL_PADDING}
            paddingHorizontal={PANEL_PADDING}
            initialFocusTestID={`webpage-url-${nodeId}`}
        >
            <View style={{ gap: sp.sm }}>
                <TextInput
                    testID={`webpage-url-${nodeId}`}
                    value={draft}
                    placeholder="Type or paste a web address"
                    onChangeText={setDraft}
                    onKeyDown={e => {
                        if (e.key === "Enter") { e.preventDefault(); onCommit(draft); onClose() }
                    }}
                    style={{ height: sizing.controlHeight, fontSize: type.fontSizeBase, color: colors.text }}
                />
                {isPage ? (
                    <Tooltip title={fullPage ? "Full page: on" : "Full page"} description="The whole page, not just this node's height. About 5-15 MB per node in the file.">
                        <Pressable
                            testID={`webpage-fullpage-${nodeId}`}
                            onPress={onToggleFullPage}
                            style={{
                                flexDirection: "row", alignItems: "center", gap: sp.sm, height: sizing.controlHeight,
                                paddingLeft: sp.sm, paddingRight: sp.sm, borderRadius: sizing.radiusSm,
                                backgroundColor: fullPage ? colors.surfaceActive : "transparent",
                            }}
                        >
                            <Icon name="ui-chevron-down" size={sizing.iconSizeSm} color={fullPage ? colors.text : colors.textSecondary} />
                            <Text style={{ color: fullPage ? colors.text : colors.textSecondary, fontSize: type.fontSizeBase }}>Full page</Text>
                        </Pressable>
                    </Tooltip>
                ) : null}
            </View>
        </Popover>
    )
})
