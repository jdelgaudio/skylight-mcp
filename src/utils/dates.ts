/**
 * Date utility functions for Skylight MCP
 */

/**
 * Get today's date in YYYY-MM-DD format
 */
export function getTodayDate(timezone?: string): string {
  const date = new Date();
  if (timezone) {
    return date.toLocaleDateString("en-CA", { timeZone: timezone });
  }
  return date.toISOString().split("T")[0];
}

/**
 * Get a date N days from today in YYYY-MM-DD format
 */
export function getDateOffset(days: number, timezone?: string): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  if (timezone) {
    return date.toLocaleDateString("en-CA", { timeZone: timezone });
  }
  return date.toISOString().split("T")[0];
}

/**
 * Parse a date string to YYYY-MM-DD format
 * Accepts: YYYY-MM-DD, MM/DD/YYYY, or natural language like "today", "tomorrow"
 */
export function parseDate(input: string, timezone?: string): string {
  const lower = input.toLowerCase().trim();

  // Handle natural language
  if (lower === "today") {
    return getTodayDate(timezone);
  }
  if (lower === "tomorrow") {
    return getDateOffset(1, timezone);
  }
  if (lower === "yesterday") {
    return getDateOffset(-1, timezone);
  }

  // Handle day of week (next occurrence)
  const days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const dayIndex = days.indexOf(lower);
  if (dayIndex !== -1) {
    const today = new Date();
    const todayDay = today.getDay();
    let daysUntil = dayIndex - todayDay;
    if (daysUntil <= 0) {
      daysUntil += 7; // Next week if today or past
    }
    return getDateOffset(daysUntil, timezone);
  }

  // Already in YYYY-MM-DD format
  if (/^\d{4}-\d{2}-\d{2}$/.test(input)) {
    return input;
  }

  // MM/DD/YYYY format
  const usMatch = input.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (usMatch) {
    const [, month, day, year] = usMatch;
    return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  }

  // Try parsing as a date
  const parsed = new Date(input);
  if (!isNaN(parsed.getTime())) {
    return parsed.toISOString().split("T")[0];
  }

  // Return as-is if we can't parse it
  return input;
}

/**
 * Parse a time string to HH:MM format (24-hour)
 * Accepts: "10:00", "10:00 AM", "2:30 PM", "14:30"
 */
export function parseTime(input: string): string {
  const trimmed = input.trim();

  // Already in HH:MM format (24-hour)
  if (/^\d{1,2}:\d{2}$/.test(trimmed)) {
    const [hours, minutes] = trimmed.split(":");
    return `${hours.padStart(2, "0")}:${minutes}`;
  }

  // 12-hour format with AM/PM
  const match = trimmed.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (match) {
    const [, hours, minutes, period] = match;
    let h = parseInt(hours, 10);
    if (period.toUpperCase() === "PM" && h !== 12) {
      h += 12;
    } else if (period.toUpperCase() === "AM" && h === 12) {
      h = 0;
    }
    return `${h.toString().padStart(2, "0")}:${minutes}`;
  }

  // Return as-is
  return trimmed;
}

/**
 * Get the UTC offset (e.g. "-04:00") for an IANA timezone at a specific
 * instant, DST-aware.
 */
function getUtcOffsetAt(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    timeZoneName: "shortOffset",
  }).formatToParts(instant);
  const raw = parts.find((p) => p.type === "timeZoneName")?.value ?? "GMT+0";
  const match = raw.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  if (!match) {
    return "+00:00";
  }
  const [, sign, hh, mm = "00"] = match;
  return `${sign}${hh.padStart(2, "0")}:${mm.padStart(2, "0")}`;
}

function offsetStringToMinutes(offset: string): number {
  const match = offset.match(/^([+-])(\d{2}):(\d{2})$/);
  if (!match) {
    return 0;
  }
  const [, sign, hh, mm] = match;
  const total = Number(hh) * 60 + Number(mm);
  return sign === "-" ? -total : total;
}

/**
 * Appends the correct DST-aware UTC offset to a *naive* local wall-clock ISO
 * datetime string (e.g. "2025-01-15T14:00:00" -> "2025-01-15T14:00:00-05:00"
 * for America/New_York in winter, "-04:00" in summer).
 *
 * Skylight's calendar API takes starts_at/ends_at at face value with no
 * timezone inference of its own - a bare offset-less string gets
 * misinterpreted (silently off by several hours), so callers must never
 * send one. Strings that already carry an explicit offset or "Z" are
 * returned unchanged, since the caller already knows exactly what instant
 * they mean.
 *
 * Uses a two-pass Intl.DateTimeFormat lookup rather than a fixed offset so
 * this stays correct across DST transitions without needing a timezone
 * database dependency.
 */
export function withTimezoneOffset(isoString: string, timeZone: string): string {
  if (/(Z|[+-]\d{2}:\d{2})$/.test(isoString)) {
    return isoString;
  }

  const match = isoString.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!match) {
    // Not a recognizable naive datetime - return unchanged rather than guess.
    return isoString;
  }

  const [, y, mo, d, h, mi, s] = match;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = s ? Number(s) : 0;

  // First pass: guess the offset by treating the naive components as UTC.
  const guessUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const firstOffset = getUtcOffsetAt(new Date(guessUtcMs), timeZone);

  // Second pass: refine using the actual instant (guess corrected by the
  // first offset). This resolves the DST-boundary edge case where the
  // offset at the naive guess differs from the offset at the real instant.
  const refinedUtcMs = guessUtcMs - offsetStringToMinutes(firstOffset) * 60_000;
  const offset = getUtcOffsetAt(new Date(refinedUtcMs), timeZone);

  const pad = (n: number) => String(n).padStart(2, "0");
  return `${y}-${mo}-${d}T${pad(hour)}:${pad(minute)}:${pad(second)}${offset}`;
}

/**
 * Format a date for display
 */
export function formatDateForDisplay(dateStr: string): string {
  const date = new Date(dateStr + "T00:00:00");
  return date.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}
