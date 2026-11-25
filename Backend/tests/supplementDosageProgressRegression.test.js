const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  computeProgressPercent,
} = require("../models/userSupplementDosageLogModel");
const { packUtilizationFraction } = require("../models/userSupplementDosageModel");

/**
 * Former admin/UI bug: progress was derived from elapsed calendar days.
 * Keep this helper only inside the regression test so we never ship it again.
 */
function legacyScheduleProgressPercent(dosage, asOfDate) {
  const durationDays = Number(dosage?.durationDays) || 0;
  const startDate = String(dosage?.startDate || "").trim();
  const endDate = String(dosage?.endDate || "").trim();
  if (durationDays <= 0 || !startDate || !endDate) return 0;

  const packSize = Number(dosage?.packSize) || 0;
  const totalPerDay = Number(dosage?.totalPerDay) || 0;
  const packFraction = packUtilizationFraction(packSize, totalPerDay, durationDays);
  const today = String(asOfDate || "").slice(0, 10);
  if (today < startDate) return 0;

  let timeFraction = 1;
  if (today < endDate) {
    const startMs = new Date(`${startDate}T00:00:00.000Z`).getTime();
    const todayMs = new Date(`${today}T00:00:00.000Z`).getTime();
    const elapsedDays = Math.floor((todayMs - startMs) / 86400000) + 1;
    timeFraction = Math.min(1, elapsedDays / durationDays);
  }
  return Math.min(100, Math.max(0, Math.round(timeFraction * packFraction * 100 * 100) / 100));
}

describe("dosage completed % must not auto-count without client logs", () => {
  const dosage = {
    id: "electrolyte-plan",
    startDate: "2026-11-20",
    endDate: "2026-11-25",
    durationDays: 6,
    packSize: 20,
    totalPerDay: 3,
    periods: [
      { period: "morning", quantity: 1 },
      { period: "afternoon", quantity: 1 },
      { period: "evening", quantity: 1 },
    ],
  };

  it("legacy calendar math would show progress after start date with zero logs", () => {
    const legacy = legacyScheduleProgressPercent(dosage, "2026-11-24");
    assert.ok(legacy > 0, `expected legacy auto-count > 0, got ${legacy}`);
  });

  it("current computeProgressPercent stays 0 until the client logs doses", () => {
    assert.equal(computeProgressPercent(dosage, []), 0);
  });

  it("only rises after a full day is manually logged from the app", () => {
    const logs = [
      { logDate: "2026-11-20", period: "morning" },
      { logDate: "2026-11-20", period: "afternoon" },
      { logDate: "2026-11-20", period: "evening" },
    ];
    assert.equal(computeProgressPercent(dosage, logs), 15);
  });
});
