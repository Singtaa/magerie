# Seed Node

A word in, a seed number out. Wire its output to the Seed input of every seeded node (Noise, Scatter, Run Off, Flood Fill and the rest) and one word picks the whole graph's randomness: type a word and the picture changes; change one letter and it changes again. Each node's own Seed still adds to it, so two Noise nodes on one word stay different.

## Ports

- `in-text` Word (text): when wired, the upstream text replaces the typed word.
- `out-value` Seed (number): a whole number from 0 to 99,999.

## Behaviour

- The seed is FNV-1a over the word's UTF-16 units, modulo 100,000 (`seedFromText`). The same word gives the same seed on every machine and platform; it is pinned in `js/tests/seed-node.test.tsx`, so changing the hash changes every saved board's pictures.
- Spaces around the word are dropped; case counts ("Island" and "island" differ). An empty word is seed 0.
- Edits run live, a keystroke at a time.
- The range stays under 2^24, so a seed reaches a GPU kernel as an exact whole number.

## Files

- `definition.ts`: node definition, executor and `seedFromText`
- `index.ts`: barrel
