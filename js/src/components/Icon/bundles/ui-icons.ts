import { registerIcons } from "../registry"

// Lucide mic
const MIC_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 19v3"/>
    <path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
    <rect x="9" y="2" width="6" height="13" rx="3"/>
</svg>`

// Lucide mic-off
const MIC_OFF_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 19v3"/>
    <path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"/>
    <path d="M16.95 16.95A7 7 0 0 1 5 12v-2"/>
    <path d="M18.89 13.23A7 7 0 0 0 19 12v-2"/>
    <path d="m2 2 20 20"/>
    <path d="M9 9v3a3 3 0 0 0 5.12 2.12"/>
</svg>`

// Lucide bot
const ROBOT_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 8V4H8"/>
    <rect width="16" height="12" x="4" y="8" rx="2"/>
    <path d="M2 14h2"/>
    <path d="M20 14h2"/>
    <path d="M15 13v2"/>
    <path d="M9 13v2"/>
</svg>`

const SIDEBAR_ICON = `<svg viewBox="0 0 16 14" fill="none" stroke="currentColor" stroke-width="1.5">
    <path d="M 0 0 L 16 0 L 16 14 L 0 14 Z M 5 0 L 5 14"/>
</svg>`

// Lucide brush
const BRUSH_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="m11 10 3 3"/>
    <path d="M6.5 21A3.5 3.5 0 1 0 3 17.5a2.62 2.62 0 0 1-.708 1.792A1 1 0 0 0 3 21z"/>
    <path d="M9.969 17.031 21.378 5.624a1 1 0 0 0-3.002-3.002L6.967 14.031"/>
</svg>`

// Lucide image
const IMAGE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect width="18" height="18" x="3" y="3" rx="2" ry="2"/>
    <circle cx="9" cy="9" r="2"/>
    <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>
</svg>`

// Lucide workflow
const WORKFLOW_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect width="8" height="8" x="3" y="3" rx="2"/>
    <path d="M7 11v4a2 2 0 0 0 2 2h4"/>
    <rect width="8" height="8" x="13" y="13" rx="2"/>
</svg>`

const PLAYBACK_ICON = `<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.2">
    <circle cx="7" cy="7" r="5.5"/>
    <path d="M 5.8 4 L 10 7 L 5.8 10 Z" fill="currentColor" stroke="none"/>
</svg>`

// Font Awesome
const SELECT_ICON = `<svg viewBox="0 0 640 640" fill="currentColor">
    <path d="M173.3 66.5C181.4 62.4 191.2 63.3 198.4 68.8L518.4 308.7C526.7 314.9 530 325.7 526.8 335.5C523.6 345.3 514.4 351.9 504 351.9L351.7 351.9L440.6 529.6C448.5 545.4 442.1 564.6 426.3 572.5C410.5 580.4 391.3 574 383.4 558.2L294.5 380.5L203.2 502.3C197 510.6 186.2 513.9 176.4 510.7C166.6 507.5 160 498.3 160 488L160 88C160 78.9 165.1 70.6 173.3 66.5z"/>
</svg>`

const PLAY_ICON = `<svg viewBox="0 0 12 14" fill="currentColor">
    <path d="M 0 0 L 12 7 L 0 14 Z"/>
</svg>`

const PAUSE_ICON = `<svg viewBox="0 0 10 14" fill="currentColor">
    <path d="M 0 0 L 3 0 L 3 14 L 0 14 Z M 7 0 L 10 0 L 10 14 L 7 14 Z"/>
</svg>`

const SKIP_BACK_ICON = `<svg viewBox="0 0 14 14" fill="currentColor">
    <path d="M 0 0 L 4 0 L 4 14 L 0 14 Z M 6 7 L 14 0 L 14 14 Z"/>
</svg>`

const FLIP_H_ICON = `<svg viewBox="0 0 16 16" fill="currentColor">
    <path d="M 6 4 L 2 8 L 6 12 Z M 10 4 L 14 8 L 10 12 Z M 7.5 3 L 8.5 3 L 8.5 13 L 7.5 13 Z"/>
</svg>`

const FLIP_V_ICON = `<svg viewBox="0 0 16 16" fill="currentColor">
    <path d="M 4 6 L 8 2 L 12 6 Z M 4 10 L 8 14 L 12 10 Z M 3 7.5 L 13 7.5 L 13 8.5 L 3 8.5 Z"/>
</svg>`

const ROTATE_CW_ICON = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="M 12.5 8 A 4.5 4.5 0 1 1 8 3.5"/>
    <path d="M 8 1 L 12 3.5 L 8 6"/>
</svg>`

const REPEAT_ICON = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="M 11 1.5 L 13 3.5 L 11 5.5"/>
    <path d="M 2.5 7.5 L 2.5 6 A 2.5 2.5 0 0 1 5 3.5 L 13 3.5"/>
    <path d="M 5 14.5 L 3 12.5 L 5 10.5"/>
    <path d="M 13.5 8.5 L 13.5 10 A 2.5 2.5 0 0 1 11 12.5 L 3 12.5"/>
</svg>`

const LOCK_ICON = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="M 4 7 L 12 7 Q 13 7 13 8 L 13 13 Q 13 14 12 14 L 4 14 Q 3 14 3 13 L 3 8 Q 3 7 4 7 Z"/>
    <path d="M 5.5 7 L 5.5 5 A 2.5 2.5 0 0 1 10.5 5 L 10.5 7"/>
</svg>`

const UNLOCK_ICON = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="M 4 7 L 12 7 Q 13 7 13 8 L 13 13 Q 13 14 12 14 L 4 14 Q 3 14 3 13 L 3 8 Q 3 7 4 7 Z"/>
    <path d="M 5.5 7 L 5.5 5 A 2.5 2.5 0 0 1 10.5 5"/>
</svg>`

// Lucide key
const KEY_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4"/>
    <path d="m21 2-9.6 9.6"/>
    <circle cx="7.5" cy="15.5" r="5.5"/>
</svg>`

const CHECK_ICON = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M 3 8 L 6.5 11.5 L 13 5"/>
</svg>`

const SEARCH_ICON = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="7" cy="7" r="4.5"/>
    <path d="M 10.5 10.5 L 14 14"/>
</svg>`

// Lucide
const CHEVRON_DOWN_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="m6 9 6 6 6-6"/>
</svg>`

const CHEVRON_UP_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="m18 15-6-6-6 6"/>
</svg>`

const CHEVRON_LEFT_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="m15 18-6-6 6-6"/>
</svg>`

const CHEVRON_RIGHT_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="m9 18 6-6-6-6"/>
</svg>`

const STOP_ICON = `<svg viewBox="0 0 10 10" fill="currentColor">
    <path d="M 1 0 L 9 0 Q 10 0 10 1 L 10 9 Q 10 10 9 10 L 1 10 Q 0 10 0 9 L 0 1 Q 0 0 1 0 Z"/>
</svg>`

const SKIP_FORWARD_ICON = `<svg viewBox="0 0 14 14" fill="currentColor">
    <path d="M 0 0 L 8 7 L 0 14 Z M 10 0 L 14 0 L 14 14 L 10 14 Z"/>
</svg>`

const ELLIPSIS_VERTICAL_ICON = `<svg viewBox="0 0 24 24" fill="currentColor">
    <circle cx="12" cy="5" r="2"/>
    <circle cx="12" cy="12" r="2"/>
    <circle cx="12" cy="19" r="2"/>
</svg>`

const EYEDROPPER_ICON = `<svg viewBox="0 0 640 640" fill="currentColor"><path d="M405.6 93.2L304 194.8L294.6 185.4C282.1 172.9 261.8 172.9 249.3 185.4C236.8 197.9 236.8 218.2 249.3 230.7L409.3 390.7C421.8 403.2 442.1 403.2 454.6 390.7C467.1 378.2 467.1 357.9 454.6 345.4L445.2 336L546.8 234.4C585.8 195.4 585.8 132.2 546.8 93.3C507.8 54.4 444.6 54.3 405.7 93.3zM119.4 387.3C104.4 402.3 96 422.7 96 443.9L96 486.3L69.4 526.2C60.9 538.9 62.6 555.8 73.4 566.6C84.2 577.4 101.1 579.1 113.8 570.6L153.7 544L196.1 544C217.3 544 237.7 535.6 252.7 520.6L362.1 411.2L316.8 365.9L207.4 475.3C204.4 478.3 200.3 480 196.1 480L160 480L160 443.9C160 439.7 161.7 435.6 164.7 432.6L274.1 323.2L228.8 277.9L119.4 387.3z"/></svg>`

// Lucide layers-2
const LAYERS_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M13 13.74a2 2 0 0 1-2 0L2.5 8.87a1 1 0 0 1 0-1.74L11 2.26a2 2 0 0 1 2 0l8.5 4.87a1 1 0 0 1 0 1.74z"/>
    <path d="m20 14.285 1.5.845a1 1 0 0 1 0 1.74L13 21.74a2 2 0 0 1-2 0l-8.5-4.87a1 1 0 0 1 0-1.74l1.5-.845"/>
</svg>`

// Lucide circle-plus
const CIRCLE_PLUS_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="10"/>
    <path d="M8 12h8"/>
    <path d="M12 8v8"/>
</svg>`

// Lucide folder-plus
const FOLDER_PLUS_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 10v6"/>
    <path d="M9 13h6"/>
    <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>
</svg>`

// Lucide copy
const COPY_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect width="14" height="14" x="8" y="8" rx="2" ry="2"/>
    <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>
</svg>`

// Lucide trash-2
const TRASH_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M10 11v6"/>
    <path d="M14 11v6"/>
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/>
    <path d="M3 6h18"/>
    <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
</svg>`

// Lucide eye
const EYE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/>
    <circle cx="12" cy="12" r="3"/>
</svg>`

// Lucide eye-closed
const EYE_CLOSED_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="m15 18-.722-3.25"/>
    <path d="M2 8a10.645 10.645 0 0 0 20 0"/>
    <path d="m20 15-1.726-2.05"/>
    <path d="m4 15 1.726-2.05"/>
    <path d="m9 18 .722-3.25"/>
</svg>`

// Lucide import
const IMPORT_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 3v12"/>
    <path d="m8 11 4 4 4-4"/>
    <path d="M8 5H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-4"/>
</svg>`

// Lucide palette
const PALETTE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z"/>
    <circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/>
    <circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/>
    <circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/>
    <circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/>
</svg>`

// Lucide grip-vertical
const GRIP_VERTICAL_ICON = `<svg viewBox="0 0 24 24" fill="currentColor">
    <circle cx="9" cy="12" r="1"/>
    <circle cx="9" cy="5" r="1"/>
    <circle cx="9" cy="19" r="1"/>
    <circle cx="15" cy="12" r="1"/>
    <circle cx="15" cy="5" r="1"/>
    <circle cx="15" cy="19" r="1"/>
</svg>`

// Lucide link
const LINK_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>
    <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
</svg>`

const GRID_ICON = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3">
    <path d="M 6 2 L 6 14 M 10 2 L 10 14 M 2 6 L 14 6 M 2 10 L 14 10"/>
    <circle cx="6" cy="6" r="1.7" fill="currentColor" stroke="none"/>
    <circle cx="10" cy="10" r="1.7" fill="currentColor" stroke="none"/>
</svg>`

// Lucide bolt
const SHARE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/>
    <circle cx="12" cy="12" r="4"/>
</svg>`

const PAINT_ICON = `<svg viewBox="0 0 640 640" fill="currentColor"><path d="M512.5 74.3L291.1 222C262 241.4 243.5 272.9 240.5 307.3C302.8 320.1 351.9 369.2 364.8 431.6C399.3 428.6 430.7 410.1 450.1 381L597.7 159.5C604.4 149.4 608 137.6 608 125.4C608 91.5 580.5 64 546.6 64C534.5 64 522.6 67.6 512.5 74.3zM320 464C320 402.1 269.9 352 208 352C146.1 352 96 402.1 96 464C96 467.9 96.2 471.8 96.6 475.6C98.4 493.1 86.4 512 68.8 512L64 512C46.3 512 32 526.3 32 544C32 561.7 46.3 576 64 576L208 576C269.9 576 320 525.9 320 464z"/></svg>`

const CHARCOAL_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M5 15 15 3l4 3.5L9 18.5z"/>
    <path d="M4 21h10"/>
</svg>`

// Ink spans ~y8.7-15.6, centred on y12; the header's lead-icon translateY
// adds the optical shift shared with the label.
const SECTION_STROKE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3 13c4-8 7 8 11 0 2.5-5 5-5 7-3"/>
</svg>`

// Lucide x. For small remove buttons, where a "×" glyph's cap-trim metrics
// defeat exact centring.
const CLOSE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
    <path d="M6 6l12 12M18 6L6 18"/>
</svg>`

// Minimize, beside the close X.
const MINUS_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
    <path d="M6 12h12"/>
</svg>`

const SECTION_GRAIN_ICON = `<svg viewBox="0 0 24 24" fill="currentColor">
    <circle cx="6" cy="6" r="1.6"/><circle cx="14" cy="4.5" r="1.3"/><circle cx="20" cy="8" r="1.6"/>
    <circle cx="4" cy="14" r="1.3"/><circle cx="11" cy="12" r="1.6"/><circle cx="18" cy="15" r="1.3"/>
    <circle cx="7" cy="20" r="1.6"/><circle cx="15" cy="19.5" r="1.3"/>
</svg>`

const SECTION_TAPER_ICON = `<svg viewBox="0 0 24 24" fill="currentColor">
    <path d="M3 8c6-1.5 13-1 18 3.5C15.5 13 8.5 14 3 16z"/>
</svg>`

// Lucide pencil
const PENCIL_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/>
    <path d="m15 5 4 4"/>
</svg>`

// Deliberately unlike PENCIL_ICON/PEN_ICON: as adjacent 20px chips they would
// look alike.
const INK_NIB_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 21 6.5 13.5C5.5 12 5 10.5 5 9c0-3.5 3-6 7-6s7 2.5 7 6c0 1.5-.5 3-1.5 4.5z"/>
    <path d="M12 12v5"/>
    <circle cx="12" cy="11" r="1"/>
</svg>`

// Lucide highlighter
const MARKER_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="m9 11-6 6v3h9l3-3"/>
    <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4z"/>
</svg>`

const AIRBRUSH_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/>
    <circle cx="12" cy="12" r="8" opacity="0.45"/>
</svg>`

// Lucide droplet
const DROPLET_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"/>
</svg>`

// Lucide spray-can
const SPRAY_CAN_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3 3h.01"/><path d="M7 5h.01"/><path d="M11 7h.01"/><path d="M3 7h.01"/><path d="M7 9h.01"/><path d="M3 11h.01"/>
    <rect width="4" height="4" x="15" y="5"/>
    <path d="m19 9 2 2v10c0 .6-.4 1-1 1h-6c-.6 0-1-.4-1-1V11l2-2"/>
    <path d="m13 14 8-2"/>
    <path d="m13 19 8-2"/>
</svg>`

// Lucide pencil-ruler
const DESIGN_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M13 7 8.7 2.7a2.41 2.41 0 0 0-3.4 0L2.7 5.3a2.41 2.41 0 0 0 0 3.4L7 13"/>
    <path d="m8 6 2-2"/>
    <path d="m18 16 2-2"/>
    <path d="m17 11 4.3 4.3c.94.94.94 2.46 0 3.4l-2.6 2.6c-.94.94-2.46.94-3.4 0L11 17"/>
    <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/>
    <path d="m15 5 4 4"/>
</svg>`

// Lucide pen
const PEN_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/>
</svg>`

// Lucide pen-tool: vector path authoring, unlike the annotation PEN_ICON.
const VECTOR_PEN_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M15.707 21.293a1 1 0 0 1-1.414 0l-1.586-1.586a1 1 0 0 1 0-1.414l5.586-5.586a1 1 0 0 1 1.414 0l1.586 1.586a1 1 0 0 1 0 1.414z"/>
    <path d="m18 13-1.375-6.874a1 1 0 0 0-.746-.776L3.235 2.028a1 1 0 0 0-1.207 1.207L5.35 15.879a1 1 0 0 0 .776.746L13 18"/>
    <path d="m2.3 2.3 7.286 7.286"/>
    <circle cx="11" cy="11" r="2"/>
</svg>`

const RECT_SHAPE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="3" y="5" width="18" height="14" rx="1"/>
</svg>`
const ELLIPSE_SHAPE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <ellipse cx="12" cy="12" rx="9" ry="6"/>
</svg>`
const POLYGON_SHAPE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 3.5 20.56 9.72 17.29 19.78 6.71 19.78 3.44 9.72Z"/>
</svg>`
const STAR_SHAPE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 3.1 14.29 9.44 21.03 9.66 15.71 13.81 17.58 20.29 12 16.5 6.42 20.29 8.29 13.81 2.97 9.66 9.71 9.44Z"/>
</svg>`
const PEN_PATH_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M5 19C7 9 17 9 19 19"/>
    <path d="M5 19 9 7"/>
    <circle cx="9" cy="7" r="1.5"/>
    <rect x="3" y="17" width="4" height="4"/>
    <rect x="17" y="17" width="4" height="4"/>
</svg>`
const LINE_SHAPE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M5 19 19 5"/>
    <circle cx="5" cy="19" r="1.6"/>
    <circle cx="19" cy="5" r="1.6"/>
</svg>`

const ARROW_SHAPE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M5 19 19 5"/>
    <path d="M11 5h8v8"/>
</svg>`

// Lucide type
const TEXT_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M4 7V4h16v3"/>
    <path d="M9 20h6"/>
    <path d="M12 4v16"/>
</svg>`

// Material Symbols, 960 viewBox flipped Y-up
const LASER_POINTER_ICON = `<svg viewBox="0 -960 960 960" fill="currentColor"><path d="M275-115q-35-35-35-85t35-85q35-35 85-35t85 35q35 35 35 85t-35 85q-35 35-85 35t-85-35Zm264-104q-6-55-41-97t-87-57l106-107H236q-32 0-54-22t-22-54q0-20 10.5-37.5T198-622l486-291q18-11 38-5.5t31 23.5q11 18 5.5 37.5T736-827L360-600h364q32 0 54 22t22 54q0 18-4.5 35.5T778-458L539-219Z"/></svg>`

// Lucide
const LASSO_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3.704 14.467a10 8 0 1 1 3.115 2.375"/>
    <path d="M7 22a5 5 0 0 1-2-3.994"/>
    <circle cx="5" cy="16" r="2"/>
</svg>`

// Lucide square-dashed
const SQUARE_DASHED_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M5 3a2 2 0 0 0-2 2"/>
    <path d="M19 3a2 2 0 0 1 2 2"/>
    <path d="M21 19a2 2 0 0 1-2 2"/>
    <path d="M5 21a2 2 0 0 1-2-2"/>
    <path d="M9 3h1"/>
    <path d="M9 21h1"/>
    <path d="M14 3h1"/>
    <path d="M14 21h1"/>
    <path d="M3 9v1"/>
    <path d="M21 9v1"/>
    <path d="M3 14v1"/>
    <path d="M21 14v1"/>
</svg>`

// Font Awesome
const ERASER_ICON = `<svg viewBox="0 0 640 640" fill="currentColor"><path d="M210.5 480L333.5 480L398.8 414.7L225.3 241.2L98.6 367.9L210.6 479.9zM256 544L210.5 544C193.5 544 177.2 537.3 165.2 525.3L49 409C38.1 398.1 32 383.4 32 368C32 352.6 38.1 337.9 49 327L295 81C305.9 70.1 320.6 64 336 64C351.4 64 366.1 70.1 377 81L559 263C569.9 273.9 576 288.6 576 304C576 319.4 569.9 334.1 559 345L424 480L544 480C561.7 480 576 494.3 576 512C576 529.7 561.7 544 544 544L256 544z"/></svg>`

// Font Awesome droplet, plus an inner highlight stroke.
const SMUDGE_ICON = `<svg viewBox="0 0 640 640" fill="currentColor"><path d="M320 576C214 576 128 490 128 384C128 292.8 258.2 109.9 294.6 60.5C300.5 52.5 309.8 48 319.8 48L320.2 48C330.2 48 339.5 52.5 345.4 60.5C381.8 109.9 512 292.8 512 384C512 490 426 576 320 576zM240 376C240 362.7 229.3 352 216 352C202.7 352 192 362.7 192 376C192 451.1 252.9 512 328 512C341.3 512 352 501.3 352 488C352 474.7 341.3 464 328 464C279.4 464 240 424.6 240 376z"/></svg>`
const CLONE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3h4l1 6h1.5A1.5 1.5 0 0 1 18 10.5V12H6v-1.5A1.5 1.5 0 0 1 7.5 9H9z"/><line x1="4" y1="15" x2="20" y2="15"/><path d="M7 15v3a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2v-3"/></svg>`
const HEAL_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13.4 3.6l7 7a2 2 0 0 1 0 2.8l-7 7a2 2 0 0 1-2.8 0l-7-7a2 2 0 0 1 0-2.8l7-7a2 2 0 0 1 2.8 0z"/><path d="M10 10l4 4M14 10l-4 4"/></svg>`
const SPOT_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5a7 7 0 1 0 0 14a7 7 0 0 0 0-14z"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3"/></svg>`

// Only in the command palette: the in-graph toggle is the title pill itself.
const MINIMAL_TOGGLE_ICON = `<svg viewBox="0 0 640 640" fill="currentColor"><path d="M160 144C151.2 144 144 151.2 144 160L144 480C144 488.8 151.2 496 160 496L480 496C488.8 496 496 488.8 496 480L496 160C496 151.2 488.8 144 480 144L160 144zM96 160C96 124.7 124.7 96 160 96L480 96C515.3 96 544 124.7 544 160L544 480C544 515.3 515.3 544 480 544L160 544C124.7 544 96 515.3 96 480L96 160zM320 224C326.7 224 333 226.8 337.6 231.7L441.6 343.7C448.1 350.7 449.8 360.9 446 369.6C442.2 378.3 433.5 384 424 384L216 384C206.5 384 197.8 378.3 194 369.6C190.2 360.9 191.9 350.7 198.4 343.7L302.4 231.7C306.9 226.8 313.3 224 320 224z"/></svg>`

// Lucide vector-square
const TRANSFORM_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M19.5 7a24 24 0 0 1 0 10"/>
    <path d="M4.5 7a24 24 0 0 0 0 10"/>
    <path d="M7 19.5a24 24 0 0 0 10 0"/>
    <path d="M7 4.5a24 24 0 0 1 10 0"/>
    <rect x="17" y="17" width="5" height="5" rx="1"/>
    <rect x="17" y="2" width="5" height="5" rx="1"/>
    <rect x="2" y="17" width="5" height="5" rx="1"/>
    <rect x="2" y="2" width="5" height="5" rx="1"/>
</svg>`

// Lucide book-type
const BOOK_TYPE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M10 13h4"/>
    <path d="M12 6v7"/>
    <path d="M16 8V6H8v2"/>
    <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"/>
</svg>`

// Lucide mouse
const MOUSE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="5" y="2" width="14" height="20" rx="7"/>
    <path d="M12 6v4"/>
</svg>`

// Lucide keyboard
const KEYBOARD_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M10 8h.01"/>
    <path d="M12 12h.01"/>
    <path d="M14 8h.01"/>
    <path d="M16 12h.01"/>
    <path d="M18 8h.01"/>
    <path d="M6 8h.01"/>
    <path d="M7 16h10"/>
    <path d="M8 12h.01"/>
    <rect width="20" height="16" x="2" y="4" rx="2"/>
</svg>`

// Lucide zap
const ZAP_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>
</svg>`

// Lucide audio-lines
const AUDIO_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M2 10v3"/>
    <path d="M6 6v11"/>
    <path d="M10 3v18"/>
    <path d="M14 8v7"/>
    <path d="M18 5v13"/>
    <path d="M22 10v3"/>
</svg>`

// Lucide hat-glasses
const INSPECTOR_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M14 18a2 2 0 0 0-4 0"/>
    <path d="m19 11-2.11-6.657a2 2 0 0 0-2.752-1.148l-1.276.61A2 2 0 0 1 12 4H8.5a2 2 0 0 0-1.925 1.456L5 11"/>
    <path d="M2 11h20"/>
    <circle cx="17" cy="18" r="3"/>
    <circle cx="7" cy="18" r="3"/>
</svg>`

// Lucide settings
const GEAR_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/>
    <circle cx="12" cy="12" r="3"/>
</svg>`

// Lucide sliders-horizontal
const SLIDERS_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M21 4h-7"/>
    <path d="M10 4H3"/>
    <path d="M21 12h-9"/>
    <path d="M8 12H3"/>
    <path d="M21 20h-5"/>
    <path d="M12 20H3"/>
    <path d="M14 2v4"/>
    <path d="M8 10v4"/>
    <path d="M16 18v4"/>
</svg>`

// The 3D editor's tool pill (3d-mesh.md 9.3). Snap: Lucide magnet.
const MESH_SNAP_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="m6 15-4-4 6.75-6.77a7.79 7.79 0 0 1 11 11L13 22l-4-4 6.39-6.36a2.14 2.14 0 0 0-3-3L6 15"/>
    <path d="m5 8 4 4"/>
    <path d="m12 15 4 4"/>
</svg>`

// X-ray: a cube whose hidden edges show, dotted.
// Symmetry: two halves mirrored across a dashed plane.
const MESH_SYMMETRY_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="m3 7 5 5-5 5V7"/>
    <path d="m21 7-5 5 5 5V7"/>
    <path d="M12 20v2M12 14v2M12 8v2M12 2v2"/>
</svg>`

// The Skeleton editor's Joint tool: a joint, its bone, and the next joint to come.
const MESH_JOINT_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="6" cy="18" r="3"/>
    <path d="m8.2 15.8 6.6-6.6"/>
    <circle cx="17" cy="7" r="3"/>
    <path d="M19 17h4M21 15v4"/>
</svg>`

const MESH_XRAY_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 2 21 7v10l-9 5-9-5V7Z"/>
    <path d="M3 7l9 5 9-5M12 12v10"/>
    <circle cx="12.00" cy="8.20" r="1" fill="currentColor" stroke="none"/>
    <circle cx="12.00" cy="4.80" r="1" fill="currentColor" stroke="none"/>
    <circle cx="8.58" cy="13.90" r="1" fill="currentColor" stroke="none"/>
    <circle cx="5.52" cy="15.60" r="1" fill="currentColor" stroke="none"/>
    <circle cx="15.42" cy="13.90" r="1" fill="currentColor" stroke="none"/>
    <circle cx="18.48" cy="15.60" r="1" fill="currentColor" stroke="none"/>
</svg>`

// Soft Select: a solid centre, its reach fading out in rings.
const MESH_SOFT_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none"/>
    <circle cx="12" cy="12" r="6"/>
    <circle cx="12" cy="12" r="10" stroke-dasharray="2 3"/>
</svg>`

// The gizmo's orientation: three axes from one corner.
const MESH_AXES_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M6 18V4M6 18h14M6 18l-3.5 3.5"/>
    <path d="m3.5 6.5 2.5-2.5 2.5 2.5M17.5 15.5l2.5 2.5-2.5 2.5"/>
</svg>`

// The UV Editor: a cube's six faces laid flat (its net).
const MESH_UV_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M8 3h4v4h8v5h-8v9H8v-9H4V7h4Z"/>
    <path d="M8 7h4v5H8M12 7v5"/>
</svg>`

// The 3D editor's select modes as glyphs: one cube outline at one weight, the
// part each mode picks filled (no opacity or dashes in the icon renderer);
// Edge, one edge drawn heavy with its two ends.
const MESH_MODE_OBJECT_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 2.5 20.5 7.25v9.5L12 21.5 3.5 16.75v-9.5Z M3.5 7.25 12 12l8.5-4.75 M12 12v9.5"/>
    <polygon points="12.00,4.30 17.27,7.25 12.00,10.20 6.73,7.25" fill="currentColor" stroke="none"/>
    <polygon points="13.62,12.90 18.88,9.96 18.88,15.85 13.62,18.79" fill="currentColor" stroke="none"/>
    <polygon points="5.12,9.96 10.38,12.90 10.38,18.79 5.12,15.85" fill="currentColor" stroke="none"/>
</svg>`

const MESH_MODE_VERTEX_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 2.5 20.5 7.25v9.5L12 21.5 3.5 16.75v-9.5Z M3.5 7.25 12 12l8.5-4.75 M12 12v9.5"/>
    <circle cx="12" cy="2.5" r="2.4" fill="currentColor" stroke="none"/>
    <circle cx="20.5" cy="7.25" r="2.4" fill="currentColor" stroke="none"/>
    <circle cx="20.5" cy="16.75" r="2.4" fill="currentColor" stroke="none"/>
    <circle cx="12" cy="21.5" r="2.4" fill="currentColor" stroke="none"/>
    <circle cx="3.5" cy="16.75" r="2.4" fill="currentColor" stroke="none"/>
    <circle cx="3.5" cy="7.25" r="2.4" fill="currentColor" stroke="none"/>
    <circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none"/>
</svg>`

const MESH_MODE_EDGE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 2.5 20.5 7.25v9.5L12 21.5 3.5 16.75v-9.5Z M3.5 7.25 12 12l8.5-4.75 M12 12v9.5"/>
    <path d="M12 12 20.5 7.25" stroke-width="3.6"/>
    <circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none"/>
    <circle cx="20.5" cy="7.25" r="2.6" fill="currentColor" stroke="none"/>
</svg>`

const MESH_MODE_FACE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 2.5 20.5 7.25v9.5L12 21.5 3.5 16.75v-9.5Z M3.5 7.25 12 12l8.5-4.75 M12 12v9.5"/>
    <polygon points="12.60,12.33 19.91,8.25 19.91,16.42 12.60,20.50" fill="currentColor" stroke="none"/>
</svg>`

// The Mesh node's primitives and a plain mesh (docs/design/3d-mesh.md 8.2).
// Cube: Lucide box.
const MESH_CUBE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/>
    <path d="m3.3 7 8.7 5 8.7-5"/>
    <path d="M12 22V12"/>
</svg>`

const MESH_SPHERE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="9"/>
    <path d="M3 12a9 3.5 0 0 0 18 0"/>
</svg>`

// Lucide cylinder.
const MESH_CYLINDER_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <ellipse cx="12" cy="5" rx="9" ry="3"/>
    <path d="M3 5v14a9 3 0 0 0 18 0V5"/>
</svg>`

const MESH_CONE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 3 4.5 17.5"/>
    <path d="M12 3l7.5 14.5"/>
    <ellipse cx="12" cy="17.5" rx="7.5" ry="3"/>
</svg>`

const MESH_TORUS_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <ellipse cx="12" cy="12" rx="10" ry="6"/>
    <path d="M7.5 11.5a4.5 2 0 0 0 9 0"/>
    <path d="M9 12.6a3 1.4 0 0 1 6 0"/>
</svg>`

const MESH_PLANE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3 17 8 7h13l-5 10z"/>
</svg>`

// A mesh no longer a primitive: a cube's faces cut into triangles.
const MESH_EDITED_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/>
    <path d="m3.3 7 8.7 5 8.7-5"/>
    <path d="M12 22V12"/>
    <path d="m3.3 7 8.7 15"/>
    <path d="M20.7 7 12 12"/>
    <path d="m12 2 0 10"/>
</svg>`

// The 3D editor's title bar (mesh-editor): undo, redo, and the Move and
// Scale tools (Rotate is ui-rotate-cw).
const UNDO_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M9 14 4 9l5-5"/>
    <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>
</svg>`

const REDO_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="m15 14 5-5-5-5"/>
    <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>
</svg>`

const MOVE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 3v18M3 12h18"/>
    <path d="m9 6 3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>
</svg>`

const SCALE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="4" y="10" width="10" height="10" rx="1"/>
    <path d="M13 4h7v7"/>
    <path d="m20 4-8 8"/>
</svg>`

// The 3D editor's edit commands, as an Action Bar slot draws them: a face
// pushed up, a loop across a quad, a cut corner.
const MESH_EXTRUDE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M5 14h14v6H5z M12 11V3 M8.5 6.5 12 3l3.5 3.5"/>
</svg>`

const MESH_LOOP_CUT_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M4 6h16v12H4z M12 4v16"/>
</svg>`

const MESH_BEVEL_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M4 20V10l6-6h10 M4 10h6V4"/>
</svg>`

// Align: an edge and rows lined up on it.
const ALIGN_LEFT_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M4 3v18 M8 7h11 M8 12h7 M8 17h9"/>
</svg>`

/**
 * Register all UI icons.
 * Call this at app startup before rendering toolbars or controls.
 */
export function registerUiIcons(): void {
    registerIcons({
        "ui-sidebar": SIDEBAR_ICON,
        "ui-inspector": INSPECTOR_ICON,
        "ui-sliders": SLIDERS_ICON,
        "ui-gear": GEAR_ICON,
        "ui-mesh-cube": MESH_CUBE_ICON,
        "ui-mesh-mode-object": MESH_MODE_OBJECT_ICON,
        "ui-mesh-mode-vertex": MESH_MODE_VERTEX_ICON,
        "ui-mesh-mode-edge": MESH_MODE_EDGE_ICON,
        "ui-mesh-mode-face": MESH_MODE_FACE_ICON,
        "ui-mesh-snap": MESH_SNAP_ICON,
        "ui-mesh-xray": MESH_XRAY_ICON,
        "ui-mesh-joint": MESH_JOINT_ICON,
        "ui-mesh-uv": MESH_UV_ICON,
        "ui-mesh-extrude": MESH_EXTRUDE_ICON,
        "ui-mesh-loop-cut": MESH_LOOP_CUT_ICON,
        "ui-mesh-bevel": MESH_BEVEL_ICON,
        "ui-align-left": ALIGN_LEFT_ICON,
        "ui-mesh-symmetry": MESH_SYMMETRY_ICON,
        "ui-mesh-soft": MESH_SOFT_ICON,
        "ui-mesh-axes": MESH_AXES_ICON,
        "ui-mesh-sphere": MESH_SPHERE_ICON,
        "ui-mesh-cylinder": MESH_CYLINDER_ICON,
        "ui-mesh-cone": MESH_CONE_ICON,
        "ui-mesh-torus": MESH_TORUS_ICON,
        "ui-mesh-plane": MESH_PLANE_ICON,
        "ui-mesh": MESH_EDITED_ICON,
        "ui-undo": UNDO_ICON,
        "ui-redo": REDO_ICON,
        "ui-move": MOVE_ICON,
        "ui-scale": SCALE_ICON,
        "ui-audio": AUDIO_ICON,
        "ui-brush": BRUSH_ICON,
        "ui-image": IMAGE_ICON,
        "ui-workflow": WORKFLOW_ICON,
        "ui-playback": PLAYBACK_ICON,
        "ui-select": SELECT_ICON,
        "ui-play": PLAY_ICON,
        "ui-pause": PAUSE_ICON,
        "ui-skip-back": SKIP_BACK_ICON,
        "ui-flip-h": FLIP_H_ICON,
        "ui-flip-v": FLIP_V_ICON,
        "ui-rotate-cw": ROTATE_CW_ICON,
        "ui-repeat": REPEAT_ICON,
        "ui-lock": LOCK_ICON,
        "ui-unlock": UNLOCK_ICON,
        "ui-key": KEY_ICON,
        "ui-check": CHECK_ICON,
        "ui-search": SEARCH_ICON,
        "ui-chevron-down": CHEVRON_DOWN_ICON,
        "ui-chevron-up": CHEVRON_UP_ICON,
        "ui-chevron-left": CHEVRON_LEFT_ICON,
        "ui-chevron-right": CHEVRON_RIGHT_ICON,
        "ui-stop": STOP_ICON,
        "ui-mic": MIC_ICON,
        "ui-mic-off": MIC_OFF_ICON,
        "ui-skip-forward": SKIP_FORWARD_ICON,
        "ui-eyedropper": EYEDROPPER_ICON,
        "ui-paint": PAINT_ICON,
        "ui-palette": PALETTE_ICON,
        "ui-ellipsis-vertical": ELLIPSIS_VERTICAL_ICON,
        "ui-layers": LAYERS_ICON,
        "ui-circle-plus": CIRCLE_PLUS_ICON,
        "ui-folder-plus": FOLDER_PLUS_ICON,
        "ui-copy": COPY_ICON,
        "ui-trash": TRASH_ICON,
        "ui-import": IMPORT_ICON,
        "ui-share": SHARE_ICON,
        "ui-eye": EYE_ICON,
        "ui-eye-closed": EYE_CLOSED_ICON,
        "ui-grip-vertical": GRIP_VERTICAL_ICON,
        "ui-link": LINK_ICON,
        "ui-grid": GRID_ICON,
        "ui-design": DESIGN_ICON,
        "ui-close": CLOSE_ICON,
        "ui-minus": MINUS_ICON,
        "ui-section-stroke": SECTION_STROKE_ICON,
        "ui-section-grain": SECTION_GRAIN_ICON,
        "ui-section-taper": SECTION_TAPER_ICON,
        "ui-charcoal": CHARCOAL_ICON,
        "ui-pencil": PENCIL_ICON,
        "ui-ink-nib": INK_NIB_ICON,
        "ui-marker": MARKER_ICON,
        "ui-airbrush": AIRBRUSH_ICON,
        "ui-droplet": DROPLET_ICON,
        "ui-spray-can": SPRAY_CAN_ICON,
        "ui-pen": PEN_ICON,
        "ui-vector-pen": VECTOR_PEN_ICON,
        "ui-shape-rect": RECT_SHAPE_ICON,
        "ui-shape-ellipse": ELLIPSE_SHAPE_ICON,
        "ui-shape-polygon": POLYGON_SHAPE_ICON,
        "ui-shape-star": STAR_SHAPE_ICON,
        "ui-pen-path": PEN_PATH_ICON,
        "ui-shape-line": LINE_SHAPE_ICON,
        "ui-shape-arrow": ARROW_SHAPE_ICON,
        "ui-text": TEXT_ICON,
        "ui-laser-pointer": LASER_POINTER_ICON,
        "ui-lasso": LASSO_ICON,
        "ui-square-dashed": SQUARE_DASHED_ICON,
        "ui-eraser": ERASER_ICON,
        "ui-smudge": SMUDGE_ICON,
        "ui-clone": CLONE_ICON,
        "ui-heal": HEAL_ICON,
        "ui-spot": SPOT_ICON,
        "ui-minimal-toggle": MINIMAL_TOGGLE_ICON,
        "ui-transform": TRANSFORM_ICON,
        "ui-book-type": BOOK_TYPE_ICON,
        "ui-mouse": MOUSE_ICON,
        "ui-keyboard": KEYBOARD_ICON,
        "ui-zap": ZAP_ICON,
        "ui-robot": ROBOT_ICON,
    })
}
