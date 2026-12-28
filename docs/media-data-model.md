# Media in the document: what is true today, and what the rule is

Written 2026-09-16, reading from the code. Revised the same day once the three questions at the bottom of the first draft were answered; **the answers overturned this document's original recommendation**, and the revision is below rather than layered on top of it.

**The answers:**

1. *A Magerie document may be big, a few gigabytes, for example a reference board full of large images.*
2. *When a board with video is shared, the recipient gets EMPTY proxies, and every node downstream of an empty proxy must fail gracefully, meaning it is empty too, not an error.*
3. *Audio is always embedded.*

The first answer kills the size ceiling the first draft recommended as its smallest first step. A refusal at 64 MB is exactly wrong for a product whose documents are allowed to be gigabytes. What replaces it is not a smaller cap: it is the question of whether the format and the open, save and autosave paths actually hold up at that size. That question is now measured, not assumed, in Part 1.

The second and third answers are implemented, with tests. Part 4 records what changed.

---

## Part 1 - What is true today

### The container

A `.mage` file is a SQLite database (`js/src/document/README.md`). Three tables: a JSON manifest, a content-addressed `blobs` table keyed by SHA-256, and an `assets` table mapping a logical asset id to a blob hash. Identical bytes share one blob row, and refcounts drop orphans. So **deduplication and GC are already solved** - embedding the same 4 MB audio file into ten Audio Source nodes costs 4 MB, not 40.

A param never holds bytes. It holds one of three strings ([painting.md](painting.md#asset-ref-invariant-mage-is-the-only-container)):

| Form | Meaning |
|---|---|
| `assets/<id>` | embedded in this document |
| `mal:<id>` | from the shipped material/brush library |
| a filesystem path | an external reference |

### Who embeds and who references

Read from the definitions, not from intent:

| Node | What it stores | Where |
|---|---|---|
| **Image** (paint) | canvas pixels as PNG, asset id `canvas-<nodeId>(-layer-<layerId>)?.png` | embedded |
| **Image** (imported file) | `params.assetRef` -> `assets/<id>` | embedded |
| **Audio Source** | `params.assetRef` -> `assets/<id>`; comment says "audio files are small, unlike video - the asset-ref invariant permits it" | embedded |
| **Flipbook** | per-frame PNGs, `flipbook-<nodeId>-<frameId>.png` | embedded |
| **Timelapse** | recording manifest `timelapse-<nodeId>` + 8 MB segments `tlseg-<nodeId>-<sha256>` (#766, docs/archive/design/timelapse-segments-design.md) | embedded |
| **Image to Video / Frames to Video** | the baked result, `params.assetRef` | embedded |
| **Video** (since 15 Dec 2026, Part 2) | `params.assetRef` -> `assets/<id>`, the whole file | embedded |
| **Video Proxy** | `params.sourcePath` (external path) + `params.sourceGuid` | **referenced** |
| **Video Proxy** (optimized) | `params.proxyRef` -> `assets/<id>`, a downscaled encode, default 540p | **embedded** |

Two things worth pulling out of that table.

**Your rule is already the implemented rule.** `js/src/video/README.md` states it outright: "Original video bytes never enter the `.mage` BlobStore... The exceptions are small or self-produced media: audio files, low-res editing proxies and the bake outputs." Image embeds, Audio embeds, Video references. Nothing needs to change to get where you want to be.

**The embed-or-link choice already exists, inside Video Proxy.** The "Optimize" badge transcodes a 540p proxy and embeds it as `proxyRef`, while `sourcePath` keeps pointing at the original. So a Video Proxy can be in one of three states: reference only, reference plus embedded proxy, or reference-broken-with-embedded-proxy. That third state is real and is the most interesting one below.

### What happens when a referenced file is missing

`VideoProxyNode.tsx` checks `magerie.fs.exists(params.sourcePath)` on mount and on path change, and when it fails the node body swaps to a missing state with a **Relink** button. Relink opens a file dialog, writes the new `sourcePath`, keeps `sourceGuid` (so the node's identity survives the file moving), and clears `proxyRef` because the embedded proxy belonged to the old file.

That is a good per-node flow. What does not exist:

- **No document-level report.** Open a board with twenty Video Proxy nodes and three broken references, and nothing tells you. You find out by looking at each node, or by pressing play and seeing black.
- **No batch relink.** The common real case is "I moved my footage folder", which is twenty identical relinks, each through its own file dialog.
- **No relink by folder or by GUID scan.** `sourceGuid` exists precisely to make this possible, and nothing uses it for a bulk match.
- **Nothing on the open path.** The check is in the node body's `useEffect`, so it runs when the node renders. A node scrolled off-board has not checked yet.

### What happens on share

Two paths, and they behave differently.

**Publish** (the Publish node, `app/publishBake.ts`) uses `NodePackage` (`js/src/document/nodePackage/`), which is content-addressed: assets are uploaded as blobs by hash and fetched by hash. Embedded media therefore travels correctly, and dedupes across users. An **external path does not travel** - the string `/Users/artist/Footage/clip.mp4` is carried verbatim into a package that will be opened on a machine where it means nothing. There is a save-time guard for a different class of this problem (`scrubUserLibRefs.ts` clears `userLib:` refs so a saved doc depends only on itself and MAL), but **no equivalent guard, warning, or even a note for external media paths.**

**Copying the `.mage` to another machine** has the same shape: everything embedded arrives, every Video Proxy is broken, and the user finds out one node at a time.

So today: a board that is all Image + Audio + Flipbook is fully portable. A board with any Video Proxy is portable only with its footage folder alongside, reproduced at the same absolute path.

### How document size behaves at gigabyte scale

Answer 1 makes this the load-bearing question, so it is measured rather than reasoned about. Numbers below are from a headless run on this Mac against a real `.mage` built through the production `createDocument` / `writeAsset` / `save` / `openDocument` path.

**The shape of the format is right.** Two facts decide it:

- **`save()` writes ONLY the manifest.** `DocumentHandle.save` (`js/src/document/io.ts`) begins a transaction, calls `writeManifest(json)`, commits. Assets were already written incrementally by `writeAsset` as they changed. So a save costs the size of the graph JSON, not the size of the document.
- **`open` reads only metadata.** `openDocumentCore` builds the document from the manifest plus `store.listAssets()`, and `BlobStore::ListAssets` selects `id, type, hash, byte_size, original_path` - **not** the `data` column. Asset bytes load lazily through `readAsset`.

Measured on a 3 GB document (12 unique 256 MB assets, content-addressed so they could not dedupe):

| Operation | Time |
|---|---|
| `open` (read-only) | **0-1 ms** |
| `openDocumentForEdit` | **1 ms** |
| `save()` on the 3 GB document | **0-1 ms** |
| `readAsset` of one 256 MB blob | **45 ms** |
| `writeAsset` 16 MB | 63 ms |
| `writeAsset` 64 MB | 260 ms |
| `writeAsset` 256 MB | ~1000 ms |
| writing all 3 GB | 11.5 s |

Open and save **do not scale with document size at all**. Writing does, at roughly 250 MB/s, dominated by SHA-256 plus the copy into SQLite. A few-gigabyte reference board is a completely reasonable thing for this format to hold.

**Autosave is O(painted pixels), not O(document).** The recovery sidecar (`bakeBackupArchive` in `js/src/app/App.tsx`) writes painted canvases, timelapse logs and flipbook frames - the things that exist only in GPU memory and would be lost in a crash. It does **not** copy imported images, audio, proxies or bake outputs, because those already live in the saved `.mage`. Each painted layer also has an idempotency gate that skips anything unpainted since the last bake. So a gigabyte reference board full of imported images autosaves in the same time as an empty one.

The caveat, and the code says it itself: the bake is **on the main thread** ("Both are main-thread; the next perf step is moving them off it"), with a chunked-defer mechanism (#512) added because a big flipbook bake stalled it. That is a painting-scale problem, not a document-size one, and it is already tracked.

**Three real constraints remain, and none of them is a reason to cap document size.**

1. **Every asset read and write is whole-buffer-in-memory.** `BlobStore` does not use SQLite's incremental blob I/O (`sqlite3_blob_open` appears zero times in `BlobStore.cpp`); `ReadAsset` returns a `std::vector<uint8_t>` and `WriteAsset` takes one. A 256 MB asset therefore costs a 256 MB allocation in QuickJS **and** a copy into SQLite. The document can be gigabytes; any single asset in flight cannot be, without a spike.

2. **A single asset over ~954 MiB cannot be stored.** It used to fail SILENTLY; that is fixed (Part 4), and the ceiling itself remains. `SQLITE_MAX_LENGTH` is the vendored default of 1,000,000,000 bytes and is not overridden. Measured:

   | Asset size | Result |
   |---|---|
   | 900,000,000 bytes | written, reads back at full size |
   | 1,000,000,001 bytes | **write reports nothing; `readAsset` returns NULL** |
   | 1,200,000,000 bytes | same |

   `DocumentHandle.writeAsset` returned `void` and swallowed the store's `false` (`const ok = ...; if (!ok) return`), so no caller could tell. That was the one thing in this document worth calling a bug rather than a gap, and answer 3 made it reachable: "audio is always embedded" with no size refusal means a long enough uncompressed file (a 3 hour WAV is about 1.9 GB) silently did not persist. **The fix was not a cap - it was making the failure visible**, and Part 4 records it along with the three routes to removing the ceiling.

3. **There is no size guard on the embed path**, which was the first draft's headline. With answer 1 that is no longer a hole to close; it is simply the correct behaviour, with constraint 2 as its one hard edge.

---

## Part 2 - The model, as ruled

> A document embeds the media it **is**, and references the media it **reads**.

Painted pixels, imported images, flipbook frames, timelapse logs, bake outputs and **audio** are the work; they are in the file or the file is not the work. Source video is raw material that lives in the user's library and is typically an order of magnitude larger than the work.

**No size line separates them.** Audio and images embed, always. Video is the person's pick (below): the 16 Sep rule here was "type decides, always: video references", reversed for video on 15 Dec 2026.

### Video: the person picks; a paste copies

The reversal of the "video references" half of this rule asks two things. A pasted video (Cmd+V) must be 100% inside the Magerie document. A drop offers the choice of a proxy or a full copy of the video, so beside the Video Proxy node there is a real Video node that contains the full video data.

So there are two video source nodes, and the person decides which one a video becomes:

| Node | Holds | Made by |
|---|---|---|
| **Video** | `params.assetRef` -> `assets/<id>`: the whole file, copied in by a worker a chunk at a time (JS never holds the bytes) | Cmd+V of a video file or a video's address; a drop answered **Copy into Board**; **Copy into Board** on a Video Proxy's menu; an agent's `import_images` (`magerie import`) |
| **Video Proxy** | `params.sourcePath` + `params.sourceGuid`: a reference, as before | a drop answered **Link to File**; an agent's `import_images` with `video: "link"` (`magerie import --link`) |

- **A paste copies.** A copied video file or an http(s) video address becomes a Video node. An address downloads with progress first; a page, a sign-in wall or an error answer makes nothing and says so.
- **A drop asks.** A small chooser at the drop point: Copy into Board (the default, Enter), Link to File, and Don't Ask Again. Settings > General > Files > Dropped Videos keeps a pick (Ask, the default; Copy into Board; Link to File). With no menu to ask with (an agent's import), a drop links, as it always did.
- **An agent copies too**, so it can put videos on the board as easily as a person. `import_images` takes a video file or a video's address and copies it in, as a paste does; `video: "link"` makes a Video Proxy instead. The same read jail as a picture.
- **A proxy can become a Video node later.** Copy into Board on its menu swaps it in place, in one undo step, keeping its id (so its wires), place, size, name and guid.
- **The ceiling stands.** Above ~954 MiB (constraint 2, Part 1) the store cannot hold an asset, so a video that large is Link only: the chooser's Copy row is off, and with Copy kept in Settings such a drop links and says why.

A Video node plays from the OS cache: its bytes are written out once per content hash (`e-<sha256>.mp4`) and the playback engine reads that file. The document stays the only container; the cache file is derived and rebuilt when missing, like a proxy.

### Audio: always embedded

No reference fallback and no size refusal. One code path could previously leave an Audio Source holding a filesystem path, and it is gone (Part 4).

An agent's `import_images` (`magerie import`) takes a sound file (.mp3, .m4a, .wav, .aac) or a sound's web address and copies it in as an Audio Source node, as a drop does; a sound is never linked. The same read jail as a picture.

The one thing this rule collides with is constraint 2 above: above ~954 MiB SQLite cannot store the asset at all. The right response was not to reintroduce a refusal but to surface the failure, and that is now done - see Part 4. A drop that cannot be stored says so, naming the size and the limit, the way a drop that cannot be read already did.

### Video Proxy: reference, and EMPTY when unresolvable

A Video Proxy whose bytes are not present - foreign document, moved file - is **empty**:

- the executor emits `{ type: "empty" }`, at the graph level, not a descriptor over a dead path;
- the node body shows "File missing", the file's **basename only**, and a Relink button;
- nothing throws, anywhere down the chain.

**The embedded proxy is the exception and not a loophole.** If the user hit Optimize before sharing, the 540p bytes are in the document, the recipient really can play it, and emptiness would be a lie. So a missing original with a usable embedded proxy plays from the proxy - and that fallback deliberately ignores `proxyEnabled`, because that toggle is a preference about editing performance and "the original is gone" is not the moment to honour a preference for the original.

### Can a foreign `sourcePath` leak or error on the recipient's machine?

Checked, both halves:

- **Error: no.** The executor returns empty; the body renders a missing state. There is no path that throws.
- **Leak: not in the UI.** The missing state displays `fileName` - the basename - never the full path. The sender's directory structure is not shown.
- **But the path string does travel.** `params.sourcePath` is stored verbatim in the `.mage` and in a published `NodePackage`, so a recipient who inspects the file can read `/Users/artist/Footage/...`. That is a privacy consideration rather than a functional one, and it is the one thing here I would still raise (see the end).

### What the format needs

Nothing for size. The blob store, dedup, refcounting, GC, lazy reads and manifest-only saves already behave correctly at gigabyte scale; that is measured, above. The only additions worth making are visibility: surface the ~954 MiB per-asset failure, and keep whole-buffer reads off the hot path.

### What sharing needs

With answer 2, **no scrub step and no collect-media flow**. A foreign path resolving to empty *is* the sharing story: the recipient opens the board, sees quiet proxies with Relink buttons, and everything downstream is empty rather than broken. The first draft's "collect media" proposal is withdrawn - it solved a problem that the empty-proxy rule dissolves.

What sharing does need is the thing the first draft found missing and that now exists: a **document-level** answer instead of a per-node one.

---

## Part 3 - Missing media, at the document level

Each Video Proxy already checked its own file, in its own body's effect. That is the right per-node behaviour and the wrong scale: a node scrolled off-board has not rendered and so has not checked, so a board with twenty proxies and three dead references said nothing at all.

There is now one pass on open (`js/src/document/missingMedia.ts`, called from `applyOpenedDocument`): it reports "3 of 7 video sources are missing", names the files, and offers one folder pick that relinks every file it can find. A healthy document opens silently.

**One correction to the brief.** The task asked for relink "using `sourceGuid` to match a moved file". It cannot: `sourceGuid` is minted by `generateGuid()` at drop time and carries nothing about the file's bytes or name, so there is nothing to recognise on disk. What the guid genuinely does is give a source a stable identity *inside* the document, so relinking one node carries every clip that references it (`js/src/video/timelineOps.ts`). The property that survives a move is the **basename**, so that is what a folder pick matches on, and grouping is by `sourcePath` rather than by guid - two drops of the same file get different guids, so a guid-keyed group would miss the second.

---

## Part 4 - What changed in code

| Change | File |
|---|---|
| An unresolvable source emits empty at the graph level; embedded proxy is the exception | `js/src/nodes/video/videoProxy/definition.ts` |
| The audio reference fallback removed; a failed embed now fails the drop visibly | `js/src/node-graph/hooks/useGraphFileDrop.ts` |
| Document-level missing-media scan, summary and folder relink | `js/src/document/missingMedia.ts` |
| Open-time prompt and relink-all | `js/src/app/useMissingMediaPrompt.ts`, `js/src/app/applyOpenedDocument.ts`, `js/src/app/App.tsx` |

**Consumers of a video port, checked one by one.** All of these already went empty on an empty input before this change - the broken link was the Proxy alone:

| Consumer | Behaviour on empty input |
|---|---|
| `videoMonitor` | passes empty through |
| `videoExporter` | passes empty through |
| `videoTimeline` | per-port `if (input && input.type === "video")`, so an empty input contributes no clips |
| Export action (`useVideoExport`) | no descriptor gives a friendly "Nothing to Export" alert, not an error |
| `framesToVideo`, `videoRender` | not video-port consumers: their inputs are an image array and params |

### The ~954 MiB ceiling: made visible, and deliberately kept

`writeAsset` now **returns a boolean** instead of `void`, and no longer discards the store's refusal. It also checks the size before the boundary crossing, so an over-limit write fails in one comparison instead of after a gigabyte-scale buffer has been copied into C++, and the message can name the actual size. `embedFileToHandle` / `embedBufferToHandle` return `null` when the write did not land, which closes the hole at the one place every drop and paste goes through, and the audio drop distinguishes "could not read" from "too large - convert it first".

The implementation moved to `document/embedAsset.ts` because `context/DocumentContext` and the runtime twin in `app/` had two copies of it, and they had already drifted on exactly the rule that matters.

| | |
|---|---|
| `js/src/document/assetLimits.ts` | `MAX_ASSET_BYTES`, the predicate, the message |
| `js/src/document/io.ts` | `writeAsset` / `writeAssetText` return `boolean` |
| `js/src/document/embedAsset.ts` | one embed implementation, shared |

**What removing the ceiling would take, if it is ever revisited.** Three routes, with numbers:

| Route | What it buys | What it costs |
|---|---|---|
| **A. Raise `SQLITE_MAX_LENGTH`** toward its 2 GiB hard ceiling | one-line define; covers a 3 hour WAV (1.9 GB) | **moves the cliff, does not remove it** - a 4 hour WAV still fails - and a 2 GB asset means a 2 GB `ArrayBuffer` in QuickJS **plus** a copy in C++, roughly 4 GB transient. The 3 GB measurement run in this arc was OOM-killed once already. This trades a silent-loss bug for a crash. |
| **B. Chunk assets over a threshold** into multiple blob rows | **removes the ceiling entirely**; at 64 MB chunks a 1.9 GB asset is 30 rows; write throughput is unchanged (~250 MB/s, SHA-256 bound) | a storage-FORMAT change: per-chunk hashing so dedup still works, refcount and GC per chunk, reassembly on read, the binding, the Windows build |
| **C. Transcode audio to a compressed embed on import** | a 3 hour WAV becomes ~130 MB of AAC, so the realistic case stops existing | needs a NEW native audio-transcode binding on both platforms - `createProxy` is height-shaped and `exportComposition` is composition-shaped, so neither fits - and it fixes **only** audio, not a giant raster |

**Route B is the right answer and it is not a same-pass change.** Two reasons, and the second is the decisive one:

1. It touches the file format, which is the one layer where being fast is the wrong trade: a mistake there corrupts a user's document rather than showing a wrong pixel, and there is deliberately no CI.
2. **A chunked asset written by a newer build and opened by an older one has nothing to refuse it** - the older build would read the first chunk as the whole asset. Chunking therefore needs a format-compatibility decision, not just an implementation. (This reason first rested on Magerie Draft shipping the same format version as Magerie; Draft was removed in #855, and the reason stands without it.)

The memory constraint is the same fix twice, and worth doing together: a chunked write can take a FILE PATH and stream, so the bytes never materialise whole in JS at all. That is the shape `embedFileToHandle` wants - it currently does `readFileBuffer` on the whole file purely to hand it straight back across the boundary.

**DECIDED: leave the ceiling.** Large file sizes get dealt with properly in the future, not now. So the table above is a design record for whenever that happens, not a queue item, and chunking should not be picked up without a fresh decision - the format-compatibility question in reason 2 is the thing to settle first.

The shipped behaviour is therefore the end state for now: every over-limit write is refused loudly, nothing is silently lost, and the only realistic way to reach the limit is an uncompressed audio file, where the user is told the size, the limit, and to convert it.

---

## Questions: all answered

The first draft ended with three questions and the work raised a fourth. All four are decided; nothing in this document is open.

**Do shared documents carry the sender's file paths? YES - DECIDED: leave them.** The user shared the file, so it is their responsibility, to be handled more properly later.

For the record, the thing being accepted: `params.sourcePath` travels verbatim in the `.mage` and in a published package, so a recipient who inspects the file can read the sender's directory structure. It never displays - the UI shows the basename - and with the empty-proxy rule it never errors, so this is a privacy consideration and not a functional one. Leaving it is also what keeps relink-by-name possible at all, and it is how every NLE behaves. The alternatives, if "more properly later" ever arrives: store the basename only (relink still works, the original location is lost), or strip paths on publish while keeping them on save.
