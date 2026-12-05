require("dotenv").config();

const path = require("path");
const http = require("http");
const express = require("express");
const cors = require("cors");

const config = require("./config");
const { connectDatabase } = require("./config/db");
const routes = require("./routes");
const { notFound } = require("./middleware/notFound");
const { errorHandler } = require("./middleware/errorHandler");

const app = express();
app.use(cors());
app.use(express.json({ limit: config.jsonBodyLimit }));
app.use(express.urlencoded({ extended: true, limit: config.jsonBodyLimit }));

app.use("/uploads", express.static(path.join(__dirname, "uploads")));

app.use("/api", routes);

app.use(notFound);
app.use(errorHandler);

async function start() {
  try {
    await connectDatabase();

    const { startBirthdayJobCron } = require("./jobs/birthdayJobCron");
    startBirthdayJobCron();

    const {
      startEnergyExchangeFyPromotionCron,
    } = require("./jobs/energyExchangeFyPromotionCron");
    startEnergyExchangeFyPromotionCron();

    const { startMonthlyChampionCron } = require("./jobs/monthlyChampionCron");
    startMonthlyChampionCron();

    const { startChallengeLifecycleCron } = require("./jobs/challengeLifecycleCron");
    startChallengeLifecycleCron();

    const {
      startDailyReflectionBedtimeCron,
    } = require("./jobs/dailyReflectionBedtimeCron");
    startDailyReflectionBedtimeCron();

    const {
      startCounsellingMeetingReminderCron,
    } = require("./jobs/counsellingMeetingReminderCron");
    startCounsellingMeetingReminderCron();

    const httpServer = http.createServer(app);
    const { attachClientProfileSocket } = require("./Socket/socketServer");
    attachClientProfileSocket(httpServer);

    const server = httpServer.listen(config.port, () => {
      console.log(`Server is running on port ${config.port}`);
    });
    server.on("error", (err) => {
      if (err.code === "EADDRINUSE") {
        console.error(
          `Port ${config.port} is already in use. Stop the old Node process on that port, then start the server again.`
        );
      } else {
        console.error("Server listen error:", err.message || err);
      }
      process.exit(1);
    });
  } catch (err) {
    console.error("Error starting server:", err.message);
    process.exit(1);
  }
}

start();

module.exports = app;
