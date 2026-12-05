const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { buildMetabolicSnapshot } = require("../services/adminAtAGlanceService");

describe("At a Glance Visceral (Body Analytics cm²)", () => {
  it("shows Samouda VAT cm² from latest body measurement, not WHtR %", () => {
    const user = {
      gender: "male",
      dob: "1990-01-15",
    };
    // Inputs chosen so WHtR estimated % and Samouda cm² diverge.
    const bodyMeasurement = {
      heightCm: 175,
      weightKg: 80,
      waistCm: 95,
      thighsCm: 55,
      neckCm: 38,
      hipCm: 100,
      recordedAt: "2026-11-01T10:00:00.000Z",
    };

    const snapshot = buildMetabolicSnapshot({
      user,
      bodyMeasurement,
      dashboard: null,
      metabolicLogs: [],
    });

    const visceral = snapshot.find((row) => row.label === "Visceral");
    assert.ok(visceral);
    // Must be cm² (Samouda), not estimatedVisceralFat %
    assert.match(visceral.value, /cm²$/);
    assert.doesNotMatch(visceral.value, /%$/);
    // Known Samouda male formula: 6*95 - 4.41*55 + 1.19*age - 213.65
    // age ~36 in Nov 2026 → ~149.55-ish; assert numeric cm² present
    const numeric = Number.parseFloat(visceral.value);
    assert.ok(Number.isFinite(numeric) && numeric > 50, `expected VAT cm², got ${visceral.value}`);
  });

  it("falls back to metabolic log visceralFatPercent when measurement cannot derive VAT", () => {
    const snapshot = buildMetabolicSnapshot({
      user: { gender: "female", dob: "1992-06-01" },
      bodyMeasurement: null,
      dashboard: {
        visceralFat: {
          current: { visceralFatPercent: 88.25, estimatedVisceralFat: 12 },
        },
      },
      metabolicLogs: [],
    });

    const visceral = snapshot.find((row) => row.label === "Visceral");
    assert.equal(visceral.value, "88.25 cm²");
  });

  it("does not display estimatedVisceralFat % as cm²", () => {
    const snapshot = buildMetabolicSnapshot({
      user: { gender: "male", dob: "1990-01-01" },
      bodyMeasurement: null,
      dashboard: {
        visceralFat: {
          current: { estimatedVisceralFat: 13, visceralFatPercent: null },
        },
      },
      metabolicLogs: [
        {
          metricType: "visceral_fat",
          estimatedVisceralFat: 13,
          visceralFatPercent: null,
          recordedAt: "2026-11-01T00:00:00.000Z",
        },
      ],
    });

    const visceral = snapshot.find((row) => row.label === "Visceral");
    assert.equal(visceral.value, "—");
  });
});
