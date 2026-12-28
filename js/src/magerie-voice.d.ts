declare module "./magerie" {
  interface MagerieGlobal {
  /** Voice Notes' speech engine (src/core/voice, docs/design/voice-notes.md):
   *  the Mac's on-device transcriber on macOS 26, sherpa-onnx on Windows
   *  where the build has it, else an engine that only says why it cannot run. One session per process. */
  voice: {
    /** "" when Voice Notes can run here, else why not, for the person. */
    availability(): string;
    /** The mic's permission without asking: "granted", "denied",
     *  "undetermined", or "" with no mic engine. */
    micPermission(): string;
    /** The mics connected now, for the person to pick from; none where the
     *  engine offers no choice. Opens none, and may be asked often. `id` stays
     *  the same across restarts, `isVirtual`: made by a program, `volume`: 0 to 1. */
    mics(): { id: string; name: string; isDefault: boolean; isVirtual: boolean; muted: boolean; volume: number }[];
    /** The running session hears this mic from now on; "" for the default. */
    setMic(id: string): void;
    /** Starts a session: the mic (asking for its permission the first time),
     *  or `wavPath` for tests, fed at real-time pace unless `realtime` is
     *  false. `names` ("Magerie", "OJPlay") are heard as written where the
     *  engine can (docs/design/voice-notes.md section 6.3). `listening: false`:
     *  the mic stays closed until `listen(true)`. `scriptPath` (a dev build):
     *  the test voice, a file of results in place of any sound
     *  (src/core/voice/README.md). `modelDir`: the speech addon's folder
     *  (Windows). `mic`: one of `mics()` by id, else the default; when it is not
     *  connected the session ends with an error, never on another. `onResult` gets one JSON object a call, on the main thread:
     *  `{kind:"volatile", text, start}`, `{kind:"final", seq, text, words:[{w, t0, t1}]}`
     *  (`naming: true`: a `{kind:"revise", seq, text, words}` follows with the names in),
     *  `{kind:"level", rms, t}` (`t`: the audio heard so far),
     *  `{kind:"model", ready, offline}` (false: nothing is heard until the Mac has got Apple's speech model; then true. `offline`: it waits for a network first),
     *  `{kind:"using", id, name}` (the mic it opened, where `mics()` lists any),
     *  `{kind:"error", message}`, then `{kind:"done"}` after a stop. Times are ms on the session's clock (nowMs). False when a
     *  session runs already or the engine cannot run. */
    start(options: { wavPath?: string; scriptPath?: string; realtime?: boolean; names?: string[]; listening?: boolean; modelDir?: string; mic?: string }, onResult: (json: string) => void): boolean;
    /** The audio ends now: the last words come final, then done. */
    stop(): void;
    /** Ends at once: no more results. */
    cancel(): void;
    /** This engine's model is an addon (Windows'): `start` needs `modelDir`.
     *  Never the Mac's, nor the test voice. */
    needsModel(): boolean;
    /** True from start until the model's last file is closed, which is after
     *  cancel returns: Windows deletes no open file. The Mac: always false. */
    holdsFiles(): boolean;
    /** Opens the running session's mic, or closes it at the first quiet
     *  moment (1.5 s at most). The session and nowMs go on; the time between
     *  costs the engine nothing. `{kind:"mic", open, at}` says when the first
     *  sound came, or the last. */
    listen(on: boolean): void;
    /** Cuts the sound in two by `at` (nowMs), so the words before it come at
     *  once and not at the next pause: with `before` just there, before what is
     *  said next, or not at all when speech runs through it; else where the word
     *  being said ends. `{kind:"cut", at, t}` says where, `{kind:"said", at}`
     *  that every word before it has been given out, final and named. */
    cut(at: number, before: boolean): void;
    /** A note's folder, deleted when this window's script ends (its close, a
     *  quit, a reload) unless it still holds note.json: a note no agent has
     *  read (voice/left.ts). */
    dropAtClose(dir: string): void;
    /** A Magerie of this person's runs under this process id. */
    runAlive(pid: number): boolean;
    /** Test-only: a window whose script gave dropAtClose this folder closes. */
    _windowCloseProbeForTests(dir: string): void;
    /** Ms since the session started (the results' clock); -1 with none. */
    nowMs(): number;
  };
  }
}

export {};
