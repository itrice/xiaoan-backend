import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_FAMILY_TIME_ZONE,
  ensureAfterLocalNaturalDay,
  isAfterLocalNaturalDay,
  isValidDateKey,
  isValidTimeZone,
  localDateKey,
  localDayBounds,
  nextDateKey,
  normalizeTimeZone
} from "../src/learning/family-time.js";

test("家庭时区按真实 IANA 时区校验，非法值回退 Asia/Shanghai", () => {
  assert.equal(isValidTimeZone("Asia/Shanghai"), true);
  assert.equal(isValidTimeZone("America/New_York"), true);
  assert.equal(isValidTimeZone("Mars/Olympus"), false);
  assert.equal(normalizeTimeZone("Mars/Olympus"), DEFAULT_FAMILY_TIME_ZONE);
  assert.equal(normalizeTimeZone(""), DEFAULT_FAMILY_TIME_ZONE);
});

test("学习日期按家庭自然日切分，而不是服务器或浏览器 UTC 日期", () => {
  assert.equal(
    localDateKey("2026-12-18T15:59:59.999Z", "Asia/Shanghai"),
    "2026-12-18"
  );
  assert.equal(
    localDateKey("2026-12-18T16:00:00.000Z", "Asia/Shanghai"),
    "2026-12-19"
  );
  assert.equal(
    localDateKey("2026-12-18T16:00:00.000Z", "UTC"),
    "2026-12-18"
  );
});

test("日界范围支持跨月、跨年和夏令时切换日", () => {
  assert.equal(nextDateKey("2026-12-31"), "2027-01-01");
  assert.equal(isValidDateKey("2026-02-29"), false);
  assert.equal(isValidDateKey("2028-02-29"), true);
  assert.deepEqual(localDayBounds("2026-12-18", "Asia/Shanghai"), {
    from: "2026-12-17T16:00:00.000Z",
    to: "2026-12-18T16:00:00.000Z"
  });
  assert.deepEqual(localDayBounds("2026-03-08", "America/New_York"), {
    from: "2026-03-08T05:00:00.000Z",
    to: "2026-03-09T04:00:00.000Z"
  });
  assert.deepEqual(localDayBounds("2026-11-01", "America/New_York"), {
    from: "2026-11-01T04:00:00.000Z",
    to: "2026-11-02T05:00:00.000Z"
  });
});

test("下一次复习严格晚于本次完成时刻和家庭自然日", () => {
  const completedAt = "2026-12-18T15:50:00.000Z";
  assert.equal(
    isAfterLocalNaturalDay(
      "2026-12-18T15:55:00.000Z",
      completedAt,
      "Asia/Shanghai"
    ),
    false
  );
  assert.equal(
    ensureAfterLocalNaturalDay(
      "2026-12-18T15:55:00.000Z",
      completedAt,
      "Asia/Shanghai"
    ),
    "2026-12-19T15:55:00.000Z"
  );
  assert.equal(
    ensureAfterLocalNaturalDay(
      "2026-12-19T16:00:00.000Z",
      completedAt,
      "Asia/Shanghai"
    ),
    "2026-12-19T16:00:00.000Z"
  );
  assert.throws(
    () =>
      ensureAfterLocalNaturalDay(
        "not-a-date",
        completedAt,
        "Asia/Shanghai"
      ),
    /复习时间无效/
  );
});
