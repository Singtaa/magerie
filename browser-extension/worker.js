// Magerie's browser extension, the service worker: one WebSocket to each
// Magerie on this machine (the App Link, docs/design/app-link.md, loopback
// ports 47700-47709), and the go-between for the pages.
//
// Two jobs:
// - Voice Notes' toolbar. A Magerie whose person talks over a browser
//   window says which (`{toolbar: {window: {x, y, width, height, title}}}`,
//   null at the end). The worker finds that window by its place on screen (by
//   its tab's title when the place does not match), shows the toolbar in its
//   active tab (page.js), and sends the tab's laser points back
//   (`{laser: {phase, u, v, x, y, url, under}}`, u v 0 to 1 of the window).
// - Pages on the App Link: a page posts `{magerieLink: msg}`, page.js hands
//   it here, and it goes to each Magerie as `{page, from, msg}`; Magerie's
//   `{page, msg}` goes back to the page as `{magerieLinkReply: msg}`.

const FIRST = 47700
const LAST = 47709
const KEEPALIVE_MS = 20000
const VERSION = chrome.runtime.getManifest().version

/** port -> WebSocket, open and welcomed or on its way. */
const links = new Map()
/** The toolbar: which Magerie asked, the window and tab it shows in. */
let toolbar = null

function connectAll() {
    for (let port = FIRST; port <= LAST; port++) if (!links.has(port)) connect(port)
}

function connect(port) {
    let ws
    try {
        ws = new WebSocket(`ws://127.0.0.1:${port}/link`)
    } catch {
        return
    }
    links.set(port, ws)
    ws.onopen = () => {
        send(port, { hello: 1, app: { id: "magerie-extension", name: "Magerie extension", version: VERSION } })
    }
    ws.onmessage = (e) => {
        let m
        try { m = JSON.parse(e.data) } catch { return }
        onMagerie(port, m)
    }
    ws.onclose = () => {
        links.delete(port)
        if (toolbar && toolbar.port === port) hideToolbar()
    }
    ws.onerror = () => {}
}

function send(port, msg) {
    const ws = links.get(port)
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg))
}

function onMagerie(port, m) {
    // A Magerie took this browser in. A page that spoke before (the browser
    // just started, or Magerie did) went unheard: each page hears ready and
    // says hello again.
    if (m.welcome) {
        chrome.tabs.query({}).then((tabs) => {
            for (const t of tabs) chrome.tabs.sendMessage(t.id, { linkReply: { ready: true }, port }, { frameId: 0 }).catch(() => {})
        }).catch(() => {})
        return
    }
    if (m.toolbar !== undefined) {
        if (m.toolbar && m.toolbar.window) showToolbar(port, m.toolbar.window)
        else if (toolbar && toolbar.port === port) hideToolbar()
        return
    }
    // A page's reply: back to that tab and frame.
    if (typeof m.page === "string") {
        const [tab, frame] = m.page.split(":").map(Number)
        if (m.close) chrome.tabs.sendMessage(tab, { linkClose: true, port }, { frameId: frame }).catch(() => {})
        else if (m.msg) chrome.tabs.sendMessage(tab, { linkReply: m.msg, port }, { frameId: frame }).catch(() => {})
    }
}

// The toolbar -----------------------------------------------------------

/** The browser window Magerie picked: the one at its place on screen, else
 *  the one whose active tab has its title. */
async function findWindow(w) {
    const all = await chrome.windows.getAll({ populate: true, windowTypes: ["normal"] })
    const near = (a, b) => typeof a === "number" && typeof b === "number" && Math.abs(a - b) <= 8
    let found = all.find((x) => near(x.left, w.x) && near(x.top, w.y) && near(x.width, w.width) && near(x.height, w.height))
    if (!found && w.title) {
        found = all.find((x) => x.tabs.some((t) => t.active && t.title && (w.title === t.title || w.title.startsWith(t.title) || t.title.startsWith(w.title))))
    }
    return found ?? null
}

async function showToolbar(port, w) {
    const win = await findWindow(w)
    if (!win) {
        send(port, { toolbar: { shown: false, why: "That window is not one of this browser's." } })
        if (toolbar && toolbar.port === port) hideToolbar()
        return
    }
    const tab = win.tabs.find((t) => t.active)
    if (!tab) return
    if (toolbar && (toolbar.tabId !== tab.id || toolbar.port !== port)) await tellTab(toolbar.tabId, { toolbar: null })
    toolbar = { port, windowId: win.id, tabId: tab.id, width: win.width, height: win.height }
    await showIn(tab.id)
}

/** The toolbar into a tab: page.js there (injected when the tab was open
 *  before the extension), told the window's size and the page's zoom. */
async function showIn(tabId) {
    if (!toolbar) return
    let zoom = 1
    try { zoom = await chrome.tabs.getZoom(tabId) } catch {}
    const msg = { toolbar: { width: toolbar.width, height: toolbar.height, zoom } }
    let ok = await tellTab(tabId, msg)
    if (!ok) {
        try {
            await chrome.scripting.executeScript({ target: { tabId }, files: ["page.js"] })
            ok = await tellTab(tabId, msg)
        } catch {}
    }
    send(toolbar.port, { toolbar: { shown: ok } })
}

function hideToolbar() {
    const t = toolbar
    toolbar = null
    if (t) tellTab(t.tabId, { toolbar: null })
}

async function tellTab(tabId, msg) {
    try {
        await chrome.tabs.sendMessage(tabId, msg, { frameId: 0 })
        return true
    } catch {
        return false
    }
}

// The person switched tabs in that window, or its page reloaded: the
// toolbar follows. The window moved or was resized: its new size.
chrome.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
    if (!toolbar || windowId !== toolbar.windowId || tabId === toolbar.tabId) return
    await tellTab(toolbar.tabId, { toolbar: null })
    toolbar.tabId = tabId
    showIn(tabId)
})
chrome.tabs.onUpdated.addListener((tabId, info) => {
    if (toolbar && tabId === toolbar.tabId && info.status === "complete") showIn(tabId)
})
chrome.tabs.onZoomChange.addListener(({ tabId }) => {
    if (toolbar && tabId === toolbar.tabId) showIn(tabId)
})
chrome.windows.onBoundsChanged.addListener((win) => {
    if (!toolbar || win.id !== toolbar.windowId) return
    toolbar.width = win.width
    toolbar.height = win.height
    showIn(toolbar.tabId)
})

// From the pages ----------------------------------------------------------

chrome.runtime.onMessage.addListener((m, sender) => {
    const tab = sender.tab
    if (!tab) return
    if (m.laser) {
        // Only the toolbar's tab draws into a note.
        if (toolbar && tab.id === toolbar.tabId) send(toolbar.port, { laser: m.laser })
        return
    }
    if (m.link) {
        const page = `${tab.id}:${sender.frameId ?? 0}`
        const from = { origin: sender.origin ?? "", title: tab.title ?? "" }
        for (const port of links.keys()) send(port, { page, from, msg: m.link })
    }
})

chrome.tabs.onRemoved.addListener((tabId) => {
    for (const port of links.keys()) send(port, { page: `${tabId}:0`, gone: true })
    if (toolbar && toolbar.tabId === tabId) toolbar = null
})

// Staying on: look for Magerie now, every half minute (an alarm wakes the
// worker), and keep each link busy enough that the browser leaves it be.
chrome.alarms.create("magerie-link", { periodInMinutes: 0.5 })
chrome.alarms.onAlarm.addListener(connectAll)
chrome.runtime.onStartup.addListener(connectAll)
chrome.runtime.onInstalled.addListener(connectAll)
setInterval(() => {
    for (const port of links.keys()) send(port, { ping: 1 })
}, KEEPALIVE_MS)
connectAll()
