import { getI18n } from "./i18n";

export const MAX_TIMEOUT_MS = 2147483647; // Node.js 32-bit signed integer max limit (~24.8 days)

const duration = /^\+?(\d+(?:\.\d+)?)\s*(s|sec|seconds?|m|min|minutes?|h|hours?|d|days?)$/i;

export function isDuration(input: string): boolean {
  return duration.test(input.trim());
}

export interface ParsedTimeResult {
  relative: boolean;
  valid: true;
  targetDate: Date;
  delayMs: number;
}

export interface ParsedTimeError {
  valid: false;
  error: string;
}

export type ParsedTime = ParsedTimeResult | ParsedTimeError;

export function parseTargetTime(input: string, now = new Date(), dict = getI18n()): ParsedTime {
  const trimmed = input.trim();
  if (!trimmed) {
    return { valid: false, error: dict.timeRequiredError };
  }

  // 1. Relative duration: e.g. 10s, 5m, 1h, 2.5h, +5m, +30s
  const relativeMatch = duration.exec(trimmed);
  if (relativeMatch) {
    const value = parseFloat(relativeMatch[1]);
    const unit = relativeMatch[2].toLowerCase();
    let ms = 0;
    if (unit.startsWith("s")) ms = value * 1000;
    else if (unit.startsWith("m")) ms = value * 60 * 1000;
    else if (unit.startsWith("h")) ms = value * 3600 * 1000;
    else if (unit.startsWith("d")) ms = value * 86400 * 1000;

    if (ms < 1) return { valid: false, error: dict.invalidTimePrefix };
    if (ms > MAX_TIMEOUT_MS) return { valid: false, error: dict.timeoutOverflowError };
    const targetDate = new Date(now.getTime() + ms);
    return {
      valid: true,
      relative: true,
      targetDate,
      delayMs: ms,
    };
  }

  // Parse wall time on the client. Reject normalized dates and gaps at the DST transition.
  const match = trimmed.match(/^(?:(\d{4})[-/](\d{2})[-/](\d{2})[ T])?(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  const invalid = { valid: false, error: dict.invalidTimePrefix } as const;
  if (!match) return invalid;
  const [, year, month, day, h, m, s = "0"] = match;
  const date = new Date(now);
  date.setHours(12, 0, 0, 0);
  if (year) {
    date.setFullYear(+year, +month - 1, +day);
    if (date.getMonth() !== +month - 1 || date.getDate() !== +day) return invalid;
  }

  const atTime = () => {
    const target = new Date(date);
    target.setHours(+h, +m, +s, 0);
    return target;
  };
  const matches = (d: Date) => d.getHours() === +h && d.getMinutes() === +m && d.getSeconds() === +s;
  let targetDate = atTime();
  if (targetDate <= now) {
    // During a fall-back hour the second occurrence can still be in the future.
    const delta = now.getTimezoneOffset() - targetDate.getTimezoneOffset();
    const later = new Date(targetDate.getTime() + delta * 60000);
    if (later > now && matches(later)) targetDate = later;
    else if (!year) {
      date.setDate(date.getDate() + 1);
      targetDate = atTime();
    }
  }
  const delayMs = targetDate.getTime() - now.getTime();
  if (!matches(targetDate) || delayMs <= 0) return invalid;
  if (delayMs > MAX_TIMEOUT_MS) return { valid: false, error: dict.timeoutOverflowError };
  return {
    valid: true,
    relative: false,
    targetDate,
    delayMs,
  };
}

export function formatDisplayCountdown(targetDate: Date, delayMs: number, dict = getI18n()): string {
  if (delayMs <= 0) {
    return dict.triggering;
  }

  const pad = (n: number) => String(n).padStart(2, "0");
  const timeStr = `${pad(targetDate.getHours())}:${pad(targetDate.getMinutes())}:${pad(targetDate.getSeconds())}`;

  const totalSeconds = Math.max(0, Math.round(delayMs / 1000));
  let countdown = "";
  if (totalSeconds < 60) {
    countdown = `${totalSeconds} ${dict.timeUnitSeconds}`;
  } else if (totalSeconds < 3600) {
    const m = Math.floor(totalSeconds / 60);
    const s = totalSeconds % 60;
    countdown = s > 0 ? dict.timeUnitMinutesSeconds(m, s) : `${m} ${dict.timeUnitMinutes}`;
  } else {
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    countdown = dict.timeUnitHoursMinutes(h, m);
  }

  const isToday = new Date().toDateString() === targetDate.toDateString();
  const datePrefix = isToday ? dict.today : dict.monthDay(targetDate.getMonth() + 1, targetDate.getDate());
  return `${datePrefix} ${timeStr} (${countdown})`;
}
