// progress, http, inference, ws: work runs on a native worker (TaskQueue),
// callbacks fire on the main thread.

import type { Subscription } from "./magerie-handles"

/** Tensors are float32, row-major, explicit shapes. isAvailable() is false
 *  in a build without a backend. */
export interface InferenceBinding {
    isAvailable(): boolean;
    loadModel(
        path: string,
        callback: (result: { ok: boolean; id?: number; error?: string }) => void
    ): void;
    describe(id: number): {
        ok: boolean;
        inputs: Array<{ name: string; shape: number[] }>;
        outputs: Array<{ name: string; shape: number[] }>;
        error?: string;
    };
    predict(
        id: number,
        inputs: Array<{ name: string; shape: number[]; data: Float32Array }>,
        callback: (result: {
            ok: boolean;
            outputs?: Array<{ name: string; shape: number[]; data: ArrayBuffer }>;
            error?: string;
        }) => void
    ): void;
    unloadModel(id: number): void;
}

/** src/core/progress/README.md. */
export interface ProgressEntry {
    /** Non-zero. */
    id: number;
    label: string;
    current: number;
    /** 0 = indeterminate. */
    total: number;
    /** Epoch ms. */
    startedAtMs: number;
    status: "active" | "cancelled" | "failed" | "done";
    error?: string;
}

declare module "./magerie" {
  interface MagerieGlobal {
    /** Thread-safe: worker threads call update/isCancelled without QuickJS.
     *  <ProgressToasts /> renders it. */
    /** core/power/, read-only. */
    power: {
      /** The long jobs holding the machine awake now, by kind: "video export",
       *  "proxy", "render" (a frame export: the Render and every bake),
       *  "add-on download". Kinds with none running are left out. */
      longJobs(): Array<{ kind: string; count: number }>;
    };
    progress: {
      /** `total` 0 (default) = indeterminate. */
      start(label: string, total?: number): number;
      /** Clamped to total; non-monotonic updates ignored. Throttled (1% or
       *  50 ms), so call it every step. */
      update(id: number, current: number): void;
      /** Snaps current to total. */
      done(id: number): void;
      /** `error` shows in the toast. */
      fail(id: number, error?: string): void;
      /** Cooperative: the op must check `isCancelled` and unwind. */
      cancel(id: number): void;
      /** Lock-free. */
      isCancelled(id: number): boolean;
      /** Terminal entries only, once the UI is done animating. An entry
       *  still active is kept: an op that stops without a word cancels
       *  first, then clears. */
      clear(id: number): void;
      /** Sorted by id. */
      getSnapshot(): ProgressEntry[];
      /** @owns unsubscribe() */
      subscribe(callback: (entries: ProgressEntry[]) => void): Subscription;
    };
    http: {
      /** An empty url never calls back. */
      request(
        options: {
          url: string;
          method?: string;
          headers?: Record<string, string>;
          /** A string goes UTF-8; an ArrayBuffer or TypedArray as raw bytes.
           *  Anything else logs and sends no body. */
          body?: string | ArrayBuffer | Uint8Array;
          binaryResponse?: boolean;
          timeoutSeconds?: number;
        },
        callback: (response: {
          ok: boolean;
          status: number;
          /** Absent when empty. */
          body?: string;
          data?: ArrayBuffer;
          error?: string;
        }) => void
      ): void;

      /** Streams to disk, hashing as it goes. Resumable (HTTP Range);
       *  onProgress is throttled. The machine stays out of idle sleep until
       *  onComplete has run (#941): the add-on installer is the caller. undefined,
       *  and no callback, on an empty url or destPath. */
      download(
        options: {
          url: string;
          destPath: string;
          resume?: boolean;
          timeoutSeconds?: number;
          headers?: Record<string, string>;
        },
        callbacks: {
          onProgress?: (received: number, total: number) => void;
          onComplete: (result: {
            ok: boolean;
            status: number;
            bytesWritten: number;
            sha256?: string;
            error?: string;
          }) => void;
        }
      ): { cancel(): void } | undefined;
    };
    /** CoreML on Apple, ONNX Runtime + DirectML on Windows. */
    inference: InferenceBinding;
    /** One persistent connection. */
    ws: {
      /** Closes any existing connection first. */
      connect(
        url: string,
        callbacks: {
          onOpen?: () => void;
          onMessage?: (data: { text: string }) => void;
          onClose?: (info: { code: number; reason: string }) => void;
          onError?: (info: { error: string }) => void;
        }
      ): void;

      /** No-op unless connected. */
      send(text: string): void;

      close(code?: number, reason?: string): void;

      isConnected(): boolean;
    };
  }
}

export {}
