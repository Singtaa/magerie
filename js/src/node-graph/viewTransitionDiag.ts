// Per-transition stderr diagnostics for view transitions and animated node
// fits (the twin of hooks/paintStrokeDiag.ts). MAGERIE_VIEW_DIAG=1 with plain
// `./run.sh` (add --dev-ui for the layout / render columns) prints ONE line
// per transition:
//
//   [VIEW-DIAG] kind=view outcome=landed planned=Nms took=Nms frames=F
//               gap=med/p95/max@k step=med/max land=Nms layout=med/max render=med/max
//
//   kind        - view (the camera) or fit (a node fit).
//   outcome     - landed, or yielded (another input took over).
//   frames      - frame callbacks run.
//   gap         - ms between frame timestamps (median / p95 / max; @k: the
//                 max was the k-th gap). THE dropped-frame detector: clean is
//                 ~16.7 ms at 60 Hz (8.3 at 120); a drop doubles it.
//   step        - the transition's JS per moving frame, ms.
//   land        - the landing frame's JS: the render an instant jump also does.
//   layout / render - native passes per frame, us (getFrameTiming: --dev-ui /
//                 --test only).
//
// A single boolean check per hook when unset.

const enabled = typeof magerie !== "undefined" && magerie.getenv?.("MAGERIE_VIEW_DIAG") === "1"

export interface ViewTransitionDiag {
    /** Once per frame, before the step's work. */
    frameStart(timestampMs: number): void
    /** After a moving frame's work. */
    frameEnd(): void
    /** After the landing (or yielding) frame's work. */
    end(outcome: "landed" | "yielded"): void
}

function stats(xs: number[]): { med: number; p95: number; max: number } {
    if (xs.length === 0) return { med: 0, p95: 0, max: 0 }
    const s = [...xs].sort((a, b) => a - b)
    return { med: s[Math.floor(s.length / 2)]!, p95: s[Math.min(s.length - 1, Math.floor(s.length * 0.95))]!, max: s[s.length - 1]! }
}

export function startViewTransitionDiag(kind: "view" | "fit", plannedMs: number): ViewTransitionDiag | null {
    if (!enabled) return null
    const timing = (magerie as { getFrameTiming?: () => { layoutUs: number; renderUs: number } | null }).getFrameTiming
    let firstTs = -1
    let lastTs = -1
    let frames = 0
    let stepStart = 0
    const gaps: number[] = []
    const steps: number[] = []
    const layouts: number[] = []
    const renders: number[] = []
    return {
        frameStart(ts: number) {
            frames++
            if (firstTs < 0) firstTs = ts
            if (lastTs >= 0) gaps.push(ts - lastTs)
            lastTs = ts
            // The previous frame's native passes.
            const t = frames > 1 ? timing?.() : null
            if (t) {
                layouts.push(t.layoutUs)
                renders.push(t.renderUs)
            }
            stepStart = Date.now()
        },
        frameEnd() {
            steps.push(Date.now() - stepStart)
        },
        end(outcome) {
            const land = Date.now() - stepStart
            const g = stats(gaps)
            const maxAt = gaps.indexOf(g.max) + 1
            const st = stats(steps)
            const l = stats(layouts)
            const r = stats(renders)
            const native = timing
                ? ` layout=${Math.round(l.med)}/${Math.round(l.max)}us render=${Math.round(r.med)}/${Math.round(r.max)}us`
                : ""
            console.log(
                `[VIEW-DIAG] kind=${kind} outcome=${outcome} planned=${Math.round(plannedMs)}ms`
                + ` took=${Math.round(lastTs - firstTs)}ms frames=${frames}`
                + ` gap=${g.med.toFixed(1)}/${g.p95.toFixed(1)}/${g.max.toFixed(1)}ms@${maxAt}`
                + ` step=${st.med}/${st.max}ms land=${land}ms${native}`,
            )
        },
    }
}
