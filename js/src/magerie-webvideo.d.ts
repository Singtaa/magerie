// magerie.webVideo: live official players for YouTube and Vimeo links in a
// Webpage node (docs/proposals/webpage-video.md). Each player is a native
// web view over the board that follows one element's on-screen rect; the
// board's pan and zoom move it natively, frame by frame (src/core/webvideo).
// Call it through js/src/webvideo.
// SECURITY: the view loads only the page it is given (base URL
// https://com.magerie.app/) and frames only the two player hosts; any other
// navigation is refused and reported as "openExternal". There is no API to
// run script in it.

declare module "./magerie" {
  interface MagerieGlobal {
  webVideo: {
    /** Live views held at once (0: no player on this platform). Past it
     *  a player waits, unloaded, and its node shows the card. */
    maxLive(): number;
    /** Open a live player filling the element with testID `anchorTestId`
     *  (its window rect, clipped to the board, followed every frame),
     *  loading `html` at `baseUrl`. It shows only while its anchor is
     *  mounted, in view, at least 200 x 200 and nothing of ours is painted
     *  over it (elements inside `ownerTestId`, the node's root, don't count),
     *  and a view is free (at most maxLive); after 10 s hidden its view unloads, and it loads again when
     *  it can show. Returns the player id, or 0 when refused (no player on
     *  this platform, no such element, empty html). `onEvent` runs on the
     *  main thread until close(). `frameStyle`: CSS the view puts in the
     *  player's own frame (a player host's page only), kept across reloads. */
    open(
      request: { anchorTestId: string; html: string; baseUrl: string; ownerTestId?: string; frameStyle?: string },
      onEvent: (event: WebVideoEvent) => void,
    ): number;
    /** Hide or show the view without unloading it; hiding pauses it. */
    setShown(id: number, shown: boolean): void;
    /** Pause playback, if playing. */
    pause(id: number): void;
    /** Remove the view and end its web process. Unknown ids are ignored. */
    close(id: number): void;
    /** The board takes every press on a player, so the node drags and
     *  selects like any other. Within `points` of the player's bottom edge
     *  (its control strip: scrub bar, volume) the player takes presses
     *  itself; the node sets this while it is the sole selection. 0: none.
     *  In the player's own points, whatever the board's zoom. */
    setPassthroughBottom(id: number, points: number): void;
    /** Hand a click the board took on to the player: (x, y) in the anchor's
     *  layout units, `clickCount` 2 for the second click of a double-click.
     *  Sent in as the person's own click, so it may start playback. False:
     *  the player isn't shown. */
    click(id: number, x: number, y: number, clickCount: number): boolean;
    /** Test-only: whether a player, not the board, takes a press at window
     *  point (x, y). */
    _takesPressAtForTests(x: number, y: number): boolean;
    /** Test-only: microseconds per follow pass, the mean over `runs`. */
    _followCostUsForTests(runs: number): number;
    /** Test-only: deliver an event as if player `id`'s page posted it. */
    _eventForTests(id: number, type: string): void;
    /** Test-only. `resumes`: plays started again on uncover. */
    _liveForTests(): Array<{ id: number; anchorTestId: string; x: number; y: number; width: number; height: number; shown: boolean; loaded: boolean; resumes: number; clicks: number; passthroughBottom: number }>;
  };
  }
}

/** What a player reports. "ready": the player is up (its poster shows).
 *  "error": the platform's message (an Error 153 means the Referer failed).
 *  "openExternal": a link in the player ("Watch on YouTube") the view
 *  refused; the caller opens it in the system browser. */
export type WebVideoEvent =
  | { type: "ready" }
  | { type: "playing" }
  | { type: "paused" }
  | { type: "ended" }
  | { type: "error"; message: string }
  | { type: "openExternal"; url: string }
  /** Test mode only: on pause, what the player's frame shows (JSON). */
  | { type: "frameReport"; message: string };
