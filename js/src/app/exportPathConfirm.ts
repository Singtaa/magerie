// An exporter's stored File is a proposal until the person at this computer
// confirms it. A .mage carries its exporters' paths: a document someone sent
// you, or a path an agent proposed, must not decide where your press writes.
// The person confirms by picking in the save dialog, which opens on the
// stored folder and name; the pick is remembered here, per board file,
// exporter node and path, in this computer's settings (not in the document),
// so later presses write straight there. A copy or rename of the board, an
// untitled board and a duplicated node each ask again.

import { loadSettings, saveSettingsKeys } from "../settings"
import type { ExporterPlace } from "./types"

/** Most recent first; the oldest drop off past this. */
const MAX_CONFIRMED = 500

function key(place: ExporterPlace, path: string): string {
    return `${place.documentPath ?? ""}\n${place.nodeId}\n${path}`
}

/** True when this person picked `path` for this exporter on this computer. */
export function isExportPathConfirmed(place: ExporterPlace, path: string): boolean {
    if (!path) return false
    return (loadSettings().confirmedExportPaths ?? []).includes(key(place, path))
}

/** Remember the person's pick for this exporter. */
export function confirmExportPath(place: ExporterPlace, path: string): void {
    if (!path) return
    const k = key(place, path)
    const kept = (loadSettings().confirmedExportPaths ?? []).filter(e => e !== k)
    saveSettingsKeys({ confirmedExportPaths: [k, ...kept].slice(0, MAX_CONFIRMED) })
}

/** The save dialog's folder and name for a stored path: where it proposes. */
export function proposedDialogPlace(path: string): { defaultPath?: string; defaultName?: string } {
    if (!path) return {}
    return { defaultPath: magerie.fs.dirname(path), defaultName: magerie.fs.basename(path) }
}
