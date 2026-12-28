// SharedValue Tests
// Tests the SharedValue animation API including useSharedValue, withSpring, withTiming

import { withSpring, withTiming, springs } from "magerie-react"
import {
    describe,
    test,
    expect,
} from "./framework"

// Tests

describe("SharedValue - Native API", () => {
    test("magerie.createSharedValue creates a value", () => {
        const id = magerie.createSharedValue(5)
        expect(id).toBeGreaterThan(0)
        magerie.destroySharedValue(id)
    })

    test("magerie.getSharedValue returns initial value", () => {
        const id = magerie.createSharedValue(42)
        const value = magerie.getSharedValue(id)
        expect(value).toBe(42)
        magerie.destroySharedValue(id)
    })

    test("magerie.setSharedValue updates value immediately", () => {
        const id = magerie.createSharedValue(0)
        magerie.setSharedValue(id, 100)
        const value = magerie.getSharedValue(id)
        expect(value).toBe(100)
        magerie.destroySharedValue(id)
    })

    test("magerie.isSharedValueAnimating returns boolean", () => {
        const id = magerie.createSharedValue(0)
        const animating = magerie.isSharedValueAnimating(id)
        expect(typeof animating).toBe("boolean")
        expect(animating).toBe(false)
        magerie.destroySharedValue(id)
    })

    test("magerie.animateSharedValueSpring starts animation", () => {
        const id = magerie.createSharedValue(0)
        magerie.animateSharedValueSpring(id, 100, { stiffness: 300, damping: 15 })
        const animating = magerie.isSharedValueAnimating(id)
        expect(animating).toBe(true)
        magerie.cancelSharedValueAnimation(id)
        magerie.destroySharedValue(id)
    })

    test("magerie.animateSharedValueTiming starts animation", () => {
        const id = magerie.createSharedValue(0)
        magerie.animateSharedValueTiming(id, 100, { duration: 200 })
        const animating = magerie.isSharedValueAnimating(id)
        expect(animating).toBe(true)
        magerie.cancelSharedValueAnimation(id)
        magerie.destroySharedValue(id)
    })

    test("magerie.cancelSharedValueAnimation stops animation", () => {
        const id = magerie.createSharedValue(0)
        magerie.animateSharedValueSpring(id, 100, { stiffness: 300, damping: 15 })
        expect(magerie.isSharedValueAnimating(id)).toBe(true)
        magerie.cancelSharedValueAnimation(id)
        expect(magerie.isSharedValueAnimating(id)).toBe(false)
        magerie.destroySharedValue(id)
    })
})

describe("SharedValue - Animation Progress", () => {
    test("spring animation progresses over time", () => {
        const id = magerie.createSharedValue(0)
        magerie.animateSharedValueSpring(id, 100, { stiffness: 300, damping: 15 })

        const initialValue = magerie.getSharedValue(id)

        magerie.advanceTime(100)
        magerie.flushLayout()

        const midValue = magerie.getSharedValue(id)
        expect(midValue).toBeGreaterThan(initialValue)

        magerie.cancelSharedValueAnimation(id)
        magerie.destroySharedValue(id)
    })

    test("timing animation progresses over time", () => {
        const id = magerie.createSharedValue(0)
        magerie.animateSharedValueTiming(id, 100, { duration: 200 })

        const initialValue = magerie.getSharedValue(id)

        magerie.advanceTime(100)
        magerie.flushLayout()

        const midValue = magerie.getSharedValue(id)
        expect(midValue).toBeGreaterThan(initialValue)

        magerie.cancelSharedValueAnimation(id)
        magerie.destroySharedValue(id)
    })

    test("timing animation completes at target value", () => {
        const id = magerie.createSharedValue(0)
        magerie.animateSharedValueTiming(id, 100, { duration: 100 })

        // Advance past completion
        magerie.advanceTime(150)
        magerie.flushLayout()

        const finalValue = magerie.getSharedValue(id)
        expect(finalValue).toBe(100)
        expect(magerie.isSharedValueAnimating(id)).toBe(false)

        magerie.destroySharedValue(id)
    })
})

describe("SharedValue - withSpring and withTiming", () => {
    test("withSpring creates animation assignment", () => {
        const assignment = withSpring(100)
        expect(assignment.__animatedValue).toBe(true)
        expect(assignment.toValue).toBe(100)
        expect(assignment.type).toBe("spring")
    })

    test("withSpring accepts config", () => {
        const assignment = withSpring(100, { stiffness: 400, damping: 20 })
        expect(assignment.toValue).toBe(100)
        expect((assignment.config as { stiffness?: number }).stiffness).toBe(400)
        expect((assignment.config as { damping?: number }).damping).toBe(20)
    })

    test("withTiming creates animation assignment", () => {
        const assignment = withTiming(50)
        expect(assignment.__animatedValue).toBe(true)
        expect(assignment.toValue).toBe(50)
        expect(assignment.type).toBe("timing")
    })

    test("withTiming accepts config", () => {
        const assignment = withTiming(50, { duration: 300, easing: "easeInOut" })
        expect(assignment.toValue).toBe(50)
        expect((assignment.config as { duration?: number }).duration).toBe(300)
        expect((assignment.config as { easing?: string }).easing).toBe("easeInOut")
    })
})

describe("SharedValue - Spring Presets", () => {
    test("springs.default exists", () => {
        expect(springs.default).toBeDefined()
        expect(springs.default.stiffness).toBe(180)
        expect(springs.default.damping).toBe(12)
    })

    test("springs.bouncy exists", () => {
        expect(springs.bouncy).toBeDefined()
        expect(springs.bouncy.stiffness).toBe(300)
        expect(springs.bouncy.damping).toBe(10)
    })

    test("springs.stiff exists", () => {
        expect(springs.stiff).toBeDefined()
        expect(springs.stiff.stiffness).toBe(400)
        expect(springs.stiff.damping).toBe(30)
    })

    test("springs.gentle exists", () => {
        expect(springs.gentle).toBeDefined()
        expect(springs.gentle.stiffness).toBe(120)
    })

    test("springs.wobbly exists", () => {
        expect(springs.wobbly).toBeDefined()
        expect(springs.wobbly.damping).toBe(8)
    })

    test("springs.molasses exists", () => {
        expect(springs.molasses).toBeDefined()
        expect(springs.molasses.mass).toBe(2)
    })
})

describe("SharedValue - hasActiveAnimations", () => {
    test("hasActiveAnimations returns false when no animations running", () => {
        // Create a value, start animation, cancel it, destroy it
        const id = magerie.createSharedValue(0)
        magerie.animateSharedValueSpring(id, 100, { stiffness: 300, damping: 15 })
        magerie.cancelSharedValueAnimation(id)
        magerie.destroySharedValue(id)

        // With no active animations, should return false
        const result = magerie.hasActiveAnimations()
        expect(result).toBe(false)
    })

    test("hasActiveAnimations returns true during animation", () => {
        const id = magerie.createSharedValue(0)
        magerie.animateSharedValueSpring(id, 100, { stiffness: 300, damping: 15 })

        const result = magerie.hasActiveAnimations()
        expect(result).toBe(true)

        magerie.cancelSharedValueAnimation(id)
        magerie.destroySharedValue(id)
    })
})
