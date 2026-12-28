// `//@xrange xmin..xmax` and `//@yrange ymin..ymax`; `//@resolution` is
// sourceDirectives'. Two directives rather than one viewport: each axis on its
// own line, no "x or y first?" ambiguity.

export interface PlotDirectiveResult {
    xrange?: { min: number; max: number }
    yrange?: { min: number; max: number }
    errors: PlotDirectiveError[]
}

export interface PlotDirectiveError {
    line: number       // 1-based
    message: string
}

const RANGE_DIRECTIVE_RE = /^\s*\/\/\s*@(x|y)range\b\s*(.*)$/

const RANGE_ARG_RE = /^(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*\.\.\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*$/

export function parsePlotDirectives(source: string): PlotDirectiveResult {
    const result: PlotDirectiveResult = { errors: [] }
    const lines = source.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
        const m = RANGE_DIRECTIVE_RE.exec(lines[i])
        if (!m) continue
        const axis = m[1] as "x" | "y"
        const arg = m[2].trim()
        const range = parseRangeArg(arg)
        if (!range) {
            result.errors.push({
                line: i + 1,
                message: `Expected //@${axis}range MIN..MAX, got "${arg}"`,
            })
            continue
        }
        if (range.min >= range.max) {
            result.errors.push({
                line: i + 1,
                message: `//@${axis}range needs min < max, got ${range.min}..${range.max}`,
            })
            continue
        }
        if (axis === "x") result.xrange = range
        else result.yrange = range
    }
    return result
}

function parseRangeArg(arg: string): { min: number; max: number } | null {
    const m = RANGE_ARG_RE.exec(arg)
    if (!m) return null
    const min = Number(m[1])
    const max = Number(m[2])
    if (!Number.isFinite(min) || !Number.isFinite(max)) return null
    return { min, max }
}
