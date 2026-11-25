const AppError = require("../utils/AppError");
const {
  createNotification,
  createTargetedNotification,
} = require("../models/notificationModel");
const { updateUser } = require("../models/userModel");
const { listScopedUsers } = require("./pendingTasksService");
const {
  collectFcmTokenEntriesForAudience,
  collectFcmTokenEntriesForUsers,
} = require("../utils/fcmAudience");
const { sendPushToTokens } = require("../utils/pushNotification");

const PUSH_TITLE = "IR Wellness";
const FCM_TOKEN_INVALID_CODES = new Set([
  "messaging/registration-token-not-registered",
  "messaging/invalid-registration-token",
]);

function isAdminLike(actor) {
  return actor?.role === "admin" || actor?.role === "support";
}

function userIdOf(row) {
  return String(row?.id || row?._id || row?.userId || "").trim();
}

function isActiveUser(user) {
  return String(user?.status || "").toLowerCase() === "active";
}

async function clearInvalidTokens(entries, pushResult) {
  const tokenToUserId = new Map(
    (entries || []).map((row) => [row.token, row.userId]),
  );
  const cleared = new Set();

  for (const error of pushResult?.errors || []) {
    if (!FCM_TOKEN_INVALID_CODES.has(error?.code)) continue;
    const token = String(error.token || "").trim();
    const userId = tokenToUserId.get(token);
    if (!userId || cleared.has(userId)) continue;
    cleared.add(userId);
    try {
      await updateUser(userId, { fcm_id: null });
    } catch (err) {
      console.error(
        "[communityBroadcast] failed to clear invalid FCM token:",
        err?.message || err,
      );
    }
  }

  return cleared.size;
}

function pushSummaryMessage({ recipientCount, push, clearedInvalid }) {
  if (push?.skipped && push?.reason === "no_tokens") {
    return recipientCount
      ? `Broadcast saved for ${recipientCount} client${recipientCount === 1 ? "" : "s"} — no devices registered yet`
      : "No clients to notify";
  }
  const delivered = Number(push?.successCount) || 0;
  const failed = Number(push?.failureCount) || 0;
  if (delivered <= 0) {
    return failed
      ? `Broadcast saved, but push failed on ${failed} device${failed === 1 ? "" : "s"}`
      : "Broadcast saved — push was not sent";
  }
  let message = `Push sent to ${delivered} device${delivered === 1 ? "" : "s"}`;
  if (failed) message += ` (${failed} failed)`;
  if (clearedInvalid) {
    message += ` · cleared ${clearedInvalid} stale token${clearedInvalid === 1 ? "" : "s"}`;
  }
  return message;
}

async function fanOutTargetedNotifications({ users, message, actorId }) {
  const created = [];
  const chunkSize = 20;
  for (let i = 0; i < users.length; i += chunkSize) {
    const chunk = users.slice(i, i + chunkSize);
    const rows = await Promise.all(
      chunk.map((user) =>
        createTargetedNotification({
          userId: userIdOf(user),
          kind: "admin_broadcast",
          message,
          title: "Community message",
          actorUserId: actorId || null,
        }),
      ),
    );
    created.push(...rows);
  }
  return created;
}

/**
 * Dashboard community broadcast → in-app notification + FCM push to clients.
 * Admin/support: all active clients. Coach/AWC/trainee: scoped clients only.
 */
async function sendCommunityBroadcast({ actor, message }) {
  const body = String(message || "").trim();
  if (!body) throw new AppError("Enter a message to broadcast", 400);
  if (body.length > 1000) throw new AppError("Message cannot exceed 1000 characters", 400);

  const scopedUsers = ((await listScopedUsers(actor)) || []).filter(isActiveUser);
  const recipientCount = scopedUsers.length;
  if (!recipientCount) {
    throw new AppError("No clients to notify", 400);
  }

  const actorId = String(actor?.id || "").trim() || null;
  let notification = null;

  if (isAdminLike(actor)) {
    notification = await createNotification({
      audienceType: "users",
      message: body,
      status: "active",
      kind: "admin_broadcast",
      title: "Community message",
      actorUserId: actorId,
    });
  } else {
    const created = await fanOutTargetedNotifications({
      users: scopedUsers,
      message: body,
      actorId,
    });
    notification = created[0] || null;
  }

  const entries = isAdminLike(actor)
    ? await collectFcmTokenEntriesForAudience("users")
    : collectFcmTokenEntriesForUsers(scopedUsers);

  let push;
  if (!entries.length) {
    push = { successCount: 0, failureCount: 0, skipped: true, reason: "no_tokens", total: 0 };
  } else {
    push = await sendPushToTokens(
      entries.map((row) => row.token),
      {
        title: PUSH_TITLE,
        body,
        data: {
          notificationId: notification?.id || "",
          audienceType: isAdminLike(actor) ? "users" : "targeted",
          type: "admin_notification",
          kind: "admin_broadcast",
          referenceId: "",
          referenceType: "",
        },
      },
    );
  }

  const clearedInvalid = await clearInvalidTokens(entries, push);
  const responseMessage = pushSummaryMessage({ recipientCount, push, clearedInvalid });

  console.info(
    "[communityBroadcast]",
    JSON.stringify({
      actorId,
      role: actor?.role || null,
      recipientCount,
      devices: entries.length,
      successCount: push.successCount || 0,
      failureCount: push.failureCount || 0,
      clearedInvalid,
    }),
  );

  return {
    notification,
    push,
    recipientCount,
    deviceCount: entries.length,
    clearedInvalid,
    message: responseMessage,
  };
}

module.exports = {
  sendCommunityBroadcast,
  pushSummaryMessage,
};
