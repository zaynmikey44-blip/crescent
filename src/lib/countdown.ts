export const DEFAULT_LAUNCH_TIMEZONE = 'Africa/Casablanca';
export const DEFAULT_PASSWORD_DELIVERY_OFFSET_MINUTES = 60;

export interface CountdownState {
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
  isLaunched: boolean;
  targetEpochMs: number;
}

export function resolveValidTimeZone(timeZone?: string | null): string {
  const candidate = (timeZone || '').trim() || DEFAULT_LAUNCH_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate });
    return candidate;
  } catch {
    return DEFAULT_LAUNCH_TIMEZONE;
  }
}

/**
 * Converts a wall-clock date string like "2027-05-12T00:00:00" in a target IANA timezone
 * (default "Africa/Casablanca") into an exact UTC epoch timestamp in milliseconds.
 * Uses a 2-pass refinement so transitions (e.g. Morocco DST shifts) resolve cleanly.
 */
export function getTargetEpochMs(localIso: string, timeZone = DEFAULT_LAUNCH_TIMEZONE): number {
  const trimmed = (localIso || '').trim();
  if (!trimmed) {
    return 0;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(trimmed);
  if (!match) {
    return 0;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6] || '0');
  const tz = resolveValidTimeZone(timeZone);

  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, second);

  const getOffsetMs = (epochMs: number): number => {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    const parts = formatter.formatToParts(new Date(epochMs));
    const map: Record<string, number> = {};
    for (const p of parts) {
      if (p.type !== 'literal') {
        map[p.type] = Number(p.value);
      }
    }
    const tzHour = map.hour === 24 ? 0 : map.hour;
    const tzAsUtc = Date.UTC(map.year, map.month - 1, map.day, tzHour, map.minute, map.second);
    return tzAsUtc - epochMs;
  };

  try {
    const firstOffset = getOffsetMs(utcGuess);
    const firstEstimate = utcGuess - firstOffset;
    const secondOffset = getOffsetMs(firstEstimate);
    return utcGuess - secondOffset;
  } catch {
    return utcGuess;
  }
}

export function getScheduledDeliveryEpochMs(
  launchIso: string,
  timeZone = DEFAULT_LAUNCH_TIMEZONE,
  offsetMinutes = DEFAULT_PASSWORD_DELIVERY_OFFSET_MINUTES
): number {
  const launchEpochMs = getTargetEpochMs(launchIso, timeZone);
  if (launchEpochMs <= 0) return 0;
  const safeOffset = Number.isFinite(offsetMinutes) ? Math.max(0, Math.round(offsetMinutes)) : 60;
  return launchEpochMs - safeOffset * 60_000;
}

export function formatCasablancaDateTime(
  value: number | string | null | undefined,
  timeZone = DEFAULT_LAUNCH_TIMEZONE
): string {
  if (value === null || value === undefined || value === '') return '—';
  const tz = resolveValidTimeZone(timeZone);
  const date =
    typeof value === 'number'
      ? value > 0
        ? new Date(value)
        : null
      : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(value.trim())
        ? new Date(getTargetEpochMs(value.trim(), tz))
        : new Date(value);

  if (!date || Number.isNaN(date.getTime()) || date.getTime() <= 0) {
    return '—';
  }

  try {
    const formatted = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
    return `${formatted} (${tz})`;
  } catch {
    return date.toISOString();
  }
}

export function computeCountdown(localIso: string, timeZone: string, nowMs = Date.now()): CountdownState {
  const targetEpochMs = getTargetEpochMs(localIso, timeZone);
  const diff = targetEpochMs > 0 ? Math.max(0, targetEpochMs - nowMs) : 0;

  if (diff === 0) {
    return {
      days: 0,
      hours: 0,
      minutes: 0,
      seconds: 0,
      isLaunched: true,
      targetEpochMs,
    };
  }

  const totalSeconds = Math.floor(diff / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return {
    days,
    hours,
    minutes,
    seconds,
    isLaunched: false,
    targetEpochMs,
  };
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}
