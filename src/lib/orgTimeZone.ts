const INDIA = "Asia/Kolkata";
export const DUBAI = "Asia/Dubai";
/** Organisations that do not work on Indian time. Ajimos works from Dubai (owner, 10 Dec 2026). */
const ELSEWHERE: Record<string, string> = { "f07a3fa9-3a30-43bb-af2a-4c35bda2fce8": DUBAI };

/** The clock an organisation works by. */
export const orgTimeZone = (orgId: string | null | undefined) => (orgId && ELSEWHERE[orgId]) || INDIA;
