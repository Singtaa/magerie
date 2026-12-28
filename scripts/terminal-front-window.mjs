#!/usr/bin/env node
// terminal-front-window.mjs: may a new Terminal window open now without joining a full-screen
// window as a tab? (macOS.) normal-prio.sh asks right before it opens its window.
//
// With the system's window tabbing setting (AppleWindowTabbingMode, "Prefer tabs when opening
// documents" in Desktop & Dock) at its default, "in full screen", a window opened while Terminal's
// front window is full screen joins that window as a selected tab: it takes the keys of whoever is
// typing there, and the .command's CSI 2 t cannot minimize a tab. "always" makes a
// tab of every new window.
//
// The windows come from the window server (CGWindowListCopyWindowInfo, through osascript's
// JavaScript bridge): no Apple event, so Terminal is asked nothing and no privacy prompt shows
// (titles would need a grant; owners, layers and bounds do not). A full-screen window is a layer-0
// Terminal window as wide as a display that reaches the display's bottom edge from below its top
// (a zoomed window stops short of the width). Terminal's front window is its first window in the
// on-screen list, which runs front to back.
//
// Exit 0, open: Terminal's front window is normal, or Terminal has no window on screen and none
// in full screen. Exit 1, wait: tabbing is "always", the front window is full screen, or no
// Terminal window is on screen while one is in full screen (which window would take the tab cannot
// be read without asking Terminal). Exit 2, wait: the list cannot be read. One line on stdout.
import { execFileSync } from "node:child_process"

// Displays in window-server coordinates (top left origin, from NSScreen's bottom-left frames) and
// Terminal's windows, all and on screen, front to back.
const DUMP = `ObjC.import("AppKit")
ObjC.import("CoreGraphics")
const list = opt => (ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(opt, 0))) || [])
    .filter(w => w.kCGWindowOwnerName === "Terminal")
    .map(w => ({ number: w.kCGWindowNumber, layer: w.kCGWindowLayer, x: w.kCGWindowBounds.X, y: w.kCGWindowBounds.Y, w: w.kCGWindowBounds.Width, h: w.kCGWindowBounds.Height }))
const s = $.NSScreen.screens
const top = s.count ? s.objectAtIndex(0).frame.size.height : 0
const displays = []
for (let i = 0; i < s.count; i++) {
    const f = s.objectAtIndex(i).frame
    displays.push({ x: f.origin.x, y: top - f.origin.y - f.size.height, w: f.size.width, h: f.size.height })
}
JSON.stringify({ displays, all: list(0), shown: list(1) })
`

function read() {
    let out, list
    try {
        out = execFileSync("osascript", ["-l", "JavaScript"], { input: DUMP, encoding: "utf8", timeout: 10000, stdio: ["pipe", "pipe", "pipe"] })
    } catch (e) {
        return { error: String(e.stderr || e.message).trim().split("\n")[0] || "no output" }
    }
    try {
        list = JSON.parse(out)
    } catch {
        return { error: "not a window list" }
    }
    const ok = a => Array.isArray(a) && a.every(w => w && ["x", "y", "w", "h"].every(k => typeof w[k] === "number"))
    if (!list || !ok(list.displays) || !list.displays.length || !ok(list.all) || !ok(list.shown)) return { error: "not a window list" }
    return list
}

function tabbing() {
    try {
        return execFileSync("defaults", ["read", "-g", "AppleWindowTabbingMode"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
    } catch {
        return "fullscreen (unset, the default)"
    }
}

const list = read()
const mode = tabbing()
const say = (rc, line) => { console.log(`Terminal's windows: ${line}; tabbing ${mode}`); process.exit(rc) }
if (mode === "always") say(1, "wait, every new window opens as a tab")
if (list.error) say(2, `wait, the window list is unreadable (${list.error})`)
const isFull = w => w.layer === 0 && list.displays.some(d => w.x === d.x && w.w === d.w && w.y > d.y && w.y + w.h === d.y + d.h)
const full = list.all.filter(isFull).length
const front = list.shown.find(w => w.layer === 0)
if (front) say(isFull(front) ? 1 : 0, `${isFull(front) ? "wait, the front window" : "open, the front window"} ${front.number} is ${isFull(front) ? "full screen (a new window would join it as a tab)" : "normal"}; ${full} in full screen`)
say(full ? 1 : 0, `${full ? "wait" : "open"}, none on screen; ${full} in full screen`)
