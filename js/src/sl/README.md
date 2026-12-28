# sl

Magerie's side of the shader language: OneJS SL, from the `onejs-sl` npm
package (pinned exact in `js/package.json`). The design is
docs/archive/design/sl-node-design.md; the package's own
spec is OneJS `Specs/SL_PACKAGE.md`.

This module is the only place in `js/src` that imports `onejs-sl`. Everything
else (the Shader node, its editor, MCP) goes through it, so a package bump is
read in one folder.

## Contract

- `compileSL(source)` parses, checks and lowers a `.sl` source into the
  package's `Program` (the typed IR: uniforms, textures, a canonical hash).
  A language error comes back
  as `ok: false` with the message and, when the parser knows it, the line,
  column and length to underline. It never throws for a bad program.
- The package is plain ES2020 TypeScript with no Node or DOM API, bundled by
  esbuild into `bundle.js` like any dependency, so it runs in QuickJS.
  `js/tests/sl-package.test.tsx` holds that true inside the app.

## Files

- `types.ts` - shape (`SLCompileResult`, `SLSourceError`, the package's
  `Program` under a Magerie name)
- `compile.ts` - `compileSL`; `slDiagnose` (every error in a file, in
  source order, each placed with its line and the package's certain `fix`;
  the package's `diagnose`, 0.1.6) and `slErrorRange` (an error's span, from
  the package's offset)
- `glsl.ts` - `slFromGLSL`: a pasted or dropped GLSL shader as SL code,
  converted by the package's `fromGLSL` (0.1.8), its notes as `//`
  comments at the top (Paste GLSL, `.glsl` / `.frag` drops)
- `body.ts` - `emitSLBody` (the package's `emitBody` against Magerie's
  target: the `SL_*` macro names the Shader node's kernel defines, and
  which stepped inputs a program reads; IR 6, onejs-sl 0.9.0, through
  `SL_SAMPLE_WITH`, `SL_SAMPLE_LOD_WITH`, `SL_SIZE` and `SL_FETCH`;
  `ok: false` with the reason for a program that needs a part the target
  lacks, which a later package can add), and `slReadsTime` (time, or any
  of `previous`, `frame`, `deltaTime`). The package blends a fractional
  `tex2Dlod` level itself from two whole-level reads, premultiplied since
  0.9.2
- `docs.ts` - `generateSLDocs`, the `magerie://docs/sl` reference for
  agents: every list in it (inputs, built-ins and arities, SDF shapes, the
  prelude, what is not spellable yet, GLSL spellings) is read from the
  package's tables, so a package bump updates it
- `vocabulary.ts` - the editor's view of the language: `slVocabulary`
  (types, keywords, inputs, built-ins with arities and one-line docs, the
  prelude with its docs, sdf shapes, not-yet names, GLSL hints, the uniform
  and texture attributes with their docs; all read from
  the package's tables, the inputs' one-line docs included) and
  `slDeclarations` (a source's own names, from the package's lexer)
