// Apple CoreML implementation of the on-device inference runtime (#359).
// Loads a .mlpackage (compiles to .mlmodelc) or a .mlmodelc, and runs float32
// tensor-in / tensor-out prediction via MLMultiArray. Runs on a TaskQueue
// worker (the binding marshals); MLModel prediction is thread-safe per Apple.

#include "platform/apple/shared/CoreMLRuntime.h"

#import <Foundation/Foundation.h>
#import <CoreML/CoreML.h>

#include <mutex>

namespace magerie {

namespace {

std::mutex gMutex;
uint64_t gNextHandle = 1;
// @(handle) -> MLModel*  and  @(handle) -> NSURL* (compiled .mlmodelc to clean up).
NSMutableDictionary<NSNumber*, MLModel*>* gModels = nil;
NSMutableDictionary<NSNumber*, NSURL*>* gCompiled = nil;

void EnsureMaps() {
    if (!gModels) gModels = [NSMutableDictionary dictionary];
    if (!gCompiled) gCompiled = [NSMutableDictionary dictionary];
}

int64_t ShapeCount(const std::vector<int64_t>& shape) {
    int64_t n = 1;
    for (int64_t d : shape) n *= (d > 0 ? d : 1);
    return n;
}

std::vector<int64_t> ShapeFromNSArray(NSArray<NSNumber*>* arr) {
    std::vector<int64_t> shape;
    for (NSNumber* n in arr) shape.push_back((int64_t)n.longLongValue);
    return shape;
}

// Read an MLMultiArray's values into a float vector. Fast path for contiguous
// Float32; correct (slow) per-element fallback for other dtypes.
std::vector<float> ReadMultiArray(MLMultiArray* arr) {
    const NSInteger count = arr.count;
    std::vector<float> out((size_t)count);
    if (arr.dataType == MLMultiArrayDataTypeFloat32) {
        const float* src = (const float*)arr.dataPointer;
        memcpy(out.data(), src, (size_t)count * sizeof(float));
    } else {
        for (NSInteger i = 0; i < count; i++) {
            out[(size_t)i] = [arr objectAtIndexedSubscript:i].floatValue;
        }
    }
    return out;
}

} // namespace

namespace {

uint64_t LoadModelImpl(const std::string& path, std::string& error) {
    @autoreleasepool {
        NSString* p = [NSString stringWithUTF8String:path.c_str()];
        NSURL* url = [NSURL fileURLWithPath:p];
        if (!url) { error = "invalid path: " + path; return 0; }

        NSURL* loadURL = url;
        NSURL* compiledURL = nil;
        // A .mlpackage must be compiled to a .mlmodelc first; a .mlmodelc loads directly.
        if (![p hasSuffix:@".mlmodelc"]) {
            NSError* cErr = nil;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
            compiledURL = [MLModel compileModelAtURL:url error:&cErr];
#pragma clang diagnostic pop
            if (!compiledURL) {
                error = std::string("compile failed: ") +
                    (cErr ? cErr.localizedDescription.UTF8String : "unknown");
                return 0;
            }
            loadURL = compiledURL;
        }

        MLModelConfiguration* cfg = [[MLModelConfiguration alloc] init];
        cfg.computeUnits = MLComputeUnitsAll;
        NSError* mErr = nil;
        MLModel* model = [MLModel modelWithContentsOfURL:loadURL configuration:cfg error:&mErr];
        if (!model) {
            error = std::string("load failed: ") +
                (mErr ? mErr.localizedDescription.UTF8String : "unknown");
            return 0;
        }

        std::lock_guard<std::mutex> lock(gMutex);
        EnsureMaps();
        uint64_t handle = gNextHandle++;
        gModels[@(handle)] = model;
        if (compiledURL) gCompiled[@(handle)] = compiledURL;
        return handle;
    }
}

MLModelInfo DescribeImpl(uint64_t handle) {
    MLModelInfo info;
    @autoreleasepool {
        MLModel* model = nil;
        {
            std::lock_guard<std::mutex> lock(gMutex);
            if (gModels) model = gModels[@(handle)];
        }
        if (!model) { info.error = "invalid model handle"; return info; }

        MLModelDescription* desc = model.modelDescription;
        for (NSString* name in desc.inputDescriptionsByName) {
            MLFeatureDescription* fd = desc.inputDescriptionsByName[name];
            MLTensor t;
            t.name = name.UTF8String;
            if (fd.multiArrayConstraint) t.shape = ShapeFromNSArray(fd.multiArrayConstraint.shape);
            info.inputs.push_back(t);
        }
        for (NSString* name in desc.outputDescriptionsByName) {
            MLFeatureDescription* fd = desc.outputDescriptionsByName[name];
            MLTensor t;
            t.name = name.UTF8String;
            if (fd.multiArrayConstraint) t.shape = ShapeFromNSArray(fd.multiArrayConstraint.shape);
            info.outputs.push_back(t);
        }
        info.ok = true;
    }
    return info;
}

MLPredictResult PredictImpl(uint64_t handle, const std::vector<MLTensor>& inputs) {
    MLPredictResult result;
    @autoreleasepool {
        MLModel* model = nil;
        {
            std::lock_guard<std::mutex> lock(gMutex);
            if (gModels) model = gModels[@(handle)];
        }
        if (!model) { result.error = "invalid model handle"; return result; }

        NSMutableDictionary<NSString*, MLFeatureValue*>* feats = [NSMutableDictionary dictionary];
        for (const MLTensor& in : inputs) {
            NSMutableArray<NSNumber*>* shape = [NSMutableArray array];
            for (int64_t d : in.shape) [shape addObject:@(d)];
            NSError* aErr = nil;
            MLMultiArray* arr = [[MLMultiArray alloc] initWithShape:shape
                                                           dataType:MLMultiArrayDataTypeFloat32
                                                              error:&aErr];
            if (!arr) {
                result.error = std::string("input alloc failed for ") + in.name;
                return result;
            }
            const int64_t want = ShapeCount(in.shape);
            if ((int64_t)in.data.size() != want) {
                result.error = std::string("input '") + in.name + "' data size " +
                    std::to_string(in.data.size()) + " != shape product " + std::to_string(want);
                return result;
            }
            memcpy(arr.dataPointer, in.data.data(), (size_t)want * sizeof(float));
            feats[[NSString stringWithUTF8String:in.name.c_str()]] =
                [MLFeatureValue featureValueWithMultiArray:arr];
        }

        NSError* pErr = nil;
        id<MLFeatureProvider> provider =
            [[MLDictionaryFeatureProvider alloc] initWithDictionary:feats error:&pErr];
        if (!provider) {
            result.error = std::string("feature provider failed: ") +
                (pErr ? pErr.localizedDescription.UTF8String : "unknown");
            return result;
        }

        NSError* rErr = nil;
        id<MLFeatureProvider> out = [model predictionFromFeatures:provider error:&rErr];
        if (!out) {
            result.error = std::string("predict failed: ") +
                (rErr ? rErr.localizedDescription.UTF8String : "unknown");
            return result;
        }

        for (NSString* name in out.featureNames) {
            MLFeatureValue* fv = [out featureValueForName:name];
            MLMultiArray* arr = fv.multiArrayValue;
            if (!arr) continue;
            MLTensor t;
            t.name = name.UTF8String;
            t.shape = ShapeFromNSArray(arr.shape);
            t.data = ReadMultiArray(arr);
            result.outputs.push_back(std::move(t));
        }
        result.ok = true;
    }
    return result;
}

void UnloadImpl(uint64_t handle) {
    @autoreleasepool {
        NSURL* compiled = nil;
        {
            std::lock_guard<std::mutex> lock(gMutex);
            if (gModels) [gModels removeObjectForKey:@(handle)];
            if (gCompiled) {
                compiled = gCompiled[@(handle)];
                [gCompiled removeObjectForKey:@(handle)];
            }
        }
        // Best-effort cleanup of the temp compiled .mlmodelc.
        if (compiled) [[NSFileManager defaultManager] removeItemAtURL:compiled error:nil];
    }
}

} // namespace

namespace {

class CoreMLInferenceRuntime final : public IInferenceRuntime {
public:
    bool Available() override { return true; }
    uint64_t LoadModel(const std::string& path, std::string& error) override { return LoadModelImpl(path, error); }
    MLModelInfo Describe(uint64_t handle) override { return DescribeImpl(handle); }
    MLPredictResult Predict(uint64_t handle, const std::vector<MLTensor>& inputs) override { return PredictImpl(handle, inputs); }
    void Unload(uint64_t handle) override { UnloadImpl(handle); }
};

} // namespace

std::unique_ptr<IInferenceRuntime> MakeCoreMLInferenceRuntime() {
    return std::make_unique<CoreMLInferenceRuntime>();
}

} // namespace magerie
