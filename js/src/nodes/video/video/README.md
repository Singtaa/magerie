# video (Video)

Source node for a video held inside the document: a pasted video file or address, or a dropped one copied in. Video Proxy (`../videoProxy`) is its twin that links to a file on disk instead. Shared design: [`../README.md`](../README.md), `js/src/video/README.md`.

- **Ports:** no inputs; `out-video` (video), a single-clip `VideoCompositionDesc`.
- **Params** (category INPUT, no generated rows): `assetRef` (`"assets/<id>"`, the whole file as one asset), `sourceGuid`, the probed metadata (`duration`, `fps`, `width`, `height`, `rotation`, `hasAudio`, `codec`) and the Optimize proxy (`proxyKey`, `proxyEnabled`, `proxyHeight`), as on Video Proxy.
- **Executor:** locates the asset (`context.locateAsset`, no read) and plays it from the OS video cache, written out of the `.mage` by a worker the first time this machine plays those bytes (`embeddedMediaPath`, key `e-<sha256>`). Empty while the document does not hold it.
- **Copy in:** `embedFileAsync` (`js/src/document`), a worker staging the file a chunk at a time; the save moves it into the `.mage`.
- **Body:** `node-graph/video/VideoNode.tsx`, the Video Proxy body over the cached file (no Relink: there is no outside file).
- **Files:** `definition.ts` only.
