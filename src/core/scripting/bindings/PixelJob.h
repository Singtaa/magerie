#pragma once

// An exact pass over a texture's pixels on the CPU, for the few ops that are
// a stated exception to GPU-first (Color Drop's bottleneck map, #1392; Fill
// Hollows and Flow's drainage; Route's least-cost path). The pixels come back
// as RGBA8; a job rewrites them in place and they go back up as a new RGBA8
// texture, a read answers numbers instead (an ArrayBuffer of float32).
// StartPixelJob does it off the main thread: an async readback, the work on a
// TaskQueue worker, the upload and `done` on the main thread. RunPixelJob is
// the same, synchronous, for a read that leaves the board (an export, a
// headless run).

#include "scripting/JSRuntime.h"
#include <atomic>
#include <cstdint>
#include <functional>
#include <string>
#include <vector>

namespace magerie {

/** Rewrites RGBA8 pixels in place. False drops the job: it was cancelled or
 *  failed. Runs on a worker for StartPixelJob, so it touches nothing else. */
using PixelWork = std::function<bool(std::vector<uint8_t>& px, int width, int height, const std::atomic<bool>* cancel)>;

/** The work on `src`'s pixels, synchronously: an OwnedTexture, or "" when
 *  the texture could not be read or the work failed. */
::JSValue RunPixelJob(JSContext* c, const std::string& src, const PixelWork& work);

/** The work off the main thread. `done` (a JS function) is called on the main
 *  thread with the OwnedTexture, or null when the work failed; never after
 *  CancelPixelJob. `name` labels the worker task. Returns the job's id, or 0
 *  when it could not start (`done` is then never called). */
uint32_t StartPixelJob(JSContext* c, const std::string& src, PixelWork work, ::JSValue done, const char* name);

/** Reads RGBA8 pixels into `out`. False drops the read: it was cancelled
 *  or failed. Runs on a worker for StartPixelRead, so it touches nothing else. */
using PixelRead = std::function<bool(const std::vector<uint8_t>& px, int width, int height, std::vector<float>& out, const std::atomic<bool>* cancel)>;

/** The read on `src`'s pixels, synchronously: an ArrayBuffer of the numbers
 *  as float32, or null when the texture could not be read or the read failed. */
::JSValue RunPixelRead(JSContext* c, const std::string& src, const PixelRead& read);

/** The read off the main thread, as StartPixelJob: `done` gets the
 *  ArrayBuffer, or null when it failed. Cancelled with CancelPixelJob. */
uint32_t StartPixelRead(JSContext* c, const std::string& src, PixelRead read, ::JSValue done, const char* name);

/** Drops a job StartPixelJob or StartPixelRead began: its `done` is never called. */
void CancelPixelJob(uint32_t id);

} // namespace magerie
