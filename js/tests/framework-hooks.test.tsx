// Two beforeEach (or afterEach) hooks in one describe both run, in
// registration order. A second registration used to replace the first
// silently, so a describe that added a reset hook beside a setup hook lost
// the setup with no error (#822 item 25).

import { describe, test, expect, beforeEach, afterEach } from "./framework"

describe("framework hooks: two of a kind in one describe", () => {
    const order: string[] = []
    beforeEach(() => { order.push("a") })
    beforeEach(async () => {
        await Promise.resolve()
        order.push("b")
    })
    afterEach(() => { order.push("x") })
    afterEach(() => { order.push("y") })

    test("both beforeEach hooks ran, first registered first", () => {
        expect(order.join("")).toBe("ab")
    })

    test("both afterEach hooks ran after the previous test, in order", () => {
        expect(order.join("")).toBe("abxyab")
    })
})
