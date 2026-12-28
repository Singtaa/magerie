# Plot Node

Desmos-style math grapher. Type expressions (`y = sin(x)`, `y = x^2 / 4`) and the node emits a `renderer2d` Renderable that draws axes, grid, and one curve per expression. The output flows into a downstream Renderer2D node for display.

- **Type:** `plot`
- **Category:** GENERATORS
- **Output kind:** `canvas2d` Renderable (the dispatcher wraps the target in a `CanvasRenderingContext2D` at pixelRatio = 2)

## Gotchas

- `code`: the executor exports its directives as `metadata.suggestedResolution` / `metadata.suggestedViewport` on the Renderable; Renderer2D rasterises against those

## Directives

Put these at the top of the code. Defaults kick in when a directive is absent.

| Directive | Default | Description |
|-----------|---------|-------------|
| `//@resolution WxH` | `480x360` | Output texture display size in pixels (backing = display × pixelRatio = 2 for canvas2d) |
| `//@xrange MIN..MAX` | `-10..10` | World-coordinate x bounds |
| `//@yrange MIN..MAX` | `-10..10` | World-coordinate y bounds |

Example:

```
//@resolution 800x600
//@xrange -3.14159..3.14159
//@yrange -1.5..1.5

y = sin(x)
y = cos(x)
```

Numeric bounds only for now (decimals + scientific notation). Symbolic bounds like `pi` are tracked in #148.

## Expression language (Phase 1)

Math-style syntax with implicit multiplication and standard precedence:

- Literals: integers, decimals, scientific notation (`1.5e-2`).
- Operators: `+ - * / ^` (right-associative power), unary `-`. `-x^2` parses as `-(x^2)`.
- Implicit multiplication: `2x`, `2(x+1)`, `(x+1)(x-1)`, `xy`.
- Function calls: `sin, cos, tan, asin, acos, atan, atan2, sinh, cosh, tanh, asinh, acosh, atanh, exp, ln, log, log2, sqrt, cbrt, abs, sign, floor, ceil, round, trunc, mod, min, max, pow, hypot, clamp`. Aliases: `arcsin`, `arccos`, `arctan`, `arctan2`, `arcsinh`, `arccosh`, `arctanh` (every alias target is pinned by `plot-compiler.test.tsx`). `log` is base-10 (Desmos convention).
- Constants: `pi`, `e`, `tau`, `phi`, `inf`.
- Statement forms:
  - `y = f(x)`: explicit-y curve.
  - `f(x)`: bare expression, treated as `y = f(x)`.
  - `a = <expr>`: definition. Any later expression can reference `a`. Definitions evaluate in declaration order, and one that reads `t` (directly or through another definition) animates like a curve does.

Lines starting with `//` are comments. Blank lines are skipped. A parse error on one line doesn't poison the rest.

## Phase 1 limitations (tracked separately)

- No tick labels on axes yet. `fillText` / `measureText` have shipped in the Canvas2D wrapper (#120 / #422 P2); `renderer.ts` has not been wired to use them.
- No syntax highlighting on the editor (plain text for now; math tokenizer is a future enhancement).
- No interactive pan/zoom in the Renderer2D preview (Phase 3, depends on issue #126).
- No variable sliders surfaced as ports (Phase 4: directive-driven inputs).
- No `x = f(y)`, parametric `(f(t), g(t))`, polar `r = f(θ)`, points, or implicit equations (Phase 5+).

## Module map

| File | Responsibility |
|------|---------------|
| `mathRuntime.ts` | Single source of truth for constants + functions + aliases |
| `ast.ts` | Expression AST types |
| `directives.ts` | `//@xrange` + `//@yrange` parser (`//@resolution` is shared) |
| `parser.ts` | Math source to AST (handles implicit mult, unary precedence, function calls) |
| `classifier.ts` | AST to equation kind (explicit-y, definition, unsupported) |
| `compiler.ts` | AST to cached JS evaluator via `new Function` |
| `sampler.ts` | Sample `y = f(x)` across viewport; break polyline on discontinuities / NaN |
| `viewport.ts` | World/pixel transforms, "nice" tick intervals, aspect-lock helper |
| `colorPalette.ts` | 6-color cycling palette for expressions |
| `renderer.ts` | Draw background, grid, axes, curves via Canvas2D |
| `executor.ts` | `buildPlotProgram`, `executePlot`, `DEFAULT_PLOT_CODE`: parse, classify, compile, emit Renderable |
| `definition.ts` | NodeDefinition: capabilities, parameters, execute hook |
| `sync.ts` | `parsePlotForSync`, the code-source parse the sync handler runs (`capabilities.codeSource`) |
