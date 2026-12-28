# webvideo

YouTube and Vimeo links on the board: recognise one, show its poster, and
build the page its official embedded player plays in. No UI and no native
code here; the Webpage node's video card and the native player service use
it. Design and the terms it follows: docs/proposals/webpage-video.md.

| File | What |
|---|---|
| `types.ts` | Shape file: `VideoLink`, `VideoPoster`, `SessionPoster` |
| `videoLink.ts` | `videoLinkOf(url)`: one video on YouTube (watch, youtu.be, shorts, embed, live) or Vimeo, its id, start time and canonical page. Pure |
| `poster.ts` | oEmbed (no key) to the card's poster, fetched live and held for the session (`fresh` asks again); `posterKeyOf` (one key per video); `setPosterSink` (a take recording keeps each poster), `setPosterSource` (a replay draws the take's, fetching nothing) and `postersFromTake` |
| `playerPage.ts` | `embedUrlFor`, `playerPageHtml`, `PLAYER_BASE_URL`; `YOUTUBE_HIDDEN_PARTS` / `playerFrameStyle`: the parts of YouTube's player hidden in its own frame (the copy-link button, More videos). Empty the list to switch it off |
| `player.ts` | `openWebVideoPlayer` / `closeWebVideoPlayer`: a live player over the node body, through `magerie.webVideo` (`js/src/magerie-webvideo.d.ts`); `hasWebVideoPlayer` is false until the native service is in the build. The board takes every press on a player: `clickWebVideoPlayer` hands on a click that did not become a drag, and `setWebVideoControlsLive` lets the player's control strip take presses while its node is the sole selection |

## Rules it keeps

- **The `.mage` keeps the URL, its start time and the last poster**, and every board open
  loads each player live; the card's poster (`fetchPoster`) is held for the
  session (`clearSessionPosters` on board close). Storing a poster is
  allowed, YouTube's included (an earlier "nothing from the platform is stored"
  rule, kept for the 30-day storage rule in YouTube's Developer Policies, no
  longer holds): a Record Mode take keeps each poster its board showed,
  so a replay draws it with no network, and the Webpage node keeps the last
  one it fetched (`params.poster`, written by `node-graph/WebpageVideoArea`),
  so an offline open shows it. `fetchPoster(link, done, fresh)` asks again on
  Refresh; `postersFromTake()` says a replay is drawing the take's.
- **Only the hosts' servers.** The thumbnail comes from `i.ytimg.com` or
  `i.vimeocdn.com`, nothing else an oEmbed body names.
- **The player identifies the app.** `playerPageHtml` is loaded with
  `PLAYER_BASE_URL` (`https://com.magerie.app/`), so the Referer is the app
  id; the page frames only `www.youtube-nocookie.com` and
  `player.vimeo.com`, and runs no script of its own.
- **No content is stored.** Nothing here reads, caches or exports video
  frames or audio.

## Dependencies

The native contract only (`magerie.http`). Execution tier, an
engine: no UI imports (`scripts/check-module-dag.mjs`).
