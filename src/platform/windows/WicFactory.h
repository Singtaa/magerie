#pragma once

// The one way to get a WIC imaging factory on Windows. Every WIC user (image
// load and decode, PNG/JPEG/TIFF export, the PNG encoder, the clipboard, the
// video frame exporter) goes through ThreadWicFactory(), on whatever thread it
// runs on.
//
// Why a helper and not a bare CoCreateInstance: image decode and encode run on
// TaskQueue workers and engine threads as well as the main thread, and a
// thread that never joined a COM apartment can create a WIC factory only while
// SOME other thread in the process holds the multithreaded apartment open.
// A freshly launched app often has none, so the bare call returned
// CO_E_NOTINITIALIZED there: every embedded image decoded to nothing, Image
// nodes came up white, and the next save wrote the white layer over the art
// (found 2026-10-08, present since the async decode of #319). Anything that
// joined the MTA earlier (a paint stroke's PNG-encode worker) hid it, which is
// why it read as "works on my machine". Pinned by
// js/tests/image-reopen-fresh-process.test.tsx, which runs first in the suite.

#include <wrl/client.h>

struct IWICBitmapFrameDecode;
struct IWICBitmapSource;
struct IWICImagingFactory;

namespace magerie {

// The calling thread's WIC factory, or null if COM or WIC is unavailable.
//
// Joins the multithreaded apartment first when the thread has no apartment
// (a thread already in one, such as the main STA, is left as it is). That
// join is deliberately never undone: the factory outlives the call and needs
// its apartment for the thread's life.
//
// Borrowed pointer: do not Release it. It is cached per thread and leaked on
// purpose, because releasing a static COM object at process exit can run after
// windowscodecs.dll unloads.
// Wrapping it in a ComPtr for the length of a call is fine, the
// ComPtr adds and drops its own reference. A failure is never cached, so a
// later call retries.
IWICImagingFactory* ThreadWicFactory();

// A decoded frame as an sRGB source, for every WIC decoder (#790). In
// D2DRenderer.cpp, beside the colour conversion it runs.
Microsoft::WRL::ComPtr<IWICBitmapSource> SRGBSourceForFrame(IWICImagingFactory* wic, IWICBitmapFrameDecode* frame);

// A frame's EXIF orientation tag (1 to 8), wherever the container keeps it;
// 1 when it has none.
int WicOrientationOf(IWICBitmapFrameDecode* frame);

// `source` (a frame's pixels, after its conversions) turned as `frame`'s
// EXIF orientation says, so a picture imports as it is shown, as NSImage
// does on the Mac (#1372: a portrait phone photo, tag 6, came in on its
// side). `source` itself for tag 1, or when a step fails.
Microsoft::WRL::ComPtr<IWICBitmapSource> OrientedWicSource(IWICImagingFactory* wic, IWICBitmapFrameDecode* frame,
                                                           IWICBitmapSource* source);

} // namespace magerie
