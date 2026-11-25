const { QueryCommand } = require("@aws-sdk/lib-dynamodb");
const { docClient } = require("../config/db");
const { readFcmToken } = require("./parseFcmId");

const AUDIENCE_TABLES = {
  users: ["User"],
};

function userIdOf(row) {
  return String(row?.id || row?._id || row?.userId || "").trim();
}

async function queryActiveFcmTokenEntries(tableName) {
  const entries = [];
  let lastKey;

  do {
    const { Items, LastEvaluatedKey } = await docClient.send(
      new QueryCommand({
        TableName: tableName,
        IndexName: "StatusCreatedAtIndex",
        KeyConditionExpression: "#status = :active",
        FilterExpression: "attribute_exists(fcmId) OR attribute_exists(fcm_id)",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: { ":active": "active" },
        ExclusiveStartKey: lastKey,
      })
    );

    for (const item of Items || []) {
      const token = readFcmToken(item);
      const userId = userIdOf(item);
      if (token && userId) entries.push({ userId, token });
    }
    lastKey = LastEvaluatedKey;
  } while (lastKey);

  return entries;
}

async function queryActiveFcmTokens(tableName) {
  const entries = await queryActiveFcmTokenEntries(tableName);
  return [...new Set(entries.map((row) => row.token))];
}

async function collectFcmTokensForAudience(audienceType) {
  const entries = await collectFcmTokenEntriesForAudience(audienceType);
  return [...new Set(entries.map((row) => row.token))];
}

async function collectFcmTokenEntriesForAudience(audienceType) {
  const tables = AUDIENCE_TABLES[audienceType];
  if (!tables) return [];

  const merged = [];
  for (const tableName of tables) {
    const rows = await queryActiveFcmTokenEntries(tableName);
    merged.push(...rows);
  }
  return dedupeTokenEntries(merged);
}

/** Collect FCM token entries for an explicit user list (coach-scoped broadcasts). */
function collectFcmTokenEntriesForUsers(users) {
  const entries = [];
  for (const user of users || []) {
    const userId = userIdOf(user);
    const token = readFcmToken(user);
    if (userId && token) entries.push({ userId, token });
  }
  return dedupeTokenEntries(entries);
}

function dedupeTokenEntries(entries) {
  const byToken = new Map();
  for (const entry of entries || []) {
    const token = String(entry?.token || "").trim();
    const userId = String(entry?.userId || "").trim();
    if (!token || !userId || byToken.has(token)) continue;
    byToken.set(token, { userId, token });
  }
  return [...byToken.values()];
}

module.exports = {
  collectFcmTokensForAudience,
  collectFcmTokenEntriesForAudience,
  collectFcmTokenEntriesForUsers,
  queryActiveFcmTokens,
};
