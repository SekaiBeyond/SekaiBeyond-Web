export const SITE_TIME_ZONE = "America/Los_Angeles";

// Temporal's default "compatible" handling of daylight saving: a clock time skipped in spring is taken as the moment an
// hour later, and one repeated in autumn as the first of the two.
const siteDateTime = (ms: number): Temporal.ZonedDateTime =>
    Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(SITE_TIME_ZONE);

const CLOCK_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;
const ZONED_RE = /(Z|[+-]\d{2}:\d{2})$/;

export function parseSiteTime(value: string): Date {
    if (!CLOCK_RE.test(value)) return ZONED_RE.test(value) ? new Date(value) : new Date(NaN);
    try {
        return new Date(Temporal.PlainDateTime.from(value).toZonedDateTime(SITE_TIME_ZONE).epochMilliseconds);
    } catch {
        // A day or time that doesn't exist, such as February 30th or 24:00.
        return new Date(NaN);
    }
}

export function siteDay(ms: number): string {
    return siteDateTime(ms).toPlainDate().toString();
}

export function addSiteDays(ms: number, days: number): number {
    return siteDateTime(ms).add({days}).epochMilliseconds;
}
