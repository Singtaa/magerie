// TitleBarDocumentStatus — the line beside the document name in the TitleBar's
// center pill: where a document on a network share stands ("Saving to Mac...",
// "Not saved to Mac"; document/workingCopy.ts `uploadStatusWords`). Extracted
// from TitleBar.tsx to keep it under the #315 line cap.

import React from "react"
import { Text } from "../components"
import { useOverlay } from "../theme"

export function TitleBarDocumentStatus({ text }: { text: string }) {
    const overlay = useOverlay()
    return (
        <Text
            testID="titlebar-document-status"
            style={{
                fontSize: 13,
                color: overlay.titlebarText,
                fontWeight: 400,
                marginLeft: 8,
                // eslint-disable-next-line magerie/no-raw-hex-colors -- the same legibility shadow as the document name beside it
                textShadow: { offsetX: 0, offsetY: 1, color: "rgba(0,0,0,0.5)" },
            }}
        >
            {text}
        </Text>
    )
}
