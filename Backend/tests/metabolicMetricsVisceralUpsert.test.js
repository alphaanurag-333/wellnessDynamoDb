const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  buildMetabolicMetricItem,
} = require("../models/healthProgressMetabolicMetricModel");

describe("visceral_fat upsert preserves Samouda cm²", () => {
  it("buildMetabolicMetricItem stores visceralFatPercent when provided", () => {
    const item = buildMetabolicMetricItem(
      {
        userId: "u1",
        metricType: "visceral_fat",
        estimatedVisceralFat: 5,
        visceralFatPercent: 4.63,
      },
      { id: "m1", now: "2026-11-23T10:00:00.000Z" }
    );
    assert.equal(item.visceralFatPercent, 4.63);
    assert.equal(item.estimatedVisceralFat, 5);
  });

  it("omitted visceralFatPercent becomes null (caller must merge on upsert)", () => {
    const item = buildMetabolicMetricItem(
      {
        userId: "u1",
        metricType: "visceral_fat",
        estimatedVisceralFat: 5,
      },
      { id: "m1", now: "2026-11-23T10:00:00.000Z" }
    );
    assert.equal(item.visceralFatPercent, null);
  });
});
