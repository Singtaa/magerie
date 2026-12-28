# webvideo

Live official players for YouTube and Vimeo links in a Webpage node
(docs/proposals/webpage-video.md).
JS side: `js/src/webvideo` (the player page, link parsing) and
`magerie.webVideo` (`js/src/magerie-webvideo.d.ts`).

- **`WebVideoPlayer.h`**: `IWebVideoPlayer`, the platform's player views:
  open a hidden view on a page, place it at a window rect with a clip, pause,
  close, events through one sink. `AppleWebVideoPlayer` (WKWebView,
  `src/platform/apple/shared`) on macOS; `WindowsWebVideoPlayer` (WebView2
  visual hosting, `src/platform/windows`) on Windows.
- **`WebVideoHost.{h,cpp}`**: one per App. Owns the window's player and an
  entry per open player. In `Follow()`, once per frame after layout, it
  places each on its anchor element's window rect (`Element::GetScreenRect`,
  which carries the board's pan and zoom), clipped by the anchor's clipping
  ancestors. An entry shows only when its anchor is mounted, in view and at
  least 200 x 200 (YouTube's minimum). At most `kMaxLive` (6) hold a live
  view (each a web process of about 110 MB); a hidden view unloads after
  `kUnloadMs` (10 s), or at once when a node that can show is waiting, and
  loads again when it can show. Where no view shows, the node's card does.
- **Cover**: nothing of ours may lie over a player (YouTube allows nothing
  in front of it, and a native view draws above the board anyway). Nine hit
  tests across its visible rect each frame (`HitTesting::HitTest` with a
  see-through predicate): anything outside the node (`ownerTestId`) that
  draws hides it. Elements that draw nothing (a menu's click-catcher) and
  pointerEvents "none" layers don't count.
- **Sound**: every hide pauses (no playback from a player nobody sees). A
  player covered while playing plays again when uncovered; out of view,
  too small or unloaded, it waits for a press.
- **Pointer**: the board takes every press on a player, so the node drags
  and selects like any other; JS hands a click on (`click`, sent in as the
  person's own). While `setPassthroughBottom` is set (the node is the sole
  selection) the player's bottom control strip takes presses itself, so the
  scrub bar drags. Hover reaches the player by its tracking areas.

Security: the view loads only the page it is given, at the app-id base URL;
only the two player hosts may load in frames; a link the person follows
opens in the system browser (`openExternal`). The only script run in it is
the engine's own pause and resume, in an isolated content world, plus the
caller's `frameStyle` (CSS, kept across reloads) in a player host's frame:
how JS hides parts of YouTube's player (`js/src/webvideo/playerPage.ts`).
Under --test the frame also reports what it shows on pause (`frameReport`).
