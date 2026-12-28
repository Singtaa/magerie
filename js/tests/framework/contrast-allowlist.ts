// Contrast reds kept while their fix is pending (#922 H8). Each line in
// contrast-allowlist.json names the test file, where the text sits (its testID
// or the audit's path) and the pending fix. The list only shrinks: a red that
// is not listed fails, and a listed line whose file ran whole without meeting
// it fails too, so a fixed line cannot stay listed.

import table from "./contrast-allowlist.json"

export interface ContrastAllowance {
    /** The test file, "addons-panel.test.tsx". */
    file: string
    /** The text's testID, or the audit's path for an untagged one. */
    where: string
    /** What will fix it. */
    fix: string
}

export interface ContrastAllowlist {
    /** The runner names each suite's file ("addons-panel.test") as it starts it. */
    startSuite(file: string | undefined): void
    /** And says when it ends whether every test in it ran (no filter, no
     *  \`only\`, nothing skipped). A shard keeps a file's suites together. */
    endSuite(whole: boolean): void
    /** The pending fix when this red is listed for the running file, else null. */
    allowed(where: string): string | null
    /** Listed lines whose file ran whole here without meeting them. */
    stale(): ContrastAllowance[]
}

export function createContrastAllowlist(entries: readonly ContrastAllowance[]): ContrastAllowlist {
    const filesRan = new Set<string>()
    const filesPartial = new Set<string>()
    const met = new Set<ContrastAllowance>()
    let runningFile: string | undefined
    return {
        startSuite(file) {
            runningFile = file ? `${file}.tsx` : undefined
            if (runningFile) filesRan.add(runningFile)
        },
        endSuite(whole) {
            if (runningFile && !whole) filesPartial.add(runningFile)
            runningFile = undefined
        },
        allowed(where) {
            const entry = entries.find(e => e.file === runningFile && e.where === where)
            if (!entry) return null
            met.add(entry)
            return entry.fix
        },
        stale() {
            return entries.filter(e => filesRan.has(e.file) && !filesPartial.has(e.file) && !met.has(e))
        },
    }
}

/** The run's list, read from contrast-allowlist.json. */
export const contrastAllowlist = createContrastAllowlist((table as { entries: ContrastAllowance[] }).entries)
