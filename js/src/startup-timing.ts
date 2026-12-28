// Always on. Native sets magerie._nativeInitMs (renderer, QuickJS, bindings)
// and _bundleLoadMs before JS_Eval; JS marks are offset by both.

const t0 = Date.now()
const marks: [string, number][] = []

export function startupMark(label: string) {
    marks.push([label, Date.now() - t0])
}

/** Once, after the first render. */
export function logStartupTiming() {
    if (marks.length === 0) return

    const nativeInitMs = (magerie as any)._nativeInitMs ?? 0
    const bundleLoadMs = (magerie as any)._bundleLoadMs ?? 0
    const nativeOffsetMs = nativeInitMs + bundleLoadMs

    const allMarks: [string, number][] = []
    if (nativeInitMs > 0 || bundleLoadMs > 0) {
        allMarks.push(["native-init", nativeInitMs])
        allMarks.push(["bundle-loaded", nativeInitMs + bundleLoadMs])
    }
    for (const [label, ms] of marks) {
        allMarks.push([label, ms + nativeOffsetMs])
    }

    const lines = ["[Startup] Timing:"]
    let prev = 0
    for (const [label, ms] of allMarks) {
        const delta = ms - prev
        lines.push(`  ${String(ms).padStart(4)}ms (+${String(delta).padStart(3)}ms)  ${label}`)
        prev = ms
    }
    console.log(lines.join("\n"))
}
