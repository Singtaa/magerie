// Magerie's browser extension, in each page (worker.js is the other half).
//
// - The toolbar, while Magerie records a note this window joined: Cursor
//   (the page gets every click: play as usual) and Laser (a drag draws a red
//   stroke that fades, and the page gets nothing). Holding Option is Laser
//   for as long as it is held. Each laser point goes to Magerie as 0 to 1 of
//   the window, with the page's own place; the release adds what the page
//   had under the stroke.
// - The App Link's page relay: `window.postMessage({magerieLink: msg})` from
//   the page goes to Magerie; its answers come back as `{magerieLinkReply}`.
//   On load, and when a Magerie takes the browser in, it posts
//   `{magerieLinkReply: {ready: true}}`, so a page that spoke unheard speaks
//   again.

(() => {
    if (window.__magerieExtension) return
    window.__magerieExtension = true

    const RED = "#ef4444"
    const FADE_MS = 1200
    const TEXT_MAX = 80
    /** Elements that show another page: what is in them is not this page's to say. */
    const FRAMES = new Set(["iframe", "frame", "embed", "object"])

    let bar = null
    /** The window's size (points) and the page's zoom, from the worker. */
    let geo = null
    let picked = "cursor"
    let optionHeld = false
    let stroke = null

    // The App Link's relay ------------------------------------------------

    window.addEventListener("message", (e) => {
        if (e.source !== window || !e.data || typeof e.data !== "object" || !("magerieLink" in e.data)) return
        chrome.runtime.sendMessage({ link: e.data.magerieLink }).catch(() => {})
    })

    // A page that said hello before this script was here says it again.
    window.postMessage({ magerieLinkReply: { ready: true } }, "*")

    chrome.runtime.onMessage.addListener((m) => {
        if (m.linkReply) window.postMessage({ magerieLinkReply: m.linkReply }, "*")
        else if (m.linkClose) window.postMessage({ magerieLinkReply: { closed: true } }, "*")
        else if (m.toolbar !== undefined) {
            if (m.toolbar) show(m.toolbar)
            else hide()
        }
    })

    // The toolbar ---------------------------------------------------------

    function show(g) {
        geo = g
        if (bar) return
        const host = document.createElement("magerie-toolbar")
        host.style.cssText = "all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;"
        const root = host.attachShadow({ mode: "closed" })
        root.innerHTML = `
<style>
  .bar { position: fixed; top: 10px; left: 50%; transform: translateX(-50%); display: flex; gap: 2px; align-items: center;
         padding: 3px; border-radius: 999px; background: rgba(24, 24, 27, 0.88); box-shadow: 0 2px 10px rgba(0,0,0,0.35);
         font: 500 12px -apple-system, system-ui, sans-serif; color: #fafafa; pointer-events: auto; user-select: none; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: ${RED}; margin: 0 6px 0 8px; }
  button { all: unset; padding: 5px 11px; border-radius: 999px; cursor: pointer; color: #d4d4d8; }
  button:hover { background: rgba(255,255,255,0.1); }
  button.on { background: rgba(255,255,255,0.18); color: #fff; }
  .hint { padding: 0 10px 0 4px; color: #a1a1aa; }
  .pad { position: fixed; inset: 0; pointer-events: none; cursor: crosshair; }
  .pad.on { pointer-events: auto; }
  canvas { position: fixed; inset: 0; pointer-events: none; }
</style>
<canvas></canvas>
<div class="pad"></div>
<div class="bar">
  <div class="dot" title="Magerie is recording"></div>
  <button data-tool="cursor">Cursor</button>
  <button data-tool="laser">Laser</button>
  <div class="hint">hold Option</div>
</div>`
        const canvas = root.querySelector("canvas")
        const pad = root.querySelector(".pad")
        const buttons = [...root.querySelectorAll("button")]
        for (const b of buttons) {
            b.addEventListener("click", () => {
                picked = b.dataset.tool
                refresh()
            })
        }
        pad.addEventListener("pointerdown", down)
        pad.addEventListener("pointermove", move)
        pad.addEventListener("pointerup", up)
        pad.addEventListener("pointercancel", up)
        document.documentElement.appendChild(host)
        bar = { host, canvas, pad, buttons, strokes: [], frame: 0 }
        size()
        refresh()
    }

    function hide() {
        if (!bar) return
        if (stroke) up({ clientX: stroke.last.x, clientY: stroke.last.y })
        bar.host.remove()
        bar = null
        geo = null
    }

    function laserOn() {
        return picked === "laser" || optionHeld
    }

    function refresh() {
        if (!bar) return
        for (const b of bar.buttons) b.classList.toggle("on", b.dataset.tool === (laserOn() ? "laser" : "cursor"))
        bar.pad.classList.toggle("on", laserOn())
    }

    function size() {
        if (!bar) return
        const dpr = window.devicePixelRatio || 1
        bar.canvas.width = Math.round(innerWidth * dpr)
        bar.canvas.height = Math.round(innerHeight * dpr)
        bar.canvas.style.width = innerWidth + "px"
        bar.canvas.style.height = innerHeight + "px"
    }
    window.addEventListener("resize", size)

    // Option held: Laser while held. The page still sees the key.
    window.addEventListener("keydown", (e) => {
        if (e.key === "Alt" && !optionHeld) {
            optionHeld = true
            refresh()
        }
    }, true)
    window.addEventListener("keyup", (e) => {
        if (e.key === "Alt") {
            optionHeld = false
            if (stroke) up({ clientX: stroke.last.x, clientY: stroke.last.y })
            refresh()
        }
    }, true)
    window.addEventListener("blur", () => {
        if (!optionHeld) return
        optionHeld = false
        refresh()
    })

    /** A page point as 0 to 1 of the window: the page fills the window's
     *  width and its bottom, below the tabs and the address bar. */
    function uv(x, y) {
        const z = geo.zoom || 1
        const w = geo.width || outerWidth
        const h = geo.height || outerHeight
        const top = h - innerHeight * z
        return { u: (x * z) / w, v: (top + y * z) / h }
    }

    function report(phase, x, y, extra) {
        if (!geo) return
        const { u, v } = uv(x, y)
        chrome.runtime.sendMessage({ laser: { phase, u, v, x, y, url: location.href, ...extra } }).catch(() => {})
    }

    function down(e) {
        if (e.button !== 0) return
        e.preventDefault()
        bar.pad.setPointerCapture?.(e.pointerId)
        stroke = { points: [{ x: e.clientX, y: e.clientY }], last: { x: e.clientX, y: e.clientY }, at: performance.now() }
        bar.strokes.push(stroke)
        report("down", e.clientX, e.clientY)
        draw()
    }

    function move(e) {
        if (!stroke) return
        const p = { x: e.clientX, y: e.clientY }
        stroke.points.push(p)
        stroke.last = p
        report("move", p.x, p.y)
        draw()
    }

    function up(e) {
        if (!stroke) return
        const s = stroke
        stroke = null
        s.done = performance.now()
        const frame = frameUnder(s.points)
        report("up", e.clientX, e.clientY, { under: underStroke(s.points), ...(frame ? { frame } : {}) })
        draw()
    }

    /** What the page has under a stroke: at its start, its middle and its
     *  end, each element in words, the same one once. */
    function underStroke(points) {
        const xs = points.map((p) => p.x), ys = points.map((p) => p.y)
        const mid = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 }
        const at = [points[0], mid, points[points.length - 1]]
        const out = []
        for (const p of at) {
            const el = document.elementsFromPoint(p.x, p.y).find((x) => x !== bar.host && !bar.host.contains(x))
            const said = el ? describe(el) : ""
            if (said && !out.includes(said)) out.push(said)
        }
        return out
    }

    /** The frame (another page, which this one cannot see into) under the
     *  stroke's middle, and the stroke's place inside it: the frame's own CSS
     *  pixels and 0 to 1 of it from its top left, the place its page uses. */
    function frameUnder(points) {
        const xs = points.map((p) => p.x), ys = points.map((p) => p.y)
        const mid = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 }
        const el = document.elementsFromPoint(mid.x, mid.y).find((x) => x !== bar.host && !bar.host.contains(x))
        if (!el || !FRAMES.has(el.tagName.toLowerCase())) return null
        const r = el.getBoundingClientRect()
        const left = r.left + el.clientLeft, top = r.top + el.clientTop
        const w = el.clientWidth || r.width, h = el.clientHeight || r.height
        if (!(w > 0 && h > 0)) return null
        const x0 = Math.min(...xs) - left, x1 = Math.max(...xs) - left, y0 = Math.min(...ys) - top, y1 = Math.max(...ys) - top
        const share = (v) => Math.round(Math.min(1, Math.max(0, v)) * 10000) / 10000
        return {
            origin: frameOrigin(el),
            box: { x0: Math.round(x0), y0: Math.round(y0), x1: Math.round(x1), y1: Math.round(y1) },
            uv: { u0: share(x0 / w), v0: share(y0 / h), u1: share(x1 / w), v1: share(y1 / h) },
        }
    }

    /** Where a frame's page comes from, or "" when it cannot say. */
    function frameOrigin(el) {
        try {
            const origin = new URL(el.getAttribute("src") || el.getAttribute("data") || "", location.href).origin
            return origin === "null" ? "" : origin
        } catch {
            return ""
        }
    }

    function describe(el) {
        const tag = el.tagName.toLowerCase()
        const id = el.id ? `#${el.id}` : ""
        const cls = typeof el.className === "string" && el.className.trim() ? `.${el.className.trim().split(/\s+/).slice(0, 2).join(".")}` : ""
        if (tag === "canvas") return `a canvas${id} (${el.width}x${el.height}): what it draws is the page's own`
        const label = el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("alt") || ""
        // A frame is another page: none of its text, nor the text round it, which is the outer page's.
        if (FRAMES.has(tag)) {
            const from = frameOrigin(el)
            return `<${tag}${id}>${label ? ` "${label}"` : ""}: a frame${from ? ` from ${from}` : ""}, what it shows is its own`
        }
        // The nearest element with a little text, the one the person means.
        let t = el
        let text = ""
        for (let i = 0; t && i < 4; i++, t = t.parentElement) {
            text = (t.innerText || "").replace(/\s+/g, " ").trim()
            if (text) break
        }
        if (text.length > TEXT_MAX) text = text.slice(0, TEXT_MAX) + "..."
        return `<${tag}${id}${cls}>${label ? ` "${label}"` : ""}${text ? ` text "${text}"` : ""}`
    }

    function draw() {
        if (!bar || bar.frame) return
        bar.frame = requestAnimationFrame(paint)
    }

    function paint() {
        if (!bar) return
        bar.frame = 0
        const c = bar.canvas.getContext("2d")
        const dpr = window.devicePixelRatio || 1
        c.setTransform(dpr, 0, 0, dpr, 0, 0)
        c.clearRect(0, 0, innerWidth, innerHeight)
        const now = performance.now()
        bar.strokes = bar.strokes.filter((s) => !s.done || now - s.done < FADE_MS)
        for (const s of bar.strokes) {
            c.globalAlpha = s.done ? Math.max(0, 1 - (now - s.done) / FADE_MS) : 1
            c.strokeStyle = RED
            c.lineWidth = 4
            c.lineCap = "round"
            c.lineJoin = "round"
            c.shadowColor = RED
            c.shadowBlur = 8
            c.beginPath()
            s.points.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)))
            if (s.points.length === 1) c.lineTo(s.points[0].x + 0.1, s.points[0].y)
            c.stroke()
        }
        if (bar.strokes.length) draw()
    }
})()
