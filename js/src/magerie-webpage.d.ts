// magerie.webpage (#1089): the Webpage node's renders, src/core/webpage.
// SECURITY: read-only by design. There is deliberately no API that sends
// input to a page or reads or runs anything in it; do not add one without
// its own authorization design (docs/proposals/webpage-node.md section 4).

declare module "./magerie" {
  interface MagerieGlobal {
  webpage: {
    /** Queue a render (one runs at a time): the page at `url`, laid out at
     *  width x height CSS px, settled, written as a PNG to `outPath` at
     *  `scale` device px per CSS px (default 2). `timeoutMs` (default 15000)
     *  is the cap: what is there by then renders, with timedOut set.
     *  `fullPage` grows the height to the page's, up to 16384 device px.
     *  `html` renders markup instead of fetching (test mode only).
     *  Returns the request id, or 0 for a request it refused outright (bad
     *  size or no outPath); `done` runs once, on the main thread. While a
     *  take plays, the take answers instead: its render of that address, at
     *  the take's time, copied to `outPath` (the page is never loaded), or
     *  an error when the take has none ahead (TakePlayer::AskWebRender). */
    render(
      request: { url: string; width: number; height: number; scale?: number; timeoutMs?: number; fullPage?: boolean; outPath: string; html?: string },
      done: (result: WebpageRenderResult) => void,
    ): number;
    /** Drop a queued or running render; its `done` reports "Cancelled". */
    cancel(id: number): void;
    /** Test-only: "" when IsRenderableWebUrl allows `url`, else the reason. */
    _isRenderableUrlForTests?(url: string): string;
    /** Test-only: whether the proxy may connect to an address literal; null
     *  when it is none (PublicAddress.h). */
    _isPublicAddressForTests?(address: string): boolean | null;
    /** Test-only: a proxy (WebProxy.h) with these names and no others, each
     *  lookup taking the name's next answer, the last again and again;
     *  "hangs.test" answers nothing until the proxy stops. Every address
     *  leads to one local origin, but 2001:db8::dead, which refuses. Pages
     *  rendered meanwhile use the same names. The origin's port. */
    _proxyStartForTests?(names: Record<string, string[][]>): number;
    /** Test-only: the bytes sent to the proxy, and what came back until it
     *  closed or nothing came for `quietMs` (1500). */
    _proxyExchangeForTests?(bytes: string, quietMs?: number): { text: string; closed: boolean };
    /** Test-only: a connection kept open after these bytes, until the stop. */
    _proxyHoldForTests?(bytes: string): boolean;
    /** Test-only: "resolve <host>", "connect <address> <port>",
     *  "origin got <request head>", in order. */
    _proxyLogForTests?(): string[];
    _proxyFailureForTests?(url: string): string;
    /** Test-only: stops it; the milliseconds the proxy took to join. */
    _proxyStopForTests?(): number;
  };
  }
}

export interface WebpageRenderResult {
  ok: boolean;
  /** User-facing, when !ok ("Blocked: a local or private address"). */
  error?: string;
  path?: string;
  pixelWidth: number;
  pixelHeight: number;
  /** The CSS height drawn: `height`, or the page's with fullPage. */
  cssHeight: number;
  /** fullPage stopped at the cap (16384 device px); the page goes on below. */
  capped: boolean;
  /** After redirects. */
  finalUrl: string;
  title: string;
  /** The cap was hit: rendered, but the page was still loading. */
  timedOut: boolean;
}
