const AppError = require("../../utils/AppError");
const { getUserById } = require("../../models/userModel");
const {
  getHealConsultancyTrackById,
  normalizeTrackStatus,
  MAX_CONCERN_LENGTH,
  MAX_NOTES_LENGTH,
} = require("../../models/userHealConsultancyTrackModel");
const {
  readUserIdParam,
  loadTargetUser,
  assertCoachCanAccessUser,
  assertAssistantCanAccessUser,
  assertAdminCanAccessUser,
  assertStaffCanAccessUser,
  handleValidationError,
} = require("./reminderControllerHelpers");
const { assertHealTierUser } = require("./dietPlanControllerHelpers");
const { isEagleClientCategory } = require("../../models/userAssignmentLogic");

function readPagination(req) {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
  return { page, limit };
}

function parseConcernField(body = {}, { required = true, fallback = null } = {}) {
  const concern = body.concern ?? body.healthConcern ?? body.notes;
  const text = String(concern || "").trim() || (fallback ? String(fallback).trim() : "");
  if (!text) {
    if (!required) return null;
    throw new AppError("concern is required", 400);
  }
  if (text.length > MAX_CONCERN_LENGTH) {
    throw new AppError(`concern must be at most ${MAX_CONCERN_LENGTH} characters`, 400);
  }
  return text;
}

function parseOptionalScheduledAt(body = {}) {
  const raw = body.scheduledAt ?? body.scheduled_at ?? null;
  if (raw == null || raw === "") return null;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    throw new AppError("scheduledAt must be a valid date", 400);
  }
  return date.toISOString();
}

function parseOptionalMeetingLink(body = {}) {
  if (body.meetingLink === undefined && body.meeting_link === undefined) return null;
  return String(body.meetingLink ?? body.meeting_link ?? "").trim() || null;
}

function parseOptionalCoachNotes(body = {}) {
  if (body.coachNotes === undefined && body.coach_notes === undefined) return null;
  const notes = String(body.coachNotes ?? body.coach_notes ?? "").trim();
  if (notes.length > MAX_NOTES_LENGTH) {
    throw new AppError(`coachNotes must be at most ${MAX_NOTES_LENGTH} characters`, 400);
  }
  return notes || null;
}

function parseCreateBody(body = {}) {
  const { DEFAULT_CONCERN } = require("../../utils/counsellingPeriodHelpers");
  return {
    concern: parseConcernField(body, { required: false, fallback: DEFAULT_CONCERN }),
  };
}

function parseCoachCreateBody(body = {}) {
  const {
    DEFAULT_CONCERN,
    DEFAULT_DURATION_MINUTES,
    normalizeSlotOffers,
  } = require("../../utils/counsellingPeriodHelpers");

  const durationRaw = body.durationMinutes ?? body.duration_minutes;
  const durationMinutes =
    durationRaw == null || durationRaw === ""
      ? DEFAULT_DURATION_MINUTES
      : Math.max(15, Math.min(120, Number(durationRaw) || DEFAULT_DURATION_MINUTES));

  const rawSlots = body.slots || body.slotOffers || body.timeSlots;
  if (Array.isArray(rawSlots) && rawSlots.length) {
    let periodOffers;
    try {
      periodOffers = normalizeSlotOffers(rawSlots);
    } catch (err) {
      handleValidationError(err);
    }
    return {
      concern: parseConcernField(body, { required: false, fallback: DEFAULT_CONCERN }),
      status: "periods_offered",
      scheduledAt: null,
      durationMinutes,
      periodOffers,
      meetingLink: parseOptionalMeetingLink(body),
      coachNotes: parseOptionalCoachNotes(body),
    };
  }

  const status = body.status ?? body.consultancyStatus ?? body.consultancy_status ?? "scheduled";
  const normalized = normalizeTrackStatus(status);
  if (!normalized) throw new AppError("Invalid consultancy status", 400);

  const scheduledAt = parseOptionalScheduledAt(body);
  if (normalized === "scheduled" && !scheduledAt) {
    throw new AppError("scheduledAt is required when scheduling a meeting", 400);
  }

  return {
    concern: parseConcernField(body, { required: false, fallback: DEFAULT_CONCERN }),
    status: normalized,
    scheduledAt,
    durationMinutes,
    periodOffers: [],
    meetingLink: parseOptionalMeetingLink(body),
    coachNotes: parseOptionalCoachNotes(body),
  };
}

function parseStatusUpdateBody(body = {}) {
  const updates = {};
  const status = body.status ?? body.consultancyStatus ?? body.consultancy_status;
  if (status != null) {
    const normalized = normalizeTrackStatus(status);
    if (!normalized) throw new AppError("Invalid consultancy status", 400);
    updates.status = normalized;
  }

  if (body.scheduledAt !== undefined || body.scheduled_at !== undefined) {
    const raw = body.scheduledAt ?? body.scheduled_at ?? null;
    if (raw == null || raw === "") {
      updates.scheduledAt = null;
    } else {
      const date = new Date(raw);
      if (Number.isNaN(date.getTime())) {
        throw new AppError("scheduledAt must be a valid date", 400);
      }
      updates.scheduledAt = date.toISOString();
    }
  }
  if (body.meetingLink !== undefined || body.meeting_link !== undefined) {
    const link = String(body.meetingLink ?? body.meeting_link ?? "").trim() || null;
    updates.meetingLink = link;
    // Keep user-facing join URL in sync so the client app shows the same link.
    if (link) {
      updates.zoomJoinUrl = link;
    }
  }
  if (body.coachNotes !== undefined || body.coach_notes !== undefined) {
    const notes = String(body.coachNotes ?? body.coach_notes ?? "").trim();
    if (notes.length > MAX_NOTES_LENGTH) {
      throw new AppError(`coachNotes must be at most ${MAX_NOTES_LENGTH} characters`, 400);
    }
    updates.coachNotes = notes || null;
  }

  if (!Object.keys(updates).length) {
    throw new AppError("At least one field is required for update", 400);
  }

  return updates;
}

async function loadHealUser(userId) {
  const user = await loadTargetUser(userId);
  // Eagle clients may book counselling sessions even when not on Heal tier.
  if (!isEagleClientCategory(user?.clientCategory)) {
    assertHealTierUser(user);
  }
  return user;
}

async function loadTrackForUser(trackId, userId) {
  const track = await getHealConsultancyTrackById(trackId);
  if (!track || String(track.userId) !== String(userId)) {
    throw new AppError("Consultancy track not found", 404);
  }
  return track;
}

function resolveCoachHierarchy(user) {
  const parentCoachId = String(user.parentCoachId || "").trim();
  if (!parentCoachId) {
    throw new AppError("User does not have an assigned coach hierarchy", 400);
  }
  return {
    parentCoachId,
    assignedCoachId: user.assignedCoachId ? String(user.assignedCoachId) : null,
    assignedCoachType: user.assignedCoachType ? String(user.assignedCoachType) : null,
  };
}

function parseOfferPeriodsBody(body = {}) {
  const {
    DEFAULT_DURATION_MINUTES,
    normalizePeriodOffers,
    normalizeSlotOffers,
  } = require("../../utils/counsellingPeriodHelpers");

  const durationRaw = body.durationMinutes ?? body.duration_minutes;
  const durationMinutes =
    durationRaw == null || durationRaw === ""
      ? undefined
      : Math.max(15, Math.min(120, Number(durationRaw) || DEFAULT_DURATION_MINUTES));

  const rawSlots = body.slots || body.slotOffers || body.timeSlots;
  if (Array.isArray(rawSlots) && rawSlots.length) {
    let offers;
    try {
      offers = normalizeSlotOffers(rawSlots);
    } catch (err) {
      handleValidationError(err);
    }
    const notesRaw = body.coachNotes ?? body.coach_notes;
    const coachNotes = notesRaw === undefined ? undefined : parseOptionalCoachNotes(body);
    return { offers, coachNotes, durationMinutes };
  }

  const raw = body.offers || body.periodOffers || body.availability;
  let offers;
  try {
    offers = normalizePeriodOffers(raw);
  } catch (err) {
    handleValidationError(err);
  }
  const notesRaw = body.coachNotes ?? body.coach_notes;
  const coachNotes = notesRaw === undefined ? undefined : parseOptionalCoachNotes(body);
  return { offers, coachNotes, durationMinutes };
}

function parseSelectPeriodBody(body = {}) {
  const offerId = String(body.offerId || body.selectedOfferId || "").trim();
  if (!offerId) throw new AppError("offerId is required", 400);
  return { offerId };
}

function parseConfirmTimeBody(body = {}) {
  const { DEFAULT_DURATION_MINUTES } = require("../../utils/counsellingPeriodHelpers");
  const scheduledAt = parseOptionalScheduledAt(body);
  if (!scheduledAt) throw new AppError("scheduledAt is required", 400);
  return {
    scheduledAt,
    durationMinutes: Math.max(15, Number(body.durationMinutes) || DEFAULT_DURATION_MINUTES),
  };
}

function parseScheduleClientReminderBody(body = {}, { scheduledAt } = {}) {
  const {
    MAX_REMINDER_MESSAGE_LENGTH,
  } = require("../../models/userHealConsultancyTrackModel");

  const meetingAt = scheduledAt ? new Date(scheduledAt) : null;
  if (!meetingAt || Number.isNaN(meetingAt.getTime())) {
    throw new AppError("Session must have a scheduled time before setting a reminder", 400);
  }

  const messageRaw = body.message ?? body.clientReminderMessage ?? body.reminderMessage;
  let clientReminderMessage = null;
  if (messageRaw != null && String(messageRaw).trim()) {
    clientReminderMessage = String(messageRaw).trim();
    if (clientReminderMessage.length > MAX_REMINDER_MESSAGE_LENGTH) {
      throw new AppError(
        `message must be at most ${MAX_REMINDER_MESSAGE_LENGTH} characters`,
        400,
      );
    }
  }

  const offsetRaw = body.offsetMinutes ?? body.minutesBefore ?? body.clientReminderOffsetMinutes;
  const remindAtRaw = body.remindAt ?? body.reminderAt ?? body.clientReminderAt;

  let clientReminderAt = null;
  let clientReminderOffsetMinutes = null;

  if (offsetRaw != null && offsetRaw !== "") {
    const offsetMinutes = Math.round(Number(offsetRaw));
    if (!Number.isFinite(offsetMinutes) || offsetMinutes < 1 || offsetMinutes > 7 * 24 * 60) {
      throw new AppError("offsetMinutes must be between 1 and 10080 (7 days)", 400);
    }
    clientReminderOffsetMinutes = offsetMinutes;
    clientReminderAt = new Date(meetingAt.getTime() - offsetMinutes * 60 * 1000).toISOString();
  } else if (remindAtRaw != null && remindAtRaw !== "") {
    const remindAt = new Date(remindAtRaw);
    if (Number.isNaN(remindAt.getTime())) {
      throw new AppError("remindAt must be a valid date", 400);
    }
    clientReminderAt = remindAt.toISOString();
    clientReminderOffsetMinutes = Math.max(
      1,
      Math.round((meetingAt.getTime() - remindAt.getTime()) / 60000),
    );
  } else {
    throw new AppError("Provide offsetMinutes or remindAt for the client reminder", 400);
  }

  const remindMs = new Date(clientReminderAt).getTime();
  if (remindMs <= Date.now()) {
    throw new AppError("Reminder time must be in the future", 400);
  }
  if (remindMs >= meetingAt.getTime()) {
    throw new AppError("Reminder time must be before the meeting start", 400);
  }

  return {
    clientReminderAt,
    clientReminderOffsetMinutes,
    clientReminderMessage,
    clientReminderSentAt: null,
  };
}

module.exports = {
  readUserIdParam,
  readPagination,
  parseCreateBody,
  parseCoachCreateBody,
  parseStatusUpdateBody,
  parseOfferPeriodsBody,
  parseSelectPeriodBody,
  parseConfirmTimeBody,
  parseScheduleClientReminderBody,
  loadHealUser,
  loadTrackForUser,
  resolveCoachHierarchy,
  assertCoachCanAccessUser,
  assertAssistantCanAccessUser,
  assertAdminCanAccessUser,
  assertStaffCanAccessUser,
  handleValidationError,
  assertHealTierUser,
};
