const express = require("express");
const { protectAccount } = require("../../middleware/auth");
const { authorizeStaff } = require("../../middleware/authorize");
const {
  getStaffDashboardStatistics,
  getStaffDashboardLeaderboard,
  listStaffDashboardPayments,
  sendCommunityBroadcastController,
  sendTeamRemindersController,
  sendTeamWhatsAppRemindersController,
  proxyDashboardMedia,
} = require("../../controllers/adminController/dashboardController");
const { listPendingTasksController } = require("../../controllers/adminController/pendingTasksController");

const router = express.Router();

const dashboardViewAuth = authorizeStaff("console.dash.view", {
  admin: "dashboard.view",
  wellness_coach: "nav.dashboard",
  assistant_wellness_coach: "nav.dashboard",
  trainee: "nav.dashboard",
  support: "nav.dashboard",
});

router.get(
  "/statistics",
  protectAccount,
  dashboardViewAuth,
  getStaffDashboardStatistics
);

router.get(
  "/leaderboard",
  protectAccount,
  dashboardViewAuth,
  getStaffDashboardLeaderboard
);

router.get(
  "/payments",
  protectAccount,
  authorizeStaff("console.rev.view", {
    admin: "dashboard.view",
    wellness_coach: "nav.dashboard",
    assistant_wellness_coach: "nav.dashboard",
    trainee: "nav.dashboard",
    support: "nav.dashboard",
  }),
  listStaffDashboardPayments
);

router.get(
  "/pending-tasks",
  protectAccount,
  authorizeStaff("console.pt.view", {
    admin: "dashboard.view",
    wellness_coach: "nav.dashboard",
    assistant_wellness_coach: "nav.dashboard",
    trainee: "nav.dashboard",
    support: "nav.dashboard",
  }),
  listPendingTasksController
);

router.get(
  "/media",
  protectAccount,
  dashboardViewAuth,
  proxyDashboardMedia
);

router.post(
  "/community-broadcast",
  protectAccount,
  dashboardViewAuth,
  sendCommunityBroadcastController
);

router.post(
  "/team-reminders",
  protectAccount,
  dashboardViewAuth,
  sendTeamRemindersController
);

router.post(
  "/team-reminders/whatsapp",
  protectAccount,
  dashboardViewAuth,
  sendTeamWhatsAppRemindersController
);

module.exports = router;
