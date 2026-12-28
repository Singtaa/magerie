# Time Node

Outputs a number value, driven by time during playback or set manually.

## Behavior

- **Paused:** Outputs `value` directly. User can drag to set manually.
- **Playing:** Outputs `time * speed`. The `value` parameter displays the driven output in realtime.

## Files

- `definition.ts`: params + execute

## Usage

Connect the Time node's output to any number input port (e.g., SDF Shape rotation, Noise offset) to animate that parameter over time. Adjust `speed` to control animation rate.
