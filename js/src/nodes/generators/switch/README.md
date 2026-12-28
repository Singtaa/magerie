# Switch

Pass-through router: forwards one of up to 4 image inputs to the output based on `selection`. Falls back to the first connected input if the selected one is empty.

- **Type:** `switch`
- **Category:** GENERATORS
- **Pass-through:** yes (`isPassThrough: true`): uses `passThroughGPUHandle()` to acquire its own refcount on the routed texture.

## Gotchas

- `selection`: numeric so a Time/Curve/Math chain can drive it (#506); `paramsVersion` 2: v1 stored a select string `"1".."4"`, `migrateParams` parses it to a clamped number. Its slider tops out at the inputs shown (`maxShownInputs`), and the executor clamps a driven value the same way. A value stored past them (Selection 4, then C's wire removed, which hides D) is kept and reads as the last input shown, the one it picks
- Inputs A and B show; C and D grow as they are wired (`capabilities.growingInputs` by `ids`, the hidden `inputCount` count, a `"2"`..`"4"` dropdown before port review B6)

## Files

- `definition.ts`: ports, params, migration, pass-through execute
