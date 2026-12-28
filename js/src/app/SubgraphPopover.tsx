// Renames the current subgraph from the breadcrumbs. Export controls live
// on the wrapper node: the parent board owns the public surface.

import React, { useState, useCallback, useEffect, useRef } from "react"
import { TextInput, Popover } from "../components"
import { useColors, useMenuColors, useTheme } from "../theme"

export interface SubgraphPopoverProps {
    name: string
    onRename: (name: string) => void
    onClose: () => void
}

export function SubgraphPopover({
    name,
    onRename,
    onClose,
}: SubgraphPopoverProps) {
    const menu = useMenuColors()
    const colors = useColors()
    const theme = useTheme()
    const [localName, setLocalName] = useState(name)
    const commitRef = useRef(false)

    useEffect(() => { setLocalName(name) }, [name])

    const commitName = useCallback(() => {
        if (commitRef.current) return
        commitRef.current = true
        const trimmed = localName.trim()
        if (trimmed && trimmed !== name) {
            onRename(trimmed)
        }
        commitRef.current = false
    }, [localName, name, onRename])

    return (
        <Popover
            testID="subgraph-popover"
            onClose={onClose}
            initialFocusTestID="subgraph-name-input"
            minWidth={220}
            paddingHorizontal={12}
        >
            <TextInput
                testID="subgraph-name-input"
                value={localName}
                onChangeText={setLocalName}
                onBlur={commitName}
                onKeyDown={(e: { key: string }) => {
                    if (e.key === "Enter") { commitName(); onClose() }
                    if (e.key === "Escape") onClose()
                }}
                style={{
                    height: 28,
                    backgroundColor: colors.glassFill,
                    borderRadius: 6,
                    paddingHorizontal: 8,
                    color: menu.text,
                    fontSize: 14,
                    focusedBorderColor: theme.colors.accent,
                }}
            />
        </Popover>
    )
}
