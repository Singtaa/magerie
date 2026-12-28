// An extension's folder name and its extension.json, read without running
// any of its code.

import type { ExtensionManifest } from "./types"
import { API_VERSION, MANIFEST_FILE } from "./names"

/** A folder name an extension may have: what its command ids start with. */
const FOLDER_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/

/** The manifest's fields in phase 1; any other is a warning, not an error,
 *  so a later phase's field does not break this app. */
const FIELDS = ["name", "version", "api"]

export function checkFolderName(name: string): string | null {
    if (FOLDER_NAME.test(name)) return null
    return `The folder "${name}" is not an extension's name: lowercase letters, digits and single hyphens, such as "sprite-sheet". Its command ids start with it.`
}

/** The manifest of the folder at `dir`, or why it cannot be read. */
export function readManifest(dir: string): { ok: true; manifest: ExtensionManifest; warnings: string[] } | { ok: false; error: string } {
    const path = magerie.fs.join(dir, MANIFEST_FILE)
    if (!magerie.fs.exists(path)) return { ok: false, error: `${MANIFEST_FILE} is missing. It holds { "name": "Sprite Sheet", "version": "1.0.0", "api": ${API_VERSION} }.` }
    const read = magerie.fs.readFile(path)
    if (!read.ok) return { ok: false, error: `${MANIFEST_FILE} could not be read: ${read.error.message}` }
    let raw: unknown
    try {
        raw = JSON.parse(read.value)
    } catch (e) {
        return { ok: false, error: `${MANIFEST_FILE} is not JSON: ${e instanceof Error ? e.message : String(e)}` }
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: `${MANIFEST_FILE} holds an object: { "name", "version", "api" }.` }
    const m = raw as Record<string, unknown>
    if (typeof m.name !== "string" || m.name.trim().length === 0) return { ok: false, error: `${MANIFEST_FILE}: "name" is the name the person sees, such as "Sprite Sheet".` }
    if (typeof m.version !== "string" || m.version.length === 0) return { ok: false, error: `${MANIFEST_FILE}: "version" is text, such as "1.0.0".` }
    if (m.api !== API_VERSION) {
        return { ok: false, error: m.api === undefined
            ? `${MANIFEST_FILE}: "api" is missing; this Magerie runs api ${API_VERSION}.`
            : `${MANIFEST_FILE}: "api" is ${JSON.stringify(m.api)}, and this Magerie runs api ${API_VERSION}.` }
    }
    const warnings = Object.keys(m).filter(k => !FIELDS.includes(k)).map(k => `${MANIFEST_FILE}: "${k}" is not a field this Magerie reads; it is left alone.`)
    return { ok: true, manifest: { name: m.name.trim(), version: m.version, api: API_VERSION }, warnings }
}
