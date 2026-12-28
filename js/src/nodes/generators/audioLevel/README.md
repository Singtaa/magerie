# Audio Level Node

Turns the audio of a composition into a `signal`: a baked, sampled channel that
follows how loud the sound is over time. The source end of the signal-driven
parameter chain, and the only part of it that needs native work.

Design record: [docs/signal-design.md](../../../../../docs/signal-design.md).

## Gotchas

- `in-video`: an Audio Source, a Video Proxy with sound, or a Timeline

## Behavior

- Resolves the **audible** clips of the incoming composition: muted clips,
  video clips with `audioEnabled: false`, and sources the probe says have no
  audio track contribute nothing. Muting a clip in the Timeline therefore shows
  up in the signal.
- Asks native for a windowed envelope per clip
  (`getAudioEnvelope` in `js/src/video/audioReads.ts`, over
  `magerie.video.audioEnvelope`), places each into its slot on the
  composition's timeline, and combines overlapping lanes by max.
- **One decode per `(path, window, hz, mode)`**, cached. The executor **never
  awaits**: a cache miss starts the decode and emits an empty (unusable)
  channel, so a bound field keeps its static value; the landing re-dirties the
  consumer and the next pass reads the warm cache. Awaiting would park the node,
  which never produces inside a clip subgraph's synchronous interior. Never a
  decode per frame.
- `gain` scales the level and clamps it at 1.
- Emits an empty channel when nothing is wired or nothing is audible. That is a
  value, not an error: everything downstream handles it.

## Discoverability

It is what a backward drag out of a signal input spawns
(`PORT_TYPE_SOURCE_DEFAULTS.signal`), because "where does a signal come from"
has one answer this feature exists for. It arrives with nothing wired, so it
carries a `bodyHint` - with no audio it emits an empty channel and would
otherwise look exactly like a working node doing nothing.

## Files

- `definition.ts`: params, window collection (`collectAudibleWindows`, also exported), the cached decode, placement
