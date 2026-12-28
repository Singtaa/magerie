#pragma once

// Pipeline values between native and JS, for PipelineBindings.cpp: property
// readers, NodePortOutput (texture, value and native handle), PipelineEvent,
// cache stats, the dirty-state and event-kind names.

extern "C" {
#include "quickjs.h"
}
#include "pipeline/Pipeline.h"

#include <cstdint>
#include <string>

namespace magerie {

bool ReadStringProp(JSContext* ctx, ::JSValue obj, const char* key, std::string& out);
bool ReadBoolProp(JSContext* ctx, ::JSValue obj, const char* key, bool& out);
bool ReadUint32Prop(JSContext* ctx, ::JSValue obj, const char* key, uint32_t& out);
bool ReadUint64Prop(JSContext* ctx, ::JSValue obj, const char* key, uint64_t& out);
const char* DirtyStateToString(NodeDirtyState s);
const char* EventKindToString(PipelineEventKind k);
::JSValue NodePortOutputToJS(JSContext* ctx, const NodePortOutput& o);
NodePortOutput JSToNodePortOutput(JSContext* ctx, ::JSValue obj);
::JSValue CacheStatsToJS(JSContext* ctx, const Pipeline::CacheStats& s);
::JSValue PipelineEventToJS(JSContext* ctx, const PipelineEvent& ev);

} // namespace magerie
