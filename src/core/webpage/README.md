# core/webpage - a web page rendered once to an image (#1089)

The Webpage node's engine. Design and the measurements behind it:
`docs/proposals/webpage-node.md`.

## Shape

- **`WebpageRenderer.h`**: the shape file. `IWebpageRenderer` queues
  renders (one at a time): navigate an offscreen OS web view to a URL at a
  CSS size, let the page settle, snapshot it to a PNG, report on the main
  thread. `IsRenderableWebUrl` is the URL safety rule every navigation,
  frame and redirect passes.
- **`WebpageRenderer.cpp`**: `GetWebpageRenderer()` (the platform service)
  and `IsRenderableWebUrl`.
- **`WebProxy.{h,cpp}`**: the loopback proxy each web view connects
  through (the exceptions are under Security). It lives as long as the view (up to 10 s after a render), on
  its own threads: one accepting, one per connection, 40 at most, all joined
  when it goes. `FailureFor(url)` says why a page did not connect.
- **`PublicAddress.{h,cpp}`**: `IsPublicAddress`, the one rule for which
  addresses are the internet's.

## Implementations

| Platform | File | Backing API |
|----------|------|-------------|
| macOS | `src/platform/apple/shared/AppleWebpageRenderer.mm` | `WKWebView` (no window), `takeSnapshotWithConfiguration:` |
| Windows | `src/platform/windows/WindowsWebpageRenderer.cpp` | WebView2 (`CapturePreviewAsync`), built with the vendored SDK (`scripts/fetch-webview2.ps1`, required at configure); without the runtime, "Needs the Microsoft Edge WebView2 Runtime" |

The entry point installs one with the other platform services
(`runtime/PlatformServices.h`).

The picture has no scroll bars and the page lays out at the full CSS width.
On macOS a mouse attached brings legacy scroll bars (15-17 px of the width),
so the view adds one style at document start that sets them to zero size;
it is the one thing written into a page, and it reads nothing back.

## Security

Read-only by design: no input reaches the page and no API reaches into it.
Nothing persists (a non-persistent data store per view). Only http(s)
navigates, and no host naming this machine or a private network, as a page,
a frame, a redirect or (on macOS, through a content rule list) a
subresource. No downloads, no popups, no autoplay.

That check reads the name; the connection is checked by `WebProxy`. It looks
the name up itself, refuses it when any of its addresses is private, and
connects to one of the addresses it checked, so neither a public name that
points at the local network nor one that changes its answer between two
lookups (DNS rebinding) gets through. Every new connection is checked again.
A page refused there says the same "Blocked: a local or private address".
If the proxy cannot start, the page does not load: there is no direct way.

What it costs, and what it does not cover:

- The computer's own proxy settings are not used, as such a proxy would look
  the name up again. Where the web is only reachable through one, the node
  says "Not reachable without this computer's proxy". A VPN or a tunnel that
  works below the connection is fine; its stand-in addresses
  (198.18.0.0/15) count as public for that reason.
- A device on the local network with a public IPv6 address of its own counts
  as public.
- macOS: WebKit connects to this machine itself, without the proxy, when the
  URL says so (`localhost`, `127.*`, `[::1]`). The content rule list stops
  those, redirects included; a name that only resolves to this machine does
  go through the proxy.
- macOS: WebRTC and WebTransport ignore the proxy, and WebKit has no public
  switch for them. A script removes both from every frame, but a hostile page
  can get WebRTC back through a `javascript:` frame, and WebTransport is still
  there in a worker. Such a page can send connection attempts to a private
  address; it cannot read a web page or a device's HTTP answers that way.
- Windows: the same script removes both from every frame, `javascript:` ones
  included, and no page loads before it is in place. A worker keeps
  WebTransport, which the browser refuses while a proxy is set. Browser
  arguments are the second guard for WebRTC, and the only one for QUIC: the
  runtime updates by itself and ignores an argument it no longer knows.
- Windows: the proxy and its port are browser arguments too
  (`WindowsWebpageRenderer.cpp`), so each process has its own WebView2 data
  folder.

## JS surface

`magerie.webpage.render(request, callback)` / `cancel(id)`
(`scripting/bindings/WebpageBindings.cpp`, declared in
`js/src/magerie-webpage.d.ts`).
