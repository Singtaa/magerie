// The folders the person let an extension open and save files in (Part 8,
// "The folder grant"): each held by real path, with the folders under it, for
// that extension only. The list lives in the app's settings
// (`extensionFolderGrants`); these read and change it.

import type { ExtensionFolderGrant } from "../settings"

/** A path as compared: Windows paths ignore case and slash direction. */
function key(path: string): string {
    const trimmed = path.replace(/[\\/]+$/, "")
    return /^[A-Za-z]:/.test(trimmed) ? trimmed.replace(/\\/g, "/").toLowerCase() : trimmed
}

function within(path: string, folder: string): boolean {
    const p = key(path), f = key(folder)
    return p === f || p.startsWith(f + "/") || p.startsWith(f + "\\")
}

/** Whether `path` (a real path) is in a folder granted to `extension`
 *  for this: a save in any yes, an open or a list only in one that `opens`
 *  (a yes from before 26 Nov saved only). */
export function isGranted(grants: readonly ExtensionFolderGrant[], extension: string, path: string, mode: "read" | "list" | "write" = "write"): boolean {
    return grants.some(g => g.extension === extension && (mode === "write" || g.opens === true) && within(path, g.folder))
}

/** The list with `grant` in it, first. A folder already held is not added
 *  again, and a held folder under the new one goes: the new one holds it. */
export function withGrant(grants: readonly ExtensionFolderGrant[], grant: ExtensionFolderGrant): ExtensionFolderGrant[] {
    if (isGranted(grants, grant.extension, grant.folder, grant.opens ? "read" : "write")) return [...grants]
    return [grant, ...grants.filter(g => !(g.extension === grant.extension && within(g.folder, grant.folder)))]
}

/** The list without this extension's grant of `folder`. */
export function withoutGrant(grants: readonly ExtensionFolderGrant[], extension: string, folder: string): ExtensionFolderGrant[] {
    return grants.filter(g => !(g.extension === extension && key(g.folder) === key(folder)))
}
