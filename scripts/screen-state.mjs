// screen-state.mjs: whether the Mac's console is locked and its main display
// asleep, in words for a failure message: the window server lists no window on
// the screen in either state (golden-path.mjs). The lock is display-hold.sh's
// answer, the repo's one lock check, with its three signals beside it.
// Checked by check-display-hold.mjs under stubbed system tools.
import { execFileSync } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HOLD = path.join(path.dirname(fileURLToPath(import.meta.url)), "display-hold.sh")

/** The one line from a command, or `unreadable`. */
function line(cmd, args, unreadable) {
    try {
        return execFileSync(cmd, args, { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim() || unreadable
    } catch { return unreadable }
}

/** macOS only: "console locked (...), display asleep". */
export function screenState() {
    const lock = line("/bin/bash", [HOLD, "--signals"], "console state unreadable")
    const display = line("osascript", ["-l", "JavaScript", "-e",
        "ObjC.import('CoreGraphics'); $.CGDisplayIsAsleep($.CGMainDisplayID()) ? 'asleep' : 'awake'"], "state unreadable")
    return `${lock}, display ${display}`
}
