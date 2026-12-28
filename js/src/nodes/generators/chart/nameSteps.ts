// Whether a chart's names are a scale: dates or plain numbers in even steps,
// where a reader can tell the ones between two that are written.

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
const FULL_MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"]
const FULL_DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
/** Without a year in it, a day is read in this one: 365 days round. */
const ANY_YEAR = 2001

/** "Jan", "Sept" and "January", but not "Marble". */
function indexIn(word: string, short: readonly string[], full: readonly string[]): number {
    const w = word.toLowerCase().replace(/\.$/, "")
    return w.length < 3 ? -1 : short.findIndex((s, i) => w === s || (w.length <= 5 && full[i].startsWith(w)) || w === full[i])
}

const yearOf = (text: string | undefined) => text === undefined ? null : text.length === 2 ? 2000 + Number(text) : Number(text)

/** A place on some line, and how long the line is where it comes round. */
interface Place { at: number; round: number }
type Reading = (name: string) => Place | null

const month = (name: string): { m: number; year: number | null } | null => {
    const word = /^([a-z]+\.?)(?:[\s,'-]+(\d{4}|\d{2}))?$/i.exec(name)
    if (word) {
        const m = indexIn(word[1], MONTHS, FULL_MONTHS)
        return m < 0 ? null : { m, year: yearOf(word[2]) }
    }
    const digits = /^(\d{4})[-/](\d{1,2})$/.exec(name)
    return digits && Number(digits[2]) >= 1 && Number(digits[2]) <= 12 ? { m: Number(digits[2]) - 1, year: Number(digits[1]) } : null
}

/** Day, month and year of a written date; `monthFirst` reads 3/4 as 4 March. */
function dayOf(name: string, monthFirst: boolean): { d: number; m: number; year: number | null } | null {
    const made = (d: number, m: number, year: number | null) => d >= 1 && d <= 31 && m >= 0 && m <= 11 ? { d, m, year } : null
    const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(name)
    if (iso) return made(Number(iso[3]), Number(iso[2]) - 1, Number(iso[1]))
    const digits = /^(\d{1,2})[-/.](\d{1,2})(?:[-/.](\d{4}|\d{2}))?$/.exec(name)
    if (digits) {
        const [a, b] = [Number(digits[1]), Number(digits[2])]
        return monthFirst ? made(b, a - 1, yearOf(digits[3])) : made(a, b - 1, yearOf(digits[3]))
    }
    const dayFirst = /^(\d{1,2})[\s-]+([a-z]+\.?)(?:[\s,-]+(\d{4}|\d{2}))?$/i.exec(name)
    if (dayFirst) return made(Number(dayFirst[1]), indexIn(dayFirst[2], MONTHS, FULL_MONTHS), yearOf(dayFirst[3]))
    const wordFirst = /^([a-z]+\.?)\s+(\d{1,2})(?:,?\s+(\d{4}))?$/i.exec(name)
    return wordFirst ? made(Number(wordFirst[2]), indexIn(wordFirst[1], MONTHS, FULL_MONTHS), yearOf(wordFirst[3])) : null
}

const byDay = (monthFirst: boolean): Reading => name => {
    const day = dayOf(name, monthFirst)
    return day && { at: Date.UTC(day.year ?? ANY_YEAR, day.m, day.d) / 86400000, round: day.year === null ? 365 : 0 }
}
/** The first of every month is even too, though months are not equally long. */
const byMonthDay = (monthFirst: boolean): Reading => name => {
    const day = dayOf(name, monthFirst)
    return day && day.d === 1 ? { at: (day.year ?? 0) * 12 + day.m, round: day.year === null ? 12 : 0 } : null
}

const READINGS: readonly Reading[] = [
    name => /^-?(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(name) ? { at: Number(name.replace(/,/g, "")), round: 0 } : null,
    name => { const read = month(name); return read && { at: (read.year ?? 0) * 12 + read.m, round: read.year === null ? 12 : 0 } },
    name => { const day = indexIn(name, DAYS, FULL_DAYS); return day < 0 ? null : { at: day, round: 7 } },
    name => {
        const quarter = /^Q([1-4])(?:[\s,'-]+(\d{4}|\d{2}))?$/i.exec(name)
        const yearFirst = quarter ? null : /^(\d{4})[\s-]*Q([1-4])$/i.exec(name)
        if (yearFirst) return { at: Number(yearFirst[1]) * 4 + Number(yearFirst[2]), round: 0 }
        return quarter && { at: (yearOf(quarter[2]) ?? 0) * 4 + Number(quarter[1]), round: quarter[2] === undefined ? 4 : 0 }
    },
    name => { const time = /^(\d{1,2}):(\d{2})$/.exec(name); return time && { at: Number(time[1]) * 60 + Number(time[2]), round: 1440 } },
    byDay(true), byDay(false), byMonthDay(true), byMonthDay(false),
]

/** True for three or more names that are dates or plain numbers, each the
 *  same step on from the one before. */
export function inEvenSteps(names: readonly string[]): boolean {
    if (names.length < 3) return false
    return READINGS.some(read => {
        const places: Place[] = []
        for (const name of names) {
            const place = read(name.trim())
            if (!place || (places.length > 0 && place.round !== places[0].round)) return false
            places.push(place)
        }
        const { round } = places[0]
        const steps = places.slice(1).map((p, i) => round > 0 ? (((p.at - places[i].at) % round) + round) % round : p.at - places[i].at)
        return steps[0] !== 0 && steps.every(s => Math.abs(s - steps[0]) < 1e-6 * Math.max(1, Math.abs(steps[0])))
    })
}
