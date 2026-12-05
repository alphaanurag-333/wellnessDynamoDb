const {
  PutCommand,
  GetCommand,
  UpdateCommand,
  QueryCommand,
} = require("@aws-sdk/lib-dynamodb");
const { v4: uuidv4 } = require("uuid");
const { docClient } = require("../config/db");
const { normalizePrakrutiType, prakrutiTypeLabel } = require("../utils/prakrutiConstants");
const {
  getActivePrakrutiThingsToAvoidByIds,
  normalizeThingToAvoidIds,
  validateActiveThingToAvoidIds,
} = require("./prakrutiThingToAvoidModel");
const { listActivePrakrutiRecommendationsByType } = require("./prakrutiRecommendationModel");
const {
  publishedPrakrutiRow,
  readDraftRecommendationTexts,
  readDraftAvoidTexts,
  withAdminDraftGuideFields,
} = require("../utils/prakrutiUserAppView");

const TABLE = "UserPrakrutiAssessment";
const CREATED_BY_ROLES = new Set(["wellness_coach", "assistant_wellness_coach"]);

function withLegacyId(item) {
  if (!item) return null;
  return { ...item, _id: item.id };
}

function normalizeCreatedByRole(value, fallback = "wellness_coach") {
  const next = String(value || fallback).trim().toLowerCase();
  return CREATED_BY_ROLES.has(next) ? next : fallback;
}

function normalizePrakrutiTypeField(value) {
  const type = normalizePrakrutiType(value);
  if (!type) {
    const err = new Error("prakrutiType is required and must be a valid type");
    err.name = "ValidationError";
    throw err;
  }
  return type;
}

function normalizeTextList(value) {
  if (!Array.isArray(value)) return [];
  return value.map((t) => String(t || "").trim()).filter(Boolean);
}

function normalizePushedAt(value) {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const raw = String(value).trim();
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) {
    const err = new Error("pushedAt must be a valid ISO date");
    err.name = "ValidationError";
    throw err;
  }
  return d.toISOString();
}

function normalizeScoresField(value) {
  if (!value || typeof value !== "object") return null;
  return {
    vata: Number(value.vata) || 0,
    pitta: Number(value.pitta) || 0,
    kapha: Number(value.kapha) || 0,
  };
}

function toUserPrakrutiAssessmentPublic(item, thingsToAvoid = null, recommendations = null, options = {}) {
  const { forUserApp = false } = options;
  const row = withLegacyId(item);
  if (!row) return null;
  const thingToAvoidIds = normalizeThingToAvoidIds(row.thingToAvoidIds);
  const type = normalizePrakrutiType(row.prakrutiType) || row.prakrutiType;
  const selectedQuestionIds = Array.isArray(row.selectedQuestionIds)
    ? row.selectedQuestionIds.map((id) => String(id || "").trim()).filter(Boolean)
    : [];
  const recommendationTexts = normalizeTextList(row.recommendationTexts);
  const avoidTexts = normalizeTextList(row.avoidTexts);
  const scores = row.scores && typeof row.scores === "object"
    ? {
        vata: Number(row.scores.vata) || 0,
        pitta: Number(row.scores.pitta) || 0,
        kapha: Number(row.scores.kapha) || 0,
      }
    : null;

  const pushedType = normalizePrakrutiType(row.pushedPrakrutiType) || row.pushedPrakrutiType || null;
  const pushedAt = row.pushedAt ? normalizePushedAt(row.pushedAt) : null;

  const base = {
    id: row.id,
    _id: row._id,
    userId: row.userId,
    coachId: row.coachId,
    prakrutiType: type,
    prakrutiTypeLabel: prakrutiTypeLabel(type),
    thingToAvoidIds,
    selectedQuestionIds,
    recommendationTexts,
    avoidTexts,
    scores,
    createdByRole: normalizeCreatedByRole(row.createdByRole),
    createdById: row.createdById,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };

  if (!forUserApp) {
    base.pushedAt = pushedAt;
    base.pushedPrakrutiType = pushedType;
    base.pushedPrakrutiTypeLabel = pushedType ? prakrutiTypeLabel(pushedType) : null;
    base.pushedThingToAvoidIds = normalizeThingToAvoidIds(row.pushedThingToAvoidIds);
    base.pushedSelectedQuestionIds = Array.isArray(row.pushedSelectedQuestionIds)
      ? row.pushedSelectedQuestionIds.map((id) => String(id || "").trim()).filter(Boolean)
      : [];
    base.pushedRecommendationTexts = normalizeTextList(row.pushedRecommendationTexts);
    base.pushedAvoidTexts = normalizeTextList(row.pushedAvoidTexts);
    base.pushedScores = normalizeScoresField(row.pushedScores);
  }

  if (thingsToAvoid !== null) {
    base.thingsToAvoid = thingsToAvoid;
    base.thingsToAvoidTitles = forUserApp
      ? avoidTexts
      : avoidTexts.length
        ? avoidTexts
        : thingsToAvoid.map((t) => t.title);
  }
  if (recommendations !== null) {
    base.recommendations = forUserApp ? [] : recommendations;
    base.recommendationTitles = forUserApp
      ? recommendationTexts
      : recommendationTexts.length
        ? recommendationTexts
        : recommendations.map((r) => r.title);
  }

  return base;
}

async function enrichAssessmentPublic(item) {
  if (!item) return null;
  const draftRow = withAdminDraftGuideFields(item);
  const thingToAvoidIds = normalizeThingToAvoidIds(draftRow.thingToAvoidIds);
  const thingsToAvoid = thingToAvoidIds.length
    ? await getActivePrakrutiThingsToAvoidByIds(thingToAvoidIds)
    : [];
  const type = normalizePrakrutiType(draftRow.prakrutiType);
  const recommendations = type ? await listActivePrakrutiRecommendationsByType(type) : [];
  return toUserPrakrutiAssessmentPublic(draftRow, thingsToAvoid, recommendations);
}

async function enrichAssessmentPublicForUser(item) {
  if (!item) return null;
  const published = publishedPrakrutiRow(item);
  if (!published?.pushedAt || !published.prakrutiType) return null;

  const thingToAvoidIds = normalizeThingToAvoidIds(published.thingToAvoidIds);
  const thingsToAvoid = thingToAvoidIds.length
    ? await getActivePrakrutiThingsToAvoidByIds(thingToAvoidIds)
    : [];

  return toUserPrakrutiAssessmentPublic(published, thingsToAvoid, [], { forUserApp: true });
}

const PRAKRUTI_PUSH_SECTIONS = new Set(["assessment", "recommendations", "avoid", "all"]);

function normalizePrakrutiPushSection(value) {
  const next = String(value || "all").trim().toLowerCase();
  return PRAKRUTI_PUSH_SECTIONS.has(next) ? next : null;
}

/**
 * Publish draft → app snapshot.
 * section: assessment | recommendations | avoid | all
 * Recommendations / Things to avoid require assessment to have been pushed at least once.
 */
async function pushUserPrakrutiAssessmentToApp(userId, options = {}) {
  const uid = String(userId || "").trim();
  if (!uid) {
    const err = new Error("userId is required");
    err.name = "ValidationError";
    throw err;
  }

  const section = normalizePrakrutiPushSection(options.section);
  if (!section) {
    const err = new Error("section must be assessment, recommendations, avoid, or all");
    err.name = "ValidationError";
    throw err;
  }

  const existing = await getLatestUserPrakrutiAssessmentByUserId(uid);
  if (!existing) {
    const err = new Error("Prakruti assessment not found");
    err.name = "NotFoundError";
    throw err;
  }

  if ((section === "recommendations" || section === "avoid") && !existing.pushedAt) {
    const err = new Error("Push Prakriti assessment first");
    err.name = "ValidationError";
    throw err;
  }

  const now = new Date().toISOString();
  const type = normalizePrakrutiType(existing.prakrutiType) || existing.prakrutiType;
  const thingToAvoidIds = normalizeThingToAvoidIds(existing.thingToAvoidIds);
  const selectedQuestionIds = Array.isArray(existing.selectedQuestionIds)
    ? existing.selectedQuestionIds.map((id) => String(id || "").trim()).filter(Boolean)
    : [];
  const recommendationTexts = readDraftRecommendationTexts(existing);
  const avoidTexts = readDraftAvoidTexts(existing);
  const scores = normalizeScoresField(existing.scores);

  const names = {};
  const values = { ":updatedAt": now };
  const sets = ["updatedAt = :updatedAt"];

  if (section === "assessment" || section === "all") {
    sets.push(
      "pushedPrakrutiType = :pushedPrakrutiType",
      "pushedThingToAvoidIds = :pushedThingToAvoidIds",
      "pushedSelectedQuestionIds = :pushedSelectedQuestionIds",
      "pushedScores = :pushedScores",
      "pushedAt = :pushedAt",
    );
    values[":pushedPrakrutiType"] = type;
    values[":pushedThingToAvoidIds"] = thingToAvoidIds;
    values[":pushedSelectedQuestionIds"] = selectedQuestionIds;
    values[":pushedScores"] = scores;
    values[":pushedAt"] = now;
  }

  if (section === "recommendations" || section === "all") {
    names["#recommendationTexts"] = "recommendationTexts";
    sets.push(
      "pushedRecommendationTexts = :pushedRecommendationTexts",
      "#recommendationTexts = :recommendationTexts",
    );
    values[":pushedRecommendationTexts"] = recommendationTexts;
    values[":recommendationTexts"] = recommendationTexts;
  }

  if (section === "avoid" || section === "all") {
    names["#avoidTexts"] = "avoidTexts";
    sets.push(
      "pushedAvoidTexts = :pushedAvoidTexts",
      "#avoidTexts = :avoidTexts",
    );
    values[":pushedAvoidTexts"] = avoidTexts;
    values[":avoidTexts"] = avoidTexts;
  }

  const { Attributes } = await docClient.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { id: existing.id },
      UpdateExpression: `SET ${sets.join(", ")}`,
      ...(Object.keys(names).length ? { ExpressionAttributeNames: names } : {}),
      ExpressionAttributeValues: values,
      ConditionExpression: "attribute_exists(id)",
      ReturnValues: "ALL_NEW",
    })
  );

  return enrichAssessmentPublic(Attributes);
}

async function queryAssessmentsByUserId(userId) {
  const uid = String(userId || "").trim();
  if (!uid) return [];

  const items = [];
  let lastKey;

  do {
    const { Items, LastEvaluatedKey } = await docClient.send(
      new QueryCommand({
        TableName: TABLE,
        IndexName: "UserUpdatedAtIndex",
        KeyConditionExpression: "#userId = :userId",
        ExpressionAttributeNames: { "#userId": "userId" },
        ExpressionAttributeValues: { ":userId": uid },
        ScanIndexForward: false,
        ExclusiveStartKey: lastKey,
      })
    );
    items.push(...(Items || []));
    lastKey = LastEvaluatedKey;
  } while (lastKey);

  return items;
}

async function getLatestUserPrakrutiAssessmentByUserId(userId) {
  const items = await queryAssessmentsByUserId(userId);
  if (items.length === 0) return null;
  const sorted = [...items].sort((a, b) =>
    String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""))
  );
  return sorted[0];
}

async function getUserPrakrutiAssessmentById(id) {
  const { Item } = await docClient.send(new GetCommand({ TableName: TABLE, Key: { id } }));
  if (!Item) return null;
  return enrichAssessmentPublic(Item);
}

async function upsertUserPrakrutiAssessment({
  userId,
  coachId,
  prakrutiType,
  thingToAvoidIds = [],
  selectedQuestionIds = [],
  recommendationTexts = [],
  avoidTexts = [],
  scores = null,
  forceNew = false,
  createdByRole,
  createdById,
}) {
  const uid = String(userId || "").trim();
  if (!uid) {
    const err = new Error("userId is required");
    err.name = "ValidationError";
    throw err;
  }

  const type = normalizePrakrutiTypeField(prakrutiType);
  const validatedIds = await validateActiveThingToAvoidIds(thingToAvoidIds);
  const questionIds = Array.isArray(selectedQuestionIds)
    ? [...new Set(selectedQuestionIds.map((id) => String(id || "").trim()).filter(Boolean))]
    : [];
  const nextRecommendationTexts = normalizeTextList(recommendationTexts);
  const nextAvoidTexts = normalizeTextList(avoidTexts);
  const nextScores = scores && typeof scores === "object"
    ? {
        vata: Number(scores.vata) || 0,
        pitta: Number(scores.pitta) || 0,
        kapha: Number(scores.kapha) || 0,
      }
    : null;
  const now = new Date().toISOString();

  const existing = forceNew ? null : await getLatestUserPrakrutiAssessmentByUserId(uid);

  if (existing) {
    // Draft save only — guide lists go to draft* fields; app-visible recommendationTexts/avoidTexts update on Push only.
    const exprNames = {
      "#prakrutiType": "prakrutiType",
      "#thingToAvoidIds": "thingToAvoidIds",
      "#selectedQuestionIds": "selectedQuestionIds",
      "#draftRecommendationTexts": "draftRecommendationTexts",
      "#draftAvoidTexts": "draftAvoidTexts",
      "#scores": "scores",
      "#coachId": "coachId",
      "#createdByRole": "createdByRole",
      "#createdById": "createdById",
      "#updatedAt": "updatedAt",
    };
    const exprValues = {
      ":prakrutiType": type,
      ":thingToAvoidIds": validatedIds,
      ":selectedQuestionIds": questionIds,
      ":draftRecommendationTexts": nextRecommendationTexts,
      ":draftAvoidTexts": nextAvoidTexts,
      ":scores": nextScores,
      ":coachId": String(coachId || "").trim(),
      ":createdByRole": normalizeCreatedByRole(createdByRole),
      ":createdById": String(createdById || "").trim(),
      ":updatedAt": now,
    };

    const { Attributes } = await docClient.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: { id: existing.id },
        UpdateExpression:
          "SET #prakrutiType = :prakrutiType, #thingToAvoidIds = :thingToAvoidIds, #selectedQuestionIds = :selectedQuestionIds, #draftRecommendationTexts = :draftRecommendationTexts, #draftAvoidTexts = :draftAvoidTexts, #scores = :scores, #coachId = :coachId, #createdByRole = :createdByRole, #createdById = :createdById, #updatedAt = :updatedAt",
        ExpressionAttributeNames: exprNames,
        ExpressionAttributeValues: exprValues,
        ConditionExpression: "attribute_exists(id)",
        ReturnValues: "ALL_NEW",
      })
    );
    return enrichAssessmentPublic(Attributes);
  }

  const item = {
    id: uuidv4(),
    userId: uid,
    coachId: String(coachId || "").trim(),
    prakrutiType: type,
    thingToAvoidIds: validatedIds,
    selectedQuestionIds: questionIds,
    draftRecommendationTexts: nextRecommendationTexts,
    draftAvoidTexts: nextAvoidTexts,
    recommendationTexts: [],
    avoidTexts: [],
    scores: nextScores,
    createdByRole: normalizeCreatedByRole(createdByRole),
    createdById: String(createdById || "").trim(),
    createdAt: now,
    updatedAt: now,
  };

  await docClient.send(
    new PutCommand({
      TableName: TABLE,
      Item: item,
      ConditionExpression: "attribute_not_exists(id)",
    })
  );
  return enrichAssessmentPublic(item);
}

module.exports = {
  CREATED_BY_ROLES,
  normalizeCreatedByRole,
  normalizePrakrutiTypeField,
  toUserPrakrutiAssessmentPublic,
  enrichAssessmentPublic,
  enrichAssessmentPublicForUser,
  pushUserPrakrutiAssessmentToApp,
  normalizePrakrutiPushSection,
  PRAKRUTI_PUSH_SECTIONS,
  getLatestUserPrakrutiAssessmentByUserId,
  getUserPrakrutiAssessmentById,
  upsertUserPrakrutiAssessment,
  queryAssessmentsByUserId,
};
