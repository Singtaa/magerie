// The clipboard's bindings: magerie.copyToClipboard, getClipboardText,
// getClipboardChangeCount, the image and file-path reads, getClipboardFlavors
// (smart paste, #1090), and the test-only _setClipboardForTests.
// RegisterTestInjectionAPIs (TestInjectionBindings.cpp) calls
// RegisterClipboardAPIs.

#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/bindings/JSBytes.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "runtime/TestConfig.h"
#include "clipboard/Clipboard.h"
#include "record/Record.h"
#include "scripting/bindings/BindingServices.h"
#include "clipboard/ClipboardTestMode.h"
#include "clipboard/ImageSourceURL.h"
#include "clipboard/RawImage.h"
#include <string>
#include <vector>

namespace magerie {
namespace internal {

namespace {

// The clipboard this window reads and writes: while a take plays in a
// replay window, the take's (record/TakePlayer.h), so a replayed paste reads
// what the recorded one read and the person's clipboard is never touched;
// else the process's.
IClipboard& Clip(JSContext* c) {
    const BindingServices* svc = JSRuntime::Services(c);
    if (svc && svc->player) {
        if (IClipboard* replay = svc->player->Clipboard()) return *replay;
    }
    return GetClipboard();
}

}  // namespace

void RegisterClipboardAPIs(JSRuntime& runtime, JSValue& magerie) {

    // The process clipboard, GetClipboard() (core/clipboard/Clipboard.h), or a
    // replay's while a take plays (Clip above): the
    // platform one, or under --test the process-local one. No platform #if here:
    // a gated binding once no-op'd on Windows and failed every round-trip test.
    magerie.SetProperty("copyToClipboard", runtime.NewFunction("copyToClipboard",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_FALSE);
            const char* str = JS_ToCString(c, argv[0]);
            if (!str) return JSValue(c, JS_FALSE);
            Clip(c).SetText(str);
            JS_FreeCString(c, str);
            return JSValue(c, JS_TRUE);
        }));

    // copyToClipboardFlavors({ text, html?, tsv? }): boolean. One change that
    // carries the text and the table flavours (the Spreadsheet's copy, #1088).
    magerie.SetProperty("copyToClipboardFlavors", runtime.NewFunction("copyToClipboardFlavors",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1 || !JS_IsObject(argv[0])) return JSValue(c, JS_FALSE);
            auto str = [&](const char* name) {
                ::JSValue v = JS_GetPropertyStr(c, argv[0], name);
                std::string out;
                if (JS_IsString(v)) {
                    size_t len = 0;
                    if (const char* s = JS_ToCStringLen(c, &len, v)) {
                        out.assign(s, len);
                        JS_FreeCString(c, s);
                    }
                }
                JS_FreeValue(c, v);
                return out;
            };
            ClipboardFlavors flavors;
            flavors.html = str("html");
            flavors.tsv = str("tsv");
            Clip(c).SetFlavors(str("text"), flavors);
            return JSValue(c, JS_TRUE);
        }));

    magerie.SetProperty("getClipboardText", runtime.NewFunction("getClipboardText",
        [](JSContext* c, int argc, ::JSValue* argv) {
            std::string text = Clip(c).GetText();
            return JSValue(c, JS_NewString(c, text.c_str()));
        }));

    magerie.SetProperty("getClipboardChangeCount", runtime.NewFunction("getClipboardChangeCount",
        [](JSContext* c, int argc, ::JSValue* argv) {
            return JSValue(c, JS_NewInt32(c, Clip(c).GetChangeCount()));
        }));

    magerie.SetProperty("hasClipboardImage", runtime.NewFunction("hasClipboardImage",
        [](JSContext* c, int argc, ::JSValue* argv) {
            return JSValue(c, Clip(c).HasImage() ? JS_TRUE : JS_FALSE);
        }));

    magerie.SetProperty("getClipboardImagePath", runtime.NewFunction("getClipboardImagePath",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_NewString(c, ""));
            const char* destPath = JS_ToCString(c, argv[0]);
            if (!destPath) return JSValue(c, JS_NewString(c, ""));
            std::string path(destPath);
            JS_FreeCString(c, destPath);
            if (Clip(c).GetImageAsFile(path))
                return JSValue(c, JS_NewString(c, path.c_str()));
            return JSValue(c, JS_NewString(c, ""));
        }));

    magerie.SetProperty("getClipboardImageSourceURL", runtime.NewFunction("getClipboardImageSourceURL",
        [](JSContext* c, int argc, ::JSValue* argv) {
            (void)argc; (void)argv;
            std::string url = Clip(c).GetImageSourceURL();
            return JSValue(c, JS_NewString(c, url.c_str()));
        }));

    SetTestOnlyProperty(magerie, "_clipboardImageSourceURLForTests", runtime.NewFunction("_clipboardImageSourceURLForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1 || !JS_IsObject(argv[0])) return JSValue(c, JS_NewString(c, ""));
            auto field = [&](const char* name) {
                ::JSValue v = JS_GetPropertyStr(c, argv[0], name);
                std::string out;
                if (JS_IsString(v)) {
                    size_t len = 0;
                    if (const char* s = JS_ToCStringLen(c, &len, v)) {
                        out.assign(s, len);
                        JS_FreeCString(c, s);
                    }
                }
                JS_FreeValue(c, v);
                return out;
            };
            const std::string base = field("base");
            std::string url;
            ::JSValue cfVal = JS_GetPropertyStr(c, argv[0], "cfHtml");
            const bool hasCf = JS_IsString(cfVal);
            JS_FreeValue(c, cfVal);
            if (hasCf) {
                const clipboard::CfHtml cf = clipboard::ParseCfHtml(field("cfHtml"));
                url = clipboard::ImageSourceURL(cf.html, cf.sourceUrl.empty() ? base : cf.sourceUrl);
            } else {
                url = clipboard::ImageSourceURL(field("html"), base);
            }
            return JSValue(c, JS_NewString(c, url.c_str()));
        }));

    // _clipboardCfHtmlForTests({ build: html }): the CF_HTML payload Windows
    // writes; ({ parse: payload }): { html, document, sourceUrl } as Windows
    // reads it (src/core/clipboard/CfHtml.h).
    SetTestOnlyProperty(magerie, "_clipboardCfHtmlForTests", runtime.NewFunction("_clipboardCfHtmlForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1 || !JS_IsObject(argv[0])) return JSValue(c, JS_NULL);
            auto field = [&](const char* name, bool& present) {
                ::JSValue v = JS_GetPropertyStr(c, argv[0], name);
                std::string out;
                present = JS_IsString(v);
                if (present) {
                    size_t len = 0;
                    if (const char* s = JS_ToCStringLen(c, &len, v)) {
                        out.assign(s, len);
                        JS_FreeCString(c, s);
                    }
                }
                JS_FreeValue(c, v);
                return out;
            };
            bool hasBuild = false, hasParse = false;
            const std::string html = field("build", hasBuild);
            const std::string payload = field("parse", hasParse);
            if (hasBuild) {
                const std::string built = clipboard::BuildCfHtml(html);
                return JSValue(c, JS_NewStringLen(c, built.data(), built.size()));
            }
            if (!hasParse) return JSValue(c, JS_NULL);
            const clipboard::CfHtml cf = clipboard::ParseCfHtml(payload);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "html", JS_NewStringLen(c, cf.html.data(), cf.html.size()));
            JS_SetPropertyStr(c, obj, "document", JS_NewStringLen(c, cf.document.data(), cf.document.size()));
            JS_SetPropertyStr(c, obj, "sourceUrl", JS_NewStringLen(c, cf.sourceUrl.data(), cf.sourceUrl.size()));
            return JSValue(c, obj);
        }));

    // _clipboardRawImageForTests([ArrayBuffer, ...]): the index of the raw
    // image the Windows reader pastes from these candidates, -1 for none
    // (src/core/clipboard/RawImage.h). An entry that holds no bytes is no image.
    SetTestOnlyProperty(magerie, "_clipboardRawImageForTests", runtime.NewFunction("_clipboardRawImageForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1 || !JS_IsArray(argv[0])) return JSValue(c, JS_NewInt32(c, -1));
            ::JSValue lengthValue = JS_GetPropertyStr(c, argv[0], "length");
            int32_t length = 0;
            JS_ToInt32(c, &length, lengthValue);
            JS_FreeValue(c, lengthValue);
            std::vector<std::string> candidates;
            for (int32_t i = 0; i < length; i++) {
                ::JSValue entry = JS_GetPropertyUint32(c, argv[0], static_cast<uint32_t>(i));
                const JSBytes bytes = ReadJSBytes(c, entry);   // no bytes: no image
                candidates.emplace_back(bytes.data ? std::string(reinterpret_cast<const char*>(bytes.data), bytes.size) : std::string());
                JS_FreeValue(c, entry);
            }
            return JSValue(c, JS_NewInt32(c, clipboard::PickRawImage(candidates)));
        }));

    magerie.SetProperty("copyImageToClipboard", runtime.NewFunction("copyImageToClipboard",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_FALSE);
            const char* srcPath = JS_ToCString(c, argv[0]);
            if (!srcPath) return JSValue(c, JS_FALSE);
            bool ok = Clip(c).SetImageFromFile(srcPath);
            JS_FreeCString(c, srcPath);
            return JSValue(c, ok ? JS_TRUE : JS_FALSE);
        }));

    // PNG bytes (an ArrayBuffer or a typed array) onto the clipboard as an
    // image, no file between (the laser's Alt capture).
    magerie.SetProperty("copyImagePNGToClipboard", runtime.NewFunction("copyImagePNGToClipboard",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_FALSE);
            const JSBytes bytes = ReadJSBytes(c, argv[0]);
            if (!bytes.data || bytes.size == 0) return JSValue(c, JS_FALSE);
            const bool ok = Clip(c).SetImagePNG(std::string(reinterpret_cast<const char*>(bytes.data), bytes.size));
            return JSValue(c, ok ? JS_TRUE : JS_FALSE);
        }));

    magerie.SetProperty("getClipboardFilePaths", runtime.NewFunction("getClipboardFilePaths",
        [](JSContext* c, int argc, ::JSValue* argv) {
            auto paths = Clip(c).GetFilePaths();
            ::JSValue arr = JS_NewArray(c);
            for (size_t i = 0; i < paths.size(); i++) {
                JS_SetPropertyUint32(c, arr, (uint32_t)i,
                    JS_NewString(c, paths[i].c_str()));
            }
            return JSValue(c, arr);
        }));

    // Smart paste (#1090): the flavours js/src/paste classifies beyond the
    // text, file paths and image the bindings above read. Each string flavour
    // over the cap (the paste sheet's limit) comes back empty with
    // truncated set.
    magerie.SetProperty("getClipboardFlavors", runtime.NewFunction("getClipboardFlavors",
        [](JSContext* c, int argc, ::JSValue* argv) {
            (void)argc; (void)argv;
            constexpr size_t kMaxFlavorBytes = 50u * 1024u * 1024u;
            const ClipboardFlavors flavors = Clip(c).GetFlavors(kMaxFlavorBytes);
            auto strings = [c](const std::vector<std::string>& v) {
                ::JSValue arr = JS_NewArray(c);
                for (size_t i = 0; i < v.size(); i++)
                    JS_SetPropertyUint32(c, arr, (uint32_t)i, JS_NewStringLen(c, v[i].data(), v[i].size()));
                return arr;
            };
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "types", strings(flavors.types));
            JS_SetPropertyStr(c, obj, "html", JS_NewStringLen(c, flavors.html.data(), flavors.html.size()));
            JS_SetPropertyStr(c, obj, "tsv", JS_NewStringLen(c, flavors.tsv.data(), flavors.tsv.size()));
            JS_SetPropertyStr(c, obj, "urls", strings(flavors.urls));
            JS_SetPropertyStr(c, obj, "truncated", flavors.truncated ? JS_TRUE : JS_FALSE);
            return JSValue(c, obj);
        }));

    // Test-only: what another app's copy puts on the process-local clipboard
    // ({ text, html, tsv, urls, filePaths, types }, each optional). Replaces
    // the whole clipboard, as a real copy does.
    SetTestOnlyProperty(magerie, "_setClipboardForTests", runtime.NewFunction("_setClipboardForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1 || !JS_IsObject(argv[0]) || !clipboard_testmode::Enabled()) return JSValue(c, JS_FALSE);
            auto str = [&](const char* name) {
                ::JSValue v = JS_GetPropertyStr(c, argv[0], name);
                std::string out;
                if (JS_IsString(v)) {
                    size_t len = 0;
                    if (const char* s = JS_ToCStringLen(c, &len, v)) {
                        out.assign(s, len);
                        JS_FreeCString(c, s);
                    }
                }
                JS_FreeValue(c, v);
                return out;
            };
            auto list = [&](const char* name) {
                ::JSValue v = JS_GetPropertyStr(c, argv[0], name);
                std::vector<std::string> out;
                if (JS_IsArray(v)) {
                    uint32_t n = 0;
                    ::JSValue lenVal = JS_GetPropertyStr(c, v, "length");
                    JS_ToUint32(c, &n, lenVal);
                    JS_FreeValue(c, lenVal);
                    for (uint32_t i = 0; i < n; i++) {
                        ::JSValue e = JS_GetPropertyUint32(c, v, i);
                        size_t len = 0;
                        if (const char* s = JS_ToCStringLen(c, &len, e)) {
                            out.emplace_back(s, len);
                            JS_FreeCString(c, s);
                        }
                        JS_FreeValue(c, e);
                    }
                }
                JS_FreeValue(c, v);
                return out;
            };
            ClipboardFlavors flavors;
            flavors.html = str("html");
            flavors.tsv = str("tsv");
            flavors.urls = list("urls");
            flavors.types = list("types");
            clipboard_testmode::SetContents(str("text"), flavors, list("filePaths"));
            return JSValue(c, JS_TRUE);
        }));
}

} // namespace internal
} // namespace magerie
