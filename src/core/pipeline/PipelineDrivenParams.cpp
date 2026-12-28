#include "pipeline/PipelineDrivenParams.h"

#include "json/Json.h"

#include <cctype>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <string>

namespace magerie {

// Param-driving inputs (#465 K0)
//
// Port-id convention: an input port named `in-param-<key>` DRIVES the
// node's `<key>` param. The JS registry synthesizes these ports for
// params flagged `animatable: true` (withAnimatableParamPorts in
// js/src/nodes/registry.ts); this seam merges the wired value into the
// request's paramsJson at dispatch prep, so BOTH executor kinds see it
// with zero per-executor code: native ExecutorRegistry executors read
// it from req.paramsJson (core/json) and the JS dispatch callback
// parses req.paramsJson (NativePipelineEngine.dispatchExecutor). This
// request-level placement is deliberate: an override implemented in JS
// executors alone is dead code for the node types production runs
// natively (the six-round noise-Aspect lesson). The scheduler keeps
// treating node-type metadata as opaque; the port-id prefix is the
// entire contract. Cache correctness needs nothing here: a driven param
// is an input, so the inputsHash entry versions already re-key the
// downstream when the sampled value changes.

// Extract the numeric content of an upstream output's valueJson: a
// plain number ("42.5"), or the leading component of a numeric object -
// "x" (vector2/3/4) or "r" (color): matching the JS numeric-family
// downcast rule (trim to the first component). The port type system
// only lets numeric-family outputs reach a `number` input, so those are
// the only shapes that arrive here. Returns false when no finite number
// can be extracted.
static bool ParseDrivenNumberJson(const std::string& valueJson, double& out) {
    size_t i = 0;
    const size_t n = valueJson.size();
    while (i < n && std::isspace(static_cast<unsigned char>(valueJson[i]))) i++;
    if (i >= n) return false;
    if (valueJson[i] == '{') {
        for (const char* comp : { "\"x\"", "\"r\"" }) {
            const size_t at = valueJson.find(comp, i);
            if (at == std::string::npos) continue;
            size_t p = at + 3;  // both keys are 3 chars incl. quotes
            while (p < n && (std::isspace(static_cast<unsigned char>(valueJson[p])) || valueJson[p] == ':')) p++;
            char* end = nullptr;
            const double v = std::strtod(valueJson.c_str() + p, &end);
            if (end != valueJson.c_str() + p && std::isfinite(v)) { out = v; return true; }
        }
        return false;
    }
    char* end = nullptr;
    const double v = std::strtod(valueJson.c_str() + i, &end);
    if (end == valueJson.c_str() + i || !std::isfinite(v)) return false;
    out = v;
    return true;
}

// Replace (or append) a top-level `"key": <value>` in a flat JSON object
// string. Walks nested objects/arrays and escaped strings so only a
// genuinely top-level key matches. paramsJson comes from JSON.stringify,
// so the input is well-formed; a malformed string is left untouched.
static void SetTopLevelJsonNumber(std::string& json, const std::string& key, double value) {
    char num[40];
    std::snprintf(num, sizeof num, "%.17g", value);

    const size_t n = json.size();
    size_t open = json.find('{');
    if (open == std::string::npos) {
        json = "{\"" + key + "\":" + num + "}";
        return;
    }
    size_t i = open + 1;
    while (i < n) {
        const char c = json[i];
        if (c == '"') {
            // String start: at top level this is a candidate key.
            size_t j = i + 1;
            while (j < n && json[j] != '"') {
                if (json[j] == '\\') j++;
                j++;
            }
            if (j >= n) return;  // malformed
            const std::string candidate = json.substr(i + 1, j - i - 1);
            size_t k = j + 1;
            while (k < n && std::isspace(static_cast<unsigned char>(json[k]))) k++;
            if (k < n && json[k] == ':') {
                // Find the value's extent (balanced braces/brackets,
                // string-aware), so nested content never leaks keys into
                // this top-level walk.
                size_t vs = k + 1;
                while (vs < n && std::isspace(static_cast<unsigned char>(json[vs]))) vs++;
                size_t ve = vs;
                int vdepth = 0;
                bool inStr = false;
                while (ve < n) {
                    const char vc = json[ve];
                    if (inStr) {
                        if (vc == '\\') ve++;
                        else if (vc == '"') inStr = false;
                    } else if (vc == '"') {
                        inStr = true;
                    } else if (vc == '{' || vc == '[') {
                        vdepth++;
                    } else if (vc == '}' || vc == ']') {
                        if (vdepth == 0) break;  // closing the params object
                        vdepth--;
                    } else if (vc == ',' && vdepth == 0) {
                        break;
                    }
                    ve++;
                }
                if (candidate == key) {
                    json.replace(vs, ve - vs, num);
                    return;
                }
                i = ve;
                continue;
            }
            i = j + 1;
            continue;
        }
        if (c == '}') {
            // Object end without a match: append the key.
            bool empty = true;
            for (size_t q = open + 1; q < i; q++) {
                if (!std::isspace(static_cast<unsigned char>(json[q]))) { empty = false; break; }
            }
            const std::string insert = (empty ? "\"" : ",\"") + key + "\":" + num;
            json.insert(i, insert);
            return;
        }
        i++;
    }
}

// The graph Seed (SEED_INPUT_PORT_ID in js/src/nodes/types.ts): a wired
// `in-seed` ADDS to the node's own `seed` param instead of replacing it,
// so one Number node rolls a whole graph again while each node keeps apart
// from the others by its own Seed. A node without a saved seed counts as 0.
static constexpr char kSeedInputPort[] = "in-seed";

static double OwnSeed(const std::string& paramsJson) {
    json::Value params;
    if (!json::Parse(paramsJson, params)) return 0.0;
    return params.NumberOr("seed", 0.0);
}

// Fold every param-driving input into req.paramsJson. Accepts both the
// bare (`in-param-x`, tests/definitions) and production-prefixed
// (`<nodeId>-in-param-x`) port-id forms: the same dual-form rule as
// FindImageInput in ExecutorRegistry.cpp.
//
// LEAF-DISPATCH-ONLY: ProcessNode's subgraph-reentry and off-main-interior
// branches return BEFORE the merge call, so a driven `in-param-*` wire on a
// subgraph WRAPPER node is silently ignored (its interiors, which recurse
// through ProcessNode, merge normally). Fine today: no subgraph-like type
// declares animatable params: but if one ever does, the merge must move
// above those early returns or be repeated in ExecuteSubgraphReentrantly.
void MergeParamDrivingInputs(ExecuteRequest& req) {
    static constexpr char kPrefix[] = "in-param-";
    static constexpr size_t kPrefixLen = sizeof(kPrefix) - 1;
    if (req.inputs.empty()) return;
    const std::string nodePrefix = req.nodeId + "-";
    for (const auto& in : req.inputs) {
        const std::string* pid = &in.portId;
        std::string stripped;
        if (in.portId.compare(0, nodePrefix.size(), nodePrefix) == 0) {
            stripped = in.portId.substr(nodePrefix.size());
            pid = &stripped;
        }
        if (*pid == kSeedInputPort) {
            double wired = 0.0;
            if (in.valueJson.empty() || !ParseDrivenNumberJson(in.valueJson, wired)) continue;
            SetTopLevelJsonNumber(req.paramsJson, "seed", OwnSeed(req.paramsJson) + wired);
            continue;
        }
        if (pid->compare(0, kPrefixLen, kPrefix) != 0) continue;
        const std::string paramKey = pid->substr(kPrefixLen);
        if (paramKey.empty() || in.valueJson.empty()) continue;
        double v = 0.0;
        if (!ParseDrivenNumberJson(in.valueJson, v)) continue;
        SetTopLevelJsonNumber(req.paramsJson, paramKey, v);
    }
}

} // namespace magerie
