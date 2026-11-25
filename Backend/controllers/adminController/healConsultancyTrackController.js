const AppError = require("../../utils/AppError");
const { asyncHandler } = require("../../utils/asyncHandler");
const {
  assertStaffCanMutate,
  resolveStaffActor,
  getStaffScopeCoachId,
  listStaffClientIdSet,
} = require("../staffAccess");
const { getUserById } = require("../../models/userModel");
const {
  createHealConsultancyTrack,
  deleteHealConsultancyTrack,
  listHealConsultancyTracksByUserId,
  listHealConsultancyTracksByParentCoachId,
  findActiveHealConsultancyTrackByUserId,
  findScheduledHealConsultancyTrackByUserId,
  updateHealConsultancyTrack,
  toPublicHealConsultancyTrack,
  resolveRequestedSlots,
  mirrorRequestedSlots,
} = require("../../models/userHealConsultancyTrackModel");
const {
  readUserIdParam,
  readPagination,
  parseCoachCreateBody,
  parseStatusUpdateBody,
  parseOfferPeriodsBody,
  parseConfirmTimeBody,
  parseScheduleClientReminderBody,
  loadHealUser,
  loadTrackForUser,
  resolveCoachHierarchy,
  assertCoachCanAccessUser,
  assertStaffCanAccessUser,
  handleValidationError,
} = require("../helpers/healConsultancyTrackControllerHelpers");
const { isScheduledAtInWindow } = require("../../utils/counsellingPeriodHelpers");
const { loadCoachMeetingSnapshot } = require("../../services/wellnessPrescriptionReviewService");
const {
  pickRequestedSlot,
  durationFromRange,
} = require("../../utils/requestedSlotsHelpers");
const { createZoomForMeeting } = require("../../services/onboardingMeetingService");
const { notifyClientProfileFromReq } = require("../../services/clientProfileRealtime");

function emitCounsellingChange(req, userId, action, meta) {
  notifyClientProfileFromReq(req, userId, "counselling", action, meta);
}
const {
  dispatchCounsellingPeriodsOfferedNotificationAsync,
  dispatchCounsellingScheduledNotificationAsync,
  dispatchCounsellingCancelledNotificationAsync,
  dispatchCounsellingRequestDeclinedNotificationAsync,
} = require("../../services/notificationDispatchService");

function shouldNotifyCounsellingCancellation(previousStatus) {
  const status = String(previousStatus || "").toLowerCase().trim();
  return Boolean(status) && status !== "cancelled" && status !== "completed";
}

const CALENDAR_TRACK_STATUSES = new Set([
  "scheduled",
  "periods_offered",
  "period_selected",
  "time_requested",
]);

async function withCounsellingTrackUserNames(tracks) {
  const ids = [...new Set((tracks || []).map((item) => item.userId).filter(Boolean))];
  const names = {};
  await Promise.all(
    ids.map(async (id) => {
      try {
        const user = await getUserById(id);
        names[id] = user?.name || user?.fullName || "";
      } catch {
        names[id] = "";
      }
    }),
  );
  return (tracks || []).map((item) => ({
    ...toPublicHealConsultancyTrack(item),
    userName: names[item.userId] || item.userId,
  }));
}

exports.listStaffCalendarHealConsultancyTracksController = asyncHandler(async (req, res) => {
  resolveStaffActor(req);
  const coachId = getStaffScopeCoachId(req) || resolveStaffActor(req).id;
  const [data, rosterUserIds] = await Promise.all([
    listHealConsultancyTracksByParentCoachId(coachId, {
      page: req.query.page,
      limit: req.query.limit || 200,
    }),
    listStaffClientIdSet(req),
  ]);
  const items = (data.items || []).filter((track) => {
    if (!CALENDAR_TRACK_STATUSES.has(String(track.status || "").toLowerCase())) return false;
    // Roster intersection: hide clients that no longer belong to this staff scope
    // (reassigned / other coach), even if track.parentCoachId is stale.
    if (!rosterUserIds) return true;
    return rosterUserIds.has(String(track.userId || "").trim());
  });
  return res.status(200).json({
    status: true,
    message: "Calendar counselling sessions fetched",
    tracks: await withCounsellingTrackUserNames(items),
    pagination: data.pagination,
  });
});

exports.listCoachHealConsultancyTracksController = asyncHandler(async (req, res) => {
  const coachId = req.auth?.sub || req.user?.id;
  if (!coachId) throw new AppError("Unauthorized", 401);

  const userId = readUserIdParam(req);
  const user = await loadHealUser(userId);
  await assertStaffCanAccessUser(req, user);

  const { page, limit } = readPagination(req);
  const status = req.query.status || req.query.consultancyStatus || null;
  const result = await listHealConsultancyTracksByUserId(userId, { page, limit, status });
  const active = await findActiveHealConsultancyTrackByUserId(userId);
  const scheduled = await findScheduledHealConsultancyTrackByUserId(userId);
  let coachMeetings = [];
  let lastReviewedAt = null;
  try {
    const snapshot = await loadCoachMeetingSnapshot(userId, user);
    coachMeetings = snapshot.meetings;
    lastReviewedAt = snapshot.lastReviewedAt;
  } catch (err) {
    console.error("[heal consultancy] coach meetings failed", err?.message || err);
  }

  return res.status(200).json({
    status: true,
    message: "Consultancy tracks fetched",
    data: {
      tracks: result.items.map(toPublicHealConsultancyTrack),
      activeTrack: toPublicHealConsultancyTrack(active),
      scheduledTrack: toPublicHealConsultancyTrack(scheduled),
      pagination: result.pagination,
      coachMeetings,
      lastReviewedAt,
    },
  });
});

exports.createCoachHealConsultancyTrackController = asyncHandler(async (req, res) => {
  const coachId = req.auth?.sub || req.user?.id;
  if (!coachId) throw new AppError("Unauthorized", 401);

  const userId = readUserIdParam(req);
  const user = await loadHealUser(userId);
  await assertStaffCanAccessUser(req, user);

  const active = await findActiveHealConsultancyTrackByUserId(userId);
  if (active) {
    throw new AppError("Client already has an open counselling request", 409);
  }
  const scheduled = await findScheduledHealConsultancyTrackByUserId(userId);
  if (scheduled) {
    throw new AppError("Client already has a scheduled counselling session", 409);
  }

  const body = parseCoachCreateBody(req.body || {});
  const hierarchy = resolveCoachHierarchy(user);

  const createPayload = {
    userId,
    parentCoachId: hierarchy.parentCoachId,
    assignedCoachId: hierarchy.assignedCoachId,
    assignedCoachType: hierarchy.assignedCoachType,
    concern: body.concern,
    status: body.status,
    scheduledAt: body.scheduledAt,
    meetingLink: body.meetingLink,
    coachNotes: body.coachNotes,
    durationMinutes: body.durationMinutes,
    periodOffers: Array.isArray(body.periodOffers) ? body.periodOffers : [],
    statusUpdatedByRole: req.auth?.role || "wellness_coach",
    statusUpdatedById: coachId,
    initiatedByRole: (() => {
      const role = String(req.auth?.role || "").trim().toLowerCase();
      if (role === "admin") return "admin";
      if (role === "assistant_wellness_coach") return "assistant_wellness_coach";
      if (role === "trainee") return "trainee";
      return "coach";
    })(),
  };

  const offeringSlots = body.status === "periods_offered" && createPayload.periodOffers.length > 0;

  if (body.status === "scheduled") {
    if (new Date(body.scheduledAt).getTime() <= Date.now()) {
      throw new AppError("scheduledAt must be in the future", 400);
    }

    let zoom;
    try {
      zoom = await createZoomForMeeting({
        stepKey: "counselling",
        userName: user?.name,
        startAt: body.scheduledAt,
        durationMinutes: body.durationMinutes,
      });
    } catch (err) {
      throw new AppError(err.message || "Failed to create Zoom meeting", 502);
    }

    createPayload.meetingLink = zoom.zoomJoinUrl;
    createPayload.zoomMeetingId = zoom.zoomMeetingId;
    createPayload.zoomJoinUrl = zoom.zoomJoinUrl;
    createPayload.zoomStartUrl = zoom.zoomStartUrl;
    createPayload.confirmedAt = new Date().toISOString();
  }

  let track;
  try {
    track = await createHealConsultancyTrack(createPayload);
  } catch (err) {
    handleValidationError(err);
  }

  if (body.status === "scheduled") {
    dispatchCounsellingScheduledNotificationAsync({
      userId,
      trackId: track.id,
    });
  } else if (offeringSlots) {
    dispatchCounsellingPeriodsOfferedNotificationAsync({
      userId,
      trackId: track.id,
    });
  }

  emitCounsellingChange(req, userId, "counselling.trackCreated", {
    trackId: track?.id,
    status: body.status,
  });

  return res.status(201).json({
    status: true,
    message: offeringSlots
      ? "Availability shared with client"
      : body.status === "scheduled"
        ? "Counselling session scheduled"
        : "Consultancy track created",
    data: { track: toPublicHealConsultancyTrack(track) },
  });
});

exports.updateCoachHealConsultancyTrackController = asyncHandler(async (req, res) => {
  const coachId = req.auth?.sub || req.user?.id;
  if (!coachId) throw new AppError("Unauthorized", 401);

  const userId = readUserIdParam(req);
  const trackId = String(req.params.trackId || "").trim();
  const user = await loadHealUser(userId);
  await assertStaffCanAccessUser(req, user);
  const existing = await loadTrackForUser(trackId, userId);

  const updates = parseStatusUpdateBody(req.body || {});
  let track;
  try {
    track = await updateHealConsultancyTrack(trackId, {
      ...updates,
      statusUpdatedByRole: "wellness_coach",
      statusUpdatedById: coachId,
    });
  } catch (err) {
    if (err?.name === "ConditionalCheckFailedException") {
      throw new AppError("Consultancy track not found", 404);
    }
    handleValidationError(err);
  }

  if (updates.status === "cancelled" && shouldNotifyCounsellingCancellation(existing.status)) {
    dispatchCounsellingCancelledNotificationAsync({
      userId,
      trackId,
    });
  }

  emitCounsellingChange(req, userId, "counselling.trackUpdated", {
    trackId,
    status: track?.status,
  });

  return res.status(200).json({
    status: true,
    message: "Consultancy track updated",
    data: { track: toPublicHealConsultancyTrack(track) },
  });
});

exports.deleteCoachHealConsultancyTrackController = asyncHandler(async (req, res) => {
  const coachId = req.auth?.sub || req.user?.id;
  if (!coachId) throw new AppError("Unauthorized", 401);

  const userId = readUserIdParam(req);
  const trackId = String(req.params.trackId || "").trim();
  const user = await loadHealUser(userId);
  await assertStaffCanAccessUser(req, user);
  const existing = await loadTrackForUser(trackId, userId);

  try {
    await deleteHealConsultancyTrack(trackId);
  } catch (err) {
    if (err?.name === "ConditionalCheckFailedException") {
      throw new AppError("Consultancy track not found", 404);
    }
    throw err;
  }

  if (shouldNotifyCounsellingCancellation(existing.status)) {
    dispatchCounsellingCancelledNotificationAsync({
      userId,
      trackId,
    });
  }

  emitCounsellingChange(req, userId, "counselling.trackDeleted", {
    trackId,
    status: existing?.status,
  });

  return res.status(200).json({
    status: true,
    message: "Consultancy track deleted",
  });
});

exports.offerCoachHealConsultancyPeriodsController = asyncHandler(async (req, res) => {
  const coachId = req.auth?.sub || req.user?.id;
  if (!coachId) throw new AppError("Unauthorized", 401);

  const userId = readUserIdParam(req);
  const trackId = String(req.params.trackId || "").trim();
  const user = await loadHealUser(userId);
  await assertStaffCanAccessUser(req, user);
  const track = await loadTrackForUser(trackId, userId);

  if (
    track.status !== "requested" &&
    track.status !== "periods_offered" &&
    track.status !== "time_requested"
  ) {
    throw new AppError("Availability can only be offered on an open request", 400);
  }

  const { offers, coachNotes, durationMinutes } = parseOfferPeriodsBody(req.body || {});
  const updates = {
    status: "periods_offered",
    periodOffers: offers,
    selectedOfferId: null,
    selectedPeriod: null,
    selectedDate: null,
    ...mirrorRequestedSlots([]),
    statusUpdatedByRole: req.auth?.role || "wellness_coach",
    statusUpdatedById: coachId,
  };
  if (coachNotes !== undefined) updates.coachNotes = coachNotes;
  if (durationMinutes != null) updates.durationMinutes = durationMinutes;

  let updated;
  try {
    updated = await updateHealConsultancyTrack(trackId, updates);
  } catch (err) {
    handleValidationError(err);
  }

  dispatchCounsellingPeriodsOfferedNotificationAsync({
    userId,
    trackId,
  });

  emitCounsellingChange(req, userId, "counselling.periodsOffered", {
    trackId,
    status: updated?.status,
  });

  return res.status(200).json({
    status: true,
    message: "Availability shared with client",
    data: { track: toPublicHealConsultancyTrack(updated) },
  });
});

exports.confirmCoachHealConsultancyTimeController = asyncHandler(async (req, res) => {
  const coachId = req.auth?.sub || req.user?.id;
  if (!coachId) throw new AppError("Unauthorized", 401);

  const userId = readUserIdParam(req);
  const trackId = String(req.params.trackId || "").trim();
  const user = await loadHealUser(userId);
  await assertStaffCanAccessUser(req, user);
  const track = await loadTrackForUser(trackId, userId);

  if (track.status !== "period_selected") {
    throw new AppError("A time period must be selected before confirming a fixed time", 400);
  }
  if (!track.selectedDate || !track.selectedPeriod) {
    throw new AppError("Selected period is missing on this request", 400);
  }

  const { scheduledAt, durationMinutes } = parseConfirmTimeBody(req.body || {});
  if (new Date(scheduledAt).getTime() <= Date.now()) {
    throw new AppError("scheduledAt must be in the future", 400);
  }
  const selectedOffer =
    (track.periodOffers || []).find((row) => String(row.id) === String(track.selectedOfferId)) || null;
  if (!isScheduledAtInWindow(scheduledAt, track.selectedDate, track.selectedPeriod, durationMinutes, selectedOffer)) {
    throw new AppError("scheduledAt must fall within the selected time period", 400);
  }

  let zoom;
  try {
    zoom = await createZoomForMeeting({
      stepKey: "counselling",
      userName: user?.name,
      startAt: scheduledAt,
      durationMinutes,
    });
  } catch (err) {
    throw new AppError(err.message || "Failed to create Zoom meeting", 502);
  }

  let updated;
  try {
    updated = await updateHealConsultancyTrack(trackId, {
      status: "scheduled",
      scheduledAt,
      durationMinutes,
      meetingLink: zoom.zoomJoinUrl,
      zoomMeetingId: zoom.zoomMeetingId,
      zoomJoinUrl: zoom.zoomJoinUrl,
      zoomStartUrl: zoom.zoomStartUrl,
      confirmedAt: new Date().toISOString(),
      statusUpdatedByRole: req.auth?.role || "wellness_coach",
      statusUpdatedById: coachId,
    });
  } catch (err) {
    handleValidationError(err);
  }

  dispatchCounsellingScheduledNotificationAsync({
    userId,
    trackId,
  });

  emitCounsellingChange(req, userId, "counselling.timeConfirmed", {
    trackId,
    status: updated?.status,
  });

  return res.status(200).json({
    status: true,
    message: "Counselling time confirmed",
    data: { track: toPublicHealConsultancyTrack(updated) },
  });
});

exports.acceptCoachHealConsultancyRequestController = asyncHandler(async (req, res) => {
  const coachId = req.auth?.sub || req.user?.id;
  if (!coachId) throw new AppError("Unauthorized", 401);

  const userId = readUserIdParam(req);
  const trackId = String(req.params.trackId || "").trim();
  const user = await loadHealUser(userId);
  await assertStaffCanAccessUser(req, user);
  const track = await loadTrackForUser(trackId, userId);

  if (track.status !== "time_requested") {
    throw new AppError("This request does not have a pending time request", 400);
  }

  const requestedSlots = resolveRequestedSlots(track);
  if (!requestedSlots.length) {
    throw new AppError("Requested time is missing", 400);
  }

  const chosen = pickRequestedSlot(requestedSlots, req.body || {});
  if (!chosen) {
    throw new AppError(
      requestedSlots.length > 1
        ? "requestedSlotId is required when multiple times were requested"
        : "Requested time is missing",
      400,
    );
  }

  if (new Date(chosen.startAt).getTime() <= Date.now()) {
    throw new AppError("Requested time must be in the future", 400);
  }

  const scheduledAt = chosen.startAt;
  const durationMinutes = durationFromRange(
    chosen.startAt,
    chosen.endAt,
    track.durationMinutes || 45,
  );

  let zoom;
  try {
    zoom = await createZoomForMeeting({
      stepKey: "counselling",
      userName: user?.name,
      startAt: scheduledAt,
      durationMinutes,
    });
  } catch (err) {
    throw new AppError(err.message || "Failed to create Zoom meeting", 502);
  }

  let updated;
  try {
    updated = await updateHealConsultancyTrack(trackId, {
      status: "scheduled",
      scheduledAt,
      durationMinutes,
      meetingLink: zoom.zoomJoinUrl,
      zoomMeetingId: zoom.zoomMeetingId,
      zoomJoinUrl: zoom.zoomJoinUrl,
      zoomStartUrl: zoom.zoomStartUrl,
      confirmedAt: new Date().toISOString(),
      selectedOfferId: null,
      selectedPeriod: null,
      selectedDate: null,
      ...mirrorRequestedSlots([]),
      statusUpdatedByRole: req.auth?.role || "wellness_coach",
      statusUpdatedById: coachId,
    });
  } catch (err) {
    handleValidationError(err);
  }

  dispatchCounsellingScheduledNotificationAsync({
    userId,
    trackId,
  });

  emitCounsellingChange(req, userId, "counselling.requestAccepted", {
    trackId,
    status: updated?.status,
  });

  return res.status(200).json({
    status: true,
    message: "Requested time accepted",
    data: { track: toPublicHealConsultancyTrack(updated) },
  });
});

exports.rejectCoachHealConsultancyRequestController = asyncHandler(async (req, res) => {
  const coachId = req.auth?.sub || req.user?.id;
  if (!coachId) throw new AppError("Unauthorized", 401);

  const userId = readUserIdParam(req);
  const trackId = String(req.params.trackId || "").trim();
  const user = await loadHealUser(userId);
  await assertStaffCanAccessUser(req, user);
  const track = await loadTrackForUser(trackId, userId);

  if (track.status !== "time_requested") {
    throw new AppError("This request does not have a pending time request", 400);
  }

  let updated;
  try {
    updated = await updateHealConsultancyTrack(trackId, {
      status: "periods_offered",
      ...mirrorRequestedSlots([]),
      statusUpdatedByRole: req.auth?.role || "wellness_coach",
      statusUpdatedById: coachId,
    });
  } catch (err) {
    handleValidationError(err);
  }

  emitCounsellingChange(req, userId, "counselling.requestRejected", {
    trackId,
    status: updated?.status,
  });

  return res.status(200).json({
    status: true,
    message: "Time request rejected. Existing periods remain available.",
    data: { track: toPublicHealConsultancyTrack(updated) },
  });
});

exports.rejectCoachHealConsultancyIntakeController = asyncHandler(async (req, res) => {
  const coachId = req.auth?.sub || req.user?.id;
  if (!coachId) throw new AppError("Unauthorized", 401);

  const userId = readUserIdParam(req);
  const trackId = String(req.params.trackId || "").trim();
  const user = await loadHealUser(userId);
  await assertStaffCanAccessUser(req, user);
  const track = await loadTrackForUser(trackId, userId);

  if (track.status !== "requested") {
    throw new AppError("This request is not a pending client counselling request", 400);
  }

  let updated;
  try {
    updated = await updateHealConsultancyTrack(trackId, {
      status: "cancelled",
      statusUpdatedByRole: req.auth?.role || "wellness_coach",
      statusUpdatedById: coachId,
    });
  } catch (err) {
    handleValidationError(err);
  }

  dispatchCounsellingRequestDeclinedNotificationAsync({
    userId,
    trackId,
  });

  emitCounsellingChange(req, userId, "counselling.intakeRejected", {
    trackId,
    status: updated?.status,
  });

  return res.status(200).json({
    status: true,
    message: "Counselling request declined",
    data: { track: toPublicHealConsultancyTrack(updated) },
  });
});

exports.scheduleCoachHealConsultancyClientReminderController = asyncHandler(async (req, res) => {
  const coachId = req.auth?.sub || req.user?.id;
  if (!coachId) throw new AppError("Unauthorized", 401);

  const userId = readUserIdParam(req);
  const trackId = String(req.params.trackId || "").trim();
  const user = await loadHealUser(userId);
  await assertStaffCanAccessUser(req, user);
  const track = await loadTrackForUser(trackId, userId);

  if (track.status !== "scheduled") {
    throw new AppError("Client reminder can only be set on a confirmed scheduled session", 400);
  }
  if (!track.scheduledAt) {
    throw new AppError("Session is missing a scheduled time", 400);
  }

  const reminder = parseScheduleClientReminderBody(req.body || {}, {
    scheduledAt: track.scheduledAt,
  });

  let updated;
  try {
    updated = await updateHealConsultancyTrack(trackId, {
      ...reminder,
      statusUpdatedByRole: req.auth?.role || "wellness_coach",
      statusUpdatedById: coachId,
    });
  } catch (err) {
    handleValidationError(err);
  }

  emitCounsellingChange(req, userId, "counselling.reminderScheduled", {
    trackId,
    clientReminderAt: updated?.clientReminderAt,
  });

  return res.status(200).json({
    status: true,
    message: "Client reminder scheduled",
    data: { track: toPublicHealConsultancyTrack(updated) },
  });
});

exports.clearCoachHealConsultancyClientReminderController = asyncHandler(async (req, res) => {
  const coachId = req.auth?.sub || req.user?.id;
  if (!coachId) throw new AppError("Unauthorized", 401);

  const userId = readUserIdParam(req);
  const trackId = String(req.params.trackId || "").trim();
  const user = await loadHealUser(userId);
  await assertStaffCanAccessUser(req, user);
  await loadTrackForUser(trackId, userId);

  let updated;
  try {
    updated = await updateHealConsultancyTrack(trackId, {
      clientReminderAt: null,
      clientReminderMessage: null,
      clientReminderOffsetMinutes: null,
      clientReminderSentAt: null,
      statusUpdatedByRole: req.auth?.role || "wellness_coach",
      statusUpdatedById: coachId,
    });
  } catch (err) {
    handleValidationError(err);
  }

  emitCounsellingChange(req, userId, "counselling.reminderCleared", { trackId });

  return res.status(200).json({
    status: true,
    message: "Client reminder cleared",
    data: { track: toPublicHealConsultancyTrack(updated) },
  });
});

