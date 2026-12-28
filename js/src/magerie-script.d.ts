// magerie.script (src/core/scripting/bindings/ScriptRunBindings.cpp): a build
// script in a JS context of its own. js/src/run is the one caller.

export interface ScriptRunOptions {
  /** JS text that evaluates to `(host) => runner`. `host(kind, json, bytes?)`
   *  is the bridge: two strings and, when a call moves bytes, an ArrayBuffer, a
   *  typed array or a DataView (its window only) in; a string back, or
   *  `{ json, bytes }` with an ArrayBuffer when the app sends bytes. Bytes are
   *  copied once each way, and count against `memoryLimitBytes`. */
  prelude: string
  /** JS text that evaluates to the script's function; with `module`, the
   *  script as written, an ES module. */
  source: string
  /** Evaluate `source` as an ES module: its imports are files of the
   *  script's folder (each read by `host("source", JSON name)`), its default
   *  export is the result, and the prelude's `runner.install()` /
   *  `runner.finish(value)` stand in for calling the function. */
  module?: boolean
  /** The file name the script's errors carry. */
  name: string
  /** Called in the app's context for each bridge call, with the script's
   *  bytes as an ArrayBuffer of the app's when it sent some. Answers a string,
   *  or `{ json, bytes }` to send bytes back. Must not throw. */
  host: (kind: string, json: string, bytes?: ArrayBuffer) => ScriptHostAnswer
  /** Wall clock; 0 or absent for none. Past it the script stops with an
   *  error no catch sees. A tool call is never cut short. */
  timeoutMs?: number
  /** A runtime of the script's own, capped at this many bytes (0 or absent:
   *  the app's runtime, uncapped). Past the cap the run fails with
   *  `pastMemory`; every outcome then carries `peakBytes` and `leftBytes`. */
  memoryLimitBytes?: number
}

/** What the app's host answers a bridge call with: its JSON text, or the text
 *  and bytes for the script (copied into the script's runtime). */
export type ScriptHostAnswer = string | { json: string; bytes: ArrayBuffer }

/** With `memoryLimitBytes`: the most the script's runtime held at once, and
 *  what it still held once freed (0, or a leak). */
export interface ScriptRunHeap {
  peakBytes?: number
  leftBytes?: number
}

export type ScriptRunOutcome =
  /** What the runner returned. */
  | ({ ok: true; result: string } & ScriptRunHeap)
  /** What the script's context threw: the message, and the stack as QuickJS
   *  writes it ("    at name (file:line:col)" a line). */
  | ({ ok: false; message: string; stack: string; pastTime: boolean; pastMemory: boolean } & ScriptRunHeap)

declare module "./magerie" {
  interface MagerieGlobal {
    script?: {
      /** Synchronous. One run at a time: a second, from inside the first, fails. */
      run(options: ScriptRunOptions): ScriptRunOutcome
    }
  }
}

export {}
