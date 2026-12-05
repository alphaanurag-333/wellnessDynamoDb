const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  computeProgressPercent,
} = require("../models/userSupplementDosageLogModel");

const dosage = {
  id: "dosage-1",
  durationDays: 6,
  packSize: 20,
  totalPerDay: 3,
  periods: [
    { period: "morning", quantity: 1 },
    { period: "afternoon", quantity: 1 },
    { period: "evening", quantity: 1 },
  ],
};

describe("computeProgressPercent", () => {
  it("stays at 0% with no client dose logs even if calendar days have elapsed", () => {
    assert.equal(computeProgressPercent(dosage, []), 0);
    assert.equal(computeProgressPercent(dosage, null), 0);
  });

  it("does not count a day until every scheduled period is logged", () => {
    const partialDay = [
      { logDate: "2026-11-30", period: "morning" },
      { logDate: "2026-11-30", period: "afternoon" },
    ];
    assert.equal(computeProgressPercent(dosage, partialDay), 0);
  });

  it("advances only from complete client-logged days", () => {
    const oneCompleteDay = [
      { logDate: "2026-11-30", period: "morning" },
      { logDate: "2026-11-30", period: "afternoon" },
      { logDate: "2026-11-30", period: "evening" },
    ];
    // 1 of 6 days × full pack utilization (3×6/20 = 0.9) → 15%
    assert.equal(computeProgressPercent(dosage, oneCompleteDay), 15);

    const twoCompleteDays = [
      ...oneCompleteDay,
      { logDate: "2026-12-01", period: "morning" },
      { logDate: "2026-12-01", period: "afternoon" },
      { logDate: "2026-12-01", period: "evening" },
    ];
    assert.equal(computeProgressPercent(dosage, twoCompleteDays), 30);
  });
});
