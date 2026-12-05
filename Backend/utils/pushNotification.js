const { getMessaging } = require("../config/firebase");

const FCM_BATCH_SIZE = 500;
const DEFAULT_ANDROID_CHANNEL_ID = "ir_wellness_default";

function chunkArray(items, size) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function buildMulticastMessage({ tokens, title, body, imageUrl, data }) {
  const pushTitle = String(title || "IR Wellness").trim() || "IR Wellness";
  const pushBody = String(body || "").trim();

  const message = {
    tokens,
    notification: {
      title: pushTitle,
      body: pushBody,
    },
    android: {
      priority: "high",
      notification: {
        channelId: DEFAULT_ANDROID_CHANNEL_ID,
        sound: "default",
        defaultSound: true,
        priority: "HIGH",
      },
    },
    apns: {
      headers: {
        "apns-priority": "10",
      },
      payload: {
        aps: {
          alert: {
            title: pushTitle,
            body: pushBody,
          },
          sound: "default",
        },
      },
    },
  };

  if (imageUrl) {
    message.notification.imageUrl = imageUrl;
    message.android.notification.imageUrl = imageUrl;
    message.apns.payload.aps["mutable-content"] = 1;
    message.apns.fcm_options = { image: imageUrl };
  }

  if (data && Object.keys(data).length > 0) {
    message.data = Object.fromEntries(
      Object.entries(data).map(([key, value]) => [key, String(value ?? "")])
    );
  }

  return message;
}

async function sendPushToTokens(tokens, payload) {
  const uniqueTokens = [...new Set((tokens || []).map((t) => String(t).trim()).filter(Boolean))];
  if (uniqueTokens.length === 0) {
    return { successCount: 0, failureCount: 0, skipped: true };
  }

  const messaging = getMessaging();
  let successCount = 0;
  let failureCount = 0;

  const errors = [];

  for (const batch of chunkArray(uniqueTokens, FCM_BATCH_SIZE)) {
    const response = await messaging.sendEachForMulticast(
      buildMulticastMessage({ tokens: batch, ...payload })
    );
    successCount += response.successCount;
    failureCount += response.failureCount;
    (response.responses || []).forEach((row, index) => {
      if (row.success || !row.error) return;
      errors.push({
        token: batch[index] || "",
        code: row.error.code || "unknown",
        message: row.error.message || "FCM send failed",
      });
    });
  }

  const primaryError = errors[0] || null;
  return {
    successCount,
    failureCount,
    skipped: false,
    total: uniqueTokens.length,
    errors,
    primaryError,
  };
}

module.exports = {
  sendPushToTokens,
};
