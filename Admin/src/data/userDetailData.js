import {
  appGateUserFromProfileRow,
  resolveBodyMeasurementClientEnabled,
  resolveProgressPhotosInAppEnabled,
} from "../api/usersApi.js";
import { addDaysIsoDate, todayIsoDate } from "../utils/adminDateLimits.js";
import { canDowngradeTier, nextTier, tierLabel, tierStyle, normalizeTier } from "./usersData.js";

export const CLIENT_MENU = [
  { id: "glance", label: "At a Glance" },
  { id: "personal", label: "Personal Details" },
  { id: "body", label: "Body Analytics" },
  { id: "medical", label: "Medical Conditions" },
  { id: "internal", label: "Internal Parameters" },
  { id: "launch", label: "LAUNCH", accent: true },
  { id: "food", label: "Food & Water Tracking" },
  { id: "bms", label: "Body, Mind & Soul (BMS)" },
  { id: "nutritions", label: "Nutritions" },
  { id: "health-progress", label: "Health Progress" },
  { id: "reflection", label: "Daily Reflection form" },
  { id: "prescription", label: "Wellness Prescription" },
  { id: "presentable", label: "Presentable Pics" },
  { id: "exchange", label: "Energy Exchange" },
  { id: "counselling", label: "Counselling sessions" },
  { id: "protocol", label: "Protocol Settings" },
  { id: "gut", label: "Gut Reset" },
];

const PERSONAL_MENU_ITEM = CLIENT_MENU.find((item) => item.id === "personal");
const INTERNAL_MENU_ITEM = CLIENT_MENU.find((item) => item.id === "internal");
const FOOD_MENU_ITEM = CLIENT_MENU.find((item) => item.id === "food");
const NUTRITIONS_MENU_ITEM = CLIENT_MENU.find((item) => item.id === "nutritions");
const EXCHANGE_MENU_ITEM = CLIENT_MENU.find((item) => item.id === "exchange");
const COUNSELLING_MENU_ITEM = CLIENT_MENU.find((item) => item.id === "counselling");
export const CONSULTATION_MENU_ITEM = { id: "consultation", label: "Consultation" };

/** Seek / PWC clients — WC, AWC and other staff see this reduced coaching set.
 *  Medical Conditions + Internal Parameters are HEAL/paid-only, so they stay off free profiles. */
export const COMPACT_CLIENT_MENU = [
  PERSONAL_MENU_ITEM,
  CONSULTATION_MENU_ITEM,
  EXCHANGE_MENU_ITEM,
]; 

/**
 * Eagle clients — Personal Details, Internal Parameters, Food & Water Tracking,
 * Nutritions, Counselling sessions, plus Energy Exchange for FY / program billing.
 */
export const EAGLE_CLIENT_MENU = [
  PERSONAL_MENU_ITEM,
  INTERNAL_MENU_ITEM,
  FOOD_MENU_ITEM,
  NUTRITIONS_MENU_ITEM,
  COUNSELLING_MENU_ITEM,
  EXCHANGE_MENU_ITEM,
];

export function isEagleClientProfile(user) {
  const category = String(user?.clientCategory || "").toLowerCase().trim();
  if (category === "eagle") return true;
  return String(user?.utype || "").toLowerCase().trim() === "team";
}

export function isFullClientProfileTier(tier) {
  const t = normalizeTier(tier);
  return t === "Seek to Heal" || t === "Maintenance";
}

export function isCompactClientProfileTier(tier) {
  const t = normalizeTier(tier);
  return t === "Seek" || t === "Consultancy";
}

/**
 * Eagle: Personal Details, Internal Parameters, Food & Water Tracking, Nutritions, Counselling, Energy Exchange.
 * HEAL / Maintenance (non-eagle): full coaching workspace.
 * Seek and PWC: compact set (personal, consultation, energy exchange) until conversion.
 */
export function getClientProfileDefinition(user) {
  if (isEagleClientProfile(user)) {
    return {
      mode: "eagle",
      menu: EAGLE_CLIENT_MENU,
      defaultSection: "personal",
    };
  }
  if (isCompactClientProfileTier(user?.tier)) {
    return {
      mode: "compact",
      menu: COMPACT_CLIENT_MENU,
      defaultSection: "personal",
    };
  }
  return {
    mode: "full",
    menu: CLIENT_MENU,
    defaultSection: "glance",
  };
}

export const DAILY_METRICS = [
  {
    id: "protein",
    label: "Protein",
    icon: "🥄",
    value: "88 g",
    goal: "90 g",
    pct: 98,
    bars: [70, 85, 90, 88, 92],
    tone: "blue",
    modal: {
      footerLabel: "Open Food & Water · full history ›",
      footerSection: "food",
      todayBreakdown: {
        title: "Protein powder",
        sub: "Today · 2 scoops ≈ 50 g",
        pct: 57,
        pctLabel: "of intake",
        barPct: 57,
        items: [
          { icon: "🥄", label: "Powder 50 g" },
          { icon: "🥗", label: "Food 38 g" },
        ],
      },
      records: [
        { when: "4 days ago", value: "91 g" },
        { when: "3 days ago", value: "68 g" },
        { when: "2 days ago", value: "75 g" },
        { when: "Yesterday", value: "60 g" },
        { when: "Today", value: "88 g", today: true },
      ],
    },
  },
  {
    id: "water",
    label: "Water",
    icon: "💧",
    value: "6 gl",
    goal: "8 gl",
    pct: 75,
    bars: [50, 60, 55, 70, 75],
    tone: "blue",
    modal: {
      footerLabel: "Open Water tracking · full history ›",
      footerSection: "food",
      records: [
        { when: "4 days ago", value: "8 gl" },
        { when: "3 days ago", value: "5 gl" },
        { when: "2 days ago", value: "7 gl" },
        { when: "Yesterday", value: "8 gl" },
        { when: "Today", value: "6 gl", today: true },
      ],
    },
  },
  {
    id: "steps",
    label: "Steps",
    icon: "👟",
    value: "9,400",
    goal: "10,000",
    pct: 94,
    bars: [80, 88, 92, 90, 94],
    tone: "teal",
    modal: {
      footerLabel: "Open Body, Mind & Soul · full history ›",
      footerSection: "bms",
      records: [
        { when: "4 days ago", value: "8,200" },
        { when: "3 days ago", value: "7,500" },
        { when: "2 days ago", value: "9,100" },
        { when: "Yesterday", value: "10,200" },
        { when: "Today", value: "9,400", today: true },
      ],
    },
  },
  {
    id: "meditation",
    label: "Meditation",
    icon: "🧘",
    value: "15 min",
    goal: "15 min",
    pct: 100,
    bars: [100, 100, 100, 100, 100],
    tone: "gold",
    modal: {
      footerLabel: "Open Body, Mind & Soul · full history ›",
      footerSection: "bms",
      records: [
        { when: "4 days ago", value: "0 min" },
        { when: "3 days ago", value: "0 min" },
        { when: "2 days ago", value: "12 min" },
        { when: "Yesterday", value: "15 min" },
        { when: "Today", value: "15 min", today: true },
      ],
    },
  },
  {
    id: "pranayam",
    label: "Pranayam",
    icon: "🫁",
    value: "6 min",
    goal: "10 min",
    pct: 60,
    bars: [40, 50, 55, 58, 60],
    tone: "sky",
    modal: {
      footerLabel: "Open Body, Mind & Soul · full history ›",
      footerSection: "bms",
      records: [
        { when: "4 days ago", value: "4 min" },
        { when: "3 days ago", value: "0 min" },
        { when: "2 days ago", value: "8 min" },
        { when: "Yesterday", value: "5 min" },
        { when: "Today", value: "6 min", today: true },
      ],
    },
  },
  {
    id: "exercise",
    label: "Exercise",
    icon: "🏋️",
    value: "45 min",
    goal: "30 min",
    pct: 150,
    bars: [90, 95, 100, 100, 100],
    tone: "orange",
    modal: {
      footerLabel: "Open Body, Mind & Soul · full history ›",
      footerSection: "bms",
      records: [
        { when: "4 days ago", value: "0 min" },
        { when: "3 days ago", value: "40 min" },
        { when: "2 days ago", value: "25 min" },
        { when: "Yesterday", value: "30 min" },
        { when: "Today", value: "45 min", today: true },
      ],
    },
  },
];

export const REVIEW_HISTORY = {
  1: [
    {
      date: "20 Jul 2026",
      coach: "Anita Rao",
      note: "Weight down 0.8 kg this week; HbA1c trending down. Continue high-protein breakfast and low-GI dinners. Client motivated — monthly score rank 1.",
      prescription: true,
    },
    {
      date: "13 Jul 2026",
      coach: "Anita Rao",
      note: "Onboarding progressing well — LAUNCH complete, internal parameters reviewed. Adjusted water target to 8 glasses. Schedule HAP next week.",
      prescription: false,
    },
    {
      date: "06 Jul 2026",
      coach: "Anita Rao",
      note: "Initial body analytics baseline captured. Fat loss goal set at 68 kg. Introduced daily reflection form — 5/7 logged first week.",
      prescription: true,
    },
    {
      date: "28 Jun 2026",
      coach: "Anita Rao",
      note: "Welcome call completed. Client prefers morning check-ins. Prakriti assessed as Vata — shared lifestyle recommendations.",
      prescription: false,
    },
  ],
};

/**
 * Seed review notes for UI until live reviewHistory is available on the user.
 * Prefer user.reviewHistory from the API when present.
 */
export function getReviewHistory(userId) {
  const byId = REVIEW_HISTORY?.[userId];
  if (Array.isArray(byId) && byId.length) return byId;
  const first = Object.values(REVIEW_HISTORY || {}).find((list) => Array.isArray(list) && list.length);
  return Array.isArray(first) ? first : [];
}

export const METABOLIC_SNAPSHOT = [
  { label: "Age", value: "34 yrs", tone: "default" },
  { label: "Height", value: "163 cm", tone: "default" },
  { label: "Weight", value: "68 kg", tone: "default" },
  { label: "BMR", value: "1,368", tone: "blue" },
  { label: "TDEE", value: "1,980", tone: "green" },
  { label: "Body fat", value: "33.1%", tone: "gold" },
  { label: "Lean mass", value: "67%", tone: "green" },
  { label: "Visceral", value: "13%", tone: "default" },
];

export const ONBOARDING_STEPS = [
  { n: 1, key: "personalDetails", label: "Personal Details", section: "personal" },
  { n: 2, key: "bodyAnalytics", label: "Body Analytics", section: "body" },
  { n: 3, key: "internalParameter", label: "Internal Parameters", section: "internal" },
  { n: 4, key: "launch", label: "LAUNCH", section: "launch", action: "schedule-launch", meetingTitle: "Schedule LAUNCH meeting", meetingNote: "We will complete your LAUNCH assessment on this call." },
  { n: 5, key: "rca", label: "RCA", action: "submit-rca" },
  {
    n: 6,
    key: "reportsBriefing",
    label: "Reports Briefing",
    action: "schedule-briefing",
    meetingTitle: "Schedule Reports briefing",
    meetingNote: "We will walk through your reports together.",
  },
  {
    n: 7,
    key: "hap",
    label: "HAP",
    action: "schedule-hap",
    meetingTitle: "Schedule HAP session",
    meetingNote: "Health Action Plan session — we will set your plan together.",
  },
  { n: 8, key: "protocolSettings", label: "Protocol Settings", section: "protocol" },
  { n: 9, key: "commitmentLetter", label: "Commitment letter", section: "presentable" },
  {
    n: 10,
    key: "programInitiation",
    label: "Program initiation",
    action: "schedule-initiation",
    meetingTitle: "Schedule Program initiation",
    meetingNote: "Program initiation call — your journey starts here.",
  },
];

/** Default completion for Madhupriya Bilas demo — steps 1–5 done; next is Reports Briefing */
export const ONBOARDING_INITIAL_DONE = {
  1: true,
  2: true,
  3: true,
  4: true,
  5: true,
};

/** Completion notes shown under a step label (e.g. RCA submission stamp) */
export const ONBOARDING_STEP_NOTES = {
  5: "RCA submitted by Admin desk · 13 Aug 2026",
};

export function buildOnboardingRemindMessage(user, nextStepLabel) {
  const first = String(user?.name || "there").trim().split(/\s+/).filter(Boolean)[0] || "there";
  const step = String(nextStepLabel || "your next step").trim();
  return `Hi ${first}, Your next onboarding step is ${step}. Please complete it in the app when you get a moment. Thank you!`;
}

export const ACTIVE_SUPPLEMENTS = [
  { name: "Vitamin D Plus", note: "After breakfast", dosages: [{ label: "Morning · 1", tone: "morning" }], date: "12 Aug", daysLeft: 18, urgent: false },
  { name: "Omega-3 Fish Oil", note: "After each meal", dosages: [{ label: "Morning · 1", tone: "morning" }, { label: "Noon · 1", tone: "noon" }, { label: "Evening · 1", tone: "evening" }, { label: "Night · 1", tone: "night" }], date: "02 Aug", daysLeft: 8, urgent: false },
  { name: "Magnesium Glycinate", note: "Bedtime", dosages: [{ label: "Night · 1", tone: "night" }], date: "27 Jul", daysLeft: 2, urgent: true },
  { name: "Probiotic 20B CFU", note: "Empty stomach", dosages: [{ label: "Morning · 1", tone: "morning" }], date: "20 Aug", daysLeft: 26, urgent: false },
  { name: "B12 + Folate", note: "After lunch", dosages: [{ label: "Noon · 1", tone: "noon" }], date: "05 Sep", daysLeft: 42, urgent: false },
];


export const SUPPLEMENT_POOL = [
  { id: "vitd", name: "Vitamin D Plus", pack: "60 Caps", price: 1200 },
  { id: "whey", name: "Whey Protein Isolate", pack: "1 Kg", price: 2400 },
  { id: "omega", name: "Omega-3 Fish Oil", pack: "120 Tabs", price: 1200 },
  { id: "mag", name: "Magnesium Glycinate", pack: "90 Caps", price: 900 },
  { id: "b12", name: "B12 + Folate", pack: "60 Tabs", price: 650 },
  { id: "prob", name: "Probiotic 20B CFU", pack: "30 Caps", price: 1100 },
  { id: "iron", name: "Iron Bisglycinate", pack: "60 Caps", price: 750 },
];

export function dropdownOptionsToSupplementPool(options = []) {
  return (Array.isArray(options) ? options : [])
    .filter((row) => row && row.on !== false)
    .map((row) => {
      const packSize = Number(row.packSize) || 0;
      const unit = String(row.unit || "").trim();
      return {
        id: String(row.id || row.value || "").trim(),
        name: String(row.label || "").trim(),
        packSize,
        unit,
        pack: String(row.pack || "").trim() || [packSize || "", unit].filter(Boolean).join(" ").trim(),
        price: Number(row.price) || 0,
      };
    })
    .filter((row) => row.id && row.name);
}

export function mergeSupplementPoolWithBank(pool = [], bankItems = []) {
  const byName = new Map(
    (Array.isArray(bankItems) ? bankItems : [])
      .filter((item) => item?.name)
      .map((item) => [String(item.name).trim().toLowerCase(), item]),
  );
  return pool.map((item) => {
    const bank = byName.get(String(item.name || "").trim().toLowerCase());
    if (!bank) return item;
    return {
      ...item,
      pack: item.pack || bank.pack || item.pack,
      price: Number(item.price) > 0 ? Number(item.price) : Number(bank.price) || 0,
    };
  });
}

export const TIMING_OPTIONS = [
  "Morning",
  "Afternoon",
  "Evening",
  "Before 1st Meal",
  "Before 2nd Meal",
  "Before 3rd Meal",
  "Before 4th Meal",
  "After 1st Meal",
  "After 2nd Meal",
  "After 3rd Meal",
  "After 4th Meal",
  "Empty Stomach (Morning)",
  "Empty Stomach (Evening)",
  "30 mins Before Bed",
  "After Morning Snacks",
  "Before Morning Snacks",
  "After Evening Snacks",
  "Before Evening Snacks",
];

export const UNIT_OPTIONS = ["Cap", "Tab", "Scoop", "gm", "ml", "Drop"];

function buildDosageMeals(timings, qty, unit, doneLabel) {
  return timings.map((label) => ({
    label,
    amount: `${qty} ${unit}`,
    done: label === doneLabel,
    count: qty,
  }));
}

export const DOSAGE_CARDS = [
  {
    id: "omega",
    name: "Omega-3 Fish Oil",
    daily: "33 Tab",
    range: "12 Jul – 12 Aug",
    pct: 12,
    progressTone: "purple",
    meals: buildDosageMeals(TIMING_OPTIONS, 3, "Tab", "After 1st Meal"),
  },
  {
    id: "b12",
    name: "B12 + Folate",
    daily: "33 Tab",
    range: "12 Jul – 12 Aug",
    pct: 12,
    progressTone: "green",
    meals: buildDosageMeals(TIMING_OPTIONS, 3, "Tab", "Empty Stomach (Morning)"),
  },
  {
    id: "prob",
    name: "Probiotic 20B CFU",
    daily: "33 Tab",
    range: "12 Jul – 12 Aug",
    pct: 12,
    progressTone: "orange",
    meals: buildDosageMeals(TIMING_OPTIONS, 3, "Tab", "Empty Stomach (Morning)"),
  },
];

export function formatSupplementOption(item) {
  const name = String(item?.name || "").trim();
  const pack = String(item?.pack || "").trim();
  const price = Number(item?.price) > 0 ? `Rs. ${Number(item.price).toLocaleString("en-IN")}` : "";
  const detail = [pack, price].filter(Boolean).join(" · ");
  if (name && detail) return `${name} — ${detail}`;
  return name || detail;
}

export function createDosageCard(name, timings, qty, unit, pool = SUPPLEMENT_POOL) {
  const poolItem = (pool || []).find((s) => s.name === name);
  const id = poolItem?.id || `dosage-${Date.now()}`;
  const dailyTotal = qty * timings.length;
  return {
    id,
    name,
    daily: `${dailyTotal} ${unit}`,
    range: "12 Jul – 12 Aug",
    pct: 0,
    progressTone: "purple",
    meals: timings.map((label) => ({
      label,
      amount: `${qty} ${unit}`,
      done: false,
      count: qty,
    })),
  };
}

export function createDraftOrder(index) {
  return {
    id: `order-${Date.now()}-${index}`,
    number: index,
    items: [],
    placedOn: todayIsoDate(),
    vendor: "",
    tracking: "",
    expectedDelivery: addDaysIsoDate(1),
    billName: "",
    saved: false,
  };
}

export const ORDER_HISTORY = [
  { date: "12 Jul 2026", items: "Omega-3 Fish Oil × 2 · Vitamin D Plus × 1", type: "Coach delivery", amount: 3600, status: "Delivered", tone: "green" },
  { date: "20 Jun 2026", items: "Omega-3 Fish Oil × 2", type: "Self billing", amount: 2400, status: "Bill uploaded", tone: "purple" },
];

function emptyProfileExtras(goal = "") {
  return {
    dob: "",
    phone: "",
    whatsapp: "",
    gender: "",
    country: "",
    city: "",
    addressLine1: "",
    addressLine2: "",
    pincode: "",
    address: "",
    state: "",
    stateRaw: "",
    dietaryPreference: "",
    wellnessJourneyFor: "",
    wellnessJourneyForRaw: [],
    joined: "",
    joinedAgo: "",
    lastReviewed: "",
    lastUpdated: "",
    termsIp: "",
    termsAccepted: "",
    termsAcceptedBool: false,
    profileImage: "",
    presentablePic: "",
    presentablePicStatus: "",
    presentablePicUploadedAt: "",
    presentablePicHistory: [],
    presentablePicsEnabled: true,
    dietPlanEnabled: true,
    heartRateEnabled: true,
    sleepTrackingEnabled: true,
    bodyMeasurementEnabled: false,
    bodyMeasurementEnabledRaw: undefined,
    progressPhotosInAppEnabled: false,
    progressPhotosInAppEnabledRaw: undefined,
    referralCode: "",
    referredByCode: "",
    paidOnboardingCompleted: false,
    paidOnboardingStep: "",
    paidOnboardingStepStatus: null,
    onboardingDone: undefined,
    onboardingTotal: 7,
    onboardingPct: 0,
    programs: 0,
    programLabel: "",
    subscriptionDays: 0,
    tags: goal ? [goal] : [],
    goals: goal ? [goal] : [],
  };
}

/** Merge list/API row into the client-profile shape; missing unique fields stay empty. */
export function profileFromListUser(row, userId) {
  if (!row && !userId) return null;
  const base = row || {
    id: String(userId),
    n: String(userId),
    name: "",
    email: "",
    phone: "",
    tier: "",
    goal: "",
    coach: "— Unassigned —",
    awc: "",
    lastActive: "",
    status: "Active",
    utype: "individual",
    team: "",
    ageDays: 0,
    joined: "",
    joinedAgo: "",
    lastReviewed: "",
    lastUpdated: "",
  };
  const extra = emptyProfileExtras(base.goal);
  return {
    ...extra,
    ...base,
    name: String(base.name || "").trim() || "Client",
    phone: base.phone || extra.phone,
    whatsapp: base.whatsapp || extra.whatsapp,
    dob: base.dob || extra.dob,
    gender: base.gender || extra.gender,
    country: base.country || extra.country,
    city: base.city || extra.city,
    addressLine1: base.addressLine1 || extra.addressLine1,
    addressLine2: base.addressLine2 || extra.addressLine2,
    pincode: base.pincode || extra.pincode,
    address: base.address || extra.address,
    state: base.state || extra.state,
    stateRaw: base.stateRaw || extra.stateRaw,
    dietaryPreference: base.dietaryPreference || extra.dietaryPreference,
    wellnessJourneyFor: base.wellnessJourneyFor || extra.wellnessJourneyFor,
    wellnessJourneyForRaw: Array.isArray(base.wellnessJourneyForRaw)
      ? base.wellnessJourneyForRaw
      : extra.wellnessJourneyForRaw,
    joined: base.joined || extra.joined,
    joinedAgo: base.joinedAgo || extra.joinedAgo,
    lastReviewed: base.lastReviewed || extra.lastReviewed,
    lastUpdated: base.lastUpdated || extra.lastUpdated,
    termsIp: base.termsIp || extra.termsIp,
    termsAccepted: base.termsAccepted || extra.termsAccepted,
    profileImage: base.profileImage || extra.profileImage,
    presentablePic: base.presentablePic || extra.presentablePic,
    presentablePicStatus: base.presentablePicStatus || extra.presentablePicStatus || "",
    presentablePicUploadedAt: base.presentablePicUploadedAt || extra.presentablePicUploadedAt || "",
    presentablePicHistory: base.presentablePicHistory || extra.presentablePicHistory || [],
    presentablePicsEnabled: base.presentablePicsEnabled !== false,
    dietPlanEnabled: base.dietPlanEnabled !== false,
    heartRateEnabled: base.heartRateEnabled !== false,
    sleepTrackingEnabled: base.sleepTrackingEnabled !== false,
    bodyMeasurementEnabled: resolveBodyMeasurementClientEnabled(appGateUserFromProfileRow(base)),
    bodyMeasurementEnabledRaw:
      base.bodyMeasurementEnabledRaw === true || base.bodyMeasurementEnabledRaw === false
        ? base.bodyMeasurementEnabledRaw
        : extra.bodyMeasurementEnabledRaw,
    progressPhotosInAppEnabled: resolveProgressPhotosInAppEnabled(appGateUserFromProfileRow(base)),
    progressPhotosInAppEnabledRaw:
      base.progressPhotosInAppEnabledRaw === true || base.progressPhotosInAppEnabledRaw === false
        ? base.progressPhotosInAppEnabledRaw
        : extra.progressPhotosInAppEnabledRaw,
    referralCode: base.referralCode || extra.referralCode,
    referredByCode: base.referredByCode || extra.referredByCode || "",
    tags: Array.isArray(base.tags) && base.tags.length ? base.tags : extra.tags,
    goals: Array.isArray(base.goals) && base.goals.length ? base.goals : extra.goals,
    programLabel: base.programLabel || extra.programLabel,
    onboardingDone: base.onboardingDone ?? extra.onboardingDone,
    onboardingTotal: base.onboardingTotal ?? extra.onboardingTotal,
    onboardingPct: base.onboardingPct ?? extra.onboardingPct,
    paidOnboardingStepStatus: base.paidOnboardingStepStatus ?? extra.paidOnboardingStepStatus,
    tierStyle: tierStyle(base.tier),
  };
}

/**
 * @deprecated Seed USERS must never be served as live client profiles.
 * Always returns null — open real UUID clients via the API only.
 */
export function getUserProfile(_userId) {
  return null;
}

export const DEFAULT_REMINDERS = [
  { id: 1, text: "Morning gym session", freq: "Daily", time: "06:30" },
  { id: 2, text: "Take nutritions", freq: "After lunch", time: "13:30" },
  { id: 3, text: "Evening walk", freq: "Daily", time: "18:00" },
];

export const CLIENT_NOTIFICATIONS = {
  lastAction: { icon: "✅", text: "Marked Body Analytics complete", time: "2h ago" },
  items: [
    { icon: "🩸", text: "New blood report uploaded today — flagged markers awaiting review", time: "4h ago" },
    { icon: "📉", text: "Down 0.8 kg this week — on track", time: "1d ago" },
    { icon: "📝", text: "6/7 daily reflections logged — great consistency", time: "2d ago" },
    { icon: "💊", text: "Magnesium Glycinate running low — 2 days left", time: "3d ago" },
    { icon: "📅", text: "Reports briefing scheduled for 24 Jul", time: "5d ago" },
  ],
};

export function getTierActions(tier, ageDays = 30) {
  const t = normalizeTier(tier);
  const upTier = nextTier(t);
  const downTier = t === "Maintenance" ? "Seek to Heal" : "Seek";
  return {
    canConvert: t === "Seek" || t === "Consultancy" || t === "Seek to Heal",
    canDowngrade: canDowngradeTier(t, ageDays),
    convertLabel: `Convert to ${tierLabel(upTier)}`,
    convertTitle: t === "Seek to Heal"
      ? "Move this client into MAINTENANCE — for when every goal has been achieved"
      : t === "Consultancy"
        ? "Convert this client from PWC to HEAL"
        : "Convert this client from SEEK to HEAL when payment did not go through",
    downgradeLabel: t === "Maintenance" ? "Move down to HEAL" : "Move down to SEEK",
    downgradeTitle: t === "Maintenance"
      ? "Move this client back to HEAL — for when maintenance was entered too early"
      : t === "Seek to Heal"
        ? "Move this client back down to SEEK — ends paid coaching entitlements"
        : `Move this client back down to SEEK — allowed because the account is ${ageDays} days old`,
    upTier,
    downTier,
  };
}
