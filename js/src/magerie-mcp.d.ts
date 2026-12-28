// The HTTP transport behind the MCP server and the Terminal node's /cli
// endpoint (MCPBindings.cpp).

/** One HTTP request, as MCPBindings.cpp hands it to the handler. */
export interface TransportRequest {
  /** A handler that returns `deferred: true` completes the request later
   *  via magerie.mcp.completeRequest(requestId, resp). */
  requestId: number
  method: string
  path: string
  body: string
  contentType: string
  /** Headers below are empty when absent. Origin: always, for non-browser
   *  clients. */
  origin: string
  host: string
  accept: string
  mcpSessionId: string
  mcpProtocolVersion: string
  authorization: string
}

export interface TransportResponse {
  status: number
  contentType: string
  body: string
  headers?: Array<{ key: string; value: string }>
  isSSE?: boolean
  /** Park the socket; completed later via magerie.mcp.completeRequest
   *  (long-running tool calls). */
  deferred?: boolean
}

export interface ClaudeRegisterOutcome {
  ok: boolean
  /** ok: "registered", "removed", "not-there" (no magerie entry to remove),
   *  "kept" (Magerie's entry points at another live Magerie; left, on
   *  register and unregister). Not ok: "foreign" (a magerie entry Magerie did
   *  not write; left), "unreadable" (.claude.json is not JSON), "changed"
   *  (the entry changed while Magerie worked; nothing removed),
   *  "cli-not-found", "spawn-failed", "add-failed", "restore-failed" (the
   *  old entry could not be put back either; the detail says how),
   *  "remove-failed". */
  code: string
  detail: string
  cliPath?: string
}

/** What connectCodex / disconnectCodex did to Codex's config.toml
 *  (codexconfig/CodexConfig.h). ok: written, unchanged, kept (Magerie's table
 *  points at another live Magerie; left, both ways), removed, not-there. Not
 *  ok: theirs (disconnect: Magerie's table holds keys of the person's; left,
 *  the detail says so), and the rest. */
export interface CodexConfigOutcome {
  ok: boolean
  code: "written" | "unchanged" | "kept" | "removed" | "not-there" | "no-codex" | "unparseable" | "foreign" | "theirs" | "failed"
  /** In words: the parse error, the foreign entry, the folder that is missing. */
  detail: string
  /** config.toml ("" when there is no Codex folder). */
  path: string
}

/** One line of the instance's log (runtime/AgentLog.h). */
export interface AgentLogLine {
  seq: number
  unixMs: number
  kind: "stderr" | "console" | "tool" | "dialog"
  text: string
}

declare module "./magerie" {
  interface MagerieGlobal {
    /** The instance's log ring (runtime/AgentLog.h): stderr, the JS console,
     *  tool calls and dialogs, the newest 2000 lines. */
    agentLog: {
      /** One `tool` line: the server's record of a call. */
      noteToolCall(text: string): void
      /** Lines with seq >= since (0: the newest `max`), oldest first, at
       *  most `max`; `kinds` keeps only those. `next`: the seq to ask
       *  for next time. `dropped`: lines asked for that the ring has already
       *  let go. `file`: a headless instance's log file, else "". */
      read(since: number, max: number, kinds?: string[]): { lines: AgentLogLine[]; next: number; dropped: number; file: string }
      /** The seq the next line will get. */
      nextSeq(): number
      /** Tests: `text` and a newline written to fd 2 natively. `readerDelayMs`:
       *  the tee's thread holds what it reads that long, and this lets it take
       *  the line first; `flush`: then os::FlushStderrTee, as a kill point does. */
      _writeStderrForTests?(text: string, options?: { readerDelayMs?: number; flush?: boolean }): void
      /** Tests: whether fd 2 reaches the ring (false on Windows for now). */
      _stderrTeedForTests?(): boolean
      /** Tests: the button index a headless app answers this alert with. */
      _unattendedAlertAnswerForTests?(buttons: string[], cancelButtonIndex: number, defaultButtonIndex: number): number
    }
    mcp: {
      /** `handler` answers synchronously or defers (completeRequest). False
       *  when the port is taken. */
      startServer(
        port: number,
        handler: (request: TransportRequest) => TransportResponse
      ): boolean
      stopServer(): void
      /** False when the id is unknown (done, or swept by the native
       *  backstop). */
      completeRequest(requestId: number, response: TransportResponse): boolean
      /** 0 when stopped. */
      getPort(): number
      isRunning(): boolean
      /** Returns the active connection count. */
      pushSSEEvent(data: string): number
      getSSEConnectionCount(): number
      /** The server keeps running (agent server gone shell-only). Returns
       *  the count closed. */
      closeSSEConnections(): number
      /** Tests only: publish the runtime file (AgentRuntimeFile.h) under
       *  `dir`; "" removes it and stops publishing. */
      _setRuntimeDirForTests(dir: string): void
      /** Tests only: a fixture profile (its home, %APPDATA% and agent dir)
       *  that registerClaudeCode / unregisterClaudeCode look in instead of
       *  this process's; the PATH probe is skipped, so a test never reaches
       *  the machine's real claude. No arguments: back to the --test
       *  process's own empty scratch profile (no CLI found), never the
       *  person's. */
      _setClaudeRootsForTests(home?: string, appData?: string, agentDir?: string): void
      /** Tests only: each startServer since the last call that found its port
       *  taken, as "port N is taken by pid P <exe> (cwd D)", read natively at
       *  the failure; the list empties. The runner folds it into a FAIL line. */
      _takeFailedBindsForTests?(): string[]
      /** Tests only: a bare IPv4 loopback listener on `port` (its socket, or
       *  -1), so a test takes a port from startServer in one process. The
       *  caller releases it with _releasePortForTests. */
      _holdPortForTests(port: number): number
      /** Tests only: closes a socket from _holdPortForTests. */
      _releasePortForTests(socket: number): void
      /** Default true. False while only Terminal nodes keep the server up
       *  with Agent Server off: the file says server=off, shells=on. Sticky;
       *  re-publishes at once. */
      setAdvertised(advertised: boolean): void
      /** `Bearer <this app's shell token>`; the token never reaches JS. */
      isShellAuthorization(header: string): boolean
      /** Another live Magerie whose runtime file puts its agent server on
       *  `port`, or 0: tells the user's second Magerie from a foreign
       *  program. */
      otherInstanceOnPort(port: number): number
      /** Another live Magerie with this document open, or 0 if none is known. */
      otherInstanceWithDocument(path: string): number
      /** Names the runtime file. */
      getPid(): number
      /** This board's id among its process's windows ("w1", "w2", ...):
       *  its window= line in the runtime file, and the CLI's <pid>/<id>. */
      getWindowId(): string
      /** Tests only: stamp `focused` (unix ms) as focus would, and
       *  re-publish. */
      _noteFocusedAtForTests(ms: number): void
      /** Tests only: the runtime-file prune's liveness check. */
      _isProcessAliveForTests(pid: number): boolean
      /** Tests only: the Windows install hooks' user-PATH planner (src/core/os/CommandPath.h):
       *  the new PATH value, or null for no change. holders: folders that already
       *  hold a magerie command; vars: name, value pairs for %NAME%; recorded:
       *  the entry an install recorded adding ("" none), what a remove may take. */
      _commandPathPlanForTests(op: "add" | "remove", path: string, dir: string, holders?: string[], vars?: string[], recorded?: string): string | null
      /** Tests only: an install's or uninstall's whole edit of the user PATH
       *  over strings: the PATH, the record of Magerie's entry, and `race`,
       *  the PATH someone else writes right after Magerie first reads it
       *  (`recordRace`: the record someone else writes right after Magerie
       *  first reads it). */
      _commandPathEditForTests(op: "add" | "remove", path: string, dir: string, record: string, race?: string, recordRace?: string): { ok: boolean; path: string; record: string }
      /** MAGERIE_MCP_PORT, or 0. */
      getEnvPort(): number
      /** Tests only: getEnvPort answers `port` (a dev launch), -1: the real one. */
      _setEnvPortForTests(port: number): void
      /** User scope. JS supplies ONLY the port; executable, argv and config
       *  are built natively (src/core/os/README.md). False, and no
       *  callback, for a bad port or no app context. */
      registerClaudeCode(
        port: number,
        callback: (outcome: ClaudeRegisterOutcome) => void
      ): boolean
      /** Executable and argv fixed natively; removes only Magerie's own
       *  entry: "removed", or "not-there" with none. False, and no callback,
       *  without an app context. */
      unregisterClaudeCode(callback: (outcome: ClaudeRegisterOutcome) => void): boolean
      /** Writes Magerie's [mcp_servers.magerie] table in Codex's config.toml
       *  ($CODEX_HOME, else ~/.codex) for `port`; the URL and the helper are
       *  built natively. False, and no callback, for a bad port or no app
       *  context. */
      connectCodex(port: number, callback: (outcome: CodexConfigOutcome) => void): boolean
      /** Takes Magerie's table out of Codex's config.toml. */
      disconnectCodex(callback: (outcome: CodexConfigOutcome) => void): boolean
      /** Tests only: a scratch Codex folder and agent dir for connectCodex /
       *  disconnectCodex. No arguments: back to the --test process's scratch
       *  profile, where Codex is not installed, never the person's. */
      _setCodexRootsForTests(codexDir?: string, agentDir?: string): void
      /** Tests only: `text` is appended to config.toml once, after the next
       *  connectCodex / disconnectCodex reads it and before it writes (an
       *  edit by someone else landing in between). The write's own last
       *  windows: magerie.fs._raceNextReplaceForTests. "" clears it. */
      _setCodexRaceForTests(text: string): void
      /** Tests only: `text` replaces the fixture profile's .claude.json once,
       *  after the next registerClaudeCode / unregisterClaudeCode reads it
       *  and before it runs the CLI (the person's edit in between). "" clears. */
      _setClaudeRaceForTests(text: string): void
      /** Tests only: another live Magerie serves `port` as `pid`, in place of
       *  the runtime files, for the Connect workers' "kept". Port 0 clears. */
      _setOtherInstanceForTests(port: number, pid: number): void
    }
  }
}
