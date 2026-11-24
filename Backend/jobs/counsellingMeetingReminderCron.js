const cron = require("node-cron");

const config = require("../config");
const {
  runCounsellingMeetingReminderJob,
} = require("../services/counsellingMeetingReminderJobService");

let scheduledTask = null;
let running = false;

async function executeCounsellingMeetingReminderJob(trigger = "cron") {
  if (running) {
    console.warn(
      `[counselling-meeting-reminder-cron] Skipping (${trigger}) — previous run still in progress`,
    );
    return null;
  }

  running = true;
  try {
    const result = await runCounsellingMeetingReminderJob();
    console.log(
      `[counselling-meeting-reminder-cron] Completed (${trigger}): ` +
        `due=${result.scannedDue}, sent=${result.sent}, skipped=${result.skipped}, failed=${result.failed}`,
    );
    return result;
  } catch (err) {
    console.error(
      `[counselling-meeting-reminder-cron] Failed (${trigger}):`,
      err?.message || err,
    );
    return null;
  } finally {
    running = false;
  }
}

function startCounsellingMeetingReminderCron() {
  if (!config.counsellingMeetingReminderCronEnabled) {
    console.log(
      "[counselling-meeting-reminder-cron] Disabled via COUNSELLING_MEETING_REMINDER_CRON_ENABLED=false",
    );
    return null;
  }

  if (!cron.validate(config.counsellingMeetingReminderCronSchedule)) {
    console.error(
      `[counselling-meeting-reminder-cron] Invalid schedule "${config.counsellingMeetingReminderCronSchedule}" — cron not started`,
    );
    return null;
  }

  if (scheduledTask) return scheduledTask;

  scheduledTask = cron.schedule(
    config.counsellingMeetingReminderCronSchedule,
    () => {
      void executeCounsellingMeetingReminderJob("cron");
    },
    {
      scheduled: true,
      timezone: config.counsellingMeetingReminderCronTimezone,
    },
  );

  console.log(
    `[counselling-meeting-reminder-cron] Scheduled at ${config.counsellingMeetingReminderCronSchedule} (${config.counsellingMeetingReminderCronTimezone})`,
  );

  return scheduledTask;
}

function stopCounsellingMeetingReminderCron() {
  if (scheduledTask) {
    scheduledTask.stop();
    scheduledTask = null;
  }
}

module.exports = {
  executeCounsellingMeetingReminderJob,
  startCounsellingMeetingReminderCron,
  stopCounsellingMeetingReminderCron,
};
