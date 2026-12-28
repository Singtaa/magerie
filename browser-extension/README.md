# browser-extension/: Magerie in the browser

A Chrome extension (Manifest V3) with two
jobs, both over the App Link (`docs/design/app-link.md`): a WebSocket from
the extension to each Magerie on this machine, loopback only (ports
47700-47709). Nothing leaves the machine. Not part of the app Magerie
ships, and in no store: whoever wants it loads the folder.

- **Voice Notes' toolbar.** With "Talk over other apps" on in Magerie's
  Settings, Control-Option-V picks a browser window, and pressed again starts a
  talk over it. Its active tab then shows a small toolbar at the top: **Cursor** (the page gets
  every click: play as usual) and **Laser** (a drag draws a red stroke that
  fades, and the page gets nothing). Holding **Option** is Laser for as long
  as it is held. Each stroke goes into the note with where it was on the
  window, the page's own place (CSS pixels) and what the page had under it.
  The end of the talk takes the toolbar away.
- **Pages on the App Link.** A page posts `window.postMessage({magerieLink:
  msg})`; Magerie's answers come back as `{magerieLinkReply: msg}`.

## Install (once)

1. In Chrome, open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. **Load unpacked**, and pick this folder (`browser-extension/` in the
   checkout).

It stays installed across restarts. After pulling a change here, press the
reload arrow on its card. Its id is always
`lkmmcjhkfjhhhknecmdkhbdbjggbkpjc` (the manifest's `key` pins it); Magerie
takes the toolbar's strokes only from that id.

## Files

- `manifest.json`: the permissions: every page (the toolbar and the relay
  run in any page), tabs (to find the window Magerie picked), scripting (the
  toolbar in a tab opened before the install), alarms (to look for Magerie
  every half minute).
- `worker.js`: the links to Magerie, finding the picked window (by its place
  on screen, else its tab's title), the toolbar's tab as the person switches
  tabs.
- `page.js`: the toolbar, the laser, what is under a stroke, the page relay.

## Dependencies

None: plain JavaScript, no build step. Magerie's side:
`js/src/voice/link.ts` (the protocol), `js/src/voice/window.ts` (the talk), `src/core/link/` (the sockets).

## Testing

`js/tests/voice-browser.test.tsx` checks the extension protocol with stand-ins for
the sockets, window and speech engine. To try it in a browser, follow the
[App Link guide](../docs/design/app-link.md).
