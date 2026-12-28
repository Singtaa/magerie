// Cycles colours so each plotted equation gets a distinct identity.

/** Tuned for dark themes: readable on near-black, distinct at a glance. */
const DEFAULT_PALETTE: readonly string[] = [
    "#e94560",
    "#4fc3f7",
    "#9ccc65",
    "#ffb74d",
    "#ba68c8",
    "#4db6ac",
]

export function colorForIndex(i: number): string {
    return DEFAULT_PALETTE[((i % DEFAULT_PALETTE.length) + DEFAULT_PALETTE.length) % DEFAULT_PALETTE.length]
}
