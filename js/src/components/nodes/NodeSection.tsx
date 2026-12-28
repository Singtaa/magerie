import React from "react"
import { View } from "../../primitives"
import { SectionLabel } from "../SectionLabel"
import type { NodeSectionProps } from "./types"

export const NODE_SECTION_HEADER_MARGIN_TOP = 10
const NODE_SECTION_HEADER_MARGIN_BOTTOM = 6

function deriveTestID(title: string): string {
    return `node-section-${title.toLowerCase().replace(/\s+/g, "-")}`
}

export function NodeSection({ title, testID, children }: NodeSectionProps) {
    return (
        <View>
            <SectionLabel
                testID={testID ?? deriveTestID(title)}
                style={{
                    marginTop: NODE_SECTION_HEADER_MARGIN_TOP,
                    marginBottom: NODE_SECTION_HEADER_MARGIN_BOTTOM,
                }}
            >
                {title}
            </SectionLabel>
            {children}
        </View>
    )
}
