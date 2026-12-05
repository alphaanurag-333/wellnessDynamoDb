const {
  listDueCounsellingClientReminders,
  updateHealConsultancyTrack,
} = require("../models/userHealConsultancyTrackModel");
const {
  dispatchCounsellingMeetingReminderNotification,
} = require("./notificationDispatchService");

function pushFailureReason(push) {
  if (push?.skipped && push?.reason) return push.reason;
  return push?.primaryError?.code || push?.reason || "send_error";
}

/**
 * Send coach-scheduled counselling reminders that are due.
 */
async function runCounsellingMeetingReminderJob(options = {}) {
  const now = options.now || new Date().toISOString();
  const dueTracks = await listDueCounsellingClientReminders({ now });

  const results = {
    now,
    scannedDue: dueTracks.length,
    sent: 0,
    skipped: 0,
    failed: 0,
    details: [],
  };

  for (const track of dueTracks) {
    const trackId = String(track.id || "").trim();
    const userId = String(track.userId || "").trim();
    if (!trackId || !userId) {
      results.skipped += 1;
      results.details.push({ trackId, status: "skipped_invalid" });
      continue;
    }

    try {
      const { notification, push } = await dispatchCounsellingMeetingReminderNotification({
        userId,
        trackId,
        message: track.clientReminderMessage,
        scheduledAt: track.scheduledAt,
      });

      const sentAt = new Date().toISOString();
      await updateHealConsultancyTrack(trackId, { clientReminderSentAt: sentAt });

      const notificationId = notification?.id || notification?._id || null;
      const delivered = Boolean(push && !push.skipped && Number(push.successCount) > 0);
      const noDevice = Boolean(push?.skipped && push?.reason === "no_token");

      if (delivered || noDevice || push?.skipped) {
        // Inbox/notification is created even when device token is missing.
        results.sent += 1;
        results.details.push({
          trackId,
          userId,
          status: delivered ? "sent" : noDevice ? "sent_no_device" : "sent_push_skipped",
          notificationId,
          pushReason: push?.skipped ? pushFailureReason(push) : null,
        });
      } else {
        results.sent += 1;
        results.details.push({
          trackId,
          userId,
          status: "sent",
          notificationId,
        });
      }
    } catch (err) {
      results.failed += 1;
      results.details.push({
        trackId,
        userId,
        status: "failed",
        error: err?.message || String(err),
      });
    }
  }

  return results;
}

module.exports = {
  runCounsellingMeetingReminderJob,
};
