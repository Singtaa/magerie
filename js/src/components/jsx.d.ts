import type { ViewStyle, TextStyle, PathStyle, ImageStyle, ImageResizeMode, StyleProp, ColorValue, SharedTransform } from '../styles'

declare global {
    namespace JSX {
        interface IntrinsicElements {
            'magerie-box': {
                style?: StyleProp<ViewStyle>
                onPress?: () => void
                onClick?: () => void
                onPointerDown?: (event: any) => void
                onPointerMove?: (event: any) => void
                onPointerMoveCapture?: (event: any) => void
                onPointerDownCapture?: (event: any) => void
                onPointerUp?: (event: any) => void
                onPointerEnter?: (event: any) => void
                onPointerLeave?: (event: any) => void
                onLostPointerCapture?: (event: any) => void
                onKeyDown?: (event: any) => void
                onKeyUp?: (event: any) => void
                onScroll?: (event: any) => void | boolean
                onMagnify?: (event: any) => void
                onLayout?: (event: any) => void
                focusable?: boolean
                windowDraggable?: boolean
                scrollEnabled?: boolean
                contentSize?: { width: number; height: number }
                sharedTransform?: SharedTransform
                viewportCull?: number
                inheritViewportCull?: boolean
                osTextScaleExempt?: boolean
                retainLayer?: boolean
                inactive?: boolean
                ref?: any
                testID?: string
                children?: React.ReactNode
            }
            'magerie-label': {
                style?: StyleProp<TextStyle>
                text?: string
                numberOfLines?: number
                segments?: Array<{
                    text: string; r: number; g: number; b: number; a: number;
                    fontWeight?: number; fontSize?: number; fontStyle?: number;
                    bgR?: number; bgG?: number; bgB?: number; bgA?: number;
                    bgRadius?: number; bgPaddingX?: number; bgPaddingY?: number;
                    bgEdge?: number;
                }> | null
                selectable?: boolean
                focusable?: boolean
                onPointerDown?: (event: any) => void
                onPointerMove?: (event: any) => void
                onPointerUp?: (event: any) => void
                onKeyDown?: (event: any) => void
                onLayout?: (event: { x: number; y: number; width: number; height: number }) => void
                ref?: any
                testID?: string
                children?: React.ReactNode
            }
            'magerie-path': {
                d?: string
                fill?: string
                style?: StyleProp<PathStyle>
                onPress?: () => void
                onPointerDown?: (event: any) => void
                onPointerMove?: (event: any) => void
                onPointerUp?: (event: any) => void
                onPointerEnter?: (event: any) => void
                onPointerLeave?: (event: any) => void
                onLostPointerCapture?: (event: any) => void
                testID?: string
                ref?: any
                children?: React.ReactNode
            }
            'magerie-icon': {
                name?: string
                size?: number
                color?: ColorValue | null
                shadow?: { offsetX: number; offsetY: number; color: ColorValue }
                accessibilityLabel?: string
                style?: StyleProp<ViewStyle>
                testID?: string
            }
            'magerie-grid': {
                baseSpacing?: number
                majorEvery?: number
                minorColor?: ColorValue
                majorColor?: ColorValue
                strokeWidthPx?: number
                minScreenSpacing?: number
                style?: StyleProp<ViewStyle>
                testID?: string
                ref?: any
            }
            'magerie-ruler': {
                vertical?: boolean
                viewportIds?: [number, number, number]
                boardOffset?: [number, number]
                origin?: number
                highlight?: [number, number]
                colors?: [ColorValue, ColorValue, ColorValue]
                font?: [number, string]
                style?: StyleProp<ViewStyle>
                testID?: string
                ref?: any
            }
            'magerie-keyband': {
                rows?: import("../magerie").KeyBandRowSpec[]
                view?: [number, number, number]
                viewIds?: [number, number, number]
                rowLayout?: [number, number, number]
                colors?: [ColorValue, ColorValue, ColorValue, ColorValue, ColorValue, ColorValue, ColorValue]
                onAction?: ((action: import("../magerie").KeyBandAction) => void) | null
                style?: StyleProp<ViewStyle>
                testID?: string
                ref?: any
            }
            'magerie-pixel-grid': {
                color?: ColorValue
                minScale?: number
                strokeWidthPx?: number
                style?: StyleProp<ViewStyle>
                testID?: string
                ref?: any
            }
            'magerie-terminal': {
                sessionId?: string
                fontSize?: number
                onFocus?: () => void
                onBlur?: () => void
                style?: StyleProp<ViewStyle>
                testID?: string
                ref?: any
            }
            'magerie-mesh-view': {
                /** A magerie.mesh editable mesh id (meshedit_<n>). */
                meshId?: string
                mode?: "object" | "vertex" | "edge" | "face"
                tool?: "select" | "move" | "rotate" | "scale"
                /** Paint on the model: a left press passes to the parent (MeshViewElement.setPaintMode). */
                paintMode?: boolean
                xray?: boolean
                /** The magnet: a snap that holds with no key. */
                snap?: import("../magerie").MeshSnap
                symmetry?: import("../magerie").MeshSymmetry
                /** The Skeleton editor: the skeleton's engine mesh id (MeshViewElement.setSkeleton). */
                skeleton?: string
                /** The Joint tool (MeshViewElement.setJointTool). */
                jointTool?: boolean
                /** The Skeleton editor's Animate view (MeshViewElement.setPosing). */
                posing?: boolean
                /** The Skeleton node whose live pose a pose drag sets (MeshViewElement.setSkeletonNode). */
                skeletonNode?: string
                /** The controls shown when the skeleton stores none: a template's, by joint name (MeshViewElement.setControlDefaults). */
                controlDefaults?: import("../magerie").MeshControlSpec[]
                /** Control groups not drawn (MeshViewElement.setHiddenGroups). */
                hiddenGroups?: import("../magerie").MeshControlGroup[]
                /** Skeleton overlays sized with the body or in fixed px (MeshViewElement.setOverlaySize); default "world". */
                overlaySize?: "world" | "screen"
                /** The user's size for the Skeleton overlays, 0.5 to 3 (MeshViewElement.setOverlayScale); default 1. */
                overlayScale?: number
                /** Points chrome covers at the view's top and bottom: F and A frame between (MeshViewElement.setFrameInsets); default none. */
                frameInsets?: { top: number; bottom: number }
                /** Show Joints (MeshViewElement.setShowJoints). */
                showJoints?: boolean
                /** Soft selection over the drags and Shrink/Fatten (MeshViewElement.setSoftSelect). */
                softSelect?: import("../magerie").MeshSoftSelect
                /** The weight brush (MeshViewElement.setWeightBrush). */
                weightBrush?: import("../magerie").MeshWeightBrush
                /** The gizmo's axes (MeshViewElement.setOrientation). */
                orientation?: import("../magerie").MeshOrientation
                grid?: boolean
                /** The mesh alone, as a node's preview draws it (the editor's way in and out). */
                bare?: boolean
                /** The UV Editor in place of the 3D view (MeshViewElement.setUVView). */
                uvView?: boolean
                /** The material slots the UV Editor shows; absent: every one (MeshViewElement.setUVSlots). */
                uvSlots?: number[]
                /** Bump to redraw: the mesh changed outside the view, or the
                 *  albedo's pixels changed under the same id. */
                meshRevision?: number
                camera?: Partial<import("../magerie").MeshCamera> | null
                /** A dot at each place over the mesh, x y z each, never picked (MeshViewElement.setMarks). */
                marks?: number[]
                /** Smaller amber dots under the marks: Pose Check's faults the body had before a conform (MeshViewElement.setKeptMarks). */
                keptMarks?: number[]
                /** Image planes behind the mesh (MeshViewElement.setPlanes). */
                planes?: import("../magerie").MeshViewPlane[]
                /** The material's picture on the surface (MeshViewElement.setAlbedo). */
                albedo?: string
                /** Further material slots' pictures by slot (MeshViewElement.setSlotAlbedos). */
                slotAlbedos?: Array<string | undefined>
                /** The light each material slot gives off, slot 0's first (MeshViewElement.setSlotGlows). */
                slotGlows?: Array<string | undefined>
                /** The canvas the albedo is painted on (MeshViewElement.setLiveCanvas). */
                liveCanvas?: string | null
                shading?: import("../magerie").MeshShading
                /** A chosen light under Lit (docs/design/mesh-light.md); absent: the editor's. */
                light?: import("../magerie").MeshLight
                pixels?: boolean
                /** Scene mode: a magerie.scene id drawn in place of a mesh (MeshViewElement.setSceneId). */
                sceneId?: string
                /** Scene mode: the selected object ids (MeshViewElement.setSceneSelection). */
                sceneSelection?: number[]
                onAction?: (action: import("../magerie").MeshViewAction) => void
                style?: StyleProp<ViewStyle>
                testID?: string
                ref?: any
            }
            'magerie-spreadsheet': {
                /** A magerie.sheet workbook id. */
                sheetId?: string
                fontSize?: number
                backgroundColor?: string
                textColor?: string
                gridColor?: string
                headerColor?: string
                headerTextColor?: string
                accentColor?: string
                focusable?: boolean
                onFocus?: () => void
                onBlur?: () => void
                onKeyDown?: (event: any) => void
                onPointerDown?: (event: any) => void
                onPointerMove?: (event: any) => void
                onPointerUp?: (event: any) => void
                onLostPointerCapture?: (event: any) => void
                onScroll?: (event: any) => void | boolean
                style?: StyleProp<ViewStyle>
                testID?: string
                ref?: any
            }
            'magerie-image': {
                source?: string
                noise?: {
                    type: "perlin" | "simplex" | "voronoi" | "white"
                    width: number
                    height: number
                    scale?: number
                    seed?: number
                    octaves?: number
                    persistence?: number
                }
                gradient?: {
                    type: "linear" | "radial" | "angular"
                    width: number
                    height: number
                    angle?: number
                    centerX?: number
                    centerY?: number
                    startColor?: string
                    endColor?: string
                    /** Flat [pos, r, g, b, a] x N; wins over startColor /
                     *  endColor. */
                    stops?: number[]
                }
                /** Drawn under the texture in its draw rect (#1274). */
                transparencyChecker?: {
                    cellSize: number
                    lightColor: { r: number; g: number; b: number; a: number }
                    darkColor: { r: number; g: number; b: number; a: number }
                }
                textureId?: string
                resizeMode?: ImageResizeMode
                style?: StyleProp<ImageStyle>
                onLayout?: (event: any) => void
                onPress?: () => void
                testID?: string
                children?: React.ReactNode
            }
        }
    }
}
