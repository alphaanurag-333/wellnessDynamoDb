const AppError = require("../../utils/AppError");
const { resolveStaffActor } = require("../staffAccess");
const { asyncHandler } = require("../../utils/asyncHandler");
const {
  createReminder,
  updateReminder,
  deleteReminder,
  listRemindersByUserId,
  toggleReminderActive,
} = require("../../models/reminderModel");
const {
  dispatchCoachReminderNotification,
  dispatchCoachInstantReminderNotification,
} = require("../../services/notificationDispatchService");

const INSTANT_REMINDER_MESSAGE_MAX = 200;
const {
  readUserIdParam,
  readReminderIdParam,
  parseReminderBody,
  handleValidationError,
  loadTargetUser,
  assertCoachCanAccessUser,
  assertStaffCanAccessUser,
  loadReminderForUser,
} = require("../helpers/reminderControllerHelpers");
const { notifyClientProfileFromReq } = require("../../services/clientProfileRealtime");

exports.listCoachUserRemindersController = asyncHandler(async (req, res) => {
  const actingCoachId = req.auth?.sub;
  if (!actingCoachId) throw new AppError("Unauthorized", 401);

  const userId = readUserIdParam(req);
  const user = await loadTargetUser(userId);
  await assertStaffCanAccessUser(req, user);

  const reminders = await listRemindersByUserId(userId);

  return res.status(200).json({
    status: true,
    message: "Reminders fetched successfully",
    reminders,
  });
});

exports.createCoachUserReminderController = asyncHandler(async (req, res) => {
  const actingCoachId = req.auth?.sub;
  if (!actingCoachId) throw new AppError("Unauthorized", 401);

  const userId = readUserIdParam(req);
  const user = await loadTargetUser(userId);
  await assertStaffCanAccessUser(req, user);

  const payload = parseReminderBody(req.body);
  const createdByRole =
    String(req.auth?.role || "").toLowerCase() === "assistant_wellness_coach"
      ? "assistant_wellness_coach"
      : "wellness_coach";

  let reminder;
  try {
    reminder = await createReminder({
      userId,
      ...payload,
      createdByRole,
      createdById: actingCoachId,
    });
  } catch (err) {
    handleValidationError(err);
  }

  const coach = { id: actingCoachId, name: resolveStaffActor(req).displayName };
  dispatchCoachReminderNotification({
    userId,
    reminderId: reminder?.id,
    coachName: coach?.name,
    reminderName: reminder?.name,
    actorUserId: actingCoachId,
  }).catch((err) => {
    console.error("Coach reminder notification failed:", err?.message || err);
  });

  notifyClientProfileFromReq(req, userId, "glance", "reminder.created", { reminderId: reminder?.id });

  return res.status(201).json({
    status: true,
    message: "Reminder created successfully",
    reminder,
  });
});

exports.sendCoachUserInstantReminderController = asyncHandler(async (req, res) => {
  const actingCoachId = req.auth?.sub;
  if (!actingCoachId) throw new AppError("Unauthorized", 401);

  const userId = readUserIdParam(req);
  const user = await loadTargetUser(userId);
  await assertStaffCanAccessUser(req, user);

  const message = String(req.body?.message || "").trim();
  if (!message) throw new AppError("message is required", 400);
  if (message.length > INSTANT_REMINDER_MESSAGE_MAX) {
    throw new AppError(`message must be at most ${INSTANT_REMINDER_MESSAGE_MAX} characters`, 400);
  }

  const coach = resolveStaffActor(req);
  const { notification, push } = await dispatchCoachInstantReminderNotification({
    userId,
    message,
    coachName: coach.displayName,
    actorUserId: actingCoachId,
  });

  const delivered = Boolean(push && !push.skipped && Number(push.successCount) > 0);
  const noDevice = Boolean(push?.skipped && push?.reason === "no_token");

  return res.status(200).json({
    status: true,
    message: delivered
      ? "Push sent to the client"
      : noDevice
        ? "Saved in the app inbox, but this user has no push device registered"
        : "Saved in the app inbox",
    notificationId: notification?.id || null,
    push: {
      delivered,
      skipped: Boolean(push?.skipped),
      reason: push?.reason || null,
      successCount: Number(push?.successCount) || 0,
      failureCount: Number(push?.failureCount) || 0,
    },
  });
});

exports.updateCoachUserReminderController = asyncHandler(async (req, res) => {
  const actingCoachId = req.auth?.sub;
  if (!actingCoachId) throw new AppError("Unauthorized", 401);

  const userId = readUserIdParam(req);
  const reminderId = readReminderIdParam(req);
  const user = await loadTargetUser(userId);
  await assertStaffCanAccessUser(req, user);
  await loadReminderForUser(reminderId, userId);

  const updates = parseReminderBody(req.body, { partial: true });
  if (Object.keys(updates).length === 0) {
    throw new AppError("At least one field is required for update", 400);
  }

  let reminder;
  try {
    reminder = await updateReminder(reminderId, updates);
  } catch (err) {
    if (err?.name === "ConditionalCheckFailedException") {
      throw new AppError("Reminder not found", 404);
    }
    handleValidationError(err);
  }

  notifyClientProfileFromReq(req, userId, "glance", "reminder.updated", { reminderId });

  return res.status(200).json({
    status: true,
    message: "Reminder updated successfully",
    reminder,
  });
});

exports.toggleCoachUserReminderController = asyncHandler(async (req, res) => {
  const actingCoachId = req.auth?.sub;
  if (!actingCoachId) throw new AppError("Unauthorized", 401);

  const userId = readUserIdParam(req);
  const reminderId = readReminderIdParam(req);
  const user = await loadTargetUser(userId);
  await assertStaffCanAccessUser(req, user);
  const current = await loadReminderForUser(reminderId, userId);

  const nextActive =
    req.body?.isActive !== undefined ? Boolean(req.body.isActive) : !Boolean(current.isActive);

  let reminder;
  try {
    reminder = await toggleReminderActive(reminderId, nextActive);
  } catch (err) {
    if (err?.name === "ConditionalCheckFailedException") {
      throw new AppError("Reminder not found", 404);
    }
    handleValidationError(err);
  }

  notifyClientProfileFromReq(req, userId, "glance", "reminder.toggled", { reminderId });

  return res.status(200).json({
    status: true,
    message: "Reminder status updated",
    reminder,
  });
});

exports.deleteCoachUserReminderController = asyncHandler(async (req, res) => {
  const actingCoachId = req.auth?.sub;
  if (!actingCoachId) throw new AppError("Unauthorized", 401);

  const userId = readUserIdParam(req);
  const reminderId = readReminderIdParam(req);
  const user = await loadTargetUser(userId);
  await assertStaffCanAccessUser(req, user);
  await loadReminderForUser(reminderId, userId);

  try {
    await deleteReminder(reminderId);
  } catch (err) {
    if (err?.name === "ConditionalCheckFailedException") {
      throw new AppError("Reminder not found", 404);
    }
    throw err;
  }

  notifyClientProfileFromReq(req, userId, "glance", "reminder.deleted", { reminderId });

  return res.status(200).json({
    status: true,
    message: "Reminder deleted successfully",
  });
});
