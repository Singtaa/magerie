// Every port a test suite BINDS, in one table.
//
// test.sh runs the suite as parallel shards (runner.ts hands suites out
// round-robin), so two suites that bind one port fail whichever binds second:
// #725 was terminal-cli-busy and terminal-cli-stale-env both on 7938. A new
// suite that starts a server takes a fresh entry here; test-ports.test.tsx pins
// that every entry is distinct and clear of the ports a running Magerie takes,
// and scripts/check-test-quality.mjs refuses a port literal at a bind call site.
//
// Every open board has a server of its own, on the next free port from 7896,
// and a headless one from 7970 (TEST_PORT_FALLBACK ports each). The table once
// began at 7899: a person with four boards open failed http-loopback in both
// fulls of a nightly (22 Dec 2026).
//
// The unit is the top-level describe, not the file: shards take describes, so
// two describes of one file run at the same time on different shards. A
// describe that starts the server through startMCPTransport (directly or via
// useMCPServer's mcpServerPort) walks forward when its port is taken, so it
// owns TEST_PORT_FALLBACK ports from its entry, and no other entry may sit in
// them. #726: agent-access-settings' three server describes shared 7936, so
// whichever bound second walked to 7937 and its exact-port checks failed.
//
// Ports a test only WRITES as data (a runtime file in its own scratch dir, a
// config builder's argument, the refused discard port 9) are never bound, so
// they cannot collide and stay where they are used.

/** How many ports startMCPTransport walks when its first is taken
 *  (transport.ts PORT_FALLBACK_RANGE); agent-server-shell-only walks the same. */
export const TEST_PORT_FALLBACK = 30

/** Two test runs on one machine (two checkouts, or a full beside a filtered
 *  run) bind different ports: test.sh / test.ps1 give each run a slot and pass
 *  its offset in MAGERIE_TEST_PORT_OFFSET, a multiple of TEST_PORT_SLOT_STRIDE
 *  (slot 0 is offset 0, the table as written). Anything else reads as 0. The
 *  highest slot keeps the table under 49152, where the ephemeral ports start. */
export const TEST_PORT_SLOT_STRIDE = 10000
export const TEST_PORT_SLOTS = 5
export function testPortOffset(raw: string | undefined): number {
    const n = Number(raw ?? "")
    return Number.isInteger(n) && n > 0 && n % TEST_PORT_SLOT_STRIDE === 0 && n < TEST_PORT_SLOTS * TEST_PORT_SLOT_STRIDE ? n : 0
}
export const TEST_PORT_OFFSET = testPortOffset(magerie.getenv?.("MAGERIE_TEST_PORT_OFFSET"))

/** The table as written, before the run's offset. */
export const TEST_PORT_BASES = {
    httpLoopback: 8339,           // http-loopback: the request round trip
    httpLoopbackBinary: 8341,     // http-loopback: binary bodies (own port: a TIME_WAIT socket cannot cross tests)
    httpLoopbackV6: 8343,         // http-loopback: [::1] is owned on the same port (H1)
    hardeningNul: 8345,           // mcp-http-hardening: a NUL body reaches the handler whole
    hardeningWorkers: 8347,       // mcp-http-hardening: idle sockets do not stall a real request
    frameDriverHttp: 8349,        // frame-driver-paused-http: an MCP request while frames are paused
    feedbackCard: 8371,           // feedback: an agent's feedback call and its ui_click on Send, through the native request path
    feedbackCli: 8351,            // feedback: what `magerie feedback` sends over /cli
    changesLoop: 8369,            // mcp-changes-loop: an agent's changes call reads back a person's drags, through the native request path
    graphActionRender: 8353,      // mcp-graph-action-one-render: a graph_action through the native request path renders once (#712)
    agentActivityHold: 8355,      // agent-activity-hold: agent requests hold App Nap off, an idle SSE stream does not
    agentGesture: 8357,           // mcp-ui-agent-gesture: a ui_* drag through the native request path is a person's dispatches
    longJobHold: 8359,            // long-job-hold: a real http.download holds the machine awake until onComplete (#941)
    takenPort: 8361,              // taken-port-holder: a held port fails startServer and the failure names its holder
    cliBoardForm: 8367,           // mcp-board-short: what `magerie board` and `board --full` send
    cliImport: 8344,              // terminal-cli-import: what `magerie import` sends for pictures, videos, --link and an address
    cliStopHint: 8365,            // terminal-cli-stop-hint: stop on a window offers no flags, on a headless board it does
    boardControl: 8373,           // terminal-board-control: the endpoint a shell's env carries
    cliToken: 8374,               // terminal-cli-token: proxy / helper / argv token cases
    runtimeFile: 8375,            // agent-runtime-file: the bound port the runtime file names
    cliHost: 8376,                // terminal-cli-host: magerie --host through a stand-in ssh to the far router
    cliDiscovery: 8377,           // terminal-cli-discovery: the CLI finds the server by runtime file
    cliVoice: 8364,               // voice-cli-shell: `magerie voice` from a real shell, against the /cli voice op
    cliVoiceWin: 8370,            // voice-cli-win: the same from PowerShell, through the Windows launcher
    cliHeadless: 8363,            // terminal-cli-headless: the CLI picks between window and headless runtime files
    staleEnvA: 8378,              // terminal-cli-stale-env: the port a shell was spawned with
    staleEnvB: 8379,              // terminal-cli-stale-env: the port the server moves to (must differ from A)
    cliBusy: 8380,                // terminal-cli-busy: a busy server answers the CLI in time
    agentShim: 8372,              // terminal-agent-shim: plain claude / codex in a Terminal reach the board
    pasteVideoSignIn: 8366,       // video-embed: a video address behind a sign-in (403) fails the paste plainly
    pasteVideoPage: 8368,         // video-embed: a video address that answers with a web page fails the paste plainly
    runtimeFileHeld: 8381,        // agent-runtime-file: the server binds while a reader holds the runtime file (#857, Windows)
    // Walkers: each owns its entry and the TEST_PORT_FALLBACK - 1 ports after it.
    shellOnly: 8382,              // agent-server-shell-only: its describes share the block and pin "the same port throughout"
    accessLifecycle: 8412,        // agent-access-settings "agent server lifecycle": starts, registers the bound port
    accessRegister: 8002,         // agent-access-settings "Register with Claude Code off (#695)"
    accessRotate: 8032,           // agent-access-settings "Rotate (R2)": the old token stops working
    importEmbeds: 8062,           // mcp-import-embeds: import_images through the /cli endpoint
    shellOnlyPort: 8092,          // agent-server-shell-only "A0: the switch": where a port setting changed while shell-only lands (#715)
    agentDirIsolation: 8122,      // agent-dir-test-isolation: the agent server's start under --test, the default agent dir
    cliParentPipe: 8152,          // terminal-cli-parent-pipe: the headless app magerie run starts (MAGERIE_HEADLESS_PORT; the app walks up from it)
    cliRunOffBoard: 8272,         // terminal-cli-run-off-board: the headless app magerie run starts beside a window
    agentConnect: 8182,           // app-menu-agent-connect: the menu's Connect Claude Code starts the server the setting runs
    ownSteps: 8212,               // own-steps-undo: the App's own server, which the test calls as an agent
    agentSignTip: 8242,           // agent-sign: the App's own server, whose open call holds the sign up over a pill's tip
    visibleNodePlacement: 8302,   // visible-node-placement: the App's own server for scripted and agent adds
} as const

export const TEST_PORTS = Object.fromEntries(
    Object.entries(TEST_PORT_BASES).map(([name, port]) => [name, port + TEST_PORT_OFFSET]),
) as { readonly [K in keyof typeof TEST_PORT_BASES]: number }

/** The entries a describe starts startMCPTransport on (directly or through
 *  useMCPServer's mcpServerPort): each may walk TEST_PORT_FALLBACK - 1 ports
 *  forward, so test-ports.test.tsx keeps every other entry out of its block,
 *  and scripts/check-test-quality.mjs refuses a walking bind on any entry not
 *  listed here. */
export const TEST_PORT_WALKERS: ReadonlyArray<keyof typeof TEST_PORT_BASES> = [
    "cliRunOffBoard",
    "shellOnly", "accessLifecycle", "accessRegister", "accessRotate", "importEmbeds", "shellOnlyPort", "agentDirIsolation",
    "cliParentPipe", "agentConnect", "ownSteps", "agentSignTip", "visibleNodePlacement",
]
