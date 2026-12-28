// Which paradigm to use: ./types.ts.

export type {
    SpringPreset,
    AnimatableValues,
    UseAnimationConfig,
    SharedValue,
    AnimatedAssignment,
    AnimatedStyleFunction,
    UseAnimatedStyleConfig,
    SpringConfig,
    TimingConfig,
} from "./types"

export {
    springs,
} from "./springs"

export {
    useAnimation,
    useSpringAnimation,
    useTimingAnimation,
} from "./useAnimation"

export {
    useSharedValue,
    withSpring,
    withTiming,
} from "./sharedValue"

export {
    useAnimatedStyle,
    interpolate,
    interpolateColor,
} from "./useAnimatedStyle"
