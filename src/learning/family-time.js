export const DEFAULT_FAMILY_TIME_ZONE = "Asia/Shanghai";

const DATE_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidTimeZone(value) {
  const timeZone = String(value || "").trim();
  if (!timeZone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function normalizeTimeZone(value) {
  const timeZone = String(value || "").trim();
  return isValidTimeZone(timeZone) ? timeZone : DEFAULT_FAMILY_TIME_ZONE;
}

export function isValidDateKey(value) {
  const match = DATE_KEY_PATTERN.exec(String(value || ""));
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    year >= 1970 &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function zonedDateParts(value, timeZone) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new TypeError("时间无效");
  }
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: normalizeTimeZone(timeZone),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  });
  const parts = Object.fromEntries(
    formatter
      .formatToParts(date)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, Number(part.value)])
  );
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second
  };
}

export function localDateKey(value, timeZone = DEFAULT_FAMILY_TIME_ZONE) {
  const parts = zonedDateParts(value, timeZone);
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(
    2,
    "0"
  )}-${String(parts.day).padStart(2, "0")}`;
}

export function nextDateKey(dateKey) {
  if (!isValidDateKey(dateKey)) {
    throw new TypeError("日期必须为有效的 YYYY-MM-DD");
  }
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + 1));
  return `${String(date.getUTCFullYear()).padStart(4, "0")}-${String(
    date.getUTCMonth() + 1
  ).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

function zoneOffsetMs(instant, timeZone) {
  const parts = zonedDateParts(instant, timeZone);
  const localAsUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second
  );
  return localAsUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

export function localMidnightUtc(dateKey, timeZone) {
  if (!isValidDateKey(dateKey)) {
    throw new TypeError("日期必须为有效的 YYYY-MM-DD");
  }
  const normalizedZone = normalizeTimeZone(timeZone);
  const [year, month, day] = dateKey.split("-").map(Number);
  const targetAsUtc = Date.UTC(year, month - 1, day, 0, 0, 0);
  let instant = new Date(targetAsUtc);
  for (let index = 0; index < 3; index += 1) {
    const offset = zoneOffsetMs(instant, normalizedZone);
    const adjusted = targetAsUtc - offset;
    if (adjusted === instant.getTime()) break;
    instant = new Date(adjusted);
  }
  return instant;
}

export function localDayBounds(
  dateKey,
  timeZone = DEFAULT_FAMILY_TIME_ZONE
) {
  const zone = normalizeTimeZone(timeZone);
  return {
    from: localMidnightUtc(dateKey, zone).toISOString(),
    to: localMidnightUtc(nextDateKey(dateKey), zone).toISOString()
  };
}

export function isAfterLocalNaturalDay(candidate, completedAt, timeZone) {
  const completedDate = localDateKey(completedAt, timeZone);
  const candidateDate = localDateKey(candidate, timeZone);
  return candidateDate > completedDate;
}

export function ensureAfterLocalNaturalDay(
  candidate,
  completedAt,
  timeZone
) {
  const completed = new Date(completedAt);
  const zone = normalizeTimeZone(timeZone);
  let next = new Date(candidate);
  if (Number.isNaN(completed.getTime()) || Number.isNaN(next.getTime())) {
    throw new TypeError("复习时间无效");
  }
  for (let index = 0; index < 4; index += 1) {
    if (
      next.getTime() > completed.getTime() &&
      isAfterLocalNaturalDay(next, completed, zone)
    ) {
      return next.toISOString();
    }
    next = new Date(next.getTime() + 24 * 60 * 60 * 1000);
  }
  const nextLocalDay = nextDateKey(localDateKey(completed, zone));
  return localMidnightUtc(nextLocalDay, zone).toISOString();
}
