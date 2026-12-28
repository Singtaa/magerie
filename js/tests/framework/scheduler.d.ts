// React's scheduler, which react-reconciler bundles: the two calls the test
// boundary makes (testBoundary.ts), to learn where the scheduler sets its tick.
declare module "scheduler" {
    export const unstable_ImmediatePriority: number
    export function unstable_scheduleCallback(priority: number, callback: () => void): unknown
}
