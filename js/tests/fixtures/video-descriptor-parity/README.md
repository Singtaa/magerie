# Video descriptor parity baselines

One JSON file per fixture in `js/tests/video-descriptor-parity.test.tsx`
(#819): a composition descriptor as the Mac engine parses and lowers it, in
the shared model of `src/core/video/LoweredComposition.h`, with paths reduced
to file names. Recorded on the Mac (the reference); the Mac must match them
exactly, and Windows must match them except for the differences listed in the
test's `KNOWN_WINDOWS_DRIFT`.

Record (Mac only, never on Windows):

```sh
touch js/tests/fixtures/video-descriptor-parity/.record
./test.sh --filter video-descriptor-parity
rm js/tests/fixtures/video-descriptor-parity/.record
```

A re-record changes what the Mac is pinned to, so review the diff: it should
only ever follow a deliberate behaviour change.
