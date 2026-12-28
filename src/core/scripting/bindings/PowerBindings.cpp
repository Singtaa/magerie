#include "scripting/bindings/PowerBindings.h"

#include "power/LongJob.h"

namespace magerie {

void PowerBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    auto powerNS = runtime.NewObject();

    // [{ kind, count }] for each kind with a hold taken now, in Kind order.
    powerNS.SetProperty("longJobs", runtime.NewFunction("longJobs",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            const longjob::State st = longjob::GetState();
            ::JSValue arr = JS_NewArray(c);
            uint32_t n = 0;
            for (int i = 0; i < longjob::kKindCount; i++) {
                if (st.jobsByKind[i] <= 0) continue;
                ::JSValue o = JS_NewObject(c);
                JS_SetPropertyStr(c, o, "kind", JS_NewString(c, longjob::KindName(static_cast<longjob::Kind>(i))));
                JS_SetPropertyStr(c, o, "count", JS_NewFloat64(c, static_cast<double>(st.jobsByKind[i])));
                JS_SetPropertyUint32(c, arr, n++, o);
            }
            return JSValue(c, arr);
        }));

    magerieNS.SetProperty("power", std::move(powerNS));
}

} // namespace magerie
