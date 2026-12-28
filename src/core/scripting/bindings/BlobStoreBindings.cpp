#include "scripting/bindings/BlobStoreBindings.h"
#include "scripting/bindings/JSBytes.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "scripting/JSBoundary.h"
#include "storage/BlobStore.h"
#include "runtime/CrashKillPoint.h"
#include "scripting/bindings/BindingServices.h"
#include "storage/WorkingCopy.h"
#include "scripting/HeldCallback.h"
#include "async/MainThreadQueue.h"

#include <chrono>
#include <thread>

namespace magerie {

// The context is still alive here (JSRuntime::DestroyStates), and what this
// state still holds has to go with it (#1092): a prototype's methods are C
// functions that keep the context, and so the whole heap, alive.
BlobStoreBindingState::~BlobStoreBindingState() {
    if (!ctx) return;
    JS_FreeValue(ctx, storeProto);
}

static BlobStoreBindingState* GetState(JSContext* ctx) {
    return JSRuntime::FindState<BlobStoreBindingState>(ctx);
}

static BlobStore* GetStore(JSContext* ctx, ::JSValue obj) {
    auto* state = GetState(ctx);
    if (!state) return nullptr;

    ::JSValue idVal = JS_GetPropertyStr(ctx, obj, "_storeId");
    if (JS_IsUndefined(idVal)) return nullptr;

    double id;
    JS_ToFloat64(ctx, &id, idVal);
    JS_FreeValue(ctx, idVal);

    auto it = state->stores.find(static_cast<uint64_t>(id));
    if (it == state->stores.end()) return nullptr;
    return it->second.get();
}

static ::JSValue CreateStoreHandle(JSContext* ctx, std::unique_ptr<BlobStore> store) {
    if (!store) return JS_NULL;

    auto* state = GetState(ctx);
    if (!state) return JS_NULL;

    uint64_t id = state->nextStoreId++;
    state->stores[id] = std::move(store);

    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPrototype(ctx, obj, state->storeProto);
    JS_SetPropertyStr(ctx, obj, "_storeId", JS_NewFloat64(ctx, static_cast<double>(id)));
    return obj;
}

// Build a plain JS object representing an AssetMeta record.
static ::JSValue AssetMetaToJS(JSContext* ctx, const AssetMeta& meta) {
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "id",           JS_NewString(ctx, meta.id.c_str()));
    JS_SetPropertyStr(ctx, obj, "type",         JS_NewString(ctx, meta.type.c_str()));
    JS_SetPropertyStr(ctx, obj, "hash",         JS_NewString(ctx, meta.hash.c_str()));
    JS_SetPropertyStr(ctx, obj, "size",         JS_NewFloat64(ctx, static_cast<double>(meta.byteSize)));
    JS_SetPropertyStr(ctx, obj, "originalPath", JS_NewString(ctx, meta.originalPath.c_str()));
    return obj;
}

void BlobStoreBindings::Register(JSRuntime& runtime, JSValue& magerie) {
    JSContext* ctx = runtime.GetContext();
    auto* state = GetState(ctx);
    if (!state) return;

    auto blobstore = runtime.NewObject();

    // Create handle prototype
    state->ctx = ctx;
    state->storeProto = JS_NewObject(ctx);

    // readManifest(): string | null
    JS_SetPropertyStr(ctx, state->storeProto, "readManifest",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            BlobStore* s = GetStore(c, thisVal);
            if (!s) return JS_NULL;
            auto result = s->ReadManifest();
            if (!result) return JS_NULL;
            return JS_NewString(c, result->c_str());
        }, "readManifest", 0));

    // writeManifest(json: string): boolean
    JS_SetPropertyStr(ctx, state->storeProto, "writeManifest",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            BlobStore* s = GetStore(c, thisVal);
            if (!s || argc < 1) return JS_NewBool(c, false);
            const char* json = JS_ToCString(c, argv[0]);
            if (!json) return JS_NewBool(c, false);
            bool ok = s->WriteManifest(json);
            JS_FreeCString(c, json);
            // Golden path --crash (#791): the manifest is written, the save
            // has not committed. Everything the save wrote before this point
            // must be rolled back with it on the next open.
            if (ok) CrashKillPointForTests("save-manifest-written");
            return JS_NewBool(c, ok);
        }, "writeManifest", 1));

    // hasAsset(id: string): boolean
    JS_SetPropertyStr(ctx, state->storeProto, "hasAsset",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            BlobStore* s = GetStore(c, thisVal);
            if (!s || argc < 1) return JS_NewBool(c, false);
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NewBool(c, false);
            bool ok = s->HasAsset(id);
            JS_FreeCString(c, id);
            return JS_NewBool(c, ok);
        }, "hasAsset", 1));

    // getAsset(id: string): AssetMeta | null
    JS_SetPropertyStr(ctx, state->storeProto, "getAsset",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            BlobStore* s = GetStore(c, thisVal);
            if (!s || argc < 1) return JS_NULL;
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NULL;
            auto meta = s->GetAsset(id);
            JS_FreeCString(c, id);
            if (!meta) return JS_NULL;
            return AssetMetaToJS(c, *meta);
        }, "getAsset", 1));

    // readAssetText(id: string): string | null
    JS_SetPropertyStr(ctx, state->storeProto, "readAssetText",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            BlobStore* s = GetStore(c, thisVal);
            if (!s || argc < 1) return JS_NULL;
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NULL;
            auto result = s->ReadAssetText(id);
            JS_FreeCString(c, id);
            if (!result) return JS_NULL;
            return JS_NewString(c, result->c_str());
        }, "readAssetText", 1));

    // writeAssetText(id: string, type: string, content: string, originalPath?: string): boolean
    JS_SetPropertyStr(ctx, state->storeProto, "writeAssetText",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            BlobStore* s = GetStore(c, thisVal);
            if (!s || argc < 3) return JS_NewBool(c, false);

            const char* id      = JS_ToCString(c, argv[0]);
            const char* type    = id ? JS_ToCString(c, argv[1]) : nullptr;
            const char* content = (id && type) ? JS_ToCString(c, argv[2]) : nullptr;
            if (!id || !type || !content) {
                if (id)      JS_FreeCString(c, id);
                if (type)    JS_FreeCString(c, type);
                if (content) JS_FreeCString(c, content);
                return JS_NewBool(c, false);
            }

            std::string originalPath;
            if (argc >= 4 && !JS_IsUndefined(argv[3]) && !JS_IsNull(argv[3])) {
                const char* op = JS_ToCString(c, argv[3]);
                if (op) {
                    originalPath = op;
                    JS_FreeCString(c, op);
                }
            }

            bool ok = s->WriteAssetText(id, type, content, originalPath);
            JS_FreeCString(c, id);
            JS_FreeCString(c, type);
            JS_FreeCString(c, content);
            return JS_NewBool(c, ok);
        }, "writeAssetText", 4));

    // readAsset(id: string): ArrayBuffer | null
    JS_SetPropertyStr(ctx, state->storeProto, "readAsset",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            BlobStore* s = GetStore(c, thisVal);
            if (!s || argc < 1) return JS_NULL;
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NULL;
            auto result = s->ReadAsset(id);
            JS_FreeCString(c, id);
            if (!result) return JS_NULL;
            return JS_NewArrayBufferCopy(c, result->data(), result->size());
        }, "readAsset", 1));

    // writeAsset(id: string, type: string, data: ArrayBuffer, originalPath?: string): boolean
    JS_SetPropertyStr(ctx, state->storeProto, "writeAsset",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            BlobStore* s = GetStore(c, thisVal);
            if (!s || argc < 3) return JS_NewBool(c, false);

            const char* id   = JS_ToCString(c, argv[0]);
            const char* type = id ? JS_ToCString(c, argv[1]) : nullptr;
            if (!id || !type) {
                if (id) JS_FreeCString(c, id);
                return JS_NewBool(c, false);
            }

            size_t   size = 0;
            uint8_t* data = ReadJSBytes(c, &size, argv[2]);
            if (!data && size > 0) {
                JS_FreeCString(c, id);
                JS_FreeCString(c, type);
                return JS_NewBool(c, false);
            }

            std::string originalPath;
            if (argc >= 4 && !JS_IsUndefined(argv[3]) && !JS_IsNull(argv[3])) {
                const char* op = JS_ToCString(c, argv[3]);
                if (op) {
                    originalPath = op;
                    JS_FreeCString(c, op);
                }
            }

            std::vector<uint8_t> buffer(data, data + size);
            bool ok = s->WriteAsset(id, type, buffer, originalPath);
            JS_FreeCString(c, id);
            JS_FreeCString(c, type);
            return JS_NewBool(c, ok);
        }, "writeAsset", 4));

    // copyAssetFrom(source: StoreHandle, id: string): boolean
    JS_SetPropertyStr(ctx, state->storeProto, "copyAssetFrom",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            BlobStore* s = GetStore(c, thisVal);
            BlobStore* source = argc >= 2 ? GetStore(c, argv[0]) : nullptr;
            if (!s || !source) return JS_NewBool(c, false);
            const char* id = JS_ToCString(c, argv[1]);
            if (!id) return JS_NewBool(c, false);
            bool ok = s->CopyAssetFrom(*source, id);
            JS_FreeCString(c, id);
            return JS_NewBool(c, ok);
        }, "copyAssetFrom", 2));

    // precopyBlobsFrom(source, hashes, onProgress | null, onDone): boolean
    // On a thread of its own (#1084): a copy can take seconds, and a task
    // queue worker is shared with image decodes. Progress at most ten times a
    // second, then onDone(count) on the main thread.
    JS_SetPropertyStr(ctx, state->storeProto, "precopyBlobsFrom",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            BlobStore* dest = GetStore(c, thisVal);
            BlobStore* source = argc >= 4 ? GetStore(c, argv[0]) : nullptr;
            if (!dest || !source || dest == source || !JS_IsFunction(c, argv[3])) return JS_NewBool(c, false);
            std::vector<std::string> hashes;
            const ::JSValue lenVal = JS_GetPropertyStr(c, argv[1], "length");
            uint32_t len = 0;
            JS_ToUint32(c, &len, lenVal);
            JS_FreeValue(c, lenVal);
            for (uint32_t i = 0; i < len; i++) {
                const ::JSValue v = JS_GetPropertyUint32(c, argv[1], i);
                if (const char* s = JS_IsString(v) ? JS_ToCString(c, v) : nullptr) {
                    hashes.emplace_back(s);
                    JS_FreeCString(c, s);
                }
                JS_FreeValue(c, v);
            }
            std::shared_ptr<HeldCallback> onProgress = JS_IsFunction(c, argv[2])
                ? HoldJSCallback(c, JS_DupValue(c, argv[2]), "blobstore.precopyBlobsFrom progress") : nullptr;
            std::shared_ptr<HeldCallback> onDone = HoldJSCallback(c, JS_DupValue(c, argv[3]), "blobstore.precopyBlobsFrom callback");
            // Registered here, on the thread that closes stores: a close from
            // now on waits for the job.
            auto job = std::make_unique<BlobStore::Precopy>(*dest, *source, std::move(hashes));
            std::thread([job = std::move(job), onProgress, onDone]() mutable {
                auto lastPost = std::chrono::steady_clock::now() - std::chrono::seconds(1);
                const size_t present = job->Run([&](uint64_t done, uint64_t total) {
                    if (!onProgress) return;
                    const auto now = std::chrono::steady_clock::now();
                    if (done < total && now - lastPost < std::chrono::milliseconds(100)) return;
                    lastPost = now;
                    MainThreadQueue::Post([onProgress, done, total] {
                        JSContext* pc = onProgress->Context();
                        if (!pc) return;   // the runtime went in a reload (#828)
                        ::JSValue args[2] = {JS_NewFloat64(pc, static_cast<double>(done)), JS_NewFloat64(pc, static_cast<double>(total))};
                        JS_FreeValue(pc, onProgress->Call(2, args));
                    });
                });
                // Unregistered before the answer: a close inside onDone does not wait.
                job.reset();
                MainThreadQueue::Post([onProgress, onDone, present] {
                    if (JSContext* dc = onDone->Context()) {
                        ::JSValue arg = JS_NewFloat64(dc, static_cast<double>(present));
                        JS_FreeValue(dc, onDone->Call(1, &arg));
                    }
                    onDone->Release();
                    if (onProgress) onProgress->Release();
                });
            }).detach();
            return JS_NewBool(c, true);
        }, "precopyBlobsFrom", 4));

    // stageFileAsync(id, type, path, originalPath | null, onDone | null): boolean (#1084 P2)
    // A file (a render's output) into asset `id` on a thread of its own:
    // read, hashed and written a chunk at a time, never whole in memory and
    // never on the main thread. onDone(ok) on the main thread; ok = the asset
    // names the file's bytes. Closing the store stops it at its next chunk.
    JS_SetPropertyStr(ctx, state->storeProto, "stageFileAsync",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            BlobStore* store = GetStore(c, thisVal);
            if (!store || argc < 3) return JS_NewBool(c, false);
            const auto str = [c](::JSValue v) {
                const char* s = JS_IsString(v) ? JS_ToCString(c, v) : nullptr;
                std::string out = s ? s : "";
                if (s) JS_FreeCString(c, s);
                return out;
            };
            std::string id = str(argv[0]), type = str(argv[1]), path = str(argv[2]);
            std::string originalPath = argc >= 4 ? str(argv[3]) : "";
            if (id.empty() || type.empty() || path.empty()) return JS_NewBool(c, false);
            std::shared_ptr<HeldCallback> onDone = argc >= 5 && JS_IsFunction(c, argv[4])
                ? HoldJSCallback(c, JS_DupValue(c, argv[4]), "blobstore.stageFileAsync callback") : nullptr;
            auto job = std::make_unique<BlobStore::StageFile>(*store, std::move(id), std::move(type), std::move(path), std::move(originalPath));
            std::thread([job = std::move(job), onDone]() mutable {
                const bool ok = job->Run();
                job.reset();   // unregistered before the answer
                if (!onDone) return;
                MainThreadQueue::Post([onDone, ok] {
                    if (JSContext* dc = onDone->Context()) {
                        ::JSValue arg = JS_NewBool(dc, ok);
                        JS_FreeValue(dc, onDone->Call(1, &arg));
                    }
                    onDone->Release();
                });
            }).detach();
            return JS_NewBool(c, true);
        }, "stageFileAsync", 5));

    // dropAssetsAsync(ids, hashes, onDone | null): boolean (#1084)
    // A staging store's moved-in assets deleted on a thread of its own after
    // a save: the delete rewrites and frees a whole blob, too long for the
    // main thread. onDone(count) on the main thread.
    JS_SetPropertyStr(ctx, state->storeProto, "dropAssetsAsync",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            BlobStore* store = GetStore(c, thisVal);
            if (!store || argc < 2) return JS_NewBool(c, false);
            const auto strings = [c](::JSValue arr) {
                std::vector<std::string> out;
                const ::JSValue lenVal = JS_GetPropertyStr(c, arr, "length");
                uint32_t len = 0;
                JS_ToUint32(c, &len, lenVal);
                JS_FreeValue(c, lenVal);
                for (uint32_t i = 0; i < len; i++) {
                    const ::JSValue v = JS_GetPropertyUint32(c, arr, i);
                    const char* s = JS_IsString(v) ? JS_ToCString(c, v) : nullptr;
                    out.emplace_back(s ? s : "");
                    if (s) JS_FreeCString(c, s);
                    JS_FreeValue(c, v);
                }
                return out;
            };
            const std::vector<std::string> ids = strings(argv[0]), hashes = strings(argv[1]);
            if (ids.size() != hashes.size()) return JS_NewBool(c, false);
            std::vector<std::pair<std::string, std::string>> pairs;
            for (size_t i = 0; i < ids.size(); i++) pairs.emplace_back(ids[i], hashes[i]);
            std::shared_ptr<HeldCallback> onDone = argc >= 3 && JS_IsFunction(c, argv[2])
                ? HoldJSCallback(c, JS_DupValue(c, argv[2]), "blobstore.dropAssetsAsync callback") : nullptr;
            auto job = std::make_unique<BlobStore::Drop>(*store, std::move(pairs));
            std::thread([job = std::move(job), onDone]() mutable {
                const size_t dropped = job->Run();
                job.reset();   // unregistered before the answer
                if (!onDone) return;
                MainThreadQueue::Post([onDone, dropped] {
                    if (JSContext* dc = onDone->Context()) {
                        ::JSValue arg = JS_NewFloat64(dc, static_cast<double>(dropped));
                        JS_FreeValue(dc, onDone->Call(1, &arg));
                    }
                    onDone->Release();
                });
            }).detach();
            return JS_NewBool(c, true);
        }, "dropAssetsAsync", 3));

    // aliasAsset(id: string, type: string, fromId: string): boolean
    JS_SetPropertyStr(ctx, state->storeProto, "aliasAsset",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            BlobStore* s = GetStore(c, thisVal);
            if (!s || argc < 3) return JS_NewBool(c, false);
            const char* id = JS_ToCString(c, argv[0]);
            const char* type = JS_ToCString(c, argv[1]);
            const char* fromId = JS_ToCString(c, argv[2]);
            bool ok = id && type && fromId && s->AliasAsset(id, type, fromId);
            if (id) JS_FreeCString(c, id);
            if (type) JS_FreeCString(c, type);
            if (fromId) JS_FreeCString(c, fromId);
            return JS_NewBool(c, ok);
        }, "aliasAsset", 3));

    // deleteAsset(id: string): boolean
    JS_SetPropertyStr(ctx, state->storeProto, "deleteAsset",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            BlobStore* s = GetStore(c, thisVal);
            if (!s || argc < 1) return JS_NewBool(c, false);
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NewBool(c, false);
            bool ok = s->DeleteAsset(id);
            JS_FreeCString(c, id);
            return JS_NewBool(c, ok);
        }, "deleteAsset", 1));

    // listAssets(): AssetMeta[]
    JS_SetPropertyStr(ctx, state->storeProto, "listAssets",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            BlobStore* s = GetStore(c, thisVal);
            if (!s) return JS_NewArray(c);
            auto assets = s->ListAssets();
            ::JSValue arr = JS_NewArray(c);
            for (size_t i = 0; i < assets.size(); i++) {
                JS_SetPropertyUint32(c, arr, static_cast<uint32_t>(i),
                    AssetMetaToJS(c, assets[i]));
            }
            return arr;
        }, "listAssets", 0));

    JS_SetPropertyStr(ctx, state->storeProto, "begin",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            BlobStore* s = GetStore(c, thisVal);
            return JS_NewBool(c, s && s->Begin());
        }, "begin", 0));

    JS_SetPropertyStr(ctx, state->storeProto, "commit",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            BlobStore* s = GetStore(c, thisVal);
            return JS_NewBool(c, s && s->Commit());
        }, "commit", 0));

    JS_SetPropertyStr(ctx, state->storeProto, "saveTransaction",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            using Result = BlobStore::TransactionResult;
            BlobStore* s = GetStore(c, thisVal);
            auto result = Result::Failed;
            if (s && argc >= 1 && JS_IsString(argv[0])) {
                const JSValue phase(c, JS_DupValue(c, argv[0]));
                const auto name = phase.ToString();
                if (name == "begin") result = s->BeginTransaction();
                else if (name == "commit") result = s->CommitTransaction();
            }
            if (result == Result::Ok) return JS_NewString(c, "ok");
            if (result == Result::Locked) return JS_NewString(c, "locked");
            if (result == Result::NotKept) return JS_NewString(c, "not-kept");
            return JS_NewString(c, "failed");
        }, "saveTransaction", 1));

    JS_SetPropertyStr(ctx, state->storeProto, "rollback",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            BlobStore* s = GetStore(c, thisVal);
            return JS_NewBool(c, s && s->Rollback());
        }, "rollback", 0));

    // inTransaction(): boolean
    JS_SetPropertyStr(ctx, state->storeProto, "inTransaction",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            BlobStore* s = GetStore(c, thisVal);
            return JS_NewBool(c, s && s->InTransaction());
        }, "inTransaction", 0));

    // hasMoved(): boolean, the file was renamed over or deleted since the open.
    JS_SetPropertyStr(ctx, state->storeProto, "hasMoved",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            BlobStore* s = GetStore(c, thisVal);
            return JS_NewBool(c, s && s->HasMoved());
        }, "hasMoved", 0));

    // compact(): boolean — runs `PRAGMA auto_vacuum = INCREMENTAL; VACUUM;`
    // to reclaim freelist pages. Slow on large files. See BlobStore::Compact.
    JS_SetPropertyStr(ctx, state->storeProto, "compact",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            BlobStore* s = GetStore(c, thisVal);
            return JS_NewBool(c, s && s->Compact());
        }, "compact", 0));

    // getPath(): string | null
    JS_SetPropertyStr(ctx, state->storeProto, "getPath",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            BlobStore* s = GetStore(c, thisVal);
            if (!s) return JS_NULL;
            return JS_NewString(c, s->GetPath().c_str());
        }, "getPath", 0));

    // isReadOnly(): boolean
    //
    // True for handles created via openReadOnly(). Mutator methods
    // (writeAsset / writeManifest / deleteAsset / begin / commit /
    // rollback) on a read-only handle silently return false; callers
    // can probe this flag to fail loudly instead.
    JS_SetPropertyStr(ctx, state->storeProto, "isReadOnly",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            BlobStore* s = GetStore(c, thisVal);
            return JS_NewBool(c, s && s->IsReadOnly());
        }, "isReadOnly", 0));

    // close(): void
    JS_SetPropertyStr(ctx, state->storeProto, "close",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            auto* st = GetState(c);
            if (!st) return JS_UNDEFINED;
            ::JSValue idVal = JS_GetPropertyStr(c, thisVal, "_storeId");
            if (JS_IsUndefined(idVal)) return JS_UNDEFINED;
            double id;
            JS_ToFloat64(c, &id, idVal);
            JS_FreeValue(c, idVal);
            st->stores.erase(static_cast<uint64_t>(id));
            JS_SetPropertyStr(c, thisVal, "_storeId", JS_UNDEFINED);
            return JS_UNDEFINED;
        }, "close", 0));

    // Namespace functions

    blobstore.SetProperty("open", runtime.NewFunction("open",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_NULL);
            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_NULL);
            const BindingServices* svc = JSRuntime::Services(c);
            const WorkingCopies* copies = svc ? svc->workingCopies : nullptr;
            const bool workingCopy = copies && copies->IsWorkingCopy(path);
            // A working copy's copy-back keeps the old file, beside the
            // document on the share.
            const bool keepOldFile = !workingCopy && !(argc >= 2 && JS_IsBool(argv[1]) && !JS_ToBool(c, argv[1]));
            auto store = BlobStore::Open(path, keepOldFile);
            // A working copy's save waits out its copy-back's snapshot, which
            // copies the local file (well under a second for a gigabyte):
            // bounded, so a stuck snapshot fails the save cleanly instead.
            if (store && workingCopy) store->SetBusyTimeout(kWorkingCopyBusyMs);
            JS_FreeCString(c, path);
            return JSValue(c, CreateStoreHandle(c, std::move(store)));
        }));

    // fromNewerVersion(path): boolean, a newer Magerie's .mage.
    blobstore.SetProperty("fromNewerVersion", runtime.NewFunction("fromNewerVersion",
        [](JSContext* c, int argc, ::JSValue* argv) {
            const char* path = argc >= 1 ? JS_ToCString(c, argv[0]) : nullptr;
            const bool newer = path && BlobStore::FromNewerVersion(path);
            if (path) JS_FreeCString(c, path);
            return JSValue(c, JS_NewBool(c, newer));
        }));

    blobstore.SetProperty("openReadOnly", runtime.NewFunction("openReadOnly",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_NULL);
            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_NULL);
            auto store = BlobStore::OpenReadOnly(path);
            JS_FreeCString(c, path);
            return JSValue(c, CreateStoreHandle(c, std::move(store)));
        }));

    blobstore.SetProperty("create", runtime.NewFunction("create",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_NULL);
            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_NULL);
            auto store = BlobStore::Create(path);
            JS_FreeCString(c, path);
            return JSValue(c, CreateStoreHandle(c, std::move(store)));
        }));

    SetTestOnlyProperty(blobstore, "setReadDelayForTests", runtime.NewFunction("setReadDelayForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            double ms = 0;
            if (argc >= 1 && JS_IsNumber(argv[0])) JS_ToFloat64(c, &ms, argv[0]);
            BlobStore::SetReadDelayForTests(ms > 0 ? static_cast<uint32_t>(ms) : 0u);
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(blobstore, "setPrecopyChunkBytesForTests", runtime.NewFunction("setPrecopyChunkBytesForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            double bytes = 0;
            if (argc >= 1 && JS_IsNumber(argv[0])) JS_ToFloat64(c, &bytes, argv[0]);
            BlobStore::SetPrecopyChunkBytesForTests(bytes > 0 ? static_cast<int>(bytes) : 0);
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(blobstore, "countThreadIoForTests", runtime.NewFunction("countThreadIoForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            std::string onlyFile;
            if (argc >= 2 && JS_IsString(argv[1])) {
                if (const char* s = JS_ToCString(c, argv[1])) { onlyFile = s; JS_FreeCString(c, s); }
            }
            BlobStore::CountThreadIoForTests(argc >= 1 && JS_ToBool(c, argv[0]) == 1, onlyFile);
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(blobstore, "countedIoForTests", runtime.NewFunction("countedIoForTests",
        [](JSContext* c, int, ::JSValue*) {
            const BlobStore::CountedIo io = BlobStore::CountedIoForTests();
            ::JSValue out = JS_NewObject(c);
            JS_SetPropertyStr(c, out, "statements", JS_NewFloat64(c, static_cast<double>(io.statements)));
            JS_SetPropertyStr(c, out, "readBytes", JS_NewFloat64(c, static_cast<double>(io.readBytes)));
            JS_SetPropertyStr(c, out, "largestRead", JS_NewFloat64(c, static_cast<double>(io.largestRead)));
            JS_SetPropertyStr(c, out, "writeBytes", JS_NewFloat64(c, static_cast<double>(io.writeBytes)));
            JS_SetPropertyStr(c, out, "commits", JS_NewFloat64(c, static_cast<double>(io.commits)));
            JS_SetPropertyStr(c, out, "written", JS_NewFloat64(c, static_cast<double>(io.written)));
            return JSValue(c, out);
        }));

    magerie.SetProperty("blobstore", std::move(blobstore));
}

} // namespace magerie
