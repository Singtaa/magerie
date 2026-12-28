#pragma once

// The pipeline binding's runs of one piece of a graph for one output: an
// Image node's layer filters and a transition's child graph, and for filters
// on video (#1060) a board region plus what a fed request carries to JS. Each
// output texture is the caller's (HandOutTexture). Internal to the pipeline
// binding (PipelineBindings.cpp registers it).

#include "scripting/JSRuntime.h"

namespace magerie {

class Pipeline;
struct ExecuteRequest;

// videoFed, graphId and videoInputs on a request object, set only when the
// request is fed (ExecuteRequest::videoFed), so every other request keeps
// its shape.
void SetVideoFedProps(JSContext* ctx, ::JSValue reqObj, const ExecuteRequest& req);
// A label reader's request (Pipeline::SetLabelReaderTypes): `inputSources`,
// each wired input's source label and type. Set only when there are any.
void SetInputSourceProps(JSContext* ctx, ::JSValue reqObj, const ExecuteRequest& req);

// handle.runRegion(graphId, bindings, exitNodeId, exitPortId, width, height,
// time): one frame of a board region. A binding is { nodeId, portId,
// textureId, width, height } or { nodeId, portId, number }. The output
// texture id is retained for the caller; "" on failure (the frame shows
// unfiltered).
::JSValue RunRegionFromJS(JSContext* ctx, Pipeline& p, int argc, ::JSValue* argv);
// handle.runRegionProbed(...runRegion's seven, probes [{nodeId, portId}])
// -> { textureId, probes: [textureId] }: what entered each probed input,
// retained for the caller ("" for none).
::JSValue RunRegionProbedFromJS(JSContext* ctx, Pipeline& p, int argc, ::JSValue* argv);
// handle.runFilterChildGraph(childGraphId, inputTextureId, width, height,
// timeOverride?) and handle.runTransitionChildGraph(childGraphId, outTexId,
// inTexId, outNodeId, inNodeId, progressNodeId, progress, width, height,
// timeOverride?): the child graph's output, retained for the caller; "" on
// failure.
::JSValue RunFilterChildGraphFromJS(JSContext* c, Pipeline& p, int argc, ::JSValue* argv);
::JSValue RunTransitionChildGraphFromJS(JSContext* c, Pipeline& p, int argc, ::JSValue* argv);

}  // namespace magerie
