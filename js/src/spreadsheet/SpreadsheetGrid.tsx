// A workbook's grid in theme colours, drawn by the native SpreadsheetElement
// (#1088). The selection and scroll live in the workbook: change them through
// magerie.sheet and the grid repaints with no React render. The ref is the
// element, for hitAt / cellRect / getHeaderSize.

import React from "react"
import type { SpreadsheetElement } from "../magerie"
import { useTheme } from "../theme"
import type { SpreadsheetGridProps } from "./types"

export const SpreadsheetGrid = React.forwardRef<SpreadsheetElement, SpreadsheetGridProps>(function SpreadsheetGrid(
    { sheetId, fontSize = 13, style, testID, ...handlers },
    ref,
) {
    const { colors } = useTheme()
    return (
        <magerie-spreadsheet
            ref={ref}
            sheetId={sheetId}
            fontSize={fontSize}
            backgroundColor={colors.background}
            textColor={colors.text}
            gridColor={colors.border}
            headerColor={colors.surface}
            headerTextColor={colors.textSecondary}
            accentColor={colors.accent}
            style={style}
            testID={testID}
            {...handlers}
        />
    )
})
