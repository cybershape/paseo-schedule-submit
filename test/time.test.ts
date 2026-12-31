import assert from "node:assert/strict";
import { MAX_TIMEOUT_MS, parseTargetTime } from "../shared/time";
import { timestamp } from "../shared/contracts";

function parse(input: string, now: Date) {
  const result = parseTargetTime(input, now);
  assert(result.valid, input);
  return result;
}

const now = new Date(2026, 11, 31, 10);
for (const [input, ms] of [["10s", 10000], ["+5m", 300000], ["1h", 3600000], ["2.5h", 9000000]] as const) {
  const result = parse(input, now);
  assert.equal(result.relative, true);
  assert.equal(result.delayMs, ms);
  assert.equal(result.targetDate.getTime(), now.getTime() + ms);
}
assert.equal(parse("2147483.647s", now).delayMs, MAX_TIMEOUT_MS);
for (const bad of ["", "abc", "30d", "0s", "0.0001s", "24:00", "12:99", "2027-01-00 10:00"]) {
  assert.equal(parseTargetTime(bad, now).valid, false, bad);
}

const tomorrow = new Date(now);
tomorrow.setDate(tomorrow.getDate() + 1);
tomorrow.setHours(9);
assert.deepEqual(parse("09:00", now).targetDate, tomorrow);
assert.deepEqual(parse("2027-01-01 09:00", now).targetDate, tomorrow);
assert.deepEqual(parse("11:30", now).targetDate, new Date(2026, 11, 31, 11, 30));
assert.deepEqual(parse("10:00", now).targetDate, new Date(2027, 0, 1, 10));
assert.equal(parse("19:30", now).relative, false);
assert.equal(parseTargetTime("2026-12-31 10:00", now).valid, false);
assert.equal(timestamp.safeParse("2027-01-01T09:00:00").success, false);
assert.equal(timestamp.safeParse("2027-01-01T09:00:00-05:00").success, true);
assert.equal(timestamp.safeParse("2027-01-01T14:00:00.000Z").success, true);

const zone = process.env.TZ;
try {
  process.env.TZ = "America/New_York";
  assert.equal(parse("19:30", new Date("2026-12-30T23:00:00Z")).targetDate.toISOString(), "2026-12-31T00:30:00.000Z");
  assert.equal(parseTargetTime("02:30", new Date(2026, 2, 8, 0)).valid, false);
  assert.equal(parse("01:30", new Date("2026-11-01T06:10:00Z")).targetDate.toISOString(), "2026-11-01T06:30:00.000Z");
} finally {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
}
console.log("Time tests passed");
