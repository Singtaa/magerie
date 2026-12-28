// The card stands while any recording is unwritten. Renders nothing itself.

import { useEffect, useState } from "react"
import { useNotificationsOptional } from "../notifications"
import { getTimelapseSaveFailures, subscribeTimelapseSaveFailures } from "./paintPersistence"

export const TIMELAPSE_SAVE_NOTICE_ID = "timelapse.save-failed"

export function TimelapseSaveNotifier(): null {
    const api = useNotificationsOptional()
    const [count, setCount] = useState(() => getTimelapseSaveFailures().length)
    useEffect(() => subscribeTimelapseSaveFailures(() => setCount(getTimelapseSaveFailures().length)), [])
    useEffect(() => {
        if (!api) return
        if (count === 0) { api.dismiss(TIMELAPSE_SAVE_NOTICE_ID); return }
        api.notify({
            id: TIMELAPSE_SAVE_NOTICE_ID,
            title: "Timelapse not saved",
            body: count === 1
                ? "The painting saved, its recording didn't. The next save tries again."
                : `The paintings saved, ${count} recordings didn't. The next save tries again.`,
            tone: "error",
        })
    }, [api, count])
    return null
}
