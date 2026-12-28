# magerie: drive the running Magerie board.
#
# Windows twin of assets/terminal/bin/magerie (POSIX sh, the spec), reached
# through magerie.cmd (#618). Shipped in <Magerie>\Resources\bin. Inside
# a Terminal node the pseudoconsole environment carries both variables:
#   MAGERIE_MCP_URL     http://127.0.0.1:<port>/mcp of this app's server
#   MAGERIE_MCP_HELPER  path of magerie-mcp-auth.cmd (emits the Authorization
#                       header; the token never enters argv or this script)
#   MAGERIE_MCP_PID     the app's pid, which names its runtime file (below).
#                       The environment is fixed at spawn, so a shell opened
#                       before the server moved to another port holds a dead
#                       URL; the app's live runtime file wins (#694).
#   MAGERIE_MCP_SHELL_TOKEN  this app's per-launch shell credential (A0,
#                       docs/agent-review.md). The bundle's helper sends it
#                       instead of the shared token; with the Agent Server
#                       switch off it is the only one the app accepts, and only
#                       from its own Terminal-node shells.
# Anywhere else (D2, docs/agent-access-research.md) it reads the running app's
# runtime file, %USERPROFILE%\.magerie\run\<pid>.info, and takes the url and
# the helper from it (the helper sits in the running app's own bundle).
#
# Rules: forward every user argument untouched; never pass permission or
# approval flags (the user's harness config is theirs); never write to the
# user's profile or harness config. Windows PowerShell 5.1 compatible (no
# ternary, no ??, no -SkipHttpErrorCheck), because magerie.cmd falls back to
# powershell.exe when pwsh is absent.
#
# Inline JSON through cmd: magerie.cmd is a batch file, so an inline argument
# is subject to cmd's own metacharacters (& | < > ^). JSON that contains them
# goes through @file or "-" (stdin), which never touch cmd's parser.

$ErrorActionPreference = "Stop"

# The agent dir: the runtime files (run\), the access token, the ssh sockets.
# %USERPROFILE%\.magerie, or MAGERIE_AGENT_DIR, which a test run sets to its
# own so a person's open Magerie is invisible to it (#1424). The router and
# the auth helper read the same. Read per call: a test sets USERPROFILE in
# the shell that runs this.
function Get-AgentDir {
    if ($env:MAGERIE_AGENT_DIR) { return $env:MAGERIE_AGENT_DIR }
    return (Join-Path $env:USERPROFILE ".magerie")
}

function Show-Usage {
    Write-Output @'
magerie: drive running Magerie windows from any shell (Magerie: a node-graph
board for painting, procedural, vector and video). A window is named by its
board name, the pill at the left of its title bar.

  magerie list [--json]             Every window and headless Magerie, board name first
  magerie --target <name|id> <cmd>  Which one: a board name ("Foobar"), a file name, or an id from
                                    list. One open: no target needed. Several: a change needs one,
                                    and a read goes to the frontmost window
  magerie board [--full]            The board: node ids, types, names and wires. Start here (--full: JSON)
  magerie import <file...> [--link] Files onto the board in view: pictures, videos, sounds, .glb, tables (--beside <node>, --label)
  magerie rename <name>             Rename the board (its title bar pill)
  magerie picture <node> [-o f.png] [--size N] [--view V]   A PNG of a node (--board: the board)
  magerie mesh <node> check [--symmetry x] [--hidden]   A Mesh node's health in numbers
  magerie call <tool> [json|@file|-]   Any tool; magerie tools lists them with their schemas
  magerie read <uri> | resources    magerie://docs/graph-actions, magerie://docs/script-api, ...
  magerie run <x.js> [-o f.mage]       A JS script, one undo step; picture checks, no app (run --help)
  magerie extension new | list | check | run   The person's own commands (magerie://docs/extensions)
  magerie library                   What the brush picker and the Library offer, each from its file
  magerie new | open <f.mage> | save [f.mage] | export <node> <file> | logs [-f] | wait
  magerie start [f.mage] [--name N] | stop [--save|--discard]   A headless Magerie of your own
  magerie start --window [f.mage|f.glb] [--name N]   A window of yours for the person to work in
  magerie changes [--since C] [--by person|agent] [--wait S]   What happened on the board since cursor C, who did it, each field old and new
  magerie feedback bug|feature|suggestion <title> <text|->   A report to Magerie's makers; the person sends it
  magerie ui <verb> ...             The screen of a dev build run with --dev-ui (tree, click, ...)
  magerie claude | codex [args]     That agent, attached to the target over MCP

Every answer says on stderr which window it acted on. A picture without -o goes to
%TEMP%\magerie-pictures (the path is printed; files
there older than a day are removed).
Another machine: --host <ssh host> (list, board, rename, import, picture, ...).
Nothing waits past 50 s: a longer job goes on in the app (exit 75; then magerie wait).

Exit: 0 ok; 2 usage; 3 no Magerie reachable, or none matches (the message lists what
is open); 4 several match, or a change needs --target (the list follows); 22 the tool
refused (its message says why); 75 still working; 127 claude/codex missing; 1 other.

  magerie --target Foobar call graph_action '{"actions":[{"action":"addNode",
    "type":"noise","position":{"x":0,"y":0}},{"action":"zoomToFit","nodeIds":["$0"]}]}'
Every graph_action step is one undo step for the person. All options: magerie help all.
What you can change in Magerie, and what is not possible yet: %USERPROFILE%\.magerie\README.
'@
}

function Show-UsageAll {
    Write-Output @'
magerie: every command and option (magerie help: the short form)

Which window: --target <name|id>, before or after the command (-i before it), or
MAGERIE_TARGET. A board name (the title bar pill), its file name, an id from
magerie list (4120/w2), a headless name, or frontmost (reads only).

Another machine: --host <ssh host>, before or after the command (or MAGERIE_HOST): a Host
from %USERPROFILE%\.ssh\config, or user@machine, with its own Magerie open. Over ssh, one connection a
call (about 1 s: no ControlMaster here); its token stays there. list, board, rename,
import (the picture travels), picture and ui screenshot (they come back here),
wait, call, read, tools, resources, ui and logs; the rest run on that machine itself.

  magerie list [--json]             Every window and headless Magerie: board name, id, kind, document
  magerie board [--full]            Windows, then each node's id, type and name, and what feeds its
                                    inputs. Start here. --full: the graph as JSON (params, ports, positions)
  magerie rename <name>             Rename the board (its title bar pill)
  magerie import <file...> [--link] Pictures, videos, sounds, .glb models (a Scene node each) and
                                    tables (.csv, .tsv, .xlsx: a Spreadsheet node) onto the board where the
                                    person is looking, clear of other nodes, selected (the view moves only to show
                                    all of it). A video is copied into the board; --link plays it from
                                    its file instead. A sound is always copied in. A video's or a
                                    sound's https:// address downloads and copies in.
                                    --beside <node> (label or id): right of that node, level with it,
                                    an answer beside what it answers. --label <words>: the new node's name
  magerie open <file.mage> [--discard]  Open a document in place of the board
  magerie new [--discard]           A fresh, untitled board in place
  magerie save [file.mage]          Save (a file: Save As; an untitled board needs one)
  magerie picture <node> [-o file.png] [--size N] [--port P] [--time T] [--view V] [--wire] [--checker] [--clip C] [--oversample N]
                                    A lossless PNG of a node's output (1024 px; without -o, in
                                    %TEMP%\magerie-pictures). A Mesh node: its mesh from --view iso
                                    (default), front, back, left, right, top or bottom, or its UV layout
                                    (--view uv); --wire draws every edge, --checker a UV checker in place
                                    of its picture, --oversample 4, 8 or 16 draws it that many times the
                                    size and averages it down, --clip C --time T poses it T seconds into
                                    clip C (--time alone leaves a mesh at rest). A camera of your own
                                    (yaw, pitch, distance): magerie call picture with view as a camera
                                    (magerie tools). A Scene node cannot be pictured yet
  magerie picture --board [--nodes a,b | --viewport] [-o file.png] [--size N]
                                    The board itself: every node framed, those nodes, or the view as it
                                    is. Framing runs only headless
  magerie export <node> <file>      Write a node's image at full size (.png .jpg .webp .tif .exr).
                                    A Mesh node's model: the mesh tool's export op, .glb only (no FBX)
  magerie mesh <node> check [--symmetry x|y|z] [--hidden]
                                    A Mesh node's health: open, non-manifold and flipped edges, empty
                                    faces, as held and welded across parts; with --symmetry the points
                                    and faces with no twin and centre points off the plane. The shown
                                    parts only unless --hidden
  magerie logs [-n N] [-f] [--kind K]
                                    The recent log: stderr, console, tool calls, dialogs (default the
                                    last 200 lines; -f keeps following; --kind, repeatable)
  magerie wait [--timeout S]        Until the board is done: every change run, no export, render or
                                    paint still working (at most 45 s a call; past it, exit 22 naming
                                    what is busy). A playing timeline is not busy: pause or seek first
  magerie run <build.js> [-o file.mage] [-- args...]
                                    A whole JS build script: one launch, one undo step, all or nothing.
                                    With no --target it runs on a new headless board, prints the result
                                    as JSON and stops; -o saves that board. The person's open board does not
                                    change: to build on it, magerie --target <name> run build.js
                                    A refused op exits 22 naming the script's line
                                    Checking pictures: stats(f, { mask: "r > 1.25*g", rows: 4 }),
                                    picture.compare(a, b), picture.edges(f, { mask: m }) and
                                    picture.sheet({ ..., crop, zoom: 2, blind: true }), f a { file:
                                    "a.png" } beside the script. Local: no MCP server needed, and
                                    nothing leaves this computer
  magerie run --types               The script's API as a .d.ts: read it before writing one
  magerie run --light <check.js>    Off the graphics card: on Windows its Magerie draws on the CPU
                                    (WARP), so a light check (stats, a sheet of crops) needs no GPU
                                    turn; slower on a big graph. On the Mac, a run as any other
  magerie extension new <name>      A starter extension in the extensions folder: one working command.
                                    It loads at once, and again whenever a file in it is saved
  magerie extension list            Each extension: loaded, or broken with the file and line; its
                                    commands, their args and keys, and a default key another holds
  magerie extension check <name>    Read it afresh, registering nothing: the reasons and the warnings
  magerie extension run <ext.command> [name=value ...]
                                    Run a command as its key does: one undo step, all or nothing.
                                    A write outside the folders the person allowed asks them
  magerie library                   What the brush picker and the Library offer: each item's kind,
                                    name and file; assets left unexported; a file not loaded yet
  magerie tools                     Every tool with its input schema (graph_action, paint, export_image, ...)
  magerie call <tool> [json|@file|-] Run a tool. Args = a JSON object; "-" reads stdin
  magerie read <uri>                A resource: magerie://windows, magerie://window/<id>/graph,
                                    magerie://docs/script-api (read BEFORE writing script-node code),
                                    magerie://docs/paint-api (read BEFORE painting),
                                    magerie://docs/sl (read BEFORE writing Shader code),
                                    magerie://docs/graph-actions (exact graph_action fields)
                                    magerie://docs/extensions (read BEFORE writing an extension)
  magerie resources                 Every resource and template
  magerie env                       Connection variables for an MCP client of your own
  magerie ui <verb> [args...]       The app's SCREEN (dev builds run with --dev-ui, or the test host):
                                    ui tree, ui element <testId>, ui click <testId>, ui type <testId>
                                    <text>, ui key <key>, ui drag <testId> <dx> <dy>, ui screenshot,
                                    ui pixel <x> <y>, ui drop <testId> <file...>, ui menu save |
                                    save-as <path> | open-recent <path>

Headless Magerie: a board of your own, no window, nothing on the screen:
  magerie start [file.mage] [--name N] [--viewport WxH] [--scale S]
                                    Start one; prints name, pid, port, url and log as key=value lines.
                                    magerie list marks it yours in this session
  magerie start --window [file.mage|file.glb] [--name N]
                                    A Magerie WINDOW of yours, for the person to work in while you
                                    read and edit the same board (docs/agent-edit-session.md). A .glb
                                    opens as a Mesh node named for the file. The name defaults to the
                                    file name; stop --save or --discard closes it
  magerie changes [--since <cursor>] [--by person|agent] [--wait S]
                                    The board's history step by step: label, who (person or agent),
                                    each field a graph step changed with its old and new value, the
                                    node a mesh edit or stroke belongs to, time, undone; and each
                                    Mesh node edited, as it is now. Pass the answer's cursor back as
                                    --since to read only what came after (and the undos and redos
                                    since). --wait S (up to 45): when nothing came after yet, wait
                                    for the person's next step; run it again to keep following
  magerie feedback bug|feature|suggestion <title> <text|-> [--no-logs]
                                    A bug report, feature request or suggestion to Magerie's makers.
                                    A card shows the person your title and text (they may edit both)
                                    and what else goes; only they can press Send. - reads the text
                                    from stdin. A bug offers Magerie's recent log, paths and secrets
                                    removed (--no-logs: not offered). Answers sent with a reference,
                                    declined, or waiting with a ticket after 40 s
  magerie feedback --ticket <t>     Keep waiting on that card
  magerie stop [--save|--discard]   Quit it cleanly (headless only: a person's window refuses)
  magerie voice [--listen] [--name N] [--timeout S] | voice --leave [--name N] | voice --read N[,N] [--plain]
                                    Wait for the person's voice note (where Magerie has it, with the
                                    speech addon: the mic button bottom left; they hold a key to talk
                                    while pointing). The panel lists you as N (default: Claude Code
                                    or Shell, and this folder's name). It prints the whole note:
                                    the words, Magerie's guess at what each "this" pointed at, each
                                    laser stroke, the changes (--plain: no guesses), and all of the
                                    notes sent while you worked, in order. --read N[,N] prints them
                                    again. Waits up to 45 s (exit 75: none yet); --listen waits until
                                    one comes: run it as a background command that wakes you. Any
                                    number of agents can listen, each under its own N;
                                    after each note run it again to stay listed. --leave
                                    (disconnect) takes N off the
                                    list at once; so does Ctrl+C on a --listen, and one ended by force
                                    is off within 20 s.
  magerie voice --at N <time> | voice --over N <node> | voice --read N --track <file|->
                                    Ask note N's track (every cursor and laser point, each playhead):
                                    what was under the pointer at a time (1:02.50, 62.5s or ms), the
                                    spans on a node; --track writes all of it as JSON for a script
  magerie voice --read N --frame <time> [--out F]
                                    A note made over another app's window: that window at a time, a PNG
                                    (beside the note, or F); prints its path
A bare command never picks a headless Magerie while a window runs: name it.

  magerie claude [args...]          Claude Code with the target attached over MCP
  magerie codex  [args...]          Codex CLI with the target attached over MCP
  magerie help [all]                The short form, or this

Exit: 0 ok; 2 usage; 3 no Magerie reachable, or none matches (the message says which and
lists what is open: not running, Agent Server off, runtime file behind, busy with a
dialog); 4 several match, or a change needs --target (the list follows); 22 the tool
refused, unknown tool included; 75 still working after 50 s (it goes on: magerie wait);
127 claude/codex not installed; 1 anything else.
'@
}

function Fail([string]$Message, [int]$Code) {
    $script:Ended = $true
    [Console]::Error.WriteLine("magerie: $Message")
    if ($Code -eq 2) { Write-OtherCopyHint }
    exit $Code
}

# Under a usage refusal: when a live Magerie runs from another install and none
# from this script's own, this copy may simply be older or newer than the one
# in use (the cold round's A2, 22 Nov: an older copy said "unknown command
# '--target'" while a newer build ran). Names the live one started last, and
# its own magerie.
function Write-OtherCopyHint {
    try {
        $own = [IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\')
        $dir = Join-Path (Get-AgentDir) "run"
        if (-not (Test-Path -LiteralPath $dir)) { return }
        $best = $null; $bestAt = [long]-1
        foreach ($file in Get-ChildItem -LiteralPath $dir -Filter "*.info" -File -ErrorAction SilentlyContinue) {
            $f = Read-RuntimeFile $file.FullName
            if (-not (Test-LiveMagerie ([string]$f["pid"]))) { continue }
            $bin = [string]$f["bin"]
            if (-not $bin) { continue }
            if ([IO.Path]::GetFullPath($bin).TrimEnd('\') -ieq $own) { return }
            $at = [long]0
            [void][long]::TryParse([string]$f["started"], [ref]$at)
            if ($at -gt $bestAt) { $best = $f; $bestAt = $at }
        }
        if (-not $best) { return }
        $version = if ($best["version"]) { " " + $best["version"] } else { "" }
        [Console]::Error.WriteLine("magerie: this magerie ($own\magerie.cmd) is not the running Magerie's own. Magerie$version runs from $($best["bin"]): use $($best["bin"])\magerie.cmd")
    } catch { }
}

# The app could not rewrite its runtime file yet (#857): a reader held it, so
# what the file says is older than the app. The app keeps retrying, and the
# empty <file>.pending beside it says so until a write lands.
function Fail-Behind([string]$Path) {
    Fail "Magerie is running, but could not update its runtime file $Path yet (another program may have it open). Run this again in a moment." 3
}

# One runtime file as a hashtable of its key=value lines.
function Read-RuntimeFile([string]$Path) {
    $f = @{}
    foreach ($line in (Get-Content -LiteralPath $Path -ErrorAction SilentlyContinue)) {
        $eq = $line.IndexOf("=")
        if ($eq -gt 0) { $f[$line.Substring(0, $eq)] = $line.Substring($eq + 1) }
    }
    return $f
}

# True when `pid` is a running Magerie (not a dead pid, and not one reused by
# another program after a crash left its runtime file behind).
function Test-LiveMagerie([string]$ProcIdText) {
    $procId = 0
    if (-not [int]::TryParse($ProcIdText, [ref]$procId)) { return $false }
    $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
    return [bool]($proc -and $proc.ProcessName -like "*Magerie*")
}

# The router (src/tools/route): reads the runtime files, lists the windows and
# resolves a target, one native copy of the rule the sh launcher and the app
# share. It sits beside Magerie.exe: <app>\magerie-route.exe, two folders up
# from this script (<app>\Resources\bin).
function Get-RouteExe {
    if ($env:MAGERIE_ROUTE) { return $env:MAGERIE_ROUTE }
    $r = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) "magerie-route.exe"
    if (-not (Test-Path -LiteralPath $r)) { Fail "magerie-route.exe is missing beside Magerie.exe ($r). Reinstall Magerie, or run the magerie inside the Magerie you use." 1 }
    return $r
}

# The router's arguments with the empty ones left out: Windows PowerShell 5.1
# drops an empty string on the way to a native command, which would shift
# every value after it. Returned with the unary comma: a one-element array
# (the verb alone) would come back as a bare string, and splatting a string
# hands the router no argument at all, so it refused with usage, exit 2
# (#1424: every call with no option, which is any call outside an agent's
# shell, where CLAUDE_CODE_SESSION_ID made one).
function Get-RouteArgs([string]$Verb, [hashtable]$Values) {
    $list = @($Verb)
    foreach ($k in @("target", "session", "home-pid", "home-window", "home-url")) {
        if ($Values.ContainsKey($k) -and $Values[$k]) { $list += @("--$k", [string]$Values[$k]) }
    }
    return ,$list
}

# Resolve the target once: MAGERIE_MCP_URL, the helper, TargetPid, How and
# Open for Invoke-CliCode. The router prints the reason and the list on a
# refusal, and its exit code is ours (3 not reachable, 4 name one).
function Assert-Board {
    if ($script:BoardFound) { return }
    $script:BoardFound = $true
    $routeArgs = Get-RouteArgs "resolve" @{ "target" = $script:Instance; "session" = $script:Session;
        "home-pid" = $env:MAGERIE_MCP_PID; "home-window" = $env:MAGERIE_MCP_WINDOW; "home-url" = $env:MAGERIE_MCP_URL }
    $lines = @(& (Get-RouteExe) @routeArgs)
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    $r = @{}
    foreach ($line in $lines) {
        $eq = ([string]$line).IndexOf("=")
        if ($eq -gt 0) { $r[([string]$line).Substring(0, $eq)] = ([string]$line).Substring($eq + 1) }
    }
    $env:MAGERIE_MCP_URL = $r["url"]
    $script:TargetPid = [string]$r["pid"]
    $script:TargetId = [string]$r["target"]
    $script:TargetKind = [string]$r["kind"]
    $script:TargetAgent = [string]$r["agent"]
    $script:How = [string]$r["how"]
    $script:Open = [string]$r["open"]
    if ($r["bin"]) { $env:MAGERIE_MCP_HELPER = Join-Path $r["bin"] "magerie-mcp-auth.cmd" }
    # A shell credential is this shell's own app's alone (A0).
    if ($script:TargetPid -ne $env:MAGERIE_MCP_PID) { Remove-Item Env:MAGERIE_MCP_SHELL_TOKEN -ErrorAction SilentlyContinue }
    if (-not $env:MAGERIE_MCP_HELPER) { Fail "Magerie at $env:MAGERIE_MCP_URL named no auth helper (an older build?). Run the magerie inside that app's folder." 1 }
}

# Where a picture goes without -o: one folder, pruned of files older than a
# day on each use, so nobody has to clean up after an agent.
function Get-PictureDir {
    $d = Join-Path ([IO.Path]::GetTempPath()) "magerie-pictures"
    New-Item -ItemType Directory -Force -Path $d | Out-Null
    $old = (Get-Date).AddDays(-1)
    Get-ChildItem -LiteralPath $d -File -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -lt $old } | Remove-Item -Force -ErrorAction SilentlyContinue
    return $d
}

function Assert-Command([string]$Name, [string]$Hint) {
    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        Fail "$Name is not installed or not on PATH. $Hint" 127
    }
}

# The person's own claude / codex: the first on PATH that is not one of the
# Terminal node's shims (bin\agents, marked MAGERIE-AGENT-SHIM in their first
# lines). A shim runs this script, so finding one again would loop. Only a
# file Windows runs counts: Get-Command also lists the extensionless POSIX
# shim beside claude.cmd, which nothing here can run. Only a batch file can
# be a shim; an .exe is never read.
function Get-RealAgent([string]$Name, [string]$Hint) {
    $runs = @(([string]$env:PATHEXT -split ";") | Where-Object { $_ } | ForEach-Object { $_.ToLowerInvariant() })
    if ($runs.Count -eq 0) { $runs = @(".com", ".exe", ".bat", ".cmd") }
    foreach ($c in @(Get-Command $Name -All -CommandType Application -ErrorAction SilentlyContinue)) {
        $p = [string]$c.Source
        if (-not $p -or -not (Test-Path -LiteralPath $p -PathType Leaf)) { continue }
        $ext = [IO.Path]::GetExtension($p).ToLowerInvariant()
        if (-not $ext -or $runs -notcontains $ext) { continue }
        if (@(".cmd", ".bat") -contains $ext) {
            $head = ""
            try {
                $fs = [IO.File]::OpenRead($p)
                try { $buf = New-Object byte[] 512; $n = $fs.Read($buf, 0, 512); $head = [Text.Encoding]::ASCII.GetString($buf, 0, $n) } finally { $fs.Dispose() }
            } catch { }
            if ($head.Contains("MAGERIE-AGENT-SHIM")) { continue }
        }
        return $p
    }
    Fail "$Name is not installed or not on PATH. $Hint" 127
}

# A shim's claude / codex with no board to reach (no Magerie answers, its
# agent server is off) or with MAGERIE_AGENT_SHIM=off: the plain command, so
# typing claude in a Terminal never fails for Magerie's sake. Only for a
# shim; `magerie claude` typed as such keeps its errors.
function Invoke-AgentOrPlain([string]$Name, [string]$Real, [object[]]$AgentArgs) {
    if (-not $script:FromShim) { return }
    if ($env:MAGERIE_AGENT_SHIM -ne "off") {
        $routeArgs = Get-RouteArgs "resolve" @{ "target" = $script:Instance; "session" = $script:Session;
            "home-pid" = $env:MAGERIE_MCP_PID; "home-window" = $env:MAGERIE_MCP_WINDOW; "home-url" = $env:MAGERIE_MCP_URL }
        $out = @(& (Get-RouteExe) @routeArgs 2>&1)
        if ($LASTEXITCODE -eq 0) { return }
        $why = (@($out | Where-Object { $_ -is [Management.Automation.ErrorRecord] } | ForEach-Object { ([string]$_) -replace '^magerie: ', '' }) | Select-Object -First 1)
        if (-not $why) { $why = "no Magerie board to reach" }
        # Its first sentence: "Start Magerie, then run this again" is wrong here.
        $why = (([string]$why).Trim() -split '\.\s')[0].TrimEnd(".")
        [Console]::Error.WriteLine("magerie: $why; $Name runs without the board.")
    }
    & $Real @AgentArgs
    exit $LASTEXITCODE
}

# Authorization header value from the helper's {"Authorization": "..."} line.
# The call operator runs the .cmd through cmd.exe with the path quoted
# correctly whatever it contains. (`cmd.exe /d /s /c "<path>"` is NOT the
# same thing: /s strips the outermost quote pair, so a path with a space,
# which is where the default install lives, breaks at "C:\Program".)
function Get-AuthHeader {
    $line = (& $env:MAGERIE_MCP_HELPER 2>$null) -join ""
    # A token or nothing: "Bearer " with no token (a token file read
    # mid-write) would reach the server as a bare 401 with nothing to say why.
    if ($line -match '"Authorization"\s*:\s*"(Bearer \S+)"') { return $Matches[1] }
    Fail "could not read Magerie's access token (the auth helper $env:MAGERIE_MCP_HELPER printed no token)" 1
}

# Write raw UTF-8 bytes to stdout. Independent of the console code page and
# of $OutputEncoding, on both editions: the node's pseudoconsole is UTF-8 and
# a pipe reader gets bytes it can decode.
function Write-Stdout([byte[]]$Bytes) {
    if ($Bytes.Length -eq 0) { return }
    $out = [Console]::OpenStandardOutput()
    $out.Write($Bytes, 0, $Bytes.Length)
    if ($Bytes[$Bytes.Length - 1] -ne 10) { $out.WriteByte(10) }
    $out.Flush()
}

# POST a /cli op and relay: body to stdout, HTTP status -> exit code
# (200 -> 0, 422 tool error -> 22, 409 a change with no target -> 4, anything
# else -> 1). The op also says how the target was reached (guard), how many
# are open, and who is calling (the title bar's chip). No JSON parsing of
# the answer: the server speaks plain text so this stays a dumb pipe.
# HttpClient instead of Invoke-WebRequest: it never throws on a 4xx, so the
# 422 body reaches stdout the same way on Windows PowerShell 5.1 (which
# throws WebException) and pwsh 7 (HttpResponseException, no
# -SkipHttpErrorCheck on 5.1), and the body is decoded as UTF-8 by us, not
# by a charset guess.
# True when an HttpClient call failed because its Timeout ran out: a
# TaskCanceledException on .NET Framework (Windows PowerShell 5.1), with a
# TimeoutException inside it on .NET 5+ (pwsh 7).
function Test-TimedOut($ErrorRecord) {
    $e = $ErrorRecord.Exception
    while ($e) {
        if ($e -is [System.Threading.Tasks.TaskCanceledException] -or $e -is [TimeoutException]) { return $true }
        $e = $e.InnerException
    }
    return $false
}

# A limit from the environment (the tests lower them), or the default.
function Get-Seconds([string]$Name, [int]$Default) {
    $n = 0
    $v = [Environment]::GetEnvironmentVariable($Name)
    if ($v -and [int]::TryParse($v, [ref]$n) -and $n -gt 0) { return $n }
    return $Default
}

function New-LoopbackClient([int]$Seconds) {
    # UseProxy off (H3, docs/agent-access-research.md): this is a loopback
    # call carrying the bearer token, and a configured system or HTTP_PROXY
    # proxy would otherwise receive both.
    $handler = New-Object System.Net.Http.HttpClientHandler
    $handler.UseProxy = $false
    $client = New-Object System.Net.Http.HttpClient($handler)
    $client.Timeout = [TimeSpan]::FromSeconds($Seconds)
    return $client
}

# A call's answer, waited for in slices: Ctrl+C ends a script between
# statements, never inside a .NET call (#1485).
function Wait-Answer($Task) {
    while ([Threading.Tasks.Task]::WaitAny([Threading.Tasks.Task[]]@($Task), 100) -lt 0) { }
    return $Task.GetAwaiter().GetResult()
}

# A POST to /cli, begun.
function Start-CliPost($Client, [string]$Json) {
    $content = New-Object System.Net.Http.ByteArrayContent(, [Text.Encoding]::UTF8.GetBytes($Json))
    $content.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse("application/json")
    $Client.DefaultRequestHeaders.TryAddWithoutValidation("Authorization", $script:CliAuth) | Out-Null
    return $Client.PostAsync(($env:MAGERIE_MCP_URL -replace '/mcp$', '') + "/cli", $content)
}

function Invoke-Cli([string]$Json) {
    exit (Invoke-CliCode $Json)
}

# The call itself: the body to stdout (or into $script:CliBody with -Capture),
# and its exit code returned (0, 22, 4 refused on a guessed window, 75 still
# working, 1). Unreachable or busy still Fail (3).
function Invoke-CliCode([string]$Json, [switch]$Capture, [switch]$Quiet) {
    if ($script:RemoteHost) { return (Invoke-HostCall "cli" $Json) }
    Assert-Board
    $base = $env:MAGERIE_MCP_URL -replace '/mcp$', ''
    $script:CliAuth = Get-AuthHeader
    if ($PSVersionTable.PSVersion.Major -lt 6) { Add-Type -AssemblyName System.Net.Http }
    # Is anyone answering (A8, agent plan item 21)? A native modal dialog
    # (the save MessageBox) holds the app's main thread: the server accepts
    # the connection and then says nothing. A short unauthenticated GET /
    # tells "busy" apart up front, because the real call's own wait has to be
    # long (a paced paint or an awaitCompletion bake runs for minutes).
    $busySeconds = Get-Seconds "MAGERIE_CLI_BUSY_SECONDS" 5
    # Nothing waits past 50 s (an agent's tool call is cut near 60): a longer
    # job goes on in the app, and `magerie wait` waits for it.
    $maxSeconds = Get-Seconds "MAGERIE_CLI_MAX_SECONDS" 50
    $probe = New-LoopbackClient $busySeconds
    try {
        (Wait-Answer $probe.GetAsync("$base/")).Dispose()
    } catch {
        if (Test-TimedOut $_) { Fail "Magerie ($($script:TargetId)) is running but not answering: it is busy, and a dialog may be open (a save prompt, maybe behind another window). Close it, then run this again." 3 }
        $why = $_.Exception.GetBaseException().Message
        Fail "Magerie's agent server at $base ($($script:TargetId)) did not answer. Is it still running? magerie list shows what is. ($why)" 3
    } finally {
        $probe.Dispose()
    }
    $open = 0
    [void][int]::TryParse([string]$script:Open, [ref]$open)
    $Json = '{"guard":' + (Json-String ([string]$script:How)) + ',"open":' + $open + ',' + $Json.Substring(1)
    # Sent in-process, so the token is never on a process command line.
    $client = New-LoopbackClient $maxSeconds
    try {
        $script:CliCall = Start-CliPost $client $Json
        $resp = Wait-Answer $script:CliCall
    } catch {
        if (Test-TimedOut $_) {
            $client.Dispose()
            [Console]::Error.WriteLine("magerie: $($script:TargetId) is still working on this after $maxSeconds s. It goes on in the app: run magerie --target $($script:TargetId) wait, then read the result.")
            return 75
        }
        $why = $_.Exception.GetBaseException().Message
        Fail "Magerie's agent server at $base ($($script:TargetId)) did not answer. Is it still running? ($why)" 3
    }
    $status = [int]$resp.StatusCode
    $bytes = $resp.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
    $acted = ""
    $values = $null
    if ($resp.Headers.TryGetValues("X-Magerie-Target", [ref]$values)) { $acted = ($values -join " ") }
    $client.Dispose()
    if ($status -eq 409) {
        # A change on a guessed window: refused, and what is open follows.
        [Console]::Error.WriteLine([Text.Encoding]::UTF8.GetString($bytes))
        $listArgs = Get-RouteArgs "list" @{ "session" = $script:Session }
        & (Get-RouteExe) @listArgs | ForEach-Object { [Console]::Error.WriteLine($_) }
        return 4
    }
    if ($Capture) { $script:CliBody = [Text.Encoding]::UTF8.GetString($bytes) } else { Write-Stdout $bytes }
    if ($acted -and -not $Quiet -and -not $env:MAGERIE_QUIET) { [Console]::Error.WriteLine("magerie: on $acted") }
    switch ($status) { 200 { return 0 } 422 { return 22 } default { return 1 } }
}

# The end of a `voice --listen` that no note ended: off the panel's list now,
# not when the app's call runs out. The leave ends that call; a note handed
# over as the stop came is printed, as the line that reads it.
function Stop-Listen([string]$Listener, [string]$Note) {
    try {
        $client = New-LoopbackClient 2
        (Start-CliPost $client ('{"op":"voice","leave":true,"listener":' + (Json-String $Listener) + '}')).Wait()
        if (-not $Note -and $script:CliCall.Wait(1000) -and [int]$script:CliCall.Result.StatusCode -eq 200) {
            $Note = $script:CliCall.Result.Content.ReadAsStringAsync().Result
        }
    } catch { }
    if ($Note) { Write-Stdout ([Text.Encoding]::UTF8.GetBytes($Note)) }
}

# --host: the same command against a Magerie on another machine, over ssh
# (docs/design/driving-magerie.md, Road 1). The far end is that machine's own
# magerie-route call: one request on its stdin, every value base64, so no
# remote shell quotes any of it; the far token never leaves that machine.
# Windows' OpenSSH has no ControlMaster, so each call is its own connection
# (about a second). ssh.exe runs with its stdin, stdout and stderr on files:
# no PowerShell pipe re-encodes a byte.
function Quote-NativeArg([string]$s) {
    $o = '"'; $bs = 0
    foreach ($ch in $s.ToCharArray()) {
        if ($ch -eq '\') { $bs++; continue }
        if ($ch -eq '"') { $o += ('\' * (2 * $bs + 1)) + '"'; $bs = 0; continue }
        $o += ('\' * $bs) + $ch; $bs = 0
    }
    return $o + ('\' * (2 * $bs)) + '"'
}

function Get-HostDir {
    $d = Join-Path (Get-AgentDir) "ssh"
    if (-not (Test-Path -LiteralPath $d)) { New-Item -ItemType Directory -Path $d -Force | Out-Null }
    return $d
}

function Invoke-HostSsh([string]$RemoteCommand, [string]$InFile, [string]$OutFile, [string]$ErrFile) {
    $ssh = $env:MAGERIE_SSH
    if (-not $ssh) {
        $found = Get-Command ssh.exe -ErrorAction SilentlyContinue
        if (-not $found) { Fail "ssh.exe is not installed or not on PATH. Windows' OpenSSH Client provides it (Optional Features)." 127 }
        $ssh = $found.Source
    }
    $argLine = "-o BatchMode=yes -o ConnectTimeout=10 " + (Quote-NativeArg $script:RemoteHost) + " " + (Quote-NativeArg $RemoteCommand)
    $p = Start-Process -FilePath $ssh -ArgumentList $argLine -NoNewWindow -Wait -PassThru `
        -RedirectStandardInput $InFile -RedirectStandardOutput $OutFile -RedirectStandardError $ErrFile
    return $p.ExitCode
}

function Get-HostShellFile { return Join-Path (Get-HostDir) (($script:RemoteHost -replace '[^A-Za-z0-9._-]', '_') + ".shell") }

# The far command, by the shell ssh runs it in there: `echo $HOME
# %USERPROFILE%` tells sh, PowerShell and cmd apart. Kept per machine.
function Get-HostCommand([string]$Tmp) {
    $kf = Get-HostShellFile
    $kind = if (Test-Path -LiteralPath $kf) { ([IO.File]::ReadAllText($kf)).Trim() } else { "" }
    if (-not $kind) {
        [IO.File]::WriteAllText("$Tmp.in", "")
        $rc = Invoke-HostSsh 'echo $HOME %USERPROFILE%' "$Tmp.in" "$Tmp.out" "$Tmp.err"
        $probe = ([IO.File]::ReadAllText("$Tmp.out")).Trim()
        if ($rc -ne 0) { Fail "could not reach $($script:RemoteHost) over ssh: $((Get-Content -LiteralPath "$Tmp.err" -Tail 1))" 3 }
        if ($probe.StartsWith("/")) { $kind = "posix" }
        elseif ($probe.StartsWith('$HOME')) { $kind = "cmd" }
        elseif ($probe.Contains("%USERPROFILE%")) { $kind = "pwsh" }
        else { Fail "could not tell which shell $($script:RemoteHost) runs ssh commands in (it printed: $probe)" 1 }
        [IO.File]::WriteAllText($kf, $kind)
    }
    switch ($kind) {
        "posix" { return '"$HOME/.magerie/bin/magerie" __route call' }
        "pwsh" { return '& "$HOME\.magerie\bin\magerie-route.cmd" call' }
        default { return '"%USERPROFILE%\.magerie\bin\magerie-route.cmd" call' }
    }
}

function ConvertTo-B64([string]$s) { return [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($s)) }
function ConvertFrom-B64([string]$s) { return [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($s)) }

# One call: the verb (cli or list) and the op. $script:HostFile travels with
# it (import); a picture coming back is written to $script:HostOut.
function Invoke-HostCall([string]$Verb, [string]$Json) {
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ("magerie-host-" + [Guid]::NewGuid().ToString("N"))
    try {
        $far = Get-HostCommand $tmp
        $maxSeconds = Get-Seconds "MAGERIE_CLI_MAX_SECONDS" 50
        if ($maxSeconds -gt 10) { $maxSeconds -= 5 }
        $lines = New-Object System.Text.StringBuilder
        [void]$lines.Append("magerie-call 1`nverb=" + (ConvertTo-B64 $Verb) + "`n")
        if ($script:Instance) { [void]$lines.Append("target=" + (ConvertTo-B64 $script:Instance) + "`n") }
        if ($Json) { [void]$lines.Append("op=" + (ConvertTo-B64 $Json) + "`n") }
        if ($script:HostJson) { [void]$lines.Append("json=" + (ConvertTo-B64 "1") + "`n") }
        if ($script:HostFile) {
            [void]$lines.Append("file-name=" + (ConvertTo-B64 ([IO.Path]::GetFileName($script:HostFile))) + "`n")
            [void]$lines.Append("file=" + [Convert]::ToBase64String([IO.File]::ReadAllBytes($script:HostFile)) + "`n")
        }
        if ($script:HostOut) { [void]$lines.Append("out-name=" + (ConvertTo-B64 ([IO.Path]::GetFileName($script:HostOut))) + "`n") }
        [void]$lines.Append("max=$maxSeconds`nbusy=$(Get-Seconds "MAGERIE_CLI_BUSY_SECONDS" 5)`n")
        [IO.File]::WriteAllText("$tmp.req", $lines.ToString(), [Text.Encoding]::ASCII)
        $rc = Invoke-HostSsh $far "$tmp.req" "$tmp.rep" "$tmp.err"
        $reply = @{}
        $first = $null
        foreach ($line in [IO.File]::ReadAllLines("$tmp.rep")) {
            $line = $line.TrimEnd("`r")
            if ($null -eq $first) { $first = $line; continue }
            $eq = $line.IndexOf("=")
            if ($eq -gt 0 -and -not $reply.ContainsKey($line.Substring(0, $eq))) { $reply[$line.Substring(0, $eq)] = $line.Substring($eq + 1) }
        }
        if ($first -ne "magerie-reply 1") {
            $said = (Get-Content -LiteralPath "$tmp.err" -Tail 2) -join " "
            if ($rc -eq 255) { Fail "could not reach $($script:RemoteHost) over ssh: $said" 3 }
            Remove-Item -LiteralPath (Get-HostShellFile) -ErrorAction SilentlyContinue
            Fail "$($script:RemoteHost) answered over ssh, but no Magerie with the shell road did. Start this Magerie build there once (it writes ~/.magerie/bin). It said: $said" 3
        }
        $code = 1
        [void][int]::TryParse([string]$reply["exit"], [ref]$code)
        if ($reply["stderr"]) { [Console]::Error.Write((ConvertFrom-B64 $reply["stderr"])) }
        $body = if ($reply["body"]) { ConvertFrom-B64 $reply["body"] } else { "" }
        if ($script:HostOut -and $reply["file"]) {
            [IO.File]::WriteAllBytes($script:HostOut, [Convert]::FromBase64String($reply["file"]))
            # In JSON ("filePath": "@MAGERIE_OUT@") the path is escaped; a
            # bare answer (ui screenshot) is the path itself.
            $body = $body.Replace('"@MAGERIE_OUT@"', (Json-String $script:HostOut)).Replace("@MAGERIE_OUT@", $script:HostOut)
        }
        if ($body) { Write-Stdout ([Text.Encoding]::UTF8.GetBytes($body.TrimEnd("`n") + "`n")) }
        if ($reply["target"] -and -not $env:MAGERIE_QUIET) { [Console]::Error.WriteLine("magerie: on $($script:RemoteHost): $(ConvertFrom-B64 $reply["target"])") }
        return $code
    } finally {
        foreach ($x in @("in", "out", "err", "req", "rep")) { Remove-Item -LiteralPath "$tmp.$x" -ErrorAction SilentlyContinue }
    }
}

# Tool arguments: inline JSON, @file, or "-" for stdin. Empty = {}.
function Read-Args([string]$Spec) {
    if (-not $Spec) { return "{}" }
    if ($Spec -eq "-") {
        $in = [Console]::OpenStandardInput()
        $ms = New-Object IO.MemoryStream
        $in.CopyTo($ms)
        # Windows PowerShell 5.1 prefixes what it pipes into a native command
        # with a UTF-8 BOM; JSON.parse on the server rejects it.
        return [Text.Encoding]::UTF8.GetString($ms.ToArray()).TrimStart([char]0xFEFF)
    }
    if ($Spec.StartsWith("@")) { return [IO.File]::ReadAllText($Spec.Substring(1), [Text.Encoding]::UTF8).TrimStart([char]0xFEFF) }
    return $Spec
}

# The operands of `call <tool> <spec>` / `read <uri>` as the caller typed
# them. magerie.cmd hands its argument tail to `pwsh -File` verbatim, and
# that second command-line parse strips every bare double quote, so an inline
# JSON argument arrives in $args as {actions:[{action:addNode}]}. The raw
# command line of this process still carries the tail untouched (cmd only
# rewrites its own metacharacters), so operands are cut from it: everything
# after the script path, then the verb and the first operand as
# whitespace-delimited words, then the rest as ONE spec with a single
# surrounding quote pair removed (what PowerShell adds around an argument that
# contains spaces). Returns $null when the raw line cannot be found (the
# script run some other way), and the caller falls back to $args.
#
# The line comes from Win32 GetCommandLineW: [Environment]::CommandLine is
# rebuilt from the already-parsed argv on both editions (pwsh 7 even
# reports pwsh.dll as argv[0]) and has lost the quotes too.
function Get-RawCommandLine {
    if (-not ("MagerieNative.Kernel32" -as [type])) {
        Add-Type -Namespace MagerieNative -Name Kernel32 -MemberDefinition '[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr GetCommandLineW();'
    }
    return [Runtime.InteropServices.Marshal]::PtrToStringUni([MagerieNative.Kernel32]::GetCommandLineW())
}

function Get-RawOperands {
    $line = Get-RawCommandLine
    if (-not $line) { return $null }
    $me = $PSCommandPath
    if (-not $me) { return $null }
    $i = $line.IndexOf($me, [StringComparison]::OrdinalIgnoreCase)
    if ($i -lt 0) { return $null }
    $tail = $line.Substring($i + $me.Length)
    if ($tail.StartsWith('"')) { $tail = $tail.Substring(1) }
    $tail = $tail.Trim()
    # Global options before the verb (--target / -t / -i / --instance, with a
    # space or =; a quoted name may hold spaces).
    while ($true) {
        $g = [regex]::Match($tail, '^(?:(?:-t|-i|--target|--instance|--host)\s+(?:"[^"]*"|[^\s"]+)|(?:--target|--instance|--host)=(?:"[^"]*"|[^\s"]+))\s*')
        if (-not $g.Success -or $g.Length -eq 0) { break }
        $tail = $tail.Substring($g.Length)
    }
    # The long forms after it, lifted out as the parse above does.
    $tail = [regex]::Replace($tail, '(?:^|\s+)(?:--target|--instance|--host)(?:\s+|=)(?:"[^"]*"|[^\s"]+)', '').Trim()
    $pattern = '^(\S+)(?:\s+(\S+))?(?:\s+(.*))?' + '$'
    $m = [regex]::Match($tail, $pattern, [Text.RegularExpressions.RegexOptions]::Singleline)
    if (-not $m.Success) { return $null }
    $spec = $m.Groups[3].Value.Trim()
    if ($spec.Length -ge 2 -and $spec.StartsWith('"') -and $spec.EndsWith('"')) { $spec = $spec.Substring(1, $spec.Length - 2) }
    return @{ verb = $m.Groups[1].Value; first = $m.Groups[2].Value; spec = $spec }
}

# JSON string escaping: backslash, double quote, and every control character
# (\n \r \t by name, the rest as \u00XX), so `ui type <id> "<text with a
# newline or tab>"` sends valid JSON (#694). A newline cannot reach this
# script THROUGH magerie.cmd (cmd ends a batch file's command line at one); a
# tab can, and a newline can when the launcher is run directly.
function Json-String([string]$s) {
    $sb = New-Object Text.StringBuilder
    [void]$sb.Append([char]34)
    foreach ($ch in $s.ToCharArray()) {
        $code = [int]$ch
        if ($code -eq 92) { [void]$sb.Append("\\") }
        elseif ($code -eq 34) { [void]$sb.Append('\"') }
        elseif ($code -eq 10) { [void]$sb.Append("\n") }
        elseif ($code -eq 13) { [void]$sb.Append("\r") }
        elseif ($code -eq 9) { [void]$sb.Append("\t") }
        elseif ($code -lt 32) { [void]$sb.Append("\u" + $code.ToString("x4")) }
        else { [void]$sb.Append($ch) }
    }
    [void]$sb.Append([char]34)
    return $sb.ToString()
}

# Both harnesses hand the headers helper to a shell. On Windows that shell is
# cmd.exe (Claude Code runs `cmd.exe /d /s /c ""<helper>""`, measured), and
# cmd quotes a path with spaces with DOUBLE quotes; the POSIX launcher's
# single quotes would be taken literally here.
function Get-HelperCommand {
    return '"' + $env:MAGERIE_MCP_HELPER + '"'
}

# A path the app can use: absolute, from this shell's directory.
function Get-AbsPath([string]$p) {
    if ($p.StartsWith("~\") -or $p.StartsWith("~/")) { $p = Join-Path $env:USERPROFILE $p.Substring(2) }
    if ([IO.Path]::IsPathRooted($p)) { return [IO.Path]::GetFullPath($p) }
    return [IO.Path]::GetFullPath([IO.Path]::Combine((Get-Location).ProviderPath, $p))
}

# A number argument, or exit 2 naming the flag.
function Assert-Number([string]$Flag, [string]$Value) {
    if ($Value -notmatch '^[0-9]+(\.[0-9]+)?$') { Fail "$Flag needs a number, not '$Value'" 2 }
}

# The live Magerie processes' runtime files, as hashtables.
function Get-LiveRuntimeFiles {
    $dir = Join-Path (Get-AgentDir) "run"
    $all = @()
    if (Test-Path -LiteralPath $dir) {
        foreach ($file in Get-ChildItem -LiteralPath $dir -Filter "*.info" -File -ErrorAction SilentlyContinue) {
            $f = Read-RuntimeFile $file.FullName
            if (Test-LiveMagerie ([string]$f["pid"])) { $all += , $f }
        }
    }
    return , $all
}

# A board that took stop's quit, waited for by its own doing (#1286): its
# runtime file gone, which it removes as it exits, and nothing listening on
# its agent server's port. Not by its pid: a pid outlives its process, and
# Windows may hand it to any other. True when it went within $Seconds. A
# loopback connect to a listening port is made at once, while a refused one
# takes about 2 s on Windows (its SYN retries), so a connect not made within
# 500 ms reads as nothing listening.
function Wait-BoardGone([string]$Url, [string]$InfoPath, [double]$Seconds) {
    $uri = $null
    if (-not [Uri]::TryCreate($Url, [UriKind]::Absolute, [ref]$uri)) { return $false }
    $until = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $until) {
        if (-not (Test-Path -LiteralPath $InfoPath)) {
            $tcp = New-Object Net.Sockets.TcpClient
            $listening = $false
            try { $listening = $tcp.ConnectAsync($uri.Host, $uri.Port).Wait(500) -and $tcp.Connected } catch { } finally { $tcp.Close() }
            if (-not $listening) { return $true }
        }
        Start-Sleep -Milliseconds 100
    }
    return $false
}

# The end of a headless app this script started (Start-Child): its pipe
# closes, so it quits, or ends itself 15 s on if the quit does not finish
# (--parent-pipe); then this waits for it by the process handle it holds. The
# app bounds the wait, as the Mac's `wait` on its own child. In slices, so
# Ctrl+C still ends it.
function Wait-Child($Child) {
    $Child.ClosePipe()
    while (-not $Child.Exited(200)) { }
}

# The app binary for `start`: MAGERIE_APP (Magerie.exe or its folder), else
# the app whose Resources\bin holds this script, else the default install.
function Get-AppBinary {
    if ($env:MAGERIE_APP) {
        $b = $env:MAGERIE_APP
        if (Test-Path -LiteralPath $b -PathType Container) { $b = Join-Path $b "Magerie.exe" }
        if (Test-Path -LiteralPath $b -PathType Leaf) { return $b }
        return $null
    }
    $b = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) "Magerie.exe"
    if (Test-Path -LiteralPath $b -PathType Leaf) { return $b }
    if ($env:LOCALAPPDATA) {
        $b = Join-Path $env:LOCALAPPDATA "Magerie\current\Magerie.exe"
        if (Test-Path -LiteralPath $b -PathType Leaf) { return $b }
    }
    return $null
}

# Starts the headless app as this script's own child (#1286): its stdin is
# the read end of a pipe whose write end this script holds, and this script
# holds its process handle. The pipe closing (Wait-Child, or this script
# exiting, crashing or being ended) quits the app, and a quit not finished
# 15 s later ends it (--parent-pipe, WindowsHeadlessHost.cpp WatchParent). So
# the app is held by its pipe and waited for by its handle, and no pid is ever
# signalled: a pid outlives its process, and Windows may hand it to any other.
# Like the Mac's `setsid`, the app runs in its own process group and out of
# this shell's job when the job allows it (an agent's one-shot shell ends its
# job's processes with it; start detaches the app, so it outlives this
# script). Start-Process cannot do this: with a redirect it inherits EVERY
# inheritable handle, so a caller reading this script's stdout through a pipe
# would wait on the app for as long as it runs. Here only the pipe's read end
# and the two log files are inherited (PROC_THREAD_ATTRIBUTE_HANDLE_LIST), and
# the write end is never inheritable, so no other child of this script holds
# the pipe open.
function Start-Child([string]$Exe, [string]$CommandLine, [string]$ErrPath, [string]$OutPath) {
    if (-not ("MagerieNative.Child" -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
namespace MagerieNative {
public sealed class Child {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO {
        public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct STARTUPINFOEX { public STARTUPINFO StartupInfo; public IntPtr lpAttributeList; }
    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
    [StructLayout(LayoutKind.Sequential)]
    struct SECURITY_ATTRIBUTES { public int nLength; public IntPtr lpSecurityDescriptor; public int bInheritHandle; }
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessW(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags,
                                      IntPtr env, string cwd, ref STARTUPINFOEX si, out PROCESS_INFORMATION pi);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attr, IntPtr value, IntPtr size,
                                                 IntPtr prev, IntPtr retSize);
    [DllImport("kernel32.dll")]
    static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateFileW(string name, uint access, uint share, ref SECURITY_ATTRIBUTES sa, uint disp,
                                     uint attrs, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CreatePipe(out IntPtr read, out IntPtr write, ref SECURITY_ATTRIBUTES sa, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetHandleInformation(IntPtr h, uint mask, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool WriteFile(IntPtr h, byte[] buf, uint count, out uint written, IntPtr overlapped);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr h, uint ms);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr h);

    IntPtr _process, _pipe;
    readonly int _id;
    Child(IntPtr process, IntPtr pipe, int id) { _process = process; _pipe = pipe; _id = id; }

    public int Id { get { return _id; } }

    // True once the process has ended, waiting up to ms for it.
    public bool Exited(int ms) { return _process == IntPtr.Zero || WaitForSingleObject(_process, (uint)ms) == 0; }

    // A line to the app on its pipe (detach); false once the app has gone (a
    // write to a pipe nobody reads fails; Windows sends no signal for it).
    public bool Tell(string line) {
        if (_pipe == IntPtr.Zero) return false;
        byte[] b = Encoding.UTF8.GetBytes(line + "\n");
        uint n;
        return WriteFile(_pipe, b, (uint)b.Length, out n, IntPtr.Zero) && n == b.Length;
    }

    // This end of the pipe closed: the app quits, or ends itself 15 s on.
    public void ClosePipe() { if (_pipe != IntPtr.Zero) { CloseHandle(_pipe); _pipe = IntPtr.Zero; } }

    // Let go (start, after detach): the pipe and the process handle closed,
    // the app left running.
    public void Release() {
        ClosePipe();
        if (_process != IntPtr.Zero) { CloseHandle(_process); _process = IntPtr.Zero; }
    }

    static IntPtr OpenLog(string path) {
        SECURITY_ATTRIBUTES sa = new SECURITY_ATTRIBUTES();
        sa.nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES));
        sa.bInheritHandle = 1;
        // GENERIC_WRITE, CREATE_ALWAYS.
        IntPtr h = CreateFileW(path, 0x40000000u, 3, ref sa, 2u, 0x80, IntPtr.Zero);
        if (h == new IntPtr(-1)) throw new Win32Exception(Marshal.GetLastWin32Error(), path);
        return h;
    }

    public static Child Start(string exe, string commandLine, string errPath, string outPath) {
        SECURITY_ATTRIBUTES sa = new SECURITY_ATTRIBUTES();
        sa.nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES));
        IntPtr hRead, hWrite;
        // Neither end inheritable, then the read end alone made so: the
        // write end is never inheritable, not even for a moment.
        if (!CreatePipe(out hRead, out hWrite, ref sa, 0)) throw new Win32Exception(Marshal.GetLastWin32Error(), "CreatePipe");
        IntPtr hOut = IntPtr.Zero, hErr = IntPtr.Zero, list = IntPtr.Zero, handles = IntPtr.Zero;
        bool started = false;
        try {
            // HANDLE_FLAG_INHERIT.
            if (!SetHandleInformation(hRead, 1, 1)) throw new Win32Exception(Marshal.GetLastWin32Error(), "SetHandleInformation");
            hOut = OpenLog(outPath);
            hErr = OpenLog(errPath);
            IntPtr size = IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
            list = Marshal.AllocHGlobal(size);
            if (!InitializeProcThreadAttributeList(list, 1, 0, ref size)) throw new Win32Exception();
            handles = Marshal.AllocHGlobal(IntPtr.Size * 3);
            Marshal.WriteIntPtr(handles, 0, hRead);
            Marshal.WriteIntPtr(handles, IntPtr.Size, hOut);
            Marshal.WriteIntPtr(handles, IntPtr.Size * 2, hErr);
            // PROC_THREAD_ATTRIBUTE_HANDLE_LIST.
            if (!UpdateProcThreadAttribute(list, 0, new IntPtr(0x20002), handles, new IntPtr(IntPtr.Size * 3), IntPtr.Zero, IntPtr.Zero))
                throw new Win32Exception();
            STARTUPINFOEX si = new STARTUPINFOEX();
            si.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
            si.StartupInfo.dwFlags = 0x100;   // STARTF_USESTDHANDLES
            si.StartupInfo.hStdInput = hRead;
            si.StartupInfo.hStdOutput = hOut;
            si.StartupInfo.hStdError = hErr;
            si.lpAttributeList = list;
            // EXTENDED_STARTUPINFO_PRESENT | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW, first with
            // CREATE_BREAKAWAY_FROM_JOB; a job that forbids breaking away refuses it, and then the app
            // stays in the job (it still holds none of this shell's handles).
            uint flags = 0x00080000u | 0x00000200u | 0x08000000u;
            PROCESS_INFORMATION pi;
            bool ok = CreateProcessW(exe, new StringBuilder(commandLine), IntPtr.Zero, IntPtr.Zero, true,
                                     flags | 0x01000000u, IntPtr.Zero, null, ref si, out pi);
            if (!ok && Marshal.GetLastWin32Error() == 5)
                ok = CreateProcessW(exe, new StringBuilder(commandLine), IntPtr.Zero, IntPtr.Zero, true,
                                    flags, IntPtr.Zero, null, ref si, out pi);
            if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error(), exe);
            CloseHandle(pi.hThread);
            started = true;
            return new Child(pi.hProcess, hWrite, pi.dwProcessId);
        } finally {
            if (list != IntPtr.Zero) { DeleteProcThreadAttributeList(list); Marshal.FreeHGlobal(list); }
            if (handles != IntPtr.Zero) Marshal.FreeHGlobal(handles);
            CloseHandle(hRead);
            if (hOut != IntPtr.Zero) CloseHandle(hOut);
            if (hErr != IntPtr.Zero) CloseHandle(hErr);
            if (!started) CloseHandle(hWrite);
        }
    }
}
}
'@
    }
    return [MagerieNative.Child]::Start($Exe, $CommandLine, $ErrPath, $OutPath)
}

# A headless Magerie as this script's own child (Start-Child), up when this
# returns. Returns the facts as a hashtable (name, pid, port, url, log, and
# child, the held app: its pipe and its process handle); the caller prints
# them, and ends the app (Wait-Child) or lets it go (start).
# --window (start only): a window of the session's own for the person to work
# in beside it (--agent-window, docs/agent-edit-session.md); a .glb opens as a
# Mesh node (the caller imports it: glb in the facts).
function Start-Headless([string[]]$Argv) {
    $file = ""; $name = ""; $viewport = ""; $scale = ""; $window = $false; $light = $false
    $i = 0
    while ($i -lt $Argv.Count) {
        $a = [string]$Argv[$i]
        if ($a -eq "--window") { $window = $true; $i++; continue }
        if ($a -eq "--light") { $light = $true; $i++; continue }
        if ($a -eq "--scale") { if ($i + 1 -ge $Argv.Count) { Fail "--scale needs 1 to 4" 2 }; $scale = [string]$Argv[$i + 1]; $i += 2; continue }
        if ($a.StartsWith("--scale=")) { $scale = $a.Substring(8); $i++; continue }
        if ($a -eq "--name") { if ($i + 1 -ge $Argv.Count) { Fail "--name needs a name" 2 }; $name = [string]$Argv[$i + 1]; $i += 2; continue }
        if ($a.StartsWith("--name=")) { $name = $a.Substring(7); $i++; continue }
        if ($a -eq "--viewport") { if ($i + 1 -ge $Argv.Count) { Fail "--viewport needs WxH, such as 1280x800" 2 }; $viewport = [string]$Argv[$i + 1]; $i += 2; continue }
        if ($a.StartsWith("--viewport=")) { $viewport = $a.Substring(11); $i++; continue }
        if ($a.StartsWith("-")) { Fail "start: unknown option $a (try: magerie help)" 2 }
        if ($file) { Fail "start opens one document" 2 }
        $file = Get-AbsPath $a
        $i++
    }
    $glb = ""
    if ($window -and $light) { Fail "start --window takes no --light: a window draws on the graphics card" 2 }
    if ($window) {
        if ($viewport -or $scale) { Fail "start --window takes no --viewport or --scale: the window is the person's to size" 2 }
        if ($file -and $file -match '\.glb$') { $glb = $file; $file = "" }
        elseif ($file -and $file -notmatch '\.mage$') { Fail "start --window opens a .mage or a .glb" 2 }
        # A window always has a name: the session drives it by name, and its
        # crash backups are kept under it.
        if (-not $name) {
            $stem = [IO.Path]::GetFileNameWithoutExtension($(if ($glb) { $glb } elseif ($file) { $file } else { "agent-window" }))
            $name = ($stem -replace '[^A-Za-z0-9_-]', '-')
            if ($name.Length -gt 36) { $name = $name.Substring(0, 36) }
            if ($name -match '^[0-9-]*$') { $name = "w-" + $name }
            $base = $name; $n = 2
            $taken = @((Get-LiveRuntimeFiles) | ForEach-Object { [string]$_["name"] })
            while ($taken -contains $name) { $name = $base + "-" + $n; $n++ }
        }
    }
    if ($name) {
        if ($name -notmatch '^[A-Za-z0-9_-]{1,40}$') { Fail "a name is letters, digits, - and _ only (up to 40)" 2 }
        if ($name -match '^[0-9]+$') { Fail "a name needs a letter, so it never reads as a pid" 2 }
        foreach ($f in (Get-LiveRuntimeFiles)) {
            if ([string]$f["name"] -eq $name) { Fail "a Magerie named $name is already running (pid $($f["pid"])). Pick another name, or drive it with: magerie --target $name board" 2 }
        }
    }
    if ($viewport -and $viewport -notmatch '^[0-9]+x[0-9]+$') { Fail "--viewport is WxH, such as 1280x800" 2 }
    if ($scale -and @("1", "2", "3", "4", "1.5", "2.5", "3.5") -notcontains $scale) { Fail "--scale is 1 to 4, such as 2" 2 }
    if ($file -and -not (Test-Path -LiteralPath $file -PathType Leaf)) { Fail "No file at $file" 2 }
    $exe = Get-AppBinary
    if (-not $exe) { Fail "could not find Magerie.exe: set MAGERIE_APP to its path." 3 }

    $stem = Join-Path ([IO.Path]::GetTempPath()) ($(if ($window) { "magerie-window-" } else { "magerie-headless-" }) + [guid]::NewGuid().ToString("N").Substring(0, 8))
    $log = "$stem.log"
    # @() round the if: one item would come back a string, and += would glue to it.
    $argList = @(if ($window) { "--agent-window" } else { "--headless"; "--parent-pipe" })
    if ($name) { $argList += "--name=$name" }
    if ($viewport) { $argList += "--viewport=$viewport" }
    if ($scale) { $argList += "--scale=$scale" }
    if ($light) { $argList += "--light" }
    if ($file) { $argList += ('"' + $file + '"') }
    # The child gets none of this shell's Magerie connection: a headless app
    # started from a Terminal node is its own, not that node's app. Its agent
    # server starts at port 7970 (MAGERIE_HEADLESS_PORT), the next free one up.
    $keep = @{}
    foreach ($k in @("MAGERIE_MCP_URL", "MAGERIE_MCP_HELPER", "MAGERIE_MCP_PID", "MAGERIE_MCP_WINDOW", "MAGERIE_MCP_SHELL_TOKEN", "MAGERIE_TERMINAL_ID", "MAGERIE_INSTANCE", "MAGERIE_TARGET", "MAGERIE_INSTANCE_OWNER", "MAGERIE_MCP_PORT", "MAGERIE_STDERR_TO_CONSOLE")) {
        $keep[$k] = [Environment]::GetEnvironmentVariable($k)
        [Environment]::SetEnvironmentVariable($k, $null)
    }
    # magerie list marks it "yours" in this session.
    if ($script:Session) { [Environment]::SetEnvironmentVariable("MAGERIE_INSTANCE_OWNER", $script:Session) }
    $port = "7970"
    if ($env:MAGERIE_HEADLESS_PORT) { $port = $env:MAGERIE_HEADLESS_PORT }
    [Environment]::SetEnvironmentVariable("MAGERIE_MCP_PORT", $port)
    $child = $null
    try {
        $child = Start-Child $exe (('"' + $exe + '" ') + ($argList -join " ")) $log "$stem.out.log"
    } catch {
        Fail "could not start $exe ($($_.Exception.GetBaseException().Message))" 3
    } finally {
        foreach ($k in $keep.Keys) { [Environment]::SetEnvironmentVariable($k, $keep[$k]) }
    }
    $hp = [string]$child.Id
    $secs = Get-Seconds "MAGERIE_START_SECONDS" 60
    $until = (Get-Date).AddSeconds($secs)
    $info = Join-Path (Join-Path (Get-AgentDir) "run") ($hp + ".info")
    if ($PSVersionTable.PSVersion.Major -lt 6) { Add-Type -AssemblyName System.Net.Http }
    $url = ""
    while ($true) {
        if ($child.Exited(0)) {
            [Console]::Error.WriteLine("magerie: Magerie stopped while starting. The end of its log, ${log}:")
            Get-Content -LiteralPath $log -Tail 15 -ErrorAction SilentlyContinue | ForEach-Object { [Console]::Error.WriteLine($_) }
            exit 3
        }
        if (Test-Path -LiteralPath $info) {
            $f = Read-RuntimeFile $info
            if ($f["server"] -eq "on" -and $f["url"]) {
                $url = $f["url"]
                $probe = New-LoopbackClient 2
                $up = $false
                try { $probe.GetAsync(($url -replace '/mcp$', '') + "/").GetAwaiter().GetResult().Dispose(); $up = $true } catch { } finally { $probe.Dispose() }
                if ($up) { break }
            }
        }
        if ((Get-Date) -gt $until) {
            # Its pipe closes: it quits, or ends itself 15 s on. A window has
            # no pipe and is never signalled (#1286): it is left to close there.
            $child.ClosePipe()
            if ($window) { Fail "Magerie did not come up within $secs s; its window (pid $($child.Id)) is left as it is: close it there. Its log: $log" 3 }
            Fail "Magerie did not come up within $secs s, so it was stopped. Its log: $log" 3
        }
        Start-Sleep -Milliseconds 100
    }
    $f = Read-RuntimeFile $info
    # Its own log from here on (`magerie logs`); the start-up log holds what
    # it printed before that.
    $runlog = [string]$f["log"]
    if (-not $runlog) { $runlog = $log }
    return @{ name = $name; pid = $hp; port = [string]$f["port"]; url = $url; log = $runlog; child = $child; window = $window; glb = $glb }
}

function Write-Facts($facts) {
    Write-Output ("name=" + $facts.name)
    Write-Output ("pid=" + $facts.pid)
    Write-Output ("port=" + $facts.port)
    Write-Output ("url=" + $facts.url)
    Write-Output ("log=" + $facts.log)
}

# magerie run: a build script through run_script. With no instance named, on
# a headless Magerie of its own that is stopped when the script has answered.
function Invoke-Run([string[]]$Argv) {
    $file = ""; $out = ""; $scriptArgs = @(); $light = $false
    $i = 0
    while ($i -lt $Argv.Count) {
        $a = [string]$Argv[$i]
        if ($a -eq "--types") {
            $types = Join-Path $PSScriptRoot "magerie-run.d.ts"
            if (-not (Test-Path -LiteralPath $types)) { Fail "the script types are missing beside $PSCommandPath" 1 }
            Write-Stdout ([IO.File]::ReadAllBytes($types))
            exit 0
        }
        if ($a -eq "--help" -or $a -eq "-h") {
            $recipe = Join-Path $PSScriptRoot "magerie-run-recipe.txt"
            if (-not (Test-Path -LiteralPath $recipe)) { Fail "the run recipe is missing beside $PSCommandPath" 1 }
            Write-Stdout ([IO.File]::ReadAllBytes($recipe))
            exit 0
        }
        if ($a -eq "-o") { if ($i + 1 -ge $Argv.Count) { Fail "-o needs a file, such as -o crate.mage" 2 }; $out = Get-AbsPath ([string]$Argv[$i + 1]); $i += 2; continue }
        if ($a -eq "--") { if ($i + 1 -lt $Argv.Count) { $scriptArgs = @($Argv[($i + 1)..($Argv.Count - 1)]) }; break }
        # --light: the run's own Magerie draws on the CPU (WARP), off the graphics card.
        if ($a -eq "--light") { $light = $true; $i++; continue }
        if ($a.StartsWith("-")) { Fail "run: unknown option $a (script arguments go after --)" 2 }
        if ($file) { Fail "run takes one script (its arguments go after --)" 2 }
        $file = Get-AbsPath $a
        $typed = $a
        $i++
    }
    if (-not $file) { Fail "run needs a script: magerie run build.js (magerie run --types prints its API)" 2 }
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { Fail "No file at $file" 2 }
    $source = [IO.File]::ReadAllText($file, [Text.Encoding]::UTF8).TrimStart([char]0xFEFF)
    $argJson = @($scriptArgs | ForEach-Object { Json-String ([string]$_) }) -join ","
    $body = '{"op":"call","tool":"run_script","args":{"source":' + (Json-String $source) +
        ',"name":' + (Json-String ([IO.Path]::GetFileName($file))) +
        ',"dir":' + (Json-String ([IO.Path]::GetDirectoryName($file))) +
        ',"args":[' + $argJson + ']'
    if ($out) { $body += ',"saveTo":' + (Json-String $out) }
    $body += '}}'
    if ($script:Instance) {
        if ($light) { Fail "run --light starts a Magerie of its own, off the graphics card: it takes no --target" 2 }
        exit (Invoke-CliCode $body)
    }

    $facts = Start-Headless @(if ($light) { "--light" })
    $script:Instance = $facts.pid
    $rc = 1
    try {
        $rc = Invoke-CliCode $body
    } finally {
        # Its board was this run's alone: quit without saving (-o saved it
        # already). Then its pipe closes, which quits it too if quit_app
        # could not, and ends it 15 s on if the quit does not finish: wait for
        # this script's own child (#1286). Killed or interrupted, this script
        # closes the pipe by exiting, and the app goes the same way.
        # -Quiet: the run's own call said which board it acted on; the quit
        # saying it again doubled the line (the PC, 2 Dec 2026).
        try { [void](Invoke-CliCode '{"op":"call","tool":"quit_app","args":{"save":false,"discard":true}}' -Capture -Quiet) } catch { }
        Wait-Child $facts.child
    }
    # Another board open: it did not change, and how to run on it.
    & (Get-RouteExe) off-board --self ([string]$facts.pid) --script $typed --exit ([string]$rc)
    exit $rc
}

# magerie list: every running Magerie, from the runtime files.
# Global options, before the command. -i / --instance and MAGERIE_INSTANCE
# are the older names of --target / MAGERIE_TARGET. After the command, the
# long forms are lifted out too (an agent writes "import x.png --target
# Foobar"), up to a "--"; claude and codex pass their arguments on untouched.
$script:Instance = $env:MAGERIE_TARGET
if (-not $script:Instance) { $script:Instance = $env:MAGERIE_INSTANCE }
$script:Session = $env:MAGERIE_SESSION
if (-not $script:Session) { $script:Session = $env:CLAUDE_CODE_SESSION_ID }
$script:TargetPid = ""
$script:TargetId = ""
$script:TargetKind = ""
$script:TargetAgent = ""
$script:How = ""
$script:Open = ""
$script:BoardFound = $false
$script:RemoteHost = $env:MAGERIE_HOST
$script:HostFile = ""
$script:HostOut = ""
$script:HostJson = $false
$all = @($args)
while ($all.Count -gt 0) {
    $g = [string]$all[0]
    if ($g -eq "--host") {
        if ($all.Count -lt 2 -or -not [string]$all[1]) { Fail "--host needs a machine ssh reaches (a Host in ~/.ssh/config, or user@machine)" 2 }
        $script:RemoteHost = [string]$all[1]
        $all = @($all | Select-Object -Skip 2)
        continue
    }
    if ($g.StartsWith("--host=")) { $script:RemoteHost = $g.Substring(7); $all = @($all | Select-Object -Skip 1); continue }
    if ($g -eq "-t" -or $g -eq "--target" -or $g -eq "-i" -or $g -eq "--instance") {
        if ($all.Count -lt 2 -or -not [string]$all[1]) { Fail "$g needs a board name or an id (magerie list shows them)" 2 }
        $script:Instance = [string]$all[1]
        $all = @($all | Select-Object -Skip 2)
        continue
    }
    if ($g.StartsWith("--target=")) { $script:Instance = $g.Substring(9); $all = @($all | Select-Object -Skip 1); continue }
    if ($g.StartsWith("--instance=")) { $script:Instance = $g.Substring(11); $all = @($all | Select-Object -Skip 1); continue }
    break
}

$verb = ""
$rest = @()
if ($all.Count -gt 0) { $verb = [string]$all[0] }
if ($all.Count -gt 1) { $rest = @($all[1..($all.Count - 1)]) }
# `__agent claude|codex`: the claude / codex a person types in a Terminal
# node (bin\agents, shims only that shell has on PATH). The same verb, with
# the plain command when there is no board (Invoke-AgentOrPlain).
$script:FromShim = $false
if ($verb -eq "__agent" -and $rest.Count -gt 0) {
    $script:FromShim = $true
    $verb = [string]$rest[0]
    $rest = @($rest | Select-Object -Skip 1)
}
if (@("claude", "codex") -notcontains $verb) {
    $kept = New-Object System.Collections.Generic.List[object]
    $lift = $true
    for ($i = 0; $i -lt $rest.Count; $i++) {
        $a = [string]$rest[$i]
        if ($lift) {
            if ($a -eq "--") { $lift = $false }
            elseif ($a -eq "--host" -or $a -eq "--target" -or $a -eq "--instance") {
                if ($i + 1 -ge $rest.Count -or -not [string]$rest[$i + 1]) { Fail "$a needs a value" 2 }
                if ($a -eq "--host") { $script:RemoteHost = [string]$rest[$i + 1] } else { $script:Instance = [string]$rest[$i + 1] }
                $i++
                continue
            }
            elseif ($a.StartsWith("--host=")) { $script:RemoteHost = $a.Substring(7); continue }
            elseif ($a.StartsWith("--target=")) { $script:Instance = $a.Substring(9); continue }
            elseif ($a.StartsWith("--instance=")) { $script:Instance = $a.Substring(11); continue }
        }
        $kept.Add($rest[$i])
    }
    $rest = @($kept.ToArray())
}
if ($script:RemoteHost -and @("list", "board", "rename", "import", "picture", "mesh", "wait", "tools", "resources", "read", "call", "ui", "logs", "", "help", "-h", "--help") -notcontains $verb) {
    Fail "$verb does not run over --host yet: run it on $($script:RemoteHost) itself, or here without --host" 2
}

switch ($verb) {
    "claude" {
        $real = Get-RealAgent "claude" "Install Claude Code: https://code.claude.com"
        Invoke-AgentOrPlain "claude" $real $rest
        Assert-Board
        $config = @{
            mcpServers = @{
                magerie = @{
                    type = "http"
                    url = $env:MAGERIE_MCP_URL
                    headersHelper = (Get-HelperCommand)
                }
            }
        } | ConvertTo-Json -Compress -Depth 5
        # --mcp-config takes a path as well as inline JSON. A file sidesteps
        # every quoting layer between here and the harness (pwsh argument
        # passing, an npm .cmd shim's %*, the CRT parser); it holds the URL
        # and the helper PATH only, never the token, and lives for exactly
        # this run. No --strict-mcp-config: the user's own servers stay.
        $tmp = Join-Path ([IO.Path]::GetTempPath()) ("magerie-mcp-" + [guid]::NewGuid().ToString("N") + ".json")
        [IO.File]::WriteAllText($tmp, $config, [Text.UTF8Encoding]::new($false))
        try {
            # The name is Connect's too (`mcp add-json magerie`): this entry
            # replaces that one for the run, so one magerie server, this board's.
            & $real --mcp-config $tmp @rest
            $code = $LASTEXITCODE
        } finally {
            Remove-Item -LiteralPath $tmp -ErrorAction SilentlyContinue
        }
        exit $code
    }
    "codex" {
        $real = Get-RealAgent "codex" "Install Codex CLI: https://github.com/openai/codex"
        Invoke-AgentOrPlain "codex" $real $rest
        Assert-Board
        $bs = [string][char]92
        # Connect's [mcp_servers.magerie] holds just these two keys, so they
        # replace it; a table the person wrote keeps any other keys.
        # Codex runs the helper with a scrubbed environment (about 20 system
        # variables, no MAGERIE_*), so a Terminal shell's own credential never
        # reaches it: bearer_token_env_var reads it from codex's environment
        # instead, and the helper, told --bearer-env, adds nothing. A helper
        # that fails ends the connection before the bearer is used, and an
        # empty one is a config error (measured, Codex 0.173).
        $helperCmd = Get-HelperCommand
        $bearer = @()
        if ($env:MAGERIE_MCP_SHELL_TOKEN) {
            $helperCmd += " --bearer-env"
            $bearer = @("-c", 'mcp_servers.magerie.bearer_token_env_var="MAGERIE_MCP_SHELL_TOKEN"')
        }
        # A TOML string: backslashes too, or a path's \a and \R are invalid
        # escapes, codex takes the raw text, and the helper never runs.
        $helper = $helperCmd.Replace($bs, $bs + $bs).Replace('"', $bs + '"')
        & $real `
            -c ('mcp_servers.magerie.url="' + $env:MAGERIE_MCP_URL + '"') `
            -c ('mcp_servers.magerie.http_headers_helper="' + $helper + '"') `
            @bearer @rest
        exit $LASTEXITCODE
    }
    "start" {
        $facts = Start-Headless $rest
        # It outlives this script: told to stop watching its pipe, then let
        # go. A write after the app went fails here, and is not an error.
        [void]$facts.child.Tell("detach")
        $facts.child.Release()
        $target = $facts.name; if (-not $target) { $target = $facts.pid }
        if ($facts.glb) {
            # The model as a Mesh node named for its file, framed.
            $script:Instance = $target
            $label = [IO.Path]::GetFileNameWithoutExtension($facts.glb)
            $rc = Invoke-CliCode ('{"op":"call","tool":"graph_action","args":{"actions":[{"action":"addNode","type":"mesh","position":{"x":0,"y":0},"label":' + (Json-String $label) + '},{"action":"zoomToFit","nodeIds":["$0"]}]}}') -Capture
            $node = ([regex]::Match([string]$script:CliBody, '"action"\s*:\s*"addNode"[^}]*"id"\s*:\s*"([^"]+)"')).Groups[1].Value
            if ($rc -ne 0 -or -not $node) { Fail "the window is up ($target), but its Mesh node was refused: $($script:CliBody)" 1 }
            $rc = Invoke-CliCode ('{"op":"call","tool":"mesh","args":{"nodeId":' + (Json-String $node) + ',"ops":[{"op":"import","filePath":' + (Json-String $facts.glb) + '}]}}') -Capture
            if ($rc -ne 0) { Fail "the window is up ($target), but the import was refused: $($script:CliBody)" 1 }
            Write-Facts $facts
            Write-Output ("node=" + $node)
        } else {
            Write-Facts $facts
        }
        if ($facts.window) {
            [Console]::Error.WriteLine("magerie: a Magerie window of yours, $target, is up for the person to work in. Read it: magerie --target $target board. Stop it: magerie --target $target stop --save or --discard")
        } else {
            [Console]::Error.WriteLine("magerie: headless Magerie $target is up. Drive it: magerie --target $target board. Stop it: magerie --target $target stop")
        }
        exit 0
    }
    "list" {
        $json = $false
        foreach ($a in $rest) { if ($a -eq "--json") { $json = $true } else { Fail "list: unknown option $a (--json)" 2 } }
        $listArgs = Get-RouteArgs "list" @{ "session" = $script:Session }
        if ($json) { $listArgs = @("list", "--json") + @($listArgs | Select-Object -Skip 1) }
        if ($script:RemoteHost) { $script:HostJson = $json; exit (Invoke-HostCall "list" "") }
        & (Get-RouteExe) @listArgs
        exit $LASTEXITCODE
    }
    "rename" {
        $name = (@($rest) -join " ").Trim()
        if (-not $name) { Fail "rename needs a name: magerie --target <window> rename Foobar" 2 }
        Invoke-Cli ('{"op":"call","tool":"rename_board","args":{"name":' + (Json-String $name) + '}}')
    }
    "import" {
        # --link: a video plays from its file. --beside <node>: right of that
        # node (its label or id), before and after side by side. --label
        # <words>: the new node's name.
        $link = $false
        $extra = ""
        $labelled = $false
        $given = @()
        for ($i = 0; $i -lt $rest.Count; $i++) {
            $s = [string]$rest[$i]
            if ($s -eq "--link") { $link = $true; continue }
            if ($s -eq "--beside") {
                if ($i + 1 -ge $rest.Count) { Fail "import: --beside needs a node's label or id" 2 }
                $i++; $extra += ',"beside":' + (Json-String ([string]$rest[$i])); continue
            }
            if ($s -eq "--label") {
                if ($i + 1 -ge $rest.Count) { Fail "import: --label needs the words" 2 }
                $i++; $extra += ',"label":' + (Json-String ([string]$rest[$i])); $labelled = $true; continue
            }
            if ($s.StartsWith("-")) { Fail "import: unknown option $s (--link, --beside <node>, --label <words>)" 2 }
            $given += $s
        }
        if ($given.Count -lt 1) { Fail "import needs a file (a picture, a video, a sound, a .glb or a table): magerie --target <window> import .\picture.png .\clip.mp4 .\tone.mp3" 2 }
        # The endings import_images takes as a video (video/media.ts VIDEO_FILE_EXTENSIONS).
        $videoEndings = @(".mp4", ".mov", ".m4v", ".mkv")
        # And as a sound (video/media.ts AUDIO_FILE_EXTENSIONS).
        $soundEndings = @(".mp3", ".m4a", ".wav", ".aac")
        $images = @()
        foreach ($s in $given) {
            if ($s -match '^https?://') {
                if ($link) { Fail "import --link: $s is a web address, which can only be copied into the board. Leave --link out." 2 }
                $images += ('{"url":' + (Json-String $s) + ',"place":"view"' + $extra + '}')
                continue
            }
            $f = Get-AbsPath $s
            if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { Fail "No file at $f" 2 }
            $how = ""
            if ($link -and ($videoEndings -contains [IO.Path]::GetExtension($f))) { $how = ',"video":"link"' }
            $images += ('{"filePath":' + (Json-String $f) + ',"place":"view"' + $how + $extra + '}')
        }
        if ($script:RemoteHost) {
            if ($link) { Fail "import --link plays a video from its file, and with --host the file is on this machine, not the one running Magerie. Leave --link out to copy it into the board." 2 }
            # One file a call: its bytes travel with it. An address goes as it is.
            $rc = 0
            foreach ($s in $given) {
                if ($s -match '^https?://') {
                    $script:HostFile = ""
                    $r = Invoke-CliCode ('{"op":"call","tool":"import_images","args":{"images":[{"url":' + (Json-String $s) + ',"place":"view"' + $extra + '}]}}')
                    if ($rc -eq 0) { $rc = $r }
                    continue
                }
                $f = Get-AbsPath $s
                # The far end renames its copy: a video or a sound keeps this file's name.
                $named = ""
                $ending = [IO.Path]::GetExtension($f)
                if (-not $labelled -and (($videoEndings -contains $ending) -or ($soundEndings -contains $ending))) { $named = ',"label":' + (Json-String ([IO.Path]::GetFileNameWithoutExtension($f))) }
                $script:HostFile = $f
                $r = Invoke-CliCode ('{"op":"call","tool":"import_images","args":{"images":[{"filePath":"@MAGERIE_FILE@","place":"view"' + $named + $extra + '}]}}')
                if ($rc -eq 0) { $rc = $r }
            }
            exit $rc
        }
        Invoke-Cli ('{"op":"call","tool":"import_images","args":{"images":[' + ($images -join ",") + ']}}')
    }
    "run" { Invoke-Run $rest }
    "stop" {
        $save = "false"; $discard = "false"
        foreach ($a in $rest) {
            if ($a -eq "--save") { $save = "true" }
            elseif ($a -eq "--discard") { $discard = "true" }
            else { Fail "stop: unknown option $a (--save or --discard)" 2 }
        }
        Assert-Board
        $rc = Invoke-CliCode ('{"op":"call","tool":"quit_app","args":{"save":' + $save + ',"discard":' + $discard + '}}')
        # The flags answer the unsaved changes of a headless board or of a
        # window a session started (start --window). A person's
        # window refuses stop whatever the flags (they quit it themselves), so
        # offering them there sent agents round in a circle (14 Nov, the PC).
        if ($rc -eq 22 -and $save -eq "false" -and $discard -eq "false" -and ($script:TargetKind -eq "headless" -or $script:TargetAgent -eq "window")) {
            [Console]::Error.WriteLine("magerie: from a shell: magerie stop --save, or magerie stop --discard")
        }
        if ($rc -ne 0) { exit $rc }
        # Gone, not only asked: the reply leaves before the process exits.
        # Waited on the app's own doing, not on its pid (#1286).
        if ($script:TargetPid) {
            $info = Join-Path (Join-Path (Get-AgentDir) "run") ($script:TargetPid + ".info")
            if (-not (Wait-BoardGone $env:MAGERIE_MCP_URL $info 15)) {
                Fail "Magerie ($($script:TargetId)) took the quit but had not finished quitting 15 s on." 1
            }
        }
        exit 0
    }
    "new" {
        $discard = "false"
        foreach ($a in $rest) { if ($a -eq "--discard") { $discard = "true" } else { Fail "new: unknown option $a" 2 } }
        Invoke-Cli ('{"op":"call","tool":"new_document","args":{"discard":' + $discard + '}}')
    }
    "open" {
        $file = ""; $discard = "false"
        foreach ($a in $rest) {
            if ($a -eq "--discard") { $discard = "true" }
            elseif ($a.StartsWith("-")) { Fail "open: unknown option $a" 2 }
            elseif ($file) { Fail "open takes one file" 2 }
            else { $file = Get-AbsPath $a }
        }
        if (-not $file) { Fail "open needs a .mage file" 2 }
        Invoke-Cli ('{"op":"call","tool":"open_document","args":{"filePath":' + (Json-String $file) + ',"discard":' + $discard + '}}')
    }
    "save" {
        if ($rest.Count -gt 0 -and $rest[0]) {
            Invoke-Cli ('{"op":"call","tool":"save_document","args":{"filePath":' + (Json-String (Get-AbsPath ([string]$rest[0]))) + '}}')
        }
        Invoke-Cli '{"op":"call","tool":"save_document","args":{}}'
    }
    "export" {
        if ($rest.Count -lt 2) { Fail "export needs a node id and a file: magerie export <node> <file.png>" 2 }
        Invoke-Cli ('{"op":"call","tool":"export_image","args":{"nodeId":' + (Json-String ([string]$rest[0])) + ',"filePath":' + (Json-String (Get-AbsPath ([string]$rest[1]))) + '}}')
    }
    "logs" {
        $lines = "200"; $kinds = @()
        $i = 0
        while ($i -lt $rest.Count) {
            $a = [string]$rest[$i]
            if ($a -eq "-n" -or $a -eq "--lines") { $v = ""; if ($i + 1 -lt $rest.Count) { $v = [string]$rest[$i + 1] }; Assert-Number $a $v; $lines = $v; $i += 2; continue }
            if ($a -eq "--kind") { if ($i + 1 -ge $rest.Count) { Fail "--kind needs one of stderr, console, tool, dialog" 2 }; $kinds += (Json-String ([string]$rest[$i + 1])); $i += 2; continue }
            Fail "logs: unknown option $a" 2
        }
        $extra = ""
        if ($kinds.Count -gt 0) { $extra = ',"kinds":[' + ($kinds -join ",") + ']' }
        Invoke-Cli ('{"op":"call","tool":"logs","args":{"lines":' + $lines + $extra + '}}')
    }
    "changes" {
        # What happened on the board since a cursor, step by step, and who
        # did it (docs/agent-edit-session.md).
        $fields = @()
        $i = 0
        while ($i -lt $rest.Count) {
            $a = [string]$rest[$i]
            $v = ""; if ($i + 1 -lt $rest.Count) { $v = [string]$rest[$i + 1] }
            if ($a -eq "--since") { if (-not $v) { Fail "--since needs a cursor from an earlier answer" 2 }; $fields += ('"since":' + (Json-String $v)); $i += 2; continue }
            if ($a -eq "--by") { if (@("person", "agent") -notcontains $v) { Fail "--by is person or agent" 2 }; $fields += ('"by":' + (Json-String $v)); $i += 2; continue }
            if ($a -eq "--wait") {
                Assert-Number --wait $v
                if ([double]$v -gt 45) { [Console]::Error.WriteLine("magerie: changes waits at most 45 s a call; run it again with the new cursor."); $v = "45" }
                $fields += ('"wait":' + $v); $i += 2; continue
            }
            Fail "changes: unknown option $a (--since <cursor>, --by person|agent, --wait S)" 2
        }
        Invoke-Cli ('{"op":"call","tool":"changes","args":{' + ($fields -join ",") + '}}')
    }
    "feedback" {
        # A report the person sends from a card (docs/design/feedback-tool.md).
        $first = ""; if ($rest.Count -gt 0) { $first = [string]$rest[0] }
        if ($first -eq "--ticket") {
            if ($rest.Count -lt 2 -or -not [string]$rest[1]) { Fail "--ticket needs the ticket an earlier answer gave" 2 }
            Invoke-Cli ('{"op":"call","tool":"feedback","args":{"ticket":' + (Json-String ([string]$rest[1])) + '}}')
            break
        }
        if (@("bug", "feature", "suggestion") -notcontains $first) { Fail "usage: magerie feedback bug|feature|suggestion <title> <text|-> [--no-logs], or --ticket <t>" 2 }
        $title = ""; if ($rest.Count -gt 1) { $title = [string]$rest[1] }
        $text = ""; if ($rest.Count -gt 2) { $text = [string]$rest[2] }
        if (-not $title -or -not $text) { Fail "feedback needs a title and the text (- reads the text from stdin)" 2 }
        if ($text -eq "-") { $text = Read-Args "-" }
        $logs = ""
        if ($rest.Count -gt 3) {
            if ([string]$rest[3] -ne "--no-logs") { Fail "feedback: unknown option $($rest[3]) (--no-logs)" 2 }
            $logs = ',"includeLogs":false'
        }
        Invoke-Cli ('{"op":"call","tool":"feedback","args":{"kind":' + (Json-String $first) + ',"title":' + (Json-String $title) + ',"body":' + (Json-String $text) + $logs + '}}')
    }
    "wait" {
        $extra = ""
        $i = 0
        while ($i -lt $rest.Count) {
            $a = [string]$rest[$i]
            if ($a -eq "--timeout") {
                $v = ""; if ($i + 1 -lt $rest.Count) { $v = [string]$rest[$i + 1] }; Assert-Number --timeout $v
                $t = [double]$v
                if ($t -gt 45) { [Console]::Error.WriteLine("magerie: wait takes at most 45 s a call; run it again for longer."); $v = "45" }
                $extra = '"timeoutSeconds":' + $v; $i += 2; continue
            }
            Fail "wait: unknown option $a" 2
        }
        if (-not $extra) { $extra = '"timeoutSeconds":45' }
        Invoke-Cli ('{"op":"call","tool":"wait","args":{' + $extra + '}}')
    }
    "voice" {
        # The person's voice note (docs/design/voice-notes.md section 10), as
        # the sh launcher's `voice`: one call waits for a note sent to this
        # listener and prints it; --listen calls back to back until one comes.
        $listen = $false; $leave = $false; $t = ""; $name = ""; $readn = ""; $plain = ""; $track = ""; $at = ""; $over = ""; $frame = ""; $fout = ""
        $i = 0
        while ($i -lt $rest.Count) {
            $a = [string]$rest[$i]
            $v = ""; if ($i + 1 -lt $rest.Count) { $v = [string]$rest[$i + 1] }
            $w = ""; if ($i + 2 -lt $rest.Count) { $w = [string]$rest[$i + 2] }
            if ($a -eq "--listen") { $listen = $true; $i++; continue }
            if ($a -eq "--leave") { $leave = $true; $i++; continue }
            if ($a -eq "--read") { if ($v -notmatch '^[0-9]+(,[0-9]+)*$') { Fail "--read needs a note's number, or several (3,4,5), not '$v'" 2 }; $readn = $v; $i += 2; continue }
            if ($a -eq "--plain") { $plain = ',"plain":true'; $i++; continue }
            if ($a -eq "--track") { if (-not $v) { Fail "--track needs a file (or - for the screen)" 2 }; $track = $v; $i += 2; continue }
            if ($a -eq "--frame") { if (-not $v) { Fail "--frame needs a time: --read N --frame 1:02.50" 2 }; $frame = $v; $i += 2; continue }
            if ($a -eq "--out") { if (-not $v) { Fail "--out needs a file" 2 }; $fout = $v; $i += 2; continue }
            if ($a -eq "--at") { Assert-Number --at $v; if (-not $w) { Fail "--at needs a note and a time: --at N 1:02.50" 2 }; $readn = $v -replace '\..*$', ''; $at = $w; $i += 3; continue }
            if ($a -eq "--over") { Assert-Number --over $v; if (-not $w) { Fail "--over needs a note and a node: --over N <node id or label>" 2 }; $readn = $v -replace '\..*$', ''; $over = $w; $i += 3; continue }
            if ($a -eq "--name") { if (-not $v) { Fail "--name needs a name" 2 }; $name = $v; $i += 2; continue }
            if ($a -eq "--timeout") {
                Assert-Number --timeout $v
                $t = $v -replace '\..*$', ''
                if ([double]$t -gt 45) { [Console]::Error.WriteLine("magerie: voice waits at most 45 s a call; --listen keeps waiting."); $t = "45" }
                $i += 2; continue
            }
            Fail "voice: unknown option $a (--listen, --leave, --read N[,N] [--plain] [--track F] [--frame T [--out F]], --at N T, --over N NODE, --name N, --timeout S)" 2
        }
        if ($readn) {
            $op = '{"op":"voice","read":"' + $readn + '"'
            if ($frame) {
                if ($fout) { $fout = Get-AbsPath $fout }
                exit (Invoke-CliCode ($op + ',"frame":' + (Json-String $frame) + ',"out":' + (Json-String $fout) + '}') -Quiet)
            }
            if ($at) { exit (Invoke-CliCode ($op + ',"at":' + (Json-String $at) + '}') -Quiet) }
            if ($over) { exit (Invoke-CliCode ($op + ',"over":' + (Json-String $over) + '}') -Quiet) }
            if (-not $track) { exit (Invoke-CliCode ($op + $plain + '}') -Quiet) }
            $op += ',"track":true}'
            if ($track -eq "-") { exit (Invoke-CliCode $op -Quiet) }
            $rc = Invoke-CliCode $op -Capture -Quiet
            if ($rc -ne 0) { [Console]::Error.WriteLine($script:CliBody); exit $rc }
            $bytes = [Text.Encoding]::UTF8.GetBytes($script:CliBody + "`n")
            try { [IO.File]::WriteAllBytes((Get-AbsPath $track), $bytes) } catch { Fail "could not write $track" 1 }
            Write-Output "magerie: the track of voice note $readn is in $track ($($bytes.Length) bytes). Read it with a script."
            exit 0
        }
        $here = Split-Path -Leaf (Get-Location).ProviderPath
        if (-not $name) {
            $name = "Shell: $here"
            if ($env:CODEX_THREAD_ID) { $name = "Codex: $here" }
            if ($env:CLAUDECODE) { $name = "Claude Code: $here" }
        }
        # Two agents in one folder have one name: their sessions tell them apart.
        $who = '"name":' + (Json-String $name) + ',"folder":' + (Json-String $here) + ',"session":' + (Json-String "$env:CLAUDE_CODE_SESSION_ID$env:CODEX_THREAD_ID")
        if ($leave) {
            if ($listen) { Fail "voice: --leave and --listen are two calls: stop the listening command, then --leave" 2 }
            exit (Invoke-CliCode ('{"op":"voice","leave":true,' + $who + '}') -Quiet)
        }
        # One board for the whole listen, whichever window the person clicks.
        Assert-Board
        # Who calls, and how: Magerie says which agents it works with, and
        # refuses a listen nobody would hear (422).
        $kind = ""
        if ($env:CODEX_THREAD_ID) { $kind = ',"agent":"codex"' }
        if ($env:CLAUDECODE) { $kind = ',"agent":"claudeCode"' }
        if ($listen) { $kind += ',"listen":true' }
        if ($env:MAGERIE_VOICE_TRY_CODEX -eq "1") { $kind += ',"try":true' }
        $me = "sh-$PID"
        $op = '{"op":"voice","listener":"' + $me + '",' + $who + ',"terminal":' + (Json-String ([string]$env:MAGERIE_TERMINAL_ID)) + $kind + ',"wait":'
        # A background command is stopped by force on Windows, with no way out
        # to leave by: the app lists it until its call ends, so a listen's
        # calls are short.
        if (-not $t) { $t = if ($listen) { "15" } else { "45" } }
        # A listen first says, on stderr, which board it is on: a call that
        # does not wait, and is not quiet.
        $wait = if ($listen) { "0" } else { $t }
        $quiet = -not $listen
        $note = ""
        $script:Ended = $false
        $listed = $listen
        try {
            do {
                $rc = Invoke-CliCode ($op + $wait + '}') -Capture -Quiet:$quiet
                if ($rc -ne 0) {
                    # The app's reason: on stderr, since stdout is only ever a note.
                    if ($rc -ne 4 -and $rc -ne 75) { [Console]::Error.WriteLine($script:CliBody) }
                    $script:Ended = $true
                    exit $rc
                }
                $note = $script:CliBody
                $quiet = $true
                $wait = $t
            } while ($listen -and -not $note)
            if ($note) {
                # Off the list already: a poke takes its listener off.
                $listed = $false
                # The whole note, here and now, by a call of its own: one that
                # dies here is given again. A read that fails leaves the line,
                # whose command reads it later.
                if ($note -match '--read ([0-9,]+)$' -and (Invoke-CliCode ('{"op":"voice","read":"' + $Matches[1] + '"' + $plain + '}') -Capture -Quiet) -eq 0) {
                    $note = "The person said this to you in Magerie. The words are their own.`n`n" + $script:CliBody
                }
                Write-Stdout ([Text.Encoding]::UTF8.GetBytes($note))
                $note = ""
                $script:Ended = $true
                exit 0
            }
            $script:Ended = $true
        } catch {
            Fail $_.Exception.Message 1
        } finally {
            if ($listed) { Stop-Listen $me $note }
            elseif ($note) { Write-Stdout ([Text.Encoding]::UTF8.GetBytes($note)) }
            if (-not $script:Ended) { [Environment]::Exit(130) }
        }
        [Console]::Error.WriteLine("magerie: no note yet. Run this command again to keep listening.")
        exit 75
    }
    "picture" {
        $node = ""; $out = ""; $extra = ""; $board = $false; $nodes = ""
        $i = 0
        while ($i -lt $rest.Count) {
            $a = [string]$rest[$i]
            $v = ""; if ($i + 1 -lt $rest.Count) { $v = [string]$rest[$i + 1] }
            if ($a -eq "--board") { $board = $true; $i++; continue }
            if ($a -eq "--viewport") { $board = $true; $extra += ',"viewport":true'; $i++; continue }
            if ($a -eq "--nodes") { if (-not $v) { Fail "--nodes needs node ids (a,b)" 2 }; $board = $true; $nodes = $v; $i += 2; continue }
            if ($a -eq "-o" -or $a -eq "--out") { if (-not $v) { Fail "-o needs a file" 2 }; $out = Get-AbsPath $v; $i += 2; continue }
            if ($a -eq "--size") { Assert-Number --size $v; $extra += ',"size":' + $v; $i += 2; continue }
            if ($a -eq "--time") { Assert-Number --time $v; $extra += ',"time":' + $v; $i += 2; continue }
            if ($a -eq "--view") { if (-not $v) { Fail "--view needs a view (iso, front, back, left, right, top, bottom, uv)" 2 }; $extra += ',"view":' + (Json-String $v); $i += 2; continue }
            if ($a -eq "--wire") { $extra += ',"wire":true'; $i++; continue }
            if ($a -eq "--checker") { $extra += ',"checker":true'; $i++; continue }
            if ($a -eq "--clip") { if (-not $v) { Fail "--clip needs a clip's name" 2 }; $extra += ',"clip":' + (Json-String $v); $i += 2; continue }
            if ($a -eq "--oversample") { Assert-Number --oversample $v; $extra += ',"oversample":' + $v; $i += 2; continue }
            if ($a -eq "--port") { if (-not $v) { Fail "--port needs an output port id" 2 }; $extra += ',"portId":' + (Json-String $v); $i += 2; continue }
            if ($a.StartsWith("-")) { Fail "picture: unknown option $a" 2 }
            if ($node) { Fail "picture takes one node" 2 }
            $node = $a
            $i++
        }
        if ($board) {
            if ($node) { Fail "picture --board takes no node: --nodes a,b frames nodes" 2 }
            if ($nodes) {
                $ids = @($nodes.Split(",") | Where-Object { $_ } | ForEach-Object { Json-String $_ })
                $extra += ',"nodeIds":[' + ($ids -join ",") + ']'
            }
            if (-not $out) { $out = Join-Path (Get-PictureDir) ("board-" + (Get-Date -Format "yyyyMMdd-HHmmss") + ".png") }
            if ($script:RemoteHost) { $script:HostOut = $out; Invoke-Cli ('{"op":"call","tool":"picture_board","pictureBack":true,"args":{' + $extra.TrimStart(",") + '}}') }
            Invoke-Cli ('{"op":"call","tool":"picture_board","args":{"filePath":' + (Json-String $out) + $extra + '}}')
        }
        if (-not $node) { Fail "picture needs a node id (magerie board lists them), or --board" 2 }
        if (-not $out) { $out = Join-Path (Get-PictureDir) (($node -replace '[^A-Za-z0-9_-]', '_') + "-" + (Get-Date -Format "yyyyMMdd-HHmmss") + ".png") }
        if ($script:RemoteHost) { $script:HostOut = $out; Invoke-Cli ('{"op":"call","tool":"picture","pictureBack":true,"args":{"nodeId":' + (Json-String $node) + $extra + '}}') }
        Invoke-Cli ('{"op":"call","tool":"picture","args":{"nodeId":' + (Json-String $node) + ',"filePath":' + (Json-String $out) + $extra + '}}')
    }
    "mesh" {
        if ($rest.Count -lt 1) { Fail "mesh needs a node id: magerie mesh <node> check [--symmetry x] [--hidden]" 2 }
        $node = [string]$rest[0]
        if ($rest.Count -lt 2 -or [string]$rest[1] -ne "check") { Fail "mesh <node> takes check (the mesh's health): magerie mesh $node check" 2 }
        $sym = ""
        $hid = ""
        $i = 2
        while ($i -lt $rest.Count) {
            $opt = [string]$rest[$i]
            if ($opt -eq "--symmetry") {
                $axis = if ($i + 1 -lt $rest.Count) { [string]$rest[$i + 1] } else { "" }
                if (@("x", "y", "z") -notcontains $axis) { Fail "--symmetry takes x, y or z" 2 }
                $sym = "&symmetry=$axis"
                $i += 2
            } elseif ($opt -eq "--hidden") {
                $hid = "&hidden=true"
                $i += 1
            } else {
                Fail "mesh check: unknown option $opt" 2
            }
        }
        Invoke-Cli ('{"op":"read","uri":' + (Json-String ("magerie://window/main/mesh/" + $node + "?check" + $sym + $hid)) + '}')
    }
    "board" {
        $form = "short"
        foreach ($a in $rest) {
            if ([string]$a -eq "--full") { $form = "full" } else { Fail "board: unknown option $a (--full: params, ports and positions as JSON)" 2 }
        }
        Invoke-Cli ('{"op":"board","form":"' + $form + '"}')
    }
    "extension" {
        $sub = if ($rest.Count -gt 0) { [string]$rest[0] } else { "" }
        if (-not $sub) { Fail "extension needs new, list, check or run (guide: magerie read magerie://docs/extensions)" 2 }
        $more = @($rest | Select-Object -Skip 1)
        switch ($sub) {
            "list" {
                if ($more.Count -ne 0) { Fail "extension list takes nothing" 2 }
                Invoke-Cli '{"op":"call","tool":"extension_list","args":{}}'
            }
            { $_ -eq "new" -or $_ -eq "check" } {
                if ($more.Count -ne 1) { Fail "extension $sub takes one name, such as: magerie extension $sub sprite-sheet" 2 }
                Invoke-Cli ('{"op":"call","tool":"extension_' + $sub + '","args":{"id":' + (Json-String ([string]$more[0])) + '}}')
            }
            "run" {
                if ($more.Count -lt 1) { Fail "extension run needs a command: magerie extension run sprite-sheet.packSheet columns=4" 2 }
                $given = @()
                foreach ($a in @($more | Select-Object -Skip 1)) {
                    $text = [string]$a
                    $eq = $text.IndexOf("=")
                    if ($eq -lt 1) { Fail "extension run: each arg is name=value, such as columns=4 (not $text)" 2 }
                    $given += ((Json-String $text.Substring(0, $eq)) + ":" + (Json-String $text.Substring($eq + 1)))
                }
                Invoke-Cli ('{"op":"call","tool":"extension_run","args":{"command":' + (Json-String ([string]$more[0])) + ',"args":{' + ($given -join ",") + '}}}')
            }
            default { Fail "extension: no verb $sub (new, list, check or run)" 2 }
        }
    }
    "library" {
        if ($rest.Count -ne 0) { Fail "library takes nothing" 2 }
        Invoke-Cli '{"op":"call","tool":"library","args":{}}'
    }
    "tools" { Invoke-Cli '{"op":"tools"}' }
    "resources" { Invoke-Cli '{"op":"resources"}' }
    "read" {
        if ($rest.Count -lt 1) { Fail "read needs a resource uri (try: magerie resources)" 2 }
        $uri = [string]$rest[0]
        $raw = Get-RawOperands
        if ($raw -and $raw.first) { $uri = $raw.first.Trim('"') }
        Invoke-Cli ('{"op":"read","uri":' + (Json-String $uri) + '}')
    }
    "call" {
        if ($rest.Count -lt 1) { Fail "call needs a tool name (try: magerie tools)" 2 }
        $tool = [string]$rest[0]
        $argSpec = ""
        if ($rest.Count -gt 1) { $argSpec = [string]$rest[1] }
        $raw = Get-RawOperands
        if ($raw -and $raw.first) { $tool = $raw.first.Trim('"'); $argSpec = $raw.spec }
        Invoke-Cli ('{"op":"call","tool":' + (Json-String $tool) + ',"args":' + (Read-Args $argSpec) + '}')
    }
    "ui" {
        if ($script:RemoteHost -and $rest.Count -gt 0 -and [string]$rest[0] -eq "screenshot") {
            # The far window's PNG comes back here: the path is this machine's.
            $win = ""
            $j = 1
            if ($rest.Count -gt $j -and [string]$rest[$j] -eq "--window") { $win = ',"--window"'; $j++ }
            $out = if ($rest.Count -gt $j -and [string]$rest[$j]) { Get-AbsPath ([string]$rest[$j]) } else { Join-Path (Get-PictureDir) ("ui-" + (Get-Date -Format "yyyyMMdd-HHmmss") + ".png") }
            $script:HostOut = $out
            Invoke-Cli ('{"op":"ui","pictureBack":true,"argv":["screenshot"' + $win + ']}')
        }
        $items = @($rest | ForEach-Object { Json-String ([string]$_) })
        Invoke-Cli ('{"op":"ui","argv":[' + ($items -join ',') + ']}')
    }
    "env" {
        Assert-Board
        Write-Output "MAGERIE_MCP_URL=$env:MAGERIE_MCP_URL"
        Write-Output "MAGERIE_MCP_HELPER=$env:MAGERIE_MCP_HELPER"
        Write-Output "# Authorization header for any MCP client: run the helper, or"
        Write-Output '# add "headersHelper"/"http_headers_helper" pointing at it.'
        exit 0
    }
    { $_ -eq "" -or $_ -eq "help" -or $_ -eq "-h" -or $_ -eq "--help" } {
        if ($rest.Count -gt 0 -and $rest[0] -eq "all") { Show-UsageAll } else { Show-Usage }
        exit 0
    }
    default {
        Fail "unknown command '$verb'. Try: magerie help" 2
    }
}
