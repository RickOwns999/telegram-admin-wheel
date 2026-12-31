import { getStore } from "@netlify/blobs";
import { getEnv } from "./lib/common.mjs";

const STORE = getStore({ name: "admin-wheel", consistency: "strong" });

async function telegramApiCall(method, payload) {
  const token = getEnv("BOT_TOKEN");
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000)
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.ok) {
    throw new Error(body.description || `Telegram API ${method} failed`);
  }
  return body.result;
}

async function notifyAdmins(text) {
  const token = getEnv("BOT_TOKEN");
  const ids = (getEnv("ADMIN_IDS") || "").split(",").map(value => value.trim()).filter(value => /^\d+$/.test(value));
  for (const chatId of ids) {
    try {
      await telegramApiCall("sendMessage", { chat_id: chatId, text });
    } catch (error) {
      console.warn("Could not notify admin about expired channel role:", error);
    }
  }
}

export default async function handler() {
  if (!getEnv("BOT_TOKEN")) {
    console.error("BOT_TOKEN is missing; cannot expire channel admin grants.");
    return;
  }

  const now = Date.now();
  const listing = await STORE.list({ prefix: "admin-grants/" });
  for (const item of listing.blobs || []) {
    const grant = await STORE.get(item.key, { type: "json", consistency: "strong" });
    if (!grant || !["pending", "active"].includes(grant.status) || Number(grant.expires_at_ms) > now) continue;

    try {
      const member = await telegramApiCall("getChatMember", {
        chat_id: grant.channel_id,
        user_id: Number(grant.user_id)
      });

      if (member.status === "administrator") {
        await telegramApiCall("promoteChatMember", {
          chat_id: grant.channel_id,
          user_id: Number(grant.user_id),
          is_anonymous: false,
          can_manage_chat: false,
          can_change_info: false,
          can_post_messages: false,
          can_edit_messages: false,
          can_delete_messages: false,
          can_invite_users: false,
          can_restrict_members: false,
          can_promote_members: false,
          can_manage_video_chats: false,
          can_post_stories: false,
          can_edit_stories: false,
          can_delete_stories: false,
          can_manage_direct_messages: false,
          can_pin_messages: false,
          can_manage_topics: false,
          can_manage_tags: false,
          can_send_welcome_messages: false
        });
      }

      const expiredAt = new Date().toISOString();
      await STORE.setJSON(item.key, { ...grant, status: "expired", expired_at: expiredAt });
      await notifyAdmins(
        `⏰ Срок временной админки истёк.\nПользователь: ${grant.user_name} (ID ${grant.user_id})\nКанал: ${grant.channel_id}\nПрава публикации сняты или уже отсутствовали.`
      );
    } catch (error) {
      // Keep the grant active so the next scheduled run retries the revocation.
      console.warn(`Could not expire temporary admin grant ${item.key}:`, error);
    }
  }
}

export const config = {
  schedule: "* * * * *"
};
