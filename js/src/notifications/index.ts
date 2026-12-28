// Notifications — passive, non-modal messages anchored under the top-right
// tool pill. See README.md.

export type {
    NotificationAction,
    NotificationEntry,
    NotificationSpec,
    NotificationTone,
    NotificationsApi,
} from "./types"

export {
    NotificationProvider,
    useNotifications,
    useNotificationsOptional,
    useNotificationEntries,
    NOTIFICATION_EXIT_MS,
} from "./NotificationProvider"

export { NotificationArea } from "./NotificationArea"
export { NotificationCard } from "./NotificationCard"
