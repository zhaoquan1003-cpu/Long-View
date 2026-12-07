import { describe, expect, it } from "vitest";
import { queueTtlMilliseconds, shanghaiDateKey } from "../src/lib/time";

describe("queue and local-day rules", () => {
  it("uses the Asia/Shanghai calendar date for the daily quota key", () => {
    expect(shanghaiDateKey(new Date("2026-12-04T16:30:00.000Z"))).toBe("2026-12-05");
    expect(shanghaiDateKey(new Date("2026-12-05T15:59:59.000Z"))).toBe("2026-12-05");
    expect(shanghaiDateKey(new Date("2026-12-05T16:00:00.000Z"))).toBe("2026-12-06");
  });

  it("defaults waiting jobs to a 15 minute expiry", () => {
    expect(queueTtlMilliseconds()).toBe(15 * 60 * 1000);
  });
});
