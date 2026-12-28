// SECURITY: there is deliberately NO write/input API on this surface.
// Input bytes originate exclusively from the native key path of a focused
// <magerie-terminal> element (src/core/terminal/README.md). Do not add one.

import type { OwnedId } from "./magerie-handles"

declare module "./magerie" {
  interface MagerieGlobal {
  /** Always gate on `isAvailable()`. */
  terminal: {
    /** == capabilities().sessions. */
    isAvailable(): boolean;
    capabilities(): { sessions: boolean };
    /** The user's login shell; cwd defaults to home. "" on failure.
     *  Deliberately no command/argv parameter.
     *  @owns killSession */
    createSession(cols: number, rows: number, cwd?: string): OwnedId;
    resizeSession(id: string, cols: number, rows: number): boolean;
    /** SIGHUP, then drops the session. */
    killSession(id: string): void;
    /** null = unknown session. `title` is the OSC 0/2 window title.
     *  `secretInput`: 1 while a password prompt reads (echo off in
     *  canonical mode), 0 not, -1 the platform cannot tell (Windows). */
    getStatus(id: string): {
      running: boolean;
      exitCode: number;
      cols: number;
      rows: number;
      title: string;
      secretInput: number;
    } | null;
    /** 0 = live screen. */
    getScrollOffset(id: string): number;
    /** Recent bytes written to the PTY, for wire assertions. */
    debugGetRecentWrites(id: string): string | null;
    /** Rows joined with \n, trailing blanks trimmed. */
    debugGetScreenText(id: string): string | null;
    /** null on macOS or an unknown id. Windows: the bit a child inherits from
     *  the app. */
    debugShellIgnoresCtrlC(id: string): boolean | null;
    /** What a spawned shell would inherit; null where it doesn't apply. */
    debugAppIgnoresCtrlC(): boolean | null;
    /** Returns the previous state; null where it doesn't apply. Reproduces
     *  what a launcher can hand the app. */
    debugSetAppIgnoresCtrlC(ignore: boolean): boolean | null;
    /** Shells the engine ended, oldest first; clears the list. Windows: a
     *  console gone mid-start exits 0xC0000142 (-1073741502 here). */
    debugTakeReapedExitCodes(): number[];
    /** Test-only: later shells start with critical-error pop-ups off, so a
     *  red run counts exit codes instead of piling pop-ups on screen. Returns
     *  the previous state; null on macOS. */
    debugSetQuietChildErrors(quiet: boolean): boolean | null;
    /** Test-only (--test, --dev-ui; #1286): the reaped shell's pid now names
     *  `pid`, a stand-in for the OS reusing it. False while the shell is
     *  unreaped, for an unknown session, and on Windows. */
    _standInPidForTests?(id: string, pid: number): boolean;
    /** Test-only (--test, --dev-ui; #1444): sessions created from now on
     *  start `shell` (a path; "" the user's login shell) with `env` applied
     *  to the environment they inherit ("K=V" sets K, a bare "K" removes it).
     *  Call with "" and [] to put things back. False on Windows. */
    _shellForTests?(shell: string, env: string[]): boolean;
    /** Test-only (--test, --dev-ui; #1444): the startup command a new shell
     *  runs (Windows: PowerShell's -Command, a constant, no path in it), so
     *  a test can run it after a profile of its own. "" on macOS. */
    _commandLineForTests?(boardReady: boolean): string;
  };
  }
}

export {};
