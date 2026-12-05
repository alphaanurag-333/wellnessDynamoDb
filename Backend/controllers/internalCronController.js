const { asyncHandler } = require("../utils/asyncHandler");
const {
  executeDailyReflectionBedtimeJob,
} = require("../jobs/dailyReflectionBedtimeCron");
const {
  executeCounsellingMeetingReminderJob,
} = require("../jobs/counsellingMeetingReminderCron");

exports.runDailyReflectionBedtimeCronController = asyncHandler(async (req, res) => {
  const result = await executeDailyReflectionBedtimeJob("http");
  return res.status(200).json({
    status: true,
    message: result
      ? `Daily reflection bedtime job completed at ${result.nowClock} (${result.timezone})`
      : "Daily reflection bedtime job skipped (already running)",
    result,
  });
});

exports.runCounsellingMeetingReminderCronController = asyncHandler(async (req, res) => {
  const result = await executeCounsellingMeetingReminderJob("http");
  return res.status(200).json({
    status: true,
    message: result
      ? `Counselling meeting reminder job completed (due=${result.scannedDue}, sent=${result.sent})`
      : "Counselling meeting reminder job skipped (already running)",
    result,
  });
});
