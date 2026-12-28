#pragma once

// Param-driving inputs (#465 K0): an input port named `in-param-<key>`
// drives the node's `<key>` param. Pipeline.cpp calls this at dispatch
// prep, so native and JS executors both read the wired value from
// req.paramsJson. The rule and its limits are with the code.

#include "pipeline/Pipeline.h"

namespace magerie {

// Writes each wired `in-param-<key>` number into req.paramsJson, and adds a
// wired `in-seed` (the graph Seed) to the node's own `seed`.
void MergeParamDrivingInputs(ExecuteRequest& req);

} // namespace magerie
