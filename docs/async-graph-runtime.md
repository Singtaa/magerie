# Asynchronous graph execution

The [JavaScript pipeline](../js/src/pipeline/README.md) passes graph edits to the
[native scheduler](../src/core/pipeline/Pipeline.h). The scheduler tracks dirty
nodes and reads their dependencies through the bound graph.

## Scheduling

An edit calls `RequestExecution()`. Several edits can share one evaluation pass,
called an epoch. `Pipeline::Tick()` starts a pending pass after the debounce
checks, continues an active pass or restarts it when a change requires one.

The scheduler divides a pass into slices. The default budget is 4 ms per slice.
A single operation can take longer. With a worker queue set by `SetEvalLane`,
the scheduler submits a slice to that queue and waits for completion before
starting another. Without a queue, it runs the slice on the main thread.

## Executors and cached outputs

A [native executor](../src/core/pipeline/ExecutorRegistry.h) takes an
`ExecuteRequest` and a `NativeExecutorContext` and returns an `ExecutorResult`.
The context provides textures and an `isCancelled` callback. Check for
cancellation between expensive operations.

The output cache key combines node type, parameter hash, input hash and output
width and height. The input hash covers connections and the resolved texture
IDs or JSON values. The clock is outside the key. During playback,
`invalidateTimeNodes` invalidates time-dependent outputs.

## Delivering results

A batch contains a `SettledNode` for each completed node. It carries `nodeId`,
`fromCache` and `outputs`. Before dispatching a JavaScript executor, the binding
delivers pending results so the executor can read upstream outputs.
Without a batch sink, listeners receive individual `NodeExecuted` or
`NodeCacheHit` events.
