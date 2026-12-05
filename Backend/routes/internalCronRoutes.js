const express = require("express");
const { requireCronSecret } = require("../middleware/cronSecret");
const {
  runDailyReflectionBedtimeCronController,
  runCounsellingMeetingReminderCronController,
} = require("../controllers/internalCronController");

const router = express.Router();

router.post(
  "/daily-reflection-bedtime",
  requireCronSecret,
  runDailyReflectionBedtimeCronController
);

router.post(
  "/counselling-meeting-reminder",
  requireCronSecret,
  runCounsellingMeetingReminderCronController
);

module.exports = router;
