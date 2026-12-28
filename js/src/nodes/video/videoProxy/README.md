# videoProxy (Video Proxy)

Source node for video files dropped on the board. Shared design + invariants: [`../README.md`](../README.md), `js/src/video/README.md`.

- **Ports:** no inputs; `out-video` (video), a single-clip `VideoCompositionDesc`.
- **Params** (category INPUT, `paramsVersion: 2`, no auto-generated rows): `sourcePath` + `sourceGuid` (external path + stable GUID; bytes are NEVER embedded), probed metadata cached for badges (`duration`, `fps`, `width`, `height`, `rotation`, `hasAudio`, `codec`), and the Optimize proxy (`proxyKey`, its key in the OS cache (#1086); `proxyRef`, a proxy an older document embedded; `proxyEnabled`; `proxyHeight` 540 default).
- **Executor:** pure and instant; `makeSingleClipDescriptor` over the original path, with the cached proxy (`findCachedProxy`) or a legacy embedded one (`ensureProxyExtracted`) when enabled; the source gone, the cached proxy plays. Probing is async UI-side work (`useGraphFileDrop` / `VideoProxyNode`).
- **Body:** `node-graph/video/VideoProxyNode.tsx` (poster, meta chip, missing-file relink, in-place bin preview #560, Optimize panel).
- **Files:** `definition.ts` only.
