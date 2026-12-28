// Shell-command portability for the terminal e2e suites (#561 P3).
//
// The suites drive a REAL login shell, so every command string and prompt
// predicate is shell-specific: zsh on macOS, pwsh on Windows. Rather than
// rewrite the assertions, each suite reads its literals from here. The macOS
// branch is byte-identical to what the P1/P2 tests shipped with, so a Windows
// regression can never be "fixed" by loosening a Mac assertion.
//
// Every command below is chosen so the OUTPUT token cannot also appear in the
// echoed command line - that is what makes the round-trip assertions prove the
// shell executed the input rather than merely displayed it.

import { isWindowsPlatform } from "../src/utils"

const WINDOWS = isWindowsPlatform()

/** The board-control banner the engine injects before the shell's first
 *  output (#618): one dim line starting with "Magerie board control". A
 *  prompt-readiness predicate must ignore it, or tests type before the
 *  shell exists. */
export const BANNER_PREFIX = "Magerie board control"

/** True once the screen shows something that is NOT the banner: the shell
 *  prompt (or output). The liveness gate every typing test needs. */
export function hasPrompt(screenText: string): boolean {
    return screenText
        .split("\n")
        .some((line) => line.trim().length > 0 && !line.startsWith(BANNER_PREFIX)
            // Windows: the banner wraps at narrow grids and its continuation
            // row is not the prompt; conhost draws the real prompt with ">".
            && (!WINDOWS || line.includes(">")))
}

export const shell = {
    /** Echoes the board endpoint the PTY inherited (#618). The echoed command
     *  line shows the variable NAME, so the URL token proves expansion. */
    echoMcpUrl: WINDOWS ? "echo $env:MAGERIE_MCP_URL" : "echo $MAGERIE_MCP_URL",

    /** Echoes the engine session id the PTY inherited (#618 P2). */
    echoTerminalId: WINDOWS ? "echo $env:MAGERIE_TERMINAL_ID" : "echo $MAGERIE_TERMINAL_ID",

    /** Prints the working directory (#618 P2 cwd). */
    pwd: WINDOWS ? "(Get-Location).Path" : "pwd",

    /** Where `magerie` resolves from (#618): must be the bundle's bin dir.
     *  The echoed command never contains "Resources", only the answer does. */
    whichMagerie: WINDOWS ? "(Get-Command magerie).Source" : "command -v magerie",

    /** Matches the resolved launcher path on its own line: .../Resources/bin/
     *  magerie on POSIX, ...\Resources\bin\magerie.cmd on Windows. */
    whichMageriePattern: WINDOWS
        ? /(^|\n)\S*\\Resources\\bin\\magerie\.cmd( |$)/mi
        : /(^|\n)\S*\/Resources\/bin\/magerie( |$)/m,

    /** Matches the MAGERIE_MCP_HELPER line of `magerie env`. */
    magerieEnvHelperPattern: WINDOWS
        ? /(^|\n)MAGERIE_MCP_HELPER=\S+\\Resources\\bin\\magerie-mcp-auth\.cmd( |$)/mi
        : /(^|\n)MAGERIE_MCP_HELPER=\S+\/Resources\/bin\/magerie-mcp-auth( |$)/m,

    /** Runs the launcher with an unknown agent and prints "rc=<exit code>". */
    magerieUnknownAgent: WINDOWS ? 'magerie foo; echo "rc=$LASTEXITCODE"' : "magerie foo; echo rc=$?",

    /** `magerie board` against the suite's stub server, then its exit code. */
    magerieBoardRc: WINDOWS ? 'magerie board; echo "rc=$LASTEXITCODE"' : "magerie board; echo rc=$?",

    /** `magerie call` with no tool name, then its exit code (usage error, 2). */
    magerieCallNoToolRc: WINDOWS ? 'magerie call; echo "rc=$LASTEXITCODE"' : "magerie call; echo rc=$?",

    /** Prints "[<value>]" so an unset variable reads as a bare "[]". */
    echoMcpUrlBracketed: WINDOWS ? 'echo "[$env:MAGERIE_MCP_URL]"' : 'echo "[$MAGERIE_MCP_URL]"',


    /** Prints 42. zsh expands $((...)); pwsh evaluates a parenthesised expr. */
    echo42: WINDOWS ? "echo (6*7)" : "echo $((6*7))",

    /** Pasted through the clipboard; prints P2-25. */
    echoPasted: WINDOWS ? 'echo "P2-$(5*5)"' : "echo P2-$((5*5))",

    /** Prints 9, used by the node-level stress test. */
    echoStress: WINDOWS ? "echo (3*3)" : "echo STRESS-$((3*3))",

    /** Matches the output of `echoStress` on its own line. */
    stressPattern: WINDOWS ? /(^|\n)9( |$)/m : /(^|\n)STRESS-9( |$)/m,

    /** Emits 1..40, one per line, to overflow the screen into scrollback. */
    seq40: WINDOWS ? "1..40" : "seq 1 40",

    /** Clears the screen so row 0 = prompt, row 1 = first output row. */
    clear: "clear",   // pwsh aliases `clear` to Clear-Host

    /** The clipboard chord a real user of this platform presses. macOS keeps
     *  Cmd+V; Windows terminals moved paste to Ctrl+Shift+V because plain
     *  Ctrl+V is ^V (vim visual block / quoted insert). Returns the pressKey
     *  argument triple. */
    pasteKey(): [string, string, number] {
        return WINDOWS
            ? ["V", "KeyV", magerie.Modifier.Ctrl | magerie.Modifier.Shift]
            : ["v", "KeyV", magerie.Modifier.Meta]   // bare Meta: the macOS branch
    },

    /** The copy chord, same split as `pasteKey` (Ctrl+C must stay ^C). */
    copyKey(): [string, string, number] {
        return WINDOWS
            ? ["C", "KeyC", magerie.Modifier.Ctrl | magerie.Modifier.Shift]
            : ["c", "KeyC", magerie.Modifier.Meta]   // bare Meta: the macOS branch
    },

    /** Grid-alignment probe (#561 spacing): prints ONE output line of
     *  20 W glyphs, then 2 red background cells, 2 blue background cells,
     *  and a trailing Y - all at KNOWN grid columns (W:0-19, red:20-21,
     *  blue:22-23, Y:24). The pixel pin asserts the painted runs land at
     *  col*cellW exactly; drift between the font's natural advance and the
     *  measured cell width amplifies 20x across the W run. */
    // NOTE the Windows form writes through [Console]::Write, NOT Write-Host.
    // pwsh's $PSStyle.OutputRendering is PlainText here, and that STRIPS SGR
    // escapes out of Write-Host output - verified by hex-dumping the emitted
    // bytes: the Write-Host form put 20 'W', four spaces and 'Y' on the wire
    // with no ESC at all, so the coloured cells this probe exists to place
    // silently never happened. [Console]::Write bypasses PSStyle and emits the
    // escapes verbatim.
    alignProbe: WINDOWS
        ? '$e=[char]27; [Console]::Write("W"*20 + "$e[41m  $e[44m  $e[0mY`n")'
        : "printf 'WWWWWWWWWWWWWWWWWWWW\\e[41m  \\e[44m  \\e[0mY\\n'",

    /** The probe's text as it appears in the screen-grid dump (colors are
     *  invisible in text; spaces interior, Y terminal). */
    alignProbePattern: /(^|\n)WWWWWWWWWWWWWWWWWWWW {4}Y/m,

    /** Mixed-width alignment probe: 8 W (cols 0-7), 4 CJK width-2 clusters
     *  (cols 8-15), 8 W (cols 16-23), red bg cells (24-25), blue (26-27),
     *  Y at col 28. Pins that clusters inside ONE attribute run land on
     *  their grid columns even when the fallback font's natural advance
     *  differs from the cell (DrawMonospaceCells contract). */
    // Windows literal is best-effort pending the DrawMonospaceCells
    // override there - [Console]::Write for the PSStyle reason above.
    // The Windows form sets OutputEncoding first. pwsh inside our ConPTY
    // inherits the console's OEM code page, so U+4E2D otherwise leaves the
    // shell already transcoded to '?' - one cell wide, drawn from the primary
    // font, i.e. the exact mixed-width class this pin exists to catch would
    // silently not be under test. Verified on the wire before/after.
    mixedProbe: WINDOWS
        ? '[Console]::OutputEncoding=[Text.Encoding]::UTF8;$e=[char]27;$c=[char]0x4e2d;[Console]::Write("W"*8+"$c"*4+"W"*8+"$e[41m  $e[44m  $e[0mY`n")'
        : "printf 'WWWWWWWW\\u4e2d\\u4e2d\\u4e2d\\u4e2dWWWWWWWW\\e[41m  \\e[44m  \\e[0mY\\n'",

    /** Enables SGR mouse click reporting at the prompt, so a click on the
     *  grid echoes an escape report into the input line (the mouse pin
     *  reads it back from the screen dump). */
    mouseEnable: WINDOWS
        ? '$e=[char]27; [Console]::Write("$e[?1006h$e[?1000h")'
        : "printf '\\e[?1006h\\e[?1000h'",

    /** Prints a bare CJK character with NO encoding incantation. The spawn
     *  itself is responsible for making this work: a pseudoconsole inherits
     *  the system OEM code page, so before #561 P4 pwsh transcoded this to '?'
     *  on the way out. Deliberately does NOT set OutputEncoding - that is the
     *  whole point of the pin. */
    cjkEcho: WINDOWS ? "echo ([char]0x4e2d)" : "printf '\\u4e2d\\n'",

    /** Output flood for the perf pin: ~200k lines as fast as the shell can
     *  emit them. Bounded (unlike `yes`) so the pin never needs to kill a
     *  runaway child to terminate. */
    flood: WINDOWS ? "1..200000" : "seq 1 200000",

    /** True when `line` looks like a settled shell prompt. zsh here ends the
     *  prompt with `%`; pwsh's default is `PS <path]>`. */
    isPrompt(line: string): boolean {
        return WINDOWS ? line.includes(">") : line.includes("%")
    },
}
