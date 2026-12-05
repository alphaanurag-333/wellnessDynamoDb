import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PillTabs } from "../shared.jsx";
import { useClientSectionPermissions } from "./ClientProfileSectionGate.jsx";
import { formatLongDate } from "../../api/usersApi.js";
import {
  clearUserSupplementBill,
  createUserSupplementDosage,
  createUserSupplementRecommendation,
  deleteUserSupplementFulfilmentOrder,
  listActiveSupplementPool,
  listUserSupplementDosages,
  listUserSupplementRecommendations,
  publishUserSupplementDosages,
  stopUserSupplementDosage,
  uploadUserSupplementFulfilmentOrderBill,
  upsertUserSupplementFulfilmentOrder,
} from "../../api/supplementAssignmentApi.js";
import { ConfirmDialog } from "../ConfirmDialog.jsx";
import { createDraftOrder, formatSupplementOption } from "../../data/userDetailData.js";
import { formatSupplementQuantityLabel } from "../../utils/supplementUnitLabel.js";
import { useClientProfileInvalidation } from "../../hooks/useClientProfileInvalidation.js";
import { useClientProfileLiveSync } from "../../hooks/useClientProfileLiveSync.js";
import { CLIENT_PROFILE_SECTION_SOCKET_DOMAINS } from "./ClientProfilePageSocketSync.jsx";

const MAX_TIMINGS = 1;
const MAX_DAY_PARTS = 1;
const MAX_PERIODS = 4; // hard cap per nutrition, including merged adds
const COMPOSITE_PERIOD_SEP = "__";

const DAY_PART_OPTIONS = [
  { id: "morning", label: "Morning" },
  { id: "afternoon", label: "Afternoon" },
  { id: "evening", label: "Evening" },
];

const MEAL_TIMING_OPTIONS = [
  { id: "before_1st_meal", label: "Before 1st Meal" },
  { id: "before_2nd_meal", label: "Before 2nd Meal" },
  { id: "before_3rd_meal", label: "Before 3rd Meal" },
  { id: "before_4th_meal", label: "Before 4th Meal" },
  { id: "after_1st_meal", label: "After 1st Meal" },
  { id: "after_2nd_meal", label: "After 2nd Meal" },
  { id: "after_3rd_meal", label: "After 3rd Meal" },
  { id: "after_4th_meal", label: "After 4th Meal" },
  { id: "empty_stomach_morning", label: "Empty Stomach (Morning)" },
  { id: "empty_stomach_evening", label: "Empty Stomach (Evening)" },
  { id: "before_bed_30_mins", label: "30 mins Before Bed" },
  { id: "after_morning_snacks", label: "After Morning Snacks" },
  { id: "before_morning_snacks", label: "Before Morning Snacks" },
  { id: "after_evening_snacks", label: "After Evening Snacks" },
  { id: "before_evening_snacks", label: "Before Evening Snacks" },
];

const PERIOD_LABEL = Object.fromEntries(
  [...DAY_PART_OPTIONS, ...MEAL_TIMING_OPTIONS].map((row) => [row.id, row.label]),
);

function mealRelationForPeriod(periodId) {
  const id = String(periodId || "");
  const mealTiming = id.includes(COMPOSITE_PERIOD_SEP)
    ? id.slice(id.indexOf(COMPOSITE_PERIOD_SEP) + COMPOSITE_PERIOD_SEP.length)
    : id;
  if (
    mealTiming === "morning"
    || mealTiming === "afternoon"
    || mealTiming === "evening"
    || mealTiming.startsWith("before_")
    || mealTiming.startsWith("empty_stomach")
  ) {
    return "before";
  }
  return "after";
}

function composePeriod(dayPart, mealTiming) {
  return `${dayPart}${COMPOSITE_PERIOD_SEP}${mealTiming}`;
}

function parseCompositePeriod(period) {
  const raw = String(period || "");
  const sep = raw.indexOf(COMPOSITE_PERIOD_SEP);
  if (sep <= 0) return null;
  const dayPart = raw.slice(0, sep);
  const mealTiming = raw.slice(sep + COMPOSITE_PERIOD_SEP.length);
  if (!PERIOD_LABEL[dayPart] || !PERIOD_LABEL[mealTiming]) return null;
  return { dayPart, mealTiming };
}

function plannedPeriodCount(dayPartIds, mealTimingIds) {
  if (dayPartIds.length && mealTimingIds.length) {
    return dayPartIds.length * mealTimingIds.length;
  }
  return dayPartIds.length || mealTimingIds.length;
}

function buildDosagePeriods(dayPartIds, mealTimingIds, quantity) {
  if (dayPartIds.length && mealTimingIds.length) {
    return dayPartIds.flatMap((dayPart) => (
      mealTimingIds.map((mealTiming) => ({
        period: composePeriod(dayPart, mealTiming),
        quantity,
        mealRelation: mealRelationForPeriod(mealTiming),
      }))
    ));
  }
  if (dayPartIds.length) {
    return dayPartIds.map((period) => ({
      period,
      quantity,
      mealRelation: mealRelationForPeriod(period),
    }));
  }
  return mealTimingIds.map((period) => ({
    period,
    quantity,
    mealRelation: mealRelationForPeriod(period),
  }));
}

function totalQuantityPerDay(periods) {
  return (periods || []).reduce(
    (sum, row) => sum + Math.max(0, Number(row.quantity) || 0),
    0,
  );
}

function resolvePackSizeForSupplement(pool, activeDosages, supplementId) {
  const item = (pool || []).find((row) => row.id === supplementId);
  const fromPool = Number(item?.packSize) || 0;
  if (fromPool > 0) return fromPool;
  const dosage = (activeDosages || []).find((row) => row.supplementId === supplementId);
  return Number(dosage?.packSize) || 0;
}

function resolveSupplementUnit(pool, activeDosages, supplementId) {
  const item = (pool || []).find((row) => row.id === supplementId);
  if (item?.unit) return String(item.unit).trim();
  const dosage = (activeDosages || []).find((row) => row.supplementId === supplementId);
  return String(dosage?.unit || "").trim();
}

function validatePeriodsAgainstPackSize(packSize, periods, unit = "") {
  const size = Number(packSize) || 0;
  const totalPerDay = totalQuantityPerDay(periods);
  if (size <= 0 || totalPerDay <= 0) return null;
  if (totalPerDay > size) {
    const dailyLabel = formatSupplementQuantityLabel(totalPerDay, unit);
    const packLabel = formatSupplementQuantityLabel(size, unit);
    return `Daily total (${dailyLabel}) exceeds pack size (${packLabel}). Lower the amount or remove a timing.`;
  }
  return null;
}

function normalizeIsoDate(value) {
  const raw = String(value || "").trim();
  return raw ? raw.slice(0, 10) : "";
}

function periodRowsMatch(a, b) {
  return String(a?.period || "").trim() === String(b?.period || "").trim()
    && Math.max(1, Math.floor(Number(a?.quantity) || 1))
      === Math.max(1, Math.floor(Number(b?.quantity) || 1));
}

function findMergeSourceForSupplement(activeDosages, supplementId) {
  return activeDosages.find(
    (row) => row.supplementId === supplementId && row.status === "draft",
  )
    || activeDosages.find(
      (row) => row.supplementId === supplementId && row.status === "active",
    )
    || null;
}

function listDosagesForSupplement(activeDosages, supplementId) {
  return (activeDosages || []).filter((row) => row.supplementId === supplementId);
}

function replaceDosagePeriod(periods, previousPeriodKey, nextPeriods) {
  const previous = String(previousPeriodKey || "").trim();
  const kept = (periods || []).filter(
    (row) => String(row?.period || "").trim() !== previous,
  );
  return mergeDosagePeriods(kept, nextPeriods);
}

function removePeriodFromList(periods, periodKey) {
  const key = String(periodKey || "").trim();
  return (periods || []).filter(
    (row) => String(row?.period || "").trim() !== key,
  );
}

function resolveDosageStartDateForAdd(activeDosages, supplementId, addStart, editingDosageId) {
  if (editingDosageId) return normalizeIsoDate(addStart);
  const mergeSource = findMergeSourceForSupplement(activeDosages, supplementId);
  return normalizeIsoDate(mergeSource?.startDate) || normalizeIsoDate(addStart);
}

function hasDuplicateDosageSchedule(activeDosages, {
  supplementId,
  startDate,
  nextPeriods,
  ignoreDosageId = null,
}) {
  const start = normalizeIsoDate(startDate);
  if (!supplementId || !start || !nextPeriods?.length) return false;

  for (const dosage of activeDosages || []) {
    if (ignoreDosageId && dosage.id === ignoreDosageId) continue;
    if (dosage.supplementId !== supplementId) continue;
    if (normalizeIsoDate(dosage.startDate) !== start) continue;
    for (const nextRow of nextPeriods) {
      const exists = (dosage.periods || []).some((row) => periodRowsMatch(row, nextRow));
      if (exists) return true;
    }
  }
  return false;
}

function mergeDosagePeriods(existingPeriods, nextPeriods) {
  const byPeriod = new Map();
  for (const row of existingPeriods || []) {
    const period = String(row?.period || "").trim();
    if (!period) continue;
    byPeriod.set(period, {
      period,
      quantity: Number(row.quantity) || 1,
      mealRelation: row.mealRelation === "before" ? "before" : "after",
    });
  }
  for (const row of nextPeriods || []) {
    const period = String(row?.period || "").trim();
    if (!period) continue;
    byPeriod.set(period, {
      period,
      quantity: Number(row.quantity) || 1,
      mealRelation: row.mealRelation === "before" ? "before" : "after",
    });
  }
  return [...byPeriod.values()];
}

function combinePeriodsFromDosages(dosageRows) {
  let periods = [];
  for (const row of dosageRows || []) {
    periods = mergeDosagePeriods(periods, row.periods);
  }
  return periods;
}

function formatPeriodCardLabel(period) {
  const composite = parseCompositePeriod(period.period);
  if (composite) {
    return `${PERIOD_LABEL[composite.dayPart]} · ${PERIOD_LABEL[composite.mealTiming]}`;
  }
  const label = PERIOD_LABEL[period.period] || period.period;
  if (["morning", "afternoon", "evening"].includes(period.period)) {
    return `${label} · ${period.mealRelation === "before" ? "before meal" : "after meal"}`;
  }
  return label;
}

function dayPartButtonLabel(selected) {
  if (!selected.length) return "Morning / Afternoon / Evening…";
  const id = selected[0];
  return DAY_PART_OPTIONS.find((row) => row.id === id)?.label || id;
}

function mealTimingButtonLabel(selected) {
  if (!selected.length) return "Choose meal timing…";
  const id = selected[0];
  return MEAL_TIMING_OPTIONS.find((row) => row.id === id)?.label || id;
}

const DAY_PART_ID_SET = new Set(DAY_PART_OPTIONS.map((row) => row.id));
const MEAL_TIMING_ID_SET = new Set(MEAL_TIMING_OPTIONS.map((row) => row.id));

function periodRowToFormState(row) {
  if (!row) {
    return { dayPartIds: [], mealTimingIds: [], qty: 1 };
  }
  const periodId = String(row.period || "").trim().toLowerCase();
  const qty = Math.max(1, Math.floor(Number(row.quantity) || 1));
  if (!periodId) {
    return { dayPartIds: [], mealTimingIds: [], qty };
  }

  const composite = parseCompositePeriod(periodId);
  if (composite) {
    return {
      dayPartIds: [composite.dayPart],
      mealTimingIds: [composite.mealTiming],
      qty,
    };
  }
  if (DAY_PART_ID_SET.has(periodId)) {
    return { dayPartIds: [periodId], mealTimingIds: [], qty };
  }
  if (MEAL_TIMING_ID_SET.has(periodId)) {
    return { dayPartIds: [], mealTimingIds: [periodId], qty };
  }
  return { dayPartIds: [], mealTimingIds: [], qty };
}

function periodsToFormState(periods) {
  const dayPartIds = [];
  const mealTimingIds = [];
  const quantities = new Set();

  for (const row of periods || []) {
    const periodId = String(row?.period || "").trim().toLowerCase();
    if (!periodId) continue;

    const composite = parseCompositePeriod(periodId);
    if (composite) {
      if (!dayPartIds.includes(composite.dayPart)) dayPartIds.push(composite.dayPart);
      if (!mealTimingIds.includes(composite.mealTiming)) mealTimingIds.push(composite.mealTiming);
    } else if (DAY_PART_ID_SET.has(periodId)) {
      if (!dayPartIds.includes(periodId)) dayPartIds.push(periodId);
    } else if (MEAL_TIMING_ID_SET.has(periodId) && !mealTimingIds.includes(periodId)) {
      mealTimingIds.push(periodId);
    }
    quantities.add(Math.max(1, Math.floor(Number(row.quantity) || 1)));
  }

  const qtyValues = [...quantities];
  return {
    dayPartIds,
    mealTimingIds,
    qty: qtyValues.length === 1 ? qtyValues[0] : qtyValues[0] || 1,
    mixedQty: qtyValues.length > 1,
  };
}

function isHealClientUser(user) {
  const tier = String(user?.userTier || "").toLowerCase().trim();
  const label = String(user?.tier || "").toLowerCase().trim();
  return tier === "heal" || label === "seek to heal";
}

function isHealGateMessage(message) {
  return /heal \(paid\)/i.test(String(message || ""));
}

function todayIsoDate() {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

function packPriceLabel(item, { each = false } = {}) {
  const parts = [];
  if (item?.pack) parts.push(item.pack);
  if (Number(item?.price) > 0) {
    const price = `Rs. ${Number(item.price).toLocaleString("en-IN")}`;
    parts.push(each ? `${price} each` : price);
  }
  return parts.join(" · ");
}

function formatDateRange(startDate, endDate) {
  const fmt = (iso) => {
    const raw = String(iso || "").trim();
    if (!raw) return "";
    const d = new Date(`${raw}T00:00:00`);
    if (Number.isNaN(d.getTime())) return raw;
    return d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  };
  const start = fmt(startDate);
  const end = fmt(endDate);
  if (start && end) return `${start} – ${end}`;
  return start || end || "";
}

function roundProgressPercent(value) {
  return Math.min(100, Math.max(0, Math.round(Number(value) * 100) / 100));
}

function formatProgressPercentLabel(value) {
  const n = roundProgressPercent(value);
  if (Number.isInteger(n)) return String(n);
  return n.toFixed(2);
}

function addDaysToIsoDate(isoDate, days) {
  const raw = String(isoDate || "").trim();
  if (!raw) return "";
  const d = new Date(`${raw}T00:00:00`);
  if (Number.isNaN(d.getTime())) return "";
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function resolveDosageSchedule(dosage) {
  const packSize = Number(dosage?.packSize) || 0;
  const totalPerDay = Number(dosage?.totalPerDay) || 0;
  const startDate = String(dosage?.startDate || "").trim();
  let durationDays = Number(dosage?.durationDays) || 0;
  let endDate = String(dosage?.endDate || "").trim();

  if (packSize > 0 && totalPerDay > 0) {
    const computedDuration = Math.floor(packSize / totalPerDay);
    if (computedDuration >= 1) {
      durationDays = computedDuration;
      if (startDate) {
        endDate = addDaysToIsoDate(startDate, durationDays - 1);
      }
    }
  }

  // Use server progress only (client app dose logs). Do not invent % from calendar days.
  const progressPercent = roundProgressPercent(Number(dosage?.progressPercent) || 0);

  const unit = String(dosage?.unit || "").trim();
  const packMeta = packSize > 0 && durationDays > 0
    ? `Pack ${formatSupplementQuantityLabel(packSize, unit)} · ${durationDays}-day supply`
    : "";

  return {
    startDate,
    endDate,
    durationDays,
    progressPercent,
    packMeta,
  };
}

function sameItems(a = [], b = []) {
  if (a.length !== b.length) return false;
  const left = [...a].sort((x, y) => String(x.id).localeCompare(String(y.id)));
  const right = [...b].sort((x, y) => String(x.id).localeCompare(String(y.id)));
  return left.every((item, index) => (
    String(item.id) === String(right[index].id) && Number(item.qty) === Number(right[index].qty)
  ));
}

function coachOrderHasLocalEdits(order) {
  if (order.saved) return false;
  // placedOn / expectedDelivery are pre-filled on draft create — dates alone must not block realtime sync
  return (
    (order.items?.length ?? 0) > 0
    || String(order.vendor || "").trim()
    || String(order.tracking || "").trim()
    || String(order.billName || "").trim()
  );
}

/** True while silent polling must not overwrite in-progress coach fulfilment drafts. */
function coachOrdersNeedPollProtection(orders) {
  if (!Array.isArray(orders) || !orders.length) return false;
  if (orders.some(coachOrderHasLocalEdits)) return true;
  return orders.length > 1;
}

function fulfilmentOrderToHistoryRow(recId, order) {
  const orderItems = Array.isArray(order.items) ? order.items : [];
  const amount = order.billingTotal
    || orderItems.reduce((sum, item) => sum + (Number(item.price) || 0) * item.qty, 0);
  const items = orderItems.map((item) => `${item.name} × ${item.qty}`).join(" · ");
  const billName = order.billName || order.billFileName || "";
  const billPdfUrl = String(order.billPdfUrl || "").trim();
  return {
    id: `${recId}-${order.id}`,
    date: formatLongDate(order.placedOn) || "—",
    items: items || "Nutritions",
    type: order.vendor ? `Coach delivery · ${order.vendor}` : "Coach delivery",
    amount,
    status: billName || billPdfUrl ? "Bill uploaded" : "Order logged",
    tone: billName || billPdfUrl ? "purple" : "green",
    billPdfUrl,
    billName,
  };
}

/** Coach fulfilment log holds drafts only; saved orders live on the recommendation + order history. */
function resolveCoachDraftOrders(rec, prevOrders = []) {
  if (rec?.deliveryOption === "self_billing") return [];
  const drafts = (Array.isArray(prevOrders) ? prevOrders : []).filter((order) => !order.saved);
  if (drafts.length) return drafts;
  if (rec?.deliveryOption !== "coach_delivery" || !rec?.deliveryRequestedAt) return [];
  if ((rec?.fulfilmentOrders || []).length > 0) return [];
  return [createDraftOrder(1)];
}

function recommendationSummary(rec) {
  const items = rec?.items || [];
  const historyRow = recommendationToHistoryRow(rec);
  return {
    id: rec?.id,
    itemCount: items.length,
    sentOn: formatLongDate(rec?.createdAt) || "—",
    amount: Number(rec?.billingTotal) || 0,
    status: historyRow.status,
    tone: historyRow.tone,
    type: historyRow.type,
    itemsLabel: items.map((item) => `${item.name} × ${item.qty}`).join(" · ") || "Nutritions",
  };
}

function recommendationToHistoryRow(rec) {
  const items = (rec.items || []).map((item) => `${item.name} × ${item.qty}`).join(" · ");
  const selfBilling = rec.deliveryOption === "self_billing";
  const billPdfUrl = String(rec.billPdfUrl || "").trim();
  let status = "Recommended";
  let tone = "green";
  if (selfBilling && (rec.billUploadedAt || billPdfUrl)) {
    status = "Bill uploaded";
    tone = "purple";
  } else if (selfBilling) {
    status = "Awaiting bill";
    tone = "purple";
  } else if (rec.deliveryRequestedAt) {
    status = "Delivery requested";
    tone = "purple";
  }
  return {
    id: rec.id,
    date: formatLongDate(rec.createdAt) || "—",
    items: items || "Nutritions",
    type: selfBilling ? "Self billing" : "Coach delivery",
    amount: rec.billingTotal || 0,
    status,
    tone,
    billPdfUrl: selfBilling ? billPdfUrl : "",
  };
}

function mapDosageToCard(dosage) {
  const schedule = resolveDosageSchedule(dosage);
  const pct = schedule.progressPercent;
  return {
    id: dosage.id,
    name: dosage.name,
    daily: formatSupplementQuantityLabel(dosage.totalPerDay, dosage.unit),
    range: formatDateRange(schedule.startDate, schedule.endDate),
    packMeta: schedule.packMeta,
    pct,
    progressTone: pct >= 60 ? "green" : pct >= 25 ? "orange" : "purple",
    status: dosage.status,
    meals: (dosage.periods || []).map((period) => ({
      periodKey: period.period,
      label: formatPeriodCardLabel(period),
      amount: formatSupplementQuantityLabel(period.quantity, dosage.unit),
      done: Boolean(period.completed),
      count: period.quantity,
    })),
  };
}

function FulfilmentStatus({ recommendation, canWrite = false, busy = false, onRequestNewBill }) {
  if (!recommendation) {
    return (
      <div className="ua-cp-nut-log">
        <div className="ua-cp-nut-log__head">
          <strong>Fulfilment status</strong>
          <span className="ua-cp-nut-log__status ua-cp-nut-log__status--pending">Not saved yet</span>
        </div>
        <p className="ua-cp-nut-log__hint">
          Save this recommendation to sync the fulfilment option to the client app.
        </p>
      </div>
    );
  }

  const requestedOn = formatLongDate(recommendation.deliveryRequestedAt);
  const billedOn = formatLongDate(recommendation.billUploadedAt);
  const statusLabel = billedOn ? "Bill uploaded" : "Awaiting bill";
  const statusTone = billedOn ? "saved" : "pending";
  const hasBill = Boolean(recommendation.billPdfUrl || billedOn);

  return (
    <div className="ua-cp-nut-log">
      <div className="ua-cp-nut-log__head">
        <strong>Fulfilment status</strong>
        <span className={`ua-cp-nut-log__status ua-cp-nut-log__status--${statusTone}`}>{statusLabel}</span>
      </div>
      <p className="ua-cp-nut-log__hint">
        {billedOn
          ? `Client uploaded a purchase bill on ${billedOn}.`
          : "The client will buy these nutritions and upload a PDF bill in the app."}
      </p>
      {recommendation.billPdfUrl ? (
        <a className="ua-cp-nut-log__add" href={recommendation.billPdfUrl} target="_blank" rel="noreferrer">
          Open uploaded bill
        </a>
      ) : null}
      {hasBill && canWrite ? (
        <button
          type="button"
          className="ua-cp-nut-log__add"
          disabled={busy}
          onClick={() => onRequestNewBill?.(recommendation)}
        >
          Request new bill
        </button>
      ) : null}
      {requestedOn ? (
        <p className="ua-cp-nut-log__hint">Delivery was previously requested on {requestedOn}.</p>
      ) : null}
    </div>
  );
}

function SyncedRecommendationModal({ open, onClose, items, billingTotal, sentOnLabel }) {
  if (!open) return null;
  const rows = Array.isArray(items) ? items : [];
  const total = Number(billingTotal) || rows.reduce((sum, item) => sum + (Number(item.price) || 0) * (Number(item.qty) || 1), 0);

  return (
    <div className="ua-cp-modal-backdrop ua-cp-modal-backdrop--drawer" onClick={onClose} role="presentation">
      <div className="ua-cp-modal ua-cp-nut-synced-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-labelledby="synced-rec-modal-title">
        <div className="ua-cp-nut-synced-modal__head">
          <div>
            <h3 id="synced-rec-modal-title">Sent to client</h3>
            <p>
              {sentOnLabel ? `Synced on ${sentOnLabel}. ` : ""}
              Nutritions the coach sent to the client app.
            </p>
          </div>
          <button type="button" className="ua-cp-nut-bill-modal__close" onClick={onClose} aria-label="Close">×</button>
        </div>
        {rows.length ? (
          <div className="ua-cp-nut-synced-modal__items">
            {rows.map((item) => (
              <div key={item.id} className="ua-cp-nut-synced-modal__item">
                <div>
                  <strong>{item.name}</strong>
                  {packPriceLabel(item) ? <span>{packPriceLabel(item)}</span> : null}
                </div>
                <div className="ua-cp-nut-synced-modal__meta">
                  <span>Qty {item.qty}</span>
                  <strong>Rs. {((Number(item.price) || 0) * item.qty).toLocaleString("en-IN")}</strong>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="ua-cp-rec-hint">No nutritions in this recommendation.</p>
        )}
        <div className="ua-cp-billing-bar ua-cp-nut-synced-modal__total">
          <span>Billing amount</span>
          <strong>Rs. {total.toLocaleString("en-IN")}</strong>
        </div>
        <div className="ua-cp-nut-synced-modal__foot">
          <button type="button" className="ua-cp-btn ua-cp-btn--primary ua-cp-btn--block" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

function BillUploadModal({ open, onClose, onAttach }) {
  const inputRef = useRef(null);
  const [file, setFile] = useState(null);

  useEffect(() => {
    if (!open) setFile(null);
  }, [open]);

  if (!open) return null;

  function handleFile(event) {
    const next = event.target.files?.[0] || null;
    setFile(next);
  }

  return (
    <div className="ua-cp-modal-backdrop ua-cp-modal-backdrop--drawer" onClick={onClose} role="presentation">
      <div className="ua-cp-modal ua-cp-nut-bill-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-labelledby="bill-modal-title">
        <div className="ua-cp-nut-bill-modal__head">
          <div>
            <h3 id="bill-modal-title">Upload purchase bill</h3>
            <p>PDF or image only · up to 10 MB</p>
          </div>
          <button type="button" className="ua-cp-nut-bill-modal__close" onClick={onClose} aria-label="Close">×</button>
        </div>
        <button type="button" className="ua-cp-nut-bill-modal__drop" onClick={() => inputRef.current?.click()}>
          <span className="ua-cp-nut-bill-modal__icon" aria-hidden="true">↑</span>
          <strong>{file?.name || "Choose a file"}</strong>
          <span>Accepted: .pdf, .jpg, .png, .heic</span>
        </button>
        <input ref={inputRef} type="file" accept=".pdf,.jpg,.jpeg,.png,.heic" hidden onChange={handleFile} />
        <div className="ua-cp-nut-bill-modal__foot">
          <button type="button" className="ua-cp-btn ua-cp-btn--outline" onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="ua-cp-btn ua-cp-btn--primary"
            disabled={!file}
            onClick={() => {
              onAttach(file);
              onClose();
            }}
          >
            Attach bill
          </button>
        </div>
      </div>
    </div>
  );
}

function OrderItemRow({ item, disabled, onQtyChange, onRemove }) {
  return (
    <div className="ua-cp-nut-order-item">
      <div>
        <strong>{item.name}</strong>
        <span>{packPriceLabel(item, { each: true }) || "—"}</span>
      </div>
      <div className="ua-cp-nut-order-item__qty">
        <button type="button" disabled={disabled} onClick={() => onQtyChange(Math.max(1, item.qty - 1))}>−</button>
        <span>{item.qty}</span>
        <button type="button" disabled={disabled} onClick={() => onQtyChange(item.qty + 1)}>+</button>
      </div>
      <strong className="ua-cp-nut-order-item__total">Rs. {((Number(item.price) || 0) * item.qty).toLocaleString("en-IN")}</strong>
      <button type="button" className="ua-cp-nut-order-item__remove" disabled={disabled} onClick={onRemove} aria-label="Remove item">×</button>
    </div>
  );
}

function CoachOrderCard({
  order,
  pool,
  selected,
  disabled,
  canRemoveOrder = false,
  onUpdate,
  onRemove,
  onSave,
  onOpenBill,
}) {
  const [itemPick, setItemPick] = useState("");
  const total = order.items.reduce((sum, item) => sum + (Number(item.price) || 0) * item.qty, 0);
  const availableItems = useMemo(
    () => (pool || []).filter((item) => !order.items.some((row) => row.id === item.id)),
    [order.items, pool],
  );

  function addItem() {
    const item = (pool || []).find((s) => s.id === itemPick);
    if (!item) return;
    onUpdate({
      ...order,
      saved: false,
      items: (() => {
        const existing = order.items.find((x) => x.id === item.id);
        if (existing) {
          return order.items.map((x) => (x.id === item.id ? { ...x, qty: x.qty + 1 } : x));
        }
        return [...order.items, { ...item, qty: 1 }];
      })(),
    });
    setItemPick("");
  }

  function copyRecommendation() {
    onUpdate({
      ...order,
      saved: false,
      items: selected.map((s) => ({ ...s })),
    });
  }

  function patch(fields) {
    onUpdate({ ...order, saved: false, ...fields });
  }

  return (
    <div className="ua-cp-nut-order-card">
      <div className="ua-cp-nut-order-card__head">
        <div className="ua-cp-nut-order-card__title-wrap">
          <span className="ua-cp-nut-order-card__num">#{order.number}</span>
          <div>
            <strong>{order.saved ? "Order logged" : "New order (not saved)"}</strong>
            <span>Add the vendor and the date you placed it</span>
          </div>
        </div>
        <div className="ua-cp-nut-order-card__actions">
          <span className="ua-cp-nut-order-card__badge">{order.saved ? "Saved" : "Draft"}</span>
          {!disabled && (canRemoveOrder || !order.saved) ? (
            <button type="button" className="ua-cp-nut-order-card__close" onClick={onRemove} aria-label="Remove order">×</button>
          ) : null}
        </div>
      </div>

      <div className="ua-cp-nut-order-card__items-head">
        <span>Items in this order</span>
        <strong>Rs. {total.toLocaleString("en-IN")}</strong>
      </div>

      {order.items.length ? (
        <div className="ua-cp-nut-order-card__items">
          {order.items.map((item) => (
            <OrderItemRow
              key={item.id}
              item={item}
              disabled={disabled}
              onQtyChange={(qty) => patch({
                items: order.items.map((x) => (x.id === item.id ? { ...x, qty } : x)),
              })}
              onRemove={() => patch({
                items: order.items.filter((x) => x.id !== item.id),
              })}
            />
          ))}
        </div>
      ) : (
        <div className="ua-cp-nut-order-card__empty">
          No items yet — pick from the list below, or copy the client&apos;s recommendation.
        </div>
      )}

      <div className="ua-cp-nut-order-card__add-row">
        <select
          value={itemPick}
          disabled={disabled || !availableItems.length}
          onChange={(e) => setItemPick(e.target.value)}
        >
          <option value="">
            {availableItems.length ? "+ Add item…" : order.items.length ? "All pool items added" : "+ Add item…"}
          </option>
          {availableItems.map((s) => (
            <option key={s.id} value={s.id}>{formatSupplementOption(s)}</option>
          ))}
        </select>
        <button
          type="button"
          className="ua-cp-nut-order-card__copy"
          disabled={disabled || !selected.length}
          onClick={copyRecommendation}
        >
          Copy recommendation
        </button>
        <button
          type="button"
          className="ua-cp-btn ua-cp-btn--outline ua-cp-btn--sm"
          disabled={disabled || !itemPick}
          onClick={addItem}
        >
          Add
        </button>
      </div>

      <div className="ua-cp-nut-order-card__fields">
        <label className="ua-cp-nut-order-field">
          <span>Order placed on</span>
          <input
            type="date"
            data-allow-future="true"
            value={order.placedOn}
            disabled={disabled}
            onChange={(e) => patch({ placedOn: e.target.value })}
          />
        </label>
        <label className="ua-cp-nut-order-field">
          <span>Vendor / source</span>
          <input
            type="text"
            placeholder="e.g. Wellness Store, Amw"
            value={order.vendor}
            disabled={disabled}
            onChange={(e) => patch({ vendor: e.target.value })}
          />
        </label>
        <label className="ua-cp-nut-order-field">
          <span>Tracking / AWB</span>
          <input
            type="text"
            placeholder="Optional"
            value={order.tracking}
            disabled={disabled}
            onChange={(e) => patch({ tracking: e.target.value })}
          />
        </label>
        <label className="ua-cp-nut-order-field">
          <span>Expected delivery</span>
          <input
            type="date"
            data-allow-future="true"
            value={order.expectedDelivery}
            disabled={disabled}
            onChange={(e) => patch({ expectedDelivery: e.target.value })}
          />
        </label>
      </div>

      <div className="ua-cp-nut-order-card__bill">
        <div>
          <strong>{order.billName || order.billPdfUrl ? (order.billName || "Purchase bill uploaded") : "No purchase bill uploaded"}</strong>
          <span>Upload the vendor invoice or payment receipt (PDF or image)</span>
        </div>
        <div className="ua-cp-nut-order-card__bill-actions">
          {order.billPdfUrl ? (
            <a
              className="ua-cp-btn ua-cp-btn--outline ua-cp-btn--sm"
              href={order.billPdfUrl}
              target="_blank"
              rel="noreferrer"
            >
              Review bill
            </a>
          ) : null}
          <button
            type="button"
            className="ua-cp-btn ua-cp-btn--outline ua-cp-btn--sm"
            disabled={disabled}
            onClick={onOpenBill}
          >
            {order.billName || order.billPdfUrl ? "Replace bill" : "Upload bill"}
          </button>
        </div>
      </div>

      <div className="ua-cp-nut-order-card__foot">
        <span>{order.saved ? "Saved to log" : "Not saved yet"}</span>
        {!disabled ? (
          <button type="button" className="ua-cp-btn ua-cp-btn--primary ua-cp-btn--sm" onClick={onSave}>
            Save log
          </button>
        ) : null}
      </div>
    </div>
  );
}

function CoachFulfilmentLog({
  orders,
  loggedOrderCount = 0,
  pool,
  selected,
  disabled,
  canRemoveOrder = false,
  onAddOrder,
  onUpdateOrder,
  onRemoveOrder,
  onSaveOrder,
  onAttachBill,
}) {
  const [billOrderId, setBillOrderId] = useState(null);
  const hasDraft = orders.some((o) => !o.saved);
  const statusLabel = loggedOrderCount === 0 && orders.length === 0
    ? "Not ordered yet"
    : hasDraft
      ? "Draft order"
      : "Orders logged";

  return (
    <div className="ua-cp-nut-log">
      <div className="ua-cp-nut-log__head">
        <strong>Coach fulfilment log</strong>
        <span className={`ua-cp-nut-log__status ua-cp-nut-log__status--${loggedOrderCount === 0 && orders.length === 0 ? "pending" : hasDraft ? "draft" : "saved"}`}>
          {statusLabel}
        </span>
      </div>
      <p className="ua-cp-nut-log__hint">
        The client asked you to order it. Log each order you place — date, vendor and bill. After you save, the log moves to <strong>Order history</strong> below and this form clears.
      </p>

      {orders.length === 0 ? (
        <div className="ua-cp-nut-log__empty">
          {loggedOrderCount > 0
            ? "No draft in progress. Saved logs are listed in Order history below — use + Add order to log another vendor order."
            : "No order logged yet. Add one once you place it with the vendor."}
        </div>
      ) : (
        orders.map((order) => (
          <CoachOrderCard
            key={order.id}
            order={order}
            pool={pool}
            selected={selected}
            disabled={disabled}
            canRemoveOrder={canRemoveOrder}
            onUpdate={onUpdateOrder}
            onRemove={() => onRemoveOrder(order.id)}
            onSave={() => onSaveOrder(order.id)}
            onOpenBill={() => setBillOrderId(order.id)}
          />
        ))
      )}

      {!disabled ? (
        <button type="button" className="ua-cp-nut-log__add" onClick={onAddOrder}>+ Add order</button>
      ) : null}

      <BillUploadModal
        open={Boolean(billOrderId)}
        onClose={() => setBillOrderId(null)}
        onAttach={(fileName) => {
          if (!billOrderId) return;
          onAttachBill(billOrderId, fileName);
        }}
      />
    </div>
  );
}

function DosageCard({ card, canEdit, canRemove, isEditing, onEditMeal, onRemoveMeal, onRemove }) {
  return (
    <div className={`ua-cp-dosage-card${card.status === "stopped" ? " ua-cp-dosage-card--stopped" : ""}${card.status === "draft" ? " ua-cp-dosage-card--draft" : ""}${isEditing ? " ua-cp-dosage-card--editing" : ""}`}>
      <div className="ua-cp-dosage-card__head">
        <strong>{card.name}</strong>
        <span>Daily dosage: <strong>{card.daily}</strong></span>
        <div className="ua-cp-dosage-card__actions">
          {canRemove && card.status !== "stopped" ? (
            <button
              type="button"
              className="ua-cp-dosage-card__edit ua-cp-dosage-card__delete"
              onClick={onRemove}
              aria-label={`Delete ${card.name}`}
            >
              Delete
            </button>
          ) : null}
        </div>
      </div>
      <div className="ua-cp-dosage-meals">
        {card.meals.map((meal) => (
          <div key={meal.periodKey || meal.label} className="ua-cp-dosage-meal">
            <div className={`ua-cp-dosage-circle${meal.done ? " ua-cp-dosage-circle--done" : ""}`}>
              {meal.done ? "✓" : meal.count}
            </div>
            <div className="ua-cp-dosage-meal__label">{meal.label}</div>
            <div className="ua-cp-dosage-meal__amt">{meal.amount}</div>
            {canEdit && card.status !== "stopped" && (onEditMeal || onRemoveMeal) ? (
              <div className="ua-cp-dosage-meal__actions">
                {onEditMeal ? (
                  <button
                    type="button"
                    className="ua-cp-dosage-meal__edit"
                    onClick={() => onEditMeal(meal.periodKey)}
                    disabled={isEditing}
                  >
                    Edit timing
                  </button>
                ) : null}
                {canRemove && onRemoveMeal ? (
                  <button
                    type="button"
                    className="ua-cp-dosage-meal__delete"
                    onClick={() => onRemoveMeal(meal.periodKey, meal.label)}
                    disabled={isEditing}
                  >
                    Delete
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ))}
      </div>
      <div className="ua-cp-dosage-card__foot">
        <div className="ua-cp-dosage-card__foot-dates">
          <span>
            {card.status === "stopped"
              ? "Stopped"
              : card.range || "—"}
          </span>
          {card.status === "draft" ? (
            <span className="ua-cp-dosage-card__draft-tag">Draft · not in app</span>
          ) : null}
          {card.packMeta ? (
            <span className="ua-cp-dosage-card__pack">{card.packMeta}</span>
          ) : null}
        </div>
        <div className={`ua-cp-dosage-progress ua-cp-dosage-progress--${card.progressTone || "purple"}`}>
          <span style={{ width: `${card.pct}%` }} />
        </div>
        <span title="Based on doses the client marks complete in the app">
          {formatProgressPercentLabel(card.pct)}% Completed
        </span>
      </div>
    </div>
  );
}

export function NutritionsSection({ user, onToast }) {
  const userId = String(user?.id || "").trim();
  const isHealClient = isHealClientUser(user);
  const { canDelete: canRemove, canCreate: canWrite } = useClientSectionPermissions("nutritions");
  /** Coaches can stop/remove dosages when they can build the schedule (backend: supplement-dosage write). */
  const canRemoveDosage = canRemove || canWrite;

  const [sub, setSub] = useState("recommendation");
  const [pool, setPool] = useState([]);
  const [poolLoading, setPoolLoading] = useState(true);
  const [loading, setLoading] = useState(Boolean(userId));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState([]);
  const [fulfilment, setFulfilment] = useState("delivery");
  const [coachOrders, setCoachOrders] = useState([]);
  const [recommended, setRecommended] = useState(null);
  const [history, setHistory] = useState([]);
  const [dosages, setDosages] = useState([]);
  const [addSupp, setAddSupp] = useState("");
  const [addDayParts, setAddDayParts] = useState([]);
  const [addPeriods, setAddPeriods] = useState([]);
  const [addQty, setAddQty] = useState(1);
  const [addStart, setAddStart] = useState(() => todayIsoDate());
  const [dayPartOpen, setDayPartOpen] = useState(false);
  const [timingOpen, setTimingOpen] = useState(false);
  const dayPartRef = useRef(null);
  const timingRef = useRef(null);
  const [pendingDosageDelete, setPendingDosageDelete] = useState(null);
  const [pendingPeriodDelete, setPendingPeriodDelete] = useState(null);
  const [pendingOrderDelete, setPendingOrderDelete] = useState(null);
  const [pendingBillClear, setPendingBillClear] = useState(null);
  const [editingDosageId, setEditingDosageId] = useState(null);
  const [editingPeriodKey, setEditingPeriodKey] = useState(null);
  const [syncedRecViewOpen, setSyncedRecViewOpen] = useState(false);
  const [viewRecommendation, setViewRecommendation] = useState(null);
  const [composingNewRecommendation, setComposingNewRecommendation] = useState(false);
  const dosageFormRef = useRef(null);
  const dirtyRef = useRef(false);
  const composingNewRef = useRef(false);
  const localNutritionFormEditRef = useRef(false);
  const loadInFlightRef = useRef(false);
  const pendingSilentReloadRef = useRef(false);
  const deliveryRequestedSigRef = useRef("");
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;
  const clientName = user?.name?.trim() || "Client";

  const availablePool = useMemo(
    () => pool.filter((item) => !selected.some((row) => row.id === item.id)),
    [pool, selected],
  );
  const activeDosages = useMemo(
    () => dosages.filter((row) => row.status !== "stopped"),
    [dosages],
  );

  const dosageFormComplete = useMemo(
    () => Boolean(
      addSupp
      && addDayParts.length
      && addPeriods.length
      && Number(addQty) >= 1
      && normalizeIsoDate(addStart),
    ),
    [addSupp, addDayParts, addPeriods, addQty, addStart],
  );

  const pendingAddPeriods = useMemo(
    () => (dosageFormComplete
      ? buildDosagePeriods(addDayParts, addPeriods, addQty)
      : []),
    [dosageFormComplete, addDayParts, addPeriods, addQty],
  );

  const pendingDosageStartDate = useMemo(
    () => resolveDosageStartDateForAdd(activeDosages, addSupp, addStart, editingDosageId),
    [activeDosages, addSupp, addStart, editingDosageId],
  );

  const isDuplicateDosageEntry = useMemo(
    () => hasDuplicateDosageSchedule(activeDosages, {
      supplementId: addSupp,
      startDate: pendingDosageStartDate,
      nextPeriods: pendingAddPeriods,
      ignoreDosageId: editingDosageId,
    }),
    [
      activeDosages,
      addSupp,
      pendingDosageStartDate,
      pendingAddPeriods,
      editingDosageId,
    ],
  );

  const pendingMergedPeriods = useMemo(() => {
    if (!dosageFormComplete || !pendingAddPeriods.length) return [];
    if (editingDosageId) {
      const editing = activeDosages.find((row) => row.id === editingDosageId);
      const periods = replaceDosagePeriod(
        editing?.periods,
        editingPeriodKey,
        pendingAddPeriods,
      );
      const siblings = listDosagesForSupplement(activeDosages, addSupp).filter(
        (row) => row.id !== editingDosageId,
      );
      return siblings.length
        ? mergeDosagePeriods(combinePeriodsFromDosages(siblings), periods)
        : periods;
    }
    const siblings = listDosagesForSupplement(activeDosages, addSupp);
    return siblings.length
      ? mergeDosagePeriods(combinePeriodsFromDosages(siblings), pendingAddPeriods)
      : pendingAddPeriods;
  }, [
    activeDosages,
    addSupp,
    dosageFormComplete,
    editingDosageId,
    editingPeriodKey,
    pendingAddPeriods,
  ]);

  const exceedsPackLimitMessage = useMemo(
    () => validatePeriodsAgainstPackSize(
      resolvePackSizeForSupplement(pool, activeDosages, addSupp),
      pendingMergedPeriods,
      resolveSupplementUnit(pool, activeDosages, addSupp),
    ),
    [activeDosages, addSupp, pendingMergedPeriods, pool],
  );

  const draftDosageCount = useMemo(
    () => activeDosages.filter((row) => row.status === "draft").length,
    [activeDosages],
  );
  const editingDosage = useMemo(
    () => activeDosages.find((row) => row.id === editingDosageId) || null,
    [activeDosages, editingDosageId],
  );
  const dirty = useMemo(() => {
    if (composingNewRecommendation || !recommended?.id) {
      return selected.length > 0;
    }
    const hasUnsyncedOrders = fulfilment === "delivery" && coachOrders.some((order) => (
      !order.saved
      && order.items.length
      && String(order.placedOn || "").trim()
      && String(order.vendor || "").trim()
    ));
    const hasPendingCoachOrderEdits = fulfilment === "delivery"
      && coachOrdersNeedPollProtection(coachOrders);
    return hasUnsyncedOrders || hasPendingCoachOrderEdits;
  }, [coachOrders, composingNewRecommendation, fulfilment, recommended, selected]);

  function touchLocalNutritionEdits() {
    localNutritionFormEditRef.current = true;
  }

  useEffect(() => {
    dirtyRef.current = dirty;
    // Clear stale edit latch after render when nothing is dirty (e.g. empty draft / + Add order).
    // Include coachOrders/selected so latch cannot stick when dirty never flips true→false.
    if (!dirty && !composingNewRef.current) {
      localNutritionFormEditRef.current = false;
    }
  }, [dirty, coachOrders, selected, composingNewRecommendation]);

  useEffect(() => {
    composingNewRef.current = composingNewRecommendation;
  }, [composingNewRecommendation]);

  const currentRecommendation = recommended?.items?.length ? recommended : null;
  const showComposePanel = composingNewRecommendation || !currentRecommendation;
  const composeBilling = useMemo(
    () => selected.reduce((sum, s) => sum + (Number(s.price) || 0) * s.qty, 0),
    [selected],
  );
  const canSaveAndSync = Boolean(
    canWrite
    && isHealClient
    && selected.length
    && !saving
    && showComposePanel
    && (composingNewRecommendation || !currentRecommendation || dirty),
  );
  const previousRecommendations = useMemo(
    () => history.filter((entry) => entry?.items?.length),
    [history],
  );

  const applyRecommendedToForm = useCallback((rec) => {
    localNutritionFormEditRef.current = false;
    setSelected((rec?.items || []).map((item) => ({ ...item })));
    setFulfilment(rec?.deliveryOption === "self_billing" ? "self" : "delivery");
    setCoachOrders((prev) => resolveCoachDraftOrders(rec, prev));
  }, []);

  function openRecommendationView(rec) {
    if (!rec) return;
    setViewRecommendation(rec);
    setSyncedRecViewOpen(true);
  }

  function startNewRecommendation() {
    setComposingNewRecommendation(true);
    setSelected([]);
    setFulfilment("delivery");
  }

  function cancelNewRecommendation() {
    setComposingNewRecommendation(false);
    if (currentRecommendation) {
      applyRecommendedToForm(currentRecommendation);
    } else {
      setSelected([]);
      setFulfilment("delivery");
    }
  }
  const clientConfirmedNutritionOrder = Boolean(
    recommended?.deliveryRequestedAt
    && recommended?.deliveryOption !== "self_billing",
  );

  const coachDraftOrders = useMemo(
    () => coachOrders.filter((order) => !order.saved),
    [coachOrders],
  );

  const loggedFulfilmentOrderCount = useMemo(
    () => (recommended?.fulfilmentOrders || []).length,
    [recommended],
  );

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!userId) return;
    if (loadInFlightRef.current) {
      // Do not drop client-accept / bill socket refreshes that arrive mid-fetch.
      if (silent) pendingSilentReloadRef.current = true;
      return;
    }
    loadInFlightRef.current = true;
    if (!silent) setLoading(true);
    setError("");
    const errors = [];
    try {
      try {
        const catalog = await listActiveSupplementPool({ limit: 200 });
        const nextPool = catalog?.items || [];
        setPool(nextPool);
        setAddSupp((current) => (current && nextPool.some((item) => item.id === current) ? current : ""));
      } catch (err) {
        setPool([]);
        errors.push(err?.message || "Failed to load nutrition bank");
      }

      const [recResult, dosageResult] = await Promise.allSettled([
        listUserSupplementRecommendations(userId),
        listUserSupplementDosages(userId),
      ]);

      if (recResult.status === "fulfilled") {
        const current = recResult.value?.recommended || null;
        const requestedSig = current?.deliveryRequestedAt || "";
        if (silent && requestedSig && requestedSig !== deliveryRequestedSigRef.current) {
          onToastRef.current?.(`${clientName} has confirmed the Nutrition Order`);
        }
        deliveryRequestedSigRef.current = requestedSig;

        setRecommended(current);
        setHistory(recResult.value?.history || []);
        const protectLocalEdits = silent && (
          dirtyRef.current
          || composingNewRef.current
          || localNutritionFormEditRef.current
        );
        if (!protectLocalEdits) {
          applyRecommendedToForm(current);
          if (current?.items?.length) {
            setComposingNewRecommendation(false);
          }
        } else if (current?.deliveryOption === "coach_delivery" && current?.deliveryRequestedAt) {
          // Client confirmed while coach had local edits — keep drafts, open place-order seed if needed.
          setCoachOrders((prev) => resolveCoachDraftOrders(current, prev));
        }
      } else {
        setRecommended(null);
        setHistory([]);
        setSelected([]);
        setCoachOrders([]);
        const message = recResult.reason?.message || "Failed to load recommendations";
        if (!isHealGateMessage(message)) errors.push(message);
      }

      if (dosageResult.status === "fulfilled") {
        setDosages(dosageResult.value?.dosages || []);
      } else {
        setDosages([]);
        const message = dosageResult.reason?.message || "Failed to load dosages";
        if (!isHealGateMessage(message)) errors.push(message);
      }

      if (errors.length) {
        setError(errors[0]);
        onToast?.(errors[0]);
      }
    } finally {
      loadInFlightRef.current = false;
      if (!silent) {
        setLoading(false);
        setPoolLoading(false);
      }
      if (pendingSilentReloadRef.current) {
        pendingSilentReloadRef.current = false;
        void load({ silent: true });
      }
    }
  }, [applyRecommendedToForm, clientName, userId]);

  useEffect(() => {
    deliveryRequestedSigRef.current = "";
    pendingSilentReloadRef.current = false;
    setComposingNewRecommendation(false);
    setViewRecommendation(null);
    setSyncedRecViewOpen(false);
    load();
  }, [load]);

  const nutritionsSyncTick = useCallback((payload) => {
    const action = String(payload?.action || "");
    const hasDomainEvent = Boolean(payload?.action || payload?.source || payload?.domain);
    const fromClient = payload?.source === "user"
      || action === "supplementDelivery.requested"
      || action === "supplementBill.uploaded"
      || action === "supplementDosage.logged";
    // Skip only staff/domain events while composing; reconnect/focus + client accept always pull.
    if (
      hasDomainEvent
      && !fromClient
      && (dirtyRef.current || composingNewRef.current || localNutritionFormEditRef.current)
    ) {
      return;
    }
    load({ silent: true });
  }, [load]);

  useClientProfileInvalidation(CLIENT_PROFILE_SECTION_SOCKET_DOMAINS.nutritions, nutritionsSyncTick, {
    enabled: Boolean(userId),
  });
  useClientProfileLiveSync(nutritionsSyncTick, { enabled: Boolean(userId) });

  useEffect(() => {
    function onDocClick(event) {
      if (dayPartRef.current && !dayPartRef.current.contains(event.target)) {
        setDayPartOpen(false);
      }
      if (timingRef.current && !timingRef.current.contains(event.target)) {
        setTimingOpen(false);
      }
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  function addFromPool(id) {
    const item = pool.find((s) => s.id === id);
    if (!item) return;
    touchLocalNutritionEdits();
    setSelected((list) => {
      const existing = list.find((x) => x.id === item.id);
      if (existing) return list.map((x) => (x.id === item.id ? { ...x, qty: x.qty + 1 } : x));
      return [...list, { ...item, qty: 1 }];
    });
    onToast(`${item.name} added`);
  }

  function addCoachOrder() {
    touchLocalNutritionEdits();
    setCoachOrders((list) => [...list, createDraftOrder(list.length + 1)]);
  }

  function updateCoachOrder(updated) {
    touchLocalNutritionEdits();
    setCoachOrders((list) => list.map((o) => (o.id === updated.id ? updated : o)));
  }

  async function removeCoachOrder(id) {
    const order = coachOrders.find((o) => o.id === id);
    if (!order) return;

    if (order.saved && recommended?.id && !String(order.id).startsWith("order-")) {
      setSaving(true);
      try {
        const nextRec = await deleteUserSupplementFulfilmentOrder(userId, recommended.id, order.id);
        setRecommended(nextRec || recommended);
        setCoachOrders((list) => list.filter((o) => o.id !== id).map((o, index) => ({ ...o, number: index + 1 })));
        onToast("Order removed");
      } catch (err) {
        onToast?.(err?.message || "Could not remove order");
      } finally {
        setSaving(false);
      }
      return;
    }

    touchLocalNutritionEdits();
    setCoachOrders((list) => list.filter((o) => o.id !== id).map((o, index) => ({ ...o, number: index + 1 })));
  }

  function adjustSelectedItem(id, fn) {
    touchLocalNutritionEdits();
    setSelected((list) => fn(list));
  }

  async function saveCoachOrder(id) {
    const order = coachOrders.find((o) => o.id === id);
    if (!order) return;
    if (!order.items.length) {
      onToast?.("Add at least one item to this order");
      return;
    }
    if (!String(order.placedOn || "").trim() || !String(order.vendor || "").trim()) {
      onToast?.("Enter order date and vendor before saving");
      return;
    }
    if (!recommended?.id || recommended.deliveryOption !== "coach_delivery") {
      onToast?.("Save & sync the coach-delivery recommendation first");
      return;
    }
    if (!recommended.deliveryRequestedAt) {
      onToast?.(`Waiting for ${clientName} to confirm the nutrition order in the app`);
      return;
    }

    setSaving(true);
    try {
      const isLocalDraft = String(order.id).startsWith("order-");
      const result = await upsertUserSupplementFulfilmentOrder(userId, recommended.id, {
        ...order,
        id: isLocalDraft ? undefined : order.id,
      });
      if (result?.recommendation) setRecommended(result.recommendation);
      localNutritionFormEditRef.current = false;
      setCoachOrders((prev) => {
        const remaining = prev
          .filter((row) => row.id !== id)
          .map((row, index) => ({ ...row, number: index + 1, saved: false }));
        return resolveCoachDraftOrders(result?.recommendation || recommended, remaining);
      });
      onToast("Order log saved & synced to user app");
    } catch (err) {
      onToast?.(err?.message || "Could not save order log");
    } finally {
      setSaving(false);
    }
  }

  async function attachBill(orderId, file) {
    if (!file) return;
    const order = coachOrders.find((o) => o.id === orderId);
    if (!order) return;
    if (!recommended?.id || recommended.deliveryOption !== "coach_delivery") {
      onToast?.("Save & sync the coach-delivery recommendation first");
      return;
    }
    if (!recommended.deliveryRequestedAt) {
      onToast?.(`Waiting for ${clientName} to confirm the nutrition order in the app`);
      return;
    }

    setSaving(true);
    try {
      let serverOrderId = order.saved && !String(order.id).startsWith("order-") ? order.id : "";
      if (!serverOrderId) {
        if (!order.items.length || !order.placedOn || !order.vendor) {
          onToast?.("Fill items, date and vendor, then save the order before uploading a bill");
          return;
        }
        const saved = await upsertUserSupplementFulfilmentOrder(userId, recommended.id, {
          ...order,
          id: undefined,
        });
        if (saved?.recommendation) setRecommended(saved.recommendation);
        serverOrderId = saved?.order?.id || "";
        if (saved?.order) {
          setCoachOrders((list) => list.filter((o) => o.id !== orderId));
        }
      }
      if (!serverOrderId) {
        onToast?.("Could not prepare order for bill upload");
        return;
      }

      const result = await uploadUserSupplementFulfilmentOrderBill(
        userId,
        recommended.id,
        serverOrderId,
        file,
      );
      if (result?.recommendation) setRecommended(result.recommendation);
      localNutritionFormEditRef.current = false;
      setCoachOrders((prev) => {
        const remaining = prev
          .filter((row) => row.id !== orderId)
          .map((row, index) => ({ ...row, number: index + 1, saved: false }));
        return resolveCoachDraftOrders(result?.recommendation || recommended, remaining);
      });
      onToast("Bill uploaded & synced to user app");
    } catch (err) {
      onToast?.(err?.message || "Could not upload bill");
    } finally {
      setSaving(false);
    }
  }

  async function clearSelfBillingBill(recommendationId) {
    const id = String(recommendationId || "").trim();
    if (!userId || !id || !canWrite) return;
    setSaving(true);
    try {
      const updated = await clearUserSupplementBill(userId, id);
      if (updated) {
        setRecommended(updated);
      } else {
        setRecommended((prev) => (
          prev && prev.id === id
            ? { ...prev, billPdfUrl: "", billUploadedAt: null }
            : prev
        ));
      }
      onToast?.("Bill cleared. Client can upload again in the app.");
    } catch (err) {
      onToast?.(err?.message || "Could not clear bill");
    } finally {
      setSaving(false);
    }
  }

  async function saveRecommendation() {
    if (!selected.length) {
      onToast?.("Pick at least one nutrition");
      return;
    }
    setSaving(true);
    try {
      // Always create a fresh recommendation so the user app receives a sync/push.
      const nextRecommendation = await createUserSupplementRecommendation(userId, {
        items: selected,
        deliveryOption: fulfilment,
      });
      if (nextRecommendation) setRecommended(nextRecommendation);

      await load({ silent: true });
      setComposingNewRecommendation(false);

      onToast("Saved and pushed to User App. Check nutritions in the client app.");
    } catch (err) {
      onToast?.(err?.message || "Could not save and push to User App");
    } finally {
      setSaving(false);
    }
  }

  function cancelEditDosage() {
    setEditingDosageId(null);
    setEditingPeriodKey(null);
    setAddSupp("");
    setAddDayParts([]);
    setAddPeriods([]);
    setAddQty(1);
    setAddStart(todayIsoDate());
    setDayPartOpen(false);
    setTimingOpen(false);
  }

  function beginEditDosage(dosage, periodKey = null) {
    if (!dosage?.id) return;
    const periods = dosage.periods || [];
    const periodRow = periodKey
      ? periods.find((row) => row.period === periodKey)
      : periods[0];
    const form = periodRowToFormState(periodRow);
    if (!form.dayPartIds.length || !form.mealTimingIds.length) {
      onToast?.("Could not load this timing for edit — pick time of day and meal timing below.");
    }
    touchLocalNutritionEdits();
    setEditingDosageId(dosage.id);
    setEditingPeriodKey(periodRow?.period || periodKey || null);
    setAddSupp(dosage.supplementId || "");
    setAddDayParts(form.dayPartIds.slice(0, MAX_DAY_PARTS));
    setAddPeriods(form.mealTimingIds.slice(0, MAX_TIMINGS));
    setAddQty(form.qty);
    setAddStart(normalizeIsoDate(dosage.startDate) || todayIsoDate());
    setDayPartOpen(false);
    setTimingOpen(false);
    requestAnimationFrame(() => {
      dosageFormRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    });
  }

  async function addDosageCard() {
    const nextPeriods = buildDosagePeriods(addDayParts, addPeriods, addQty);
    if (!dosageFormComplete || !nextPeriods.length) {
      onToast?.("Fill nutrition, time of day, meal timing, amount, and start date.");
      return;
    }

    const scheduleStartDate = resolveDosageStartDateForAdd(
      activeDosages,
      addSupp,
      addStart,
      editingDosageId,
    );
    if (hasDuplicateDosageSchedule(activeDosages, {
      supplementId: addSupp,
      startDate: scheduleStartDate,
      nextPeriods,
      ignoreDosageId: editingDosageId,
    })) {
      onToast?.("This dosage is already on the schedule (same nutrition, timing, amount, and start date).");
      return;
    }

    if (editingDosageId) {
      const editing = activeDosages.find((row) => row.id === editingDosageId);
      const periods = replaceDosagePeriod(
        editing?.periods,
        editingPeriodKey,
        nextPeriods,
      );
      if (periods.length > MAX_PERIODS) {
        onToast?.(`Max ${MAX_PERIODS} timings per nutrition.`);
        return;
      }
      const siblings = listDosagesForSupplement(activeDosages, addSupp).filter(
        (row) => row.id !== editingDosageId,
      );
      const mergedPeriods = siblings.length
        ? mergeDosagePeriods(combinePeriodsFromDosages(siblings), periods)
        : periods;
      const packError = validatePeriodsAgainstPackSize(
        resolvePackSizeForSupplement(pool, activeDosages, addSupp),
        mergedPeriods,
        resolveSupplementUnit(pool, activeDosages, addSupp),
      );
      if (packError) {
        onToast?.(packError);
        return;
      }
      setSaving(true);
      try {
        await createUserSupplementDosage(userId, {
          supplementId: addSupp,
          startDate: addStart || todayIsoDate(),
          periods: mergedPeriods,
        });
        await stopUserSupplementDosage(userId, editingDosageId);
        for (const row of siblings) {
          await stopUserSupplementDosage(userId, row.id);
        }
        const name = pool.find((item) => item.id === addSupp)?.name || editing?.name || "Nutrition";
        onToast(`Updated ${name} in schedule. Push to app when ready.`);
        cancelEditDosage();
        await load({ silent: true });
      } catch (err) {
        onToast?.(err?.message || "Could not update dosage");
      } finally {
        setSaving(false);
      }
      return;
    }

    const siblings = listDosagesForSupplement(activeDosages, addSupp);
    const periods = siblings.length
      ? mergeDosagePeriods(combinePeriodsFromDosages(siblings), nextPeriods)
      : nextPeriods;

    const packError = validatePeriodsAgainstPackSize(
      resolvePackSizeForSupplement(pool, activeDosages, addSupp),
      periods,
      resolveSupplementUnit(pool, activeDosages, addSupp),
    );
    if (packError) {
      onToast?.(packError);
      return;
    }

    if (periods.length > MAX_PERIODS) {
      const existingCount = combinePeriodsFromDosages(siblings).length;
      const remaining = Math.max(0, MAX_PERIODS - existingCount);
      onToast?.(
        remaining === 0
          ? `This nutrition already has ${MAX_PERIODS} timings (max). Remove some before adding more.`
          : `Only ${remaining} more timing${remaining === 1 ? "" : "s"} allowed (max ${MAX_PERIODS} per nutrition).`,
      );
      return;
    }

    setSaving(true);
    try {
      await createUserSupplementDosage(userId, {
        supplementId: addSupp,
        startDate: scheduleStartDate,
        periods,
      });
      for (const row of siblings) {
        await stopUserSupplementDosage(userId, row.id);
      }
      const name = pool.find((item) => item.id === addSupp)?.name || "Nutrition";
      const addedCount = nextPeriods.length;
      onToast(
        siblings.length
          ? `Updated ${name} in schedule · +${addedCount} timing${addedCount === 1 ? "" : "s"} (${periods.length} total). Push to app when ready.`
          : `Added ${name} to schedule. Push to app when ready.`,
      );
      if (siblings.length > 1) {
        onToast?.("Merged duplicate cards for this nutrition into one schedule.");
      }
      setAddDayParts([]);
      setAddPeriods([]);
      setAddQty(1);
      setDayPartOpen(false);
      setTimingOpen(false);
      await load({ silent: true });
    } catch (err) {
      onToast?.(err?.message || "Could not save dosage");
    } finally {
      setSaving(false);
    }
  }

  async function handleStopDosage(dosageId) {
    if (!dosageId) return;
    setSaving(true);
    try {
      await stopUserSupplementDosage(userId, dosageId);
      if (dosageId === editingDosageId) cancelEditDosage();
      onToast("Dosage stopped");
      await load({ silent: true });
    } catch (err) {
      onToast?.(err?.message || "Could not stop dosage");
    } finally {
      setSaving(false);
    }
  }

  async function handleRemoveDosagePeriod(dosageId, periodKey) {
    const dosage = activeDosages.find((row) => row.id === dosageId);
    if (!dosage?.id || !periodKey) return;

    const periodsOnCard = removePeriodFromList(dosage.periods, periodKey);
    const siblings = listDosagesForSupplement(activeDosages, dosage.supplementId).filter(
      (row) => row.id !== dosageId,
    );

    if (!periodsOnCard.length && !siblings.length) {
      await handleStopDosage(dosageId);
      return;
    }

    const periods = siblings.length
      ? mergeDosagePeriods(combinePeriodsFromDosages(siblings), periodsOnCard)
      : periodsOnCard;

    if (!periods.length) {
      await handleStopDosage(dosageId);
      for (const row of siblings) {
        await stopUserSupplementDosage(userId, row.id);
      }
      await load({ silent: true });
      return;
    }

    setSaving(true);
    try {
      await createUserSupplementDosage(userId, {
        supplementId: dosage.supplementId,
        startDate: normalizeIsoDate(dosage.startDate) || todayIsoDate(),
        periods,
      });
      await stopUserSupplementDosage(userId, dosageId);
      for (const row of siblings) {
        await stopUserSupplementDosage(userId, row.id);
      }
      if (dosageId === editingDosageId) cancelEditDosage();
      onToast(`Removed timing from ${dosage.name || "nutrition"}. Push to app when ready.`);
      await load({ silent: true });
    } catch (err) {
      onToast?.(err?.message || "Could not remove timing");
    } finally {
      setSaving(false);
    }
  }

  async function pushDosagesToApp() {
    if (!draftDosageCount) return;
    setSaving(true);
    try {
      const result = await publishUserSupplementDosages(userId);
      if (result?.dosages) {
        setDosages(result.dosages);
      } else {
        await load({ silent: true });
      }
      const count = result?.publishedCount || 0;
      onToast(
        count
          ? result?.message || `Pushed ${count} dosage${count === 1 ? "" : "s"} to client app`
          : "No unpublished dosages to push",
      );
    } catch (err) {
      onToast?.(err?.message || "Could not push dosages to app");
    } finally {
      setSaving(false);
    }
  }

  const historyRows = useMemo(() => {
    const rows = [];
    const pushOrderRows = (rec) => {
      (rec?.fulfilmentOrders || []).forEach((order) => {
        rows.push(fulfilmentOrderToHistoryRow(rec.id, order));
      });
    };

    if (recommended?.id) {
      pushOrderRows(recommended);
    }
    history.forEach((entry) => {
      pushOrderRows(entry);
      rows.push(recommendationToHistoryRow(entry));
    });
    return rows;
  }, [history, recommended]);

  if (!userId) {
    return <p className="ua-page-head__sub">Client is required to load nutritions.</p>;
  }

  return (
    <div className="ua-cp-section ua-cp-nutritions">
      <div className="ua-cp-nutritions__head">
        <h2 className="ua-cp-nutritions__title">Nutritions</h2>
        <p className="ua-cp-nutritions__sub">Nutritions recommendation, pricing &amp; dosage plan.</p>
      </div>
      <div className="ua-cp-nutritions__tabs">
        <PillTabs
          tabs={[{ id: "recommendation", label: "Recommendation" }, { id: "dosage", label: "Dosage" }]}
          active={sub}
          onChange={setSub}
          size="md"
        />
      </div>

      {loading ? <p className="ua-page-head__sub">Loading nutritions…</p> : null}
      {error && !loading ? <p className="ua-page-head__sub" style={{ color: "#b42318" }}>{error}</p> : null}
      {!isHealClient && !loading ? (
        <p className="ua-page-head__sub">Nutritions can only be assigned to Heal (paid) clients.</p>
      ) : null}

      {sub === "recommendation" ? (
        <>
          {currentRecommendation && !composingNewRecommendation ? (
            <div className="ua-cp-rec-block ua-cp-rec-block--cta">
              <div className="ua-cp-rec-slot-label">1 · Send new to client</div>
              <p className="ua-cp-rec-hint">
                The current plan stays in the client app until you save a new recommendation. Previous plans move to the list below and order history.
              </p>
              {canWrite && isHealClient ? (
                <button
                  type="button"
                  className="ua-cp-btn ua-cp-btn--primary ua-cp-btn--block"
                  disabled={saving}
                  onClick={startNewRecommendation}
                >
                  Send new recommendation to client
                </button>
              ) : null}
            </div>
          ) : null}

          {showComposePanel ? (
            <div className="ua-cp-rec-block ua-cp-rec-block--compose">
              <div className="ua-cp-rec-slot-label">
                {currentRecommendation
                  ? "1 · New recommendation for client"
                  : "1 · Recommendations for the client"}
              </div>
              <div className="ua-cp-rec-head">
                <span>{composingNewRecommendation ? "Build new plan" : "First recommendation"}</span>
                <span className="ua-cp-rec-head__count">{selected.length} selected</span>
              </div>
              <p className="ua-cp-rec-hint">
                Pick items from the nutrition bank and set quantities — the bill totals automatically. Push sends this plan to the client app; for coach delivery, log vendor orders after the client confirms.
              </p>
              <div className="ua-cp-rec-add">
                <select
                  className="ua-cp-rec-select"
                  value=""
                  onChange={(e) => addFromPool(e.target.value)}
                  disabled={!canWrite || !isHealClient || poolLoading || saving || !availablePool.length}
                >
                  <option value="">
                    {poolLoading
                      ? "Loading nutritions pool…"
                      : availablePool.length
                        ? "+ Add nutritions from pool..."
                        : pool.length
                          ? "All nutritions from the pool are selected"
                          : "Add nutritions in Config → Nutrition bank first"}
                  </option>
                  {availablePool.map((s) => (
                    <option key={s.id} value={s.id}>{formatSupplementOption(s)}</option>
                  ))}
                </select>
              </div>
              {selected.length ? (
                <div className="ua-cp-rec-items">
                  {selected.map((s) => (
                    <div key={s.id} className="ua-cp-rec-item">
                      <div className="ua-cp-rec-item__info">
                        <div className="ua-cp-rec-item__name">{s.name}</div>
                        {packPriceLabel(s) ? <div className="ua-cp-rec-item__pack">{packPriceLabel(s)}</div> : null}
                      </div>
                      <div className="ua-cp-rec-item__meta">
                        <div className="ua-cp-rec-item__qty">
                          <button type="button" disabled={!canWrite || saving} onClick={() => adjustSelectedItem(s.id, (list) => list.map((x) => (x.id === s.id ? { ...x, qty: Math.max(1, x.qty - 1) } : x)))}>−</button>
                          <span>{s.qty}</span>
                          <button type="button" disabled={!canWrite || saving} onClick={() => adjustSelectedItem(s.id, (list) => list.map((x) => (x.id === s.id ? { ...x, qty: x.qty + 1 } : x)))}>+</button>
                        </div>
                        <div className="ua-cp-rec-item__total">Rs. {((Number(s.price) || 0) * s.qty).toLocaleString("en-IN")}</div>
                        <button type="button" className="ua-cp-rec-item__remove" disabled={!canWrite || saving} onClick={() => adjustSelectedItem(s.id, (list) => list.filter((x) => x.id !== s.id))} aria-label={`Remove ${s.name}`}>×</button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (!loading ? <p className="ua-cp-rec-hint">No nutritions selected yet.</p> : null)}
              <div className="ua-cp-billing-bar">
                <span>Billing amount</span>
                <strong>Rs. {composeBilling.toLocaleString("en-IN")}</strong>
              </div>

              <div className="ua-cp-fulfil ua-cp-fulfil--nested">
                <div className="ua-cp-fulfil__label">Fulfilment option (shown in user app)</div>
                <div className="ua-cp-fulfil__options">
                  <button type="button" disabled={!canWrite || saving || !isHealClient} className={`ua-cp-fulfil__opt${fulfilment === "delivery" ? " ua-cp-fulfil__opt--active" : ""}`} onClick={() => setFulfilment("delivery")}>
                    <strong>Send it to me</strong>
                    <span>Request delivery from coach</span>
                  </button>
                  <button type="button" disabled={!canWrite || saving || !isHealClient} className={`ua-cp-fulfil__opt${fulfilment === "self" ? " ua-cp-fulfil__opt--active" : ""}`} onClick={() => setFulfilment("self")}>
                    <strong>Self billing</strong>
                    <span>Client buys &amp; uploads bill (PDF)</span>
                  </button>
                </div>

                {fulfilment === "delivery" ? (
                  <p className="ua-cp-rec-hint">
                    After {clientName} confirms in the app, use <strong>Place order</strong> on the current plan to log vendor orders.
                  </p>
                ) : null}

                {canWrite && isHealClient ? (
                  <button
                    type="button"
                    className="ua-cp-btn ua-cp-btn--primary ua-cp-btn--block ua-cp-fulfil__push"
                    disabled={!canSaveAndSync}
                    onClick={saveRecommendation}
                  >
                    {saving ? "Saving…" : "Save and push to User App"}
                  </button>
                ) : null}
              </div>
              {composingNewRecommendation && canWrite && isHealClient ? (
                <button
                  type="button"
                  className="ua-cp-rec-sent-actions__edit"
                  onClick={cancelNewRecommendation}
                  disabled={saving}
                >
                  Cancel new recommendation
                </button>
              ) : null}
            </div>
          ) : null}

          {currentRecommendation ? (
            <div className="ua-cp-rec-block ua-cp-rec-block--current">
              <div className="ua-cp-rec-slot-label">2 · Current · Sent to client</div>
              <div className="ua-cp-rec-head">
                <span>Live in client app</span>
                <span className="ua-cp-rec-head__count">
                  {currentRecommendation.items.length} item{currentRecommendation.items.length === 1 ? "" : "s"}
                </span>
              </div>
              <p className="ua-cp-rec-synced-summary">
                Sent on {formatLongDate(currentRecommendation.createdAt) || "—"}
                {" · "}
                Rs. {(Number(currentRecommendation.billingTotal) || 0).toLocaleString("en-IN")}
              </p>
              <div
                className={`ua-cp-rec-current-actions${clientConfirmedNutritionOrder ? " ua-cp-rec-current-actions--confirmed" : ""}`}
              >
                {clientConfirmedNutritionOrder ? (
                  <p className="ua-cp-rec-delivery-confirmed" role="status">
                    {clientName} has confirmed the Nutrition Order
                  </p>
                ) : null}
                <button
                  type="button"
                  className="ua-cp-btn ua-cp-btn--outline ua-cp-rec-current-actions__view"
                  onClick={() => openRecommendationView(currentRecommendation)}
                >
                  View
                </button>
              </div>

              <div className="ua-cp-fulfil ua-cp-fulfil--nested">
                {currentRecommendation.deliveryOption !== "self_billing" ? (
                  <div className={`ua-cp-nut-place-order${clientConfirmedNutritionOrder ? "" : " ua-cp-nut-place-order--waiting"}`}>
                    <div className="ua-cp-rec-slot-label ua-cp-nut-place-order__label">3 · Place order</div>
                    {clientConfirmedNutritionOrder ? (
                      <CoachFulfilmentLog
                        orders={coachDraftOrders}
                        loggedOrderCount={loggedFulfilmentOrderCount}
                        pool={pool}
                        selected={currentRecommendation.items}
                        disabled={!canWrite || saving || !isHealClient}
                        canRemoveOrder={canRemove}
                        onAddOrder={addCoachOrder}
                        onUpdateOrder={updateCoachOrder}
                        onRemoveOrder={(id) => {
                          const order = coachOrders.find((o) => o.id === id);
                          if (!order) return;
                          const saved = Boolean(order.saved && recommended?.id && !String(order.id).startsWith("order-"));
                          if (saved && !canRemove) return;
                          setPendingOrderDelete({
                            id: order.id,
                            number: order.number,
                            saved,
                          });
                        }}
                        onSaveOrder={saveCoachOrder}
                        onAttachBill={attachBill}
                      />
                    ) : (
                      <div className="ua-cp-nut-place-order__waiting">
                        <p>
                          Waiting for <strong>{clientName}</strong> to confirm the nutrition order in the app. You can log vendor orders here after they confirm.
                        </p>
                      </div>
                    )}
                  </div>
                ) : (
                  <FulfilmentStatus
                    recommendation={currentRecommendation}
                    canWrite={canWrite && isHealClient}
                    busy={saving}
                    onRequestNewBill={(rec) => setPendingBillClear({ id: rec.id })}
                  />
                )}
              </div>
            </div>
          ) : null}

          {previousRecommendations.length ? (
            <div className="ua-cp-rec-previous">
              <div className="ua-cp-rec-slot-label">Previous · Sent to client</div>
              <div className="ua-cp-rec-previous__list">
                {previousRecommendations.map((entry) => {
                  const summary = recommendationSummary(entry);
                  return (
                    <div key={entry.id} className="ua-cp-rec-previous__card">
                      <div className="ua-cp-rec-previous__main">
                        <strong>{summary.sentOn}</strong>
                        <span>{summary.itemCount} nutrition{summary.itemCount === 1 ? "" : "s"} · {summary.type}</span>
                        <span className="ua-cp-rec-previous__items">{summary.itemsLabel}</span>
                      </div>
                      <div className="ua-cp-rec-previous__side">
                        <strong>Rs. {summary.amount.toLocaleString("en-IN")}</strong>
                        <span className={`ua-cp-order-status ua-cp-order-status--${summary.tone}`}>{summary.status}</span>
                        <button
                          type="button"
                          className="ua-cp-btn ua-cp-btn--outline ua-cp-btn--sm"
                          onClick={() => openRecommendationView(entry)}
                        >
                          View
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="ua-cp-order-history">
            <div className="ua-cp-order-history__label">Order history · Since joining</div>
            <div className="ua-cp-order-table">
              <div className="ua-cp-order-table__head"><div>Date</div><div>Items</div><div>Amount</div><div>Status</div></div>
              {historyRows.length ? historyRows.map((o) => (
                <div key={o.id} className="ua-cp-order-table__row">
                  <div style={{fontWeight:'600',color:"rgb(90, 107, 133)"}}>{o.date}</div>
                  <div><div>{o.items}</div><div className="ua-cp-order-table__sub">{o.type}</div></div>
                  <div style={{fontWeight:'bold'}}>Rs. {o.amount.toLocaleString("en-IN")}</div>
                  <div className="ua-cp-order-table__status">
                    <span className={`ua-cp-order-status ua-cp-order-status--${o.tone}`}>{o.status}</span>
                    {o.billPdfUrl ? (
                      <a
                        className="ua-cp-order-table__review"
                        href={o.billPdfUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Review bill
                      </a>
                    ) : null}
                  </div>
                </div>
              )) : (
                <div className="ua-cp-order-table__row">
                  <div>—</div>
                  <div>No completed recommendations yet — older plans appear here after you send a new one</div>
                  <div>—</div>
                  <div>—</div>
                </div>
              )}
            </div>
          </div>
        </>
      ) : (
        <>
          <p className="ua-cp-dosage-hint">
            All fields are required: nutrition, time of day, meal timing, amount, and start date. Adding the same nutrition again merges timings onto <strong>one card</strong> (max {MAX_PERIODS} timings). You cannot duplicate the same timing, amount, and start date. Use <strong>Edit timing</strong> on a row to change one timing without removing the others. <strong>Push to app</strong> when ready for the client.
          </p>
          {editingDosage ? (
            <p className="ua-cp-dosage-edit-banner">
              Editing <strong>{editingDosage.name}</strong> — change the fields below, then click Update.
              {" "}
              <button type="button" className="ua-cp-dosage-edit-banner__cancel" onClick={cancelEditDosage}>Cancel</button>
            </p>
          ) : null}
          {exceedsPackLimitMessage ? (
            <p className="ua-cp-dosage-edit-banner ua-cp-dosage-edit-banner--warn" role="alert">
              {exceedsPackLimitMessage}
            </p>
          ) : null}
          <div
            className={`ua-cp-dosage-add${editingDosageId ? " ua-cp-dosage-add--editing" : ""}`}
            ref={dosageFormRef}
          >
            {/* 1. Nutrition (one select) */}
            <select
              className="ua-cp-dosage-nutrition"
              value={addSupp}
              onChange={(e) => setAddSupp(e.target.value)}
              disabled={!canWrite || poolLoading || !pool.length || saving || !isHealClient || Boolean(editingDosageId)}
            >
              <option value="">Choose nutrition…</option>
              {pool.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>

            {/* 2. Morning / Afternoon / Evening (single-select) */}
            <div className="ua-cp-timing-wrap ua-cp-dosage-daypart" ref={dayPartRef}>
              <button
                type="button"
                className={`ua-cp-timing-btn${dayPartOpen ? " is-open" : ""}${addDayParts.length ? " has-value" : ""}`}
                disabled={!canWrite || saving || !isHealClient}
                onClick={() => {
                  setTimingOpen(false);
                  setDayPartOpen((o) => !o);
                }}
                aria-haspopup="listbox"
                aria-expanded={dayPartOpen}
              >
                <span className="ua-cp-timing-btn__label">
                  {dayPartButtonLabel(addDayParts)}
                </span>
                <span className="ua-cp-timing-btn__chevron" aria-hidden="true" />
              </button>
              {dayPartOpen ? (
                <div className="ua-cp-timing-menu ua-cp-timing-menu--daypart" role="listbox" aria-multiselectable="false">
                  <div className="ua-cp-timing-menu__tools">
                    <span className="ua-cp-timing-menu__limit">Select one</span>
                    <button type="button" onClick={() => setAddDayParts([])}>Clear</button>
                  </div>
                  {DAY_PART_OPTIONS.map((t) => {
                    const checked = addDayParts[0] === t.id;
                    const nextCount = plannedPeriodCount([t.id], addPeriods);
                    const atLimit = !checked && nextCount > MAX_PERIODS;
                    return (
                      <label key={t.id} className={`ua-cp-timing-opt${atLimit ? " is-disabled" : ""}`}>
                        <input
                          type="radio"
                          name="ua-cp-dosage-daypart"
                          checked={checked}
                          disabled={atLimit}
                          onChange={() => {
                            setAddDayParts([t.id]);
                            setDayPartOpen(false);
                          }}
                        />
                        {t.label}
                      </label>
                    );
                  })}
                </div>
              ) : null}
            </div>

            {/* 3. Meal timing (single-select) */}
            <div className="ua-cp-timing-wrap" ref={timingRef}>
              <button
                type="button"
                className={`ua-cp-timing-btn${timingOpen ? " is-open" : ""}${addPeriods.length ? " has-value" : ""}`}
                disabled={!canWrite || saving || !isHealClient}
                onClick={() => {
                  setDayPartOpen(false);
                  setTimingOpen((o) => !o);
                }}
                aria-haspopup="listbox"
                aria-expanded={timingOpen}
              >
                <span className="ua-cp-timing-btn__label">
                  {mealTimingButtonLabel(addPeriods)}
                </span>
                <span className="ua-cp-timing-btn__chevron" aria-hidden="true" />
              </button>
              {timingOpen ? (
                <div className="ua-cp-timing-menu" role="listbox" aria-multiselectable="false">
                  <div className="ua-cp-timing-menu__tools">
                    <span className="ua-cp-timing-menu__limit">Select one</span>
                    <button type="button" onClick={() => setAddPeriods([])}>Clear</button>
                  </div>
                  {MEAL_TIMING_OPTIONS.map((t) => {
                    const checked = addPeriods[0] === t.id;
                    const nextCount = plannedPeriodCount(addDayParts, [t.id]);
                    const atLimit = !checked && nextCount > MAX_PERIODS;
                    return (
                      <label key={t.id} className={`ua-cp-timing-opt${atLimit ? " is-disabled" : ""}`}>
                        <input
                          type="radio"
                          name="ua-cp-dosage-meal-timing"
                          checked={checked}
                          disabled={atLimit}
                          onChange={() => {
                            setAddPeriods([t.id]);
                            setTimingOpen(false);
                          }}
                        />
                        {t.label}
                      </label>
                    );
                  })}
                </div>
              ) : null}
            </div>

            {/* 4. Amount · Date · Add */}
            <input
              type="number"
              min={1}
              value={addQty}
              onChange={(e) => setAddQty(Math.max(1, Number(e.target.value) || 1))}
              className="ua-cp-dosage-qty"
              disabled={!canWrite || saving || !isHealClient}
            />
            <input
              type="date"
              data-allow-future="true"
              value={addStart}
              onChange={(e) => setAddStart(e.target.value)}
              className="ua-cp-dosage-date"
              disabled={!canWrite || saving || !isHealClient}
            />
            {canWrite && isHealClient ? (
              <>
                <button
                  type="button"
                  className="ua-cp-btn ua-cp-btn--primary"
                  disabled={
                    !dosageFormComplete
                    || isDuplicateDosageEntry
                    || Boolean(exceedsPackLimitMessage)
                    || saving
                  }
                  title={
                    exceedsPackLimitMessage
                      || (isDuplicateDosageEntry
                        ? "This exact dosage is already on the schedule"
                        : undefined)
                  }
                  onClick={addDosageCard}
                >
                  {saving
                    ? "Saving…"
                    : editingDosageId
                      ? "Update"
                      : "Add"}
                </button>
                {editingDosageId ? (
                  <button
                    type="button"
                    className="ua-cp-btn ua-cp-btn--muted"
                    disabled={saving}
                    onClick={cancelEditDosage}
                  >
                    Cancel
                  </button>
                ) : null}
              </>
            ) : null}
          </div>

          {!loading && !activeDosages.length ? (
            <p className="ua-cp-dosage-hint">No dosage schedule yet.</p>
          ) : null}

          {activeDosages.length ? (
            <div className="ua-cp-dosage-list">
              <div className="ua-cp-dosage-list__label">
                Dosage schedule
                {draftDosageCount ? (
                  <span className="ua-cp-dosage-list__draft">{draftDosageCount} draft{draftDosageCount === 1 ? "" : "s"} · not in app yet</span>
                ) : null}
              </div>
              {activeDosages.map((dosage) => (
                <DosageCard
                  key={dosage.id}
                  card={mapDosageToCard(dosage)}
                  canEdit={canWrite}
                  canRemove={canRemoveDosage}
                  isEditing={dosage.id === editingDosageId}
                  onEditMeal={(periodKey) => beginEditDosage(dosage, periodKey)}
                  onRemoveMeal={(periodKey, label) => setPendingPeriodDelete({
                    dosageId: dosage.id,
                    periodKey,
                    label,
                    name: dosage.name,
                    status: dosage.status,
                  })}
                  onRemove={() => setPendingDosageDelete({
                    id: dosage.id,
                    name: dosage.name,
                    status: dosage.status,
                  })}
                />
              ))}
            </div>
          ) : null}

          {canWrite && isHealClient && draftDosageCount ? (
            <>
              <p className="ua-cp-dosage-hint">
                {draftDosageCount} dosage{draftDosageCount === 1 ? "" : "s"} waiting to go live in the client app.
              </p>
              <button
                type="button"
                className="ua-cp-btn ua-cp-btn--primary ua-cp-btn--block"
                disabled={saving}
                onClick={pushDosagesToApp}
              >
                {saving ? "Pushing…" : "Push to app"}
              </button>
            </>
          ) : null}
        </>
      )}

      <ConfirmDialog
        open={Boolean(pendingPeriodDelete)}
        tag="Dosage timing"
        title={
          pendingPeriodDelete
            ? `Delete “${pendingPeriodDelete.label}”?`
            : ""
        }
        body={
          pendingPeriodDelete?.status === "draft"
            ? `Removes this timing from ${pendingPeriodDelete?.name || "the nutrition"}. Other timings on the card stay.`
            : `Removes this timing from the client schedule. Other timings on ${pendingPeriodDelete?.name || "this nutrition"} stay.`
        }
        cancelLabel="Cancel"
        confirmLabel="Delete timing"
        confirmTone="danger"
        onCancel={() => setPendingPeriodDelete(null)}
        onConfirm={() => {
          const dosageId = pendingPeriodDelete?.dosageId;
          const periodKey = pendingPeriodDelete?.periodKey;
          setPendingPeriodDelete(null);
          if (dosageId && periodKey) handleRemoveDosagePeriod(dosageId, periodKey);
        }}
      />

      <ConfirmDialog
        open={Boolean(pendingDosageDelete)}
        tag="Dosage"
        title={pendingDosageDelete ? `Delete “${pendingDosageDelete.name}”?` : ""}
        body={
          pendingDosageDelete?.status === "draft"
            ? "This removes the draft from the schedule. It is not in the client app yet."
            : "This stops the dosage plan and removes it from the client app. Completion history is kept."
        }
        cancelLabel="Cancel"
        confirmLabel="Delete"
        confirmTone="danger"
        onCancel={() => setPendingDosageDelete(null)}
        onConfirm={() => {
          const id = pendingDosageDelete?.id;
          setPendingDosageDelete(null);
          if (id) handleStopDosage(id);
        }}
      />

      <ConfirmDialog
        open={Boolean(pendingOrderDelete)}
        tag="Fulfilment order"
        title={pendingOrderDelete ? `Delete order #${pendingOrderDelete.number}?` : ""}
        body={
          pendingOrderDelete?.saved
            ? "This permanently removes the logged order from the client's recommendation."
            : "This removes the unsaved order draft from this session."
        }
        cancelLabel="Cancel"
        confirmLabel="Delete"
        confirmTone="danger"
        onCancel={() => setPendingOrderDelete(null)}
        onConfirm={() => {
          const id = pendingOrderDelete?.id;
          setPendingOrderDelete(null);
          if (id) removeCoachOrder(id);
        }}
      />

      <ConfirmDialog
        open={Boolean(pendingBillClear)}
        tag="Self billing"
        title="Request a new bill?"
        body="This removes the uploaded bill from the recommendation. The client app upload portal reopens so they can submit the correct PDF."
        cancelLabel="Cancel"
        confirmLabel="Clear bill"
        confirmTone="danger"
        onCancel={() => setPendingBillClear(null)}
        onConfirm={() => {
          const id = pendingBillClear?.id;
          setPendingBillClear(null);
          if (id) clearSelfBillingBill(id);
        }}
      />

      <SyncedRecommendationModal
        open={syncedRecViewOpen}
        onClose={() => {
          setSyncedRecViewOpen(false);
          setViewRecommendation(null);
        }}
        items={viewRecommendation?.items || []}
        billingTotal={viewRecommendation?.billingTotal}
        sentOnLabel={viewRecommendation?.createdAt ? formatLongDate(viewRecommendation.createdAt) : ""}
      />
    </div>
  );
}
