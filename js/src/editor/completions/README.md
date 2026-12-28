# Editor Completions

Autocomplete providers for the code editor. Each provider returns ranked `CompletionItem`s for the cursor's current `CursorContext`.

## Files

| File | Purpose |
|------|---------|
| `types.ts` | Shape file: `CompletionItem`, `CompletionProvider` |
| `jsProvider.ts` | `javascriptCompletionProvider`: script API ops with signatures generated from `nodes/scriptapi/describe.ts` (cannot drift from runtime), `//@input`/`//@output` directive handles, `onFrame` + `magerie` namespaces, JS keywords and in-file identifiers |
| `slProvider.ts` | `slCompletionProvider`: SL (the Shader node) from `../../sl`: the file's own declarations (the package's lexer), the inputs, built-ins with their arity, the prelude with signatures, `sdf.<shape>` after `sdf.`, types and keywords; never a name that is not spellable yet |

## Adding a provider

A provider is a `CompletionProvider` object (`id` + `getCompletions(ctx: CursorContext, fullText)`, sync or async; see `types.ts`). The host (`../CodeEditor.tsx`, which renders `../AutocompletePopup.tsx`) calls it after every printable key typed without Cmd/Ctrl and after Backspace/Delete; the popup opens only when the result is non-empty and `ctx.wordAtCursor` is non-empty.

One provider per editor (`CodeEditor`'s `completionProvider` prop); the popup shows its items in the order returned, so the provider ranks them itself (`sortPriority` is a convention the provider applies, not the host).
