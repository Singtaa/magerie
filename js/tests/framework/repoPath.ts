// Repo-relative path from any binary cwd (audit M13).

const PROBE = "js/tests/index.tsx"
const PREFIXES = ["", "../", "../../", "../../../", "../../../../"]
let prefix: string | null = null

/** Throws when the root is not found. */
export function repoPath(rel: string): string {
    if (prefix === null) {
        prefix = PREFIXES.find(p => magerie.fs?.exists(`${p}${PROBE}`)) ?? null
        if (prefix === null) {
            throw new Error(`repoPath("${rel}"): the repo root is not at or above the working directory (looked for ${PROBE} under ${PREFIXES.map(p => p || "./").join(", ")})`)
        }
    }
    return `${prefix}${rel}`
}
