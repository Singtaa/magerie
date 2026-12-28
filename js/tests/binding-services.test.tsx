// App keeps BindingServices current for the bindings (#926 A6): every place
// that sets a service sets its field in the same call (App::Set), and every
// release clears both (App::Release; the golden path's quit check reads that).
// These cases catch a set-point that forgets the field: a binding would then
// read a stale or null service where App holds a live one.

import { describe, test, expect } from "./framework"

describe("binding services: each field holds what App does (#926 A6)", () => {
    test("after startup", () => {
        expect(magerie._staleBindingServicesForTests()).toEqual([])
    })

    test("after the video engine is recreated", () => {
        // Liveness: the recreate set-point ran.
        expect(magerie.video._recreateEngineForTests()).toBe(true)
        expect(magerie._staleBindingServicesForTests()).toEqual([])
    })
})
