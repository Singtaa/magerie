// Parses the source, classifies each statement, compiles the explicit-y
// curves, and emits a canvas2d Renderable for Renderer2D to paint.
//
// Definitions (`a = 5`, `b = c + 1`) are evaluated against each other into
// the `params` map each curve's evaluator reads. An undeclared name resolves
// to undefined → NaN → a visibly broken curve.

import type {
    Canvas2DRenderable,
    ExecutionContext,
    PortOutput,
} from "../../../pipeline"
import { fnv1aHash } from "../../../pipeline-core"
import type { CanvasRenderingContext2D } from "../../../canvas2d"
import type { PlotNodeParams } from "../../../node-types"
import { parseDirectives, DEFAULT_RESOLUTION } from "../../sourceDirectives"
import { parsePlotDirectives } from "./directives"
import { parsePlotSource, type ParseError } from "./parser"
import { classify } from "./classifier"
import { compileExpression, type CompiledExpr } from "./compiler"
import { collectFreeIdentifiers } from "./ast"
import { renderPlot, type PlotCurve } from "./renderer"

export const DEFAULT_PLOT_CODE = `\
//@resolution 480x360
//@xrange -10..10
//@yrange -10..10

y = sin(x)
y = x^2 / 4
`

interface PlotDefinition {
    name: string
    fn: CompiledExpr
}

interface PlotProgram {
    curves: PlotCurve[]
    /** Definition values at t = 0. */
    params: Record<string, number>
    /** In declaration order. */
    definitions: PlotDefinition[]
    /** Some definition reads `t`: paint re-evaluates them all per frame. */
    readsTime: boolean
    /** Surfaced to the editor via probe. */
    errors: ParseError[]
}

/** Pure function of the source text. */
function buildPlotProgram(source: string): PlotProgram {
    const { statements, errors } = parsePlotSource(source)
    const definitions: PlotDefinition[] = []
    let readsTime = false
    const curves: PlotCurve[] = []
    let colorIndex = 0

    for (const stmt of statements) {
        const cls = classify(stmt)
        switch (cls.kind) {
            case "definition": {
                const { fn } = compileExpression(cls.expr)
                definitions.push({ name: cls.name, fn })
                if (collectFreeIdentifiers(cls.expr, name => name !== "t").size > 0) readsTime = true
                break
            }
            case "explicit-y": {
                const { fn, parameters } = compileExpression(cls.rhs)
                curves.push({ fn, parameters, colorIndex: colorIndex++ })
                break
            }
            case "unsupported": {
                errors.push({
                    line: cls.line,
                    column: 1,
                    message: cls.reason,
                })
                break
            }
        }
    }

    return { curves, params: evaluateDefinitions(definitions, 0), definitions, readsTime, errors }
}

/** Replays the definitions in order, so later ones see earlier ones and a
 *  redefinition wins, exactly as at build time. */
function evaluateDefinitions(definitions: readonly PlotDefinition[], t: number): Record<string, number> {
    const params: Record<string, number> = {}
    for (const def of definitions) params[def.name] = def.fn(0, 0, t, params)
    return params
}

const DEFAULT_VIEWPORT = { xmin: -10, xmax: 10, ymin: -10, ymax: 10 }

/** Resolution + viewport come from the `//@resolution`, `//@xrange`,
 *  `//@yrange` directives (defaults when absent) and ride the Renderable's
 *  metadata, so Renderer2D allocates the right target and paint gets the
 *  right viewport. */
export function executePlot(
    params: PlotNodeParams,
    portId: string,
    _context: ExecutionContext,
): PortOutput[] {
    const code = params.code ?? ""
    if (!code.trim()) {
        return [{ portId, output: { type: "empty" } }]
    }
    const program = buildPlotProgram(code)
    const sharedDirectives = parseDirectives(code)
    const plotDirectives = parsePlotDirectives(code)
    const resolution = sharedDirectives.resolution ?? DEFAULT_RESOLUTION
    const viewport = {
        xmin: plotDirectives.xrange?.min ?? DEFAULT_VIEWPORT.xmin,
        xmax: plotDirectives.xrange?.max ?? DEFAULT_VIEWPORT.xmax,
        ymin: plotDirectives.yrange?.min ?? DEFAULT_VIEWPORT.ymin,
        ymax: plotDirectives.yrange?.max ?? DEFAULT_VIEWPORT.ymax,
    }
    const width = resolution.width
    const height = resolution.height

    const renderable: Canvas2DRenderable<CanvasRenderingContext2D> = {
        kind: "canvas2d",
        // The viewport is in the id: without it, dragging xmax would not invalidate
        // the downstream cache (RenderableBase.id in pipeline/types.ts).
        id: fnv1aHash(`plot|${code}|${width}x${height}|${viewport.xmin}|${viewport.xmax}|${viewport.ymin}|${viewport.ymax}`),
        paint: (ctx, opts) => {
            // Static definitions cost nothing per frame.
            const params = program.readsTime
                ? evaluateDefinitions(program.definitions, opts.time)
                : program.params
            renderPlot(ctx, program.curves, {
                width: opts.width,
                height: opts.height,
                viewport: opts.viewport,
                theme: opts.theme,
                time: opts.time,
                params,
            })
        },
    }
    return [{
        portId,
        output: {
            type: "renderer2d",
            renderable,
            metadata: {
                suggestedResolution: { width, height },
                suggestedViewport: viewport,
            },
        },
    }]
}

export type { PlotCurve, CompiledExpr }
