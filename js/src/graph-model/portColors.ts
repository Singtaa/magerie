// Port visuals by type. The model says which family a type is
// (PORT_TYPE_VISUALS); a theme colours families (ThemeNodeGraph's
// portFamilyColors); portTypeColor joins the two for the view (#926 A3).
// getPortColor & co. read the default PORT_FAMILY_COLORS, not a theme.

import { PORT_COLORS, PORT_TYPE_VISUALS } from "./constants"
import type { PortType } from "./types"

/** A theme palette's colour for a port type: its family's entry. Undefined
 *  for a type with no visual (the caller picks the fallback). */
export function portTypeColor(familyPalette: Readonly<Record<string, string>>, type: string): string | undefined {
    const visual = PORT_TYPE_VISUALS[type as PortType]
    return visual ? familyPalette[visual.family] : undefined
}

export function getPortColor(type: PortType): string {
    return PORT_COLORS[type] ?? PORT_COLORS.any
}
