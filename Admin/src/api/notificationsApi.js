import api, { normalizeApiError } from "../api.js";
import { getAccountToken } from "./accountApi.js";

function authHeader() {
  const token = getAccountToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/**
 * POST /account/dashboard/community-broadcast
 * Admin/support → all active clients. Coach/AWC/trainee → scoped clients.
 * Creates inbox notification(s) and sends FCM push.
 */
export async function createCommunityBroadcast({ message } = {}) {
  const body = String(message || "").trim();
  if (!body) throw new Error("Enter a message to broadcast");
  if (body.length > 1000) throw new Error("Message cannot exceed 1000 characters");

  try {
    const { data } = await api.post(
      "/account/dashboard/community-broadcast",
      { message: body },
      { headers: authHeader() },
    );
    return data;
  } catch (error) {
    normalizeApiError(error);
  }
}
