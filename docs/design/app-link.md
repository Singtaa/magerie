# App Link

App Link lets a local app or web page add events to a Voice Note while someone
talks over its window. Magerie can also ask what was under a laser stroke.
The released app has Voice Notes, but talking over other apps' windows needs a
development build.

## Try it in a browser

1. In a development build on macOS 26, enable Voice Notes and **Talk over other apps** in Settings.
2. Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**
   and select the [browser-extension](../../browser-extension/) folder. No build is needed.
3. Open an HTTP or HTTPS page. Press Control-Option-V to pick the browser window.
   Press it again to start talking. The active tab should show **Cursor** and **Laser**.
4. Use Cursor to interact with the page. Select Laser or hold Option to draw a
   stroke. The note keeps the stroke and information about what was under it.
   End the talk to remove the toolbar.

The toolbar works without page code. To add your own events, register a message
listener on the page and send a greeting. This example sends one event when
Magerie asks the page to record.

```js
const send = msg => window.postMessage({ magerieLink: msg }, location.origin)
const hello = () => send({ hello: 1, offers: { events: ["selection"] } })
window.addEventListener("message", e => {
    if (e.source !== window || e.origin !== location.origin) return
    const reply = e.data?.magerieLinkReply
    if (reply?.ready) hello()
    if (reply?.welcome) send({ view: { title: document.title, visible: !document.hidden } })
    if (reply?.record) send({ event: { t: Date.now(), kind: "selection", id: "item-1" } })
})
hello()
```

## Connect directly

Magerie listens on the first free IPv4 loopback port from 47700 through 47709.
Use one JSON object per line over TCP or per WebSocket text message at
`ws://127.0.0.1:<port>/link`. Keep each message within 65,536 bytes.

- **Local app**. Read `~/.magerie/app-link/<pid>.json` for the Magerie process.
  The file contains `link: 1`, `app: "Magerie"`, `pid`, `port` and a fresh `token`.
  `MAGERIE_AGENT_DIR` overrides the default `~/.magerie` directory.
  Send the token and your own process ID in the greeting. Magerie removes the
  discovery file when the listener stops.
- **Web page**. If the browser allows loopback connections, use a WebSocket
  with the page's HTTP or HTTPS origin. Pages use their origin instead of a token.
  The extension offers the same messages through `magerieLink` and
  `magerieLinkReply`. A `ready` reply means send the greeting again.

## Greeting and permission

Send `hello: 1` first. A local app also sends `token` and `pid`. Optional fields
describe the sender and its capabilities.

| Field | Contents |
|---|---|
| `app` | Strings `id`, `name`, `version` and `build`. Use a stable app ID. |
| `offers` | String arrays `events` and `ask`, and optional numbers `past` and `preroll`. Include `"under"` or `"under.path"` in `ask` to receive questions. |
| `clock` | `{kind:"wall"}` by default. For a monotonic clock use `{kind:"mono", origin}`, where `origin` is the wall time at zero. All times are milliseconds. |

Magerie replies with `welcome: 1`, `minor: 0`, wall time `now` and `limits`.
The advertised limits are `events_per_s: 200`, `burst: 1000`, `line_bytes: 65536`
and `note_bytes: 52428800`. A refusal contains `refused` (`"version"` or `"token"`)
and `why`, followed by a close.

Send `{view:{screen:[x,y,width,height],visible:true,title}}` to describe the
view on screen. Magerie matches a local app by the selected window's process ID.
For a page, the view or tab title must match the window title or one must start
with the other. A view marked invisible cannot start recording.

Wait for `record` before sending events. Magerie asks the person for permission
and remembers approved app IDs and web origins in the `allowed` array in
`voice-notes/app-link.json` under the app data directory. A refusal lasts until
the listener restarts.

## Recording messages

| Direction | Message and meaning |
|---|---|
| Magerie to sender | `{record:{note:0,t0,window:{title}}}` starts recording. `t0` is the wall time at the start of the talk. `{record:null}` ends it. |
| Both | Magerie sends `{clock:T}` at the start and every five seconds. Reply with `{clock:T,now}` using your clock for `now`. |
| Sender to Magerie | `{event:{t,kind,...}}` carries a numeric time on your clock, a string kind and your own fields. |
| Magerie to sender | `{slow:{dropped,why:"events_per_s"}}` reports excess events. `{slow:{full:true}}` means the event file is full. |
| Magerie to sender | `{ask:id,t,under:{x,y}}` asks about a point in the view. Coordinates run from 0 to 1 from the top left. |
| Magerie to sender | `{ask:id,t,under:{path,shape,size}}` asks about a stroke. `path` holds up to 64 integer pairs in view units, `shape` is `"ring"` or `"line"`, and `size` is `[width,height]`. |
| Sender to Magerie | Echo the question ID in `answer`. Supply `hits` (an array of objects), one `entity` or `none:true`. Optional `at` gives the observation time on your clock. |

Questions use the sender's clock. Reply within 250 ms. For a path, you can send
`{answer:id,late:true}` and follow with hits within two seconds of the question.
Magerie keeps up to 16 hits per path, 20 per point and 500 answers per note.

The note stores answers and app details in its window track. Each recording
sender gets a file such as `app-1.jsonl`. Each line starts with `t` relative to
the note and retains the original event time as `appT`.

## Extension messages

The [worker](../../browser-extension/worker.js) connects to each instance.
It wraps a page message as `{page,from:{origin,title},msg}`, where `page` is
`tabId:frameId`. Replies carry `page` and `msg` or `close:true`. On tab removal
the worker sends `{page,gone:true}`.

Magerie sends the extension `{toolbar:{window}}` with `app`, `bundle`, `title`
and, when known, `x`, `y`, `width` and `height`. The extension replies with
`{toolbar:{shown}}`. Each `laser` object carries `phase` (`down`, `move` or `up`),
window fractions `u,v`, page coordinates `x,y` in CSS pixels and `url`.
A stroke can include `under` labels and a frame's `origin`, pixel `box` and
normalized `uv` bounds. Magerie sends `{toolbar:null}` to hide the toolbar.
