import { createHmac, timingSafeEqual, randomInt, randomUUID } from "node:crypto";
import { getStore } from "@netlify/blobs";

const STORE = getStore({ name: "admin-wheel", consistency: "strong" });
const DEFAULT_SETTINGS = Object.freeze({ participants: [], days: 1 });

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}

export function errorResponse(error) {
  const status = Number(error?.status) || 500;
  const detail = status >= 500 ? "Внутренняя ошибка сервера. Проверь настройки Netlify." : error.message;
  if (status >= 500) console.error(error);
  return json({ detail }, status);
}

function env(name, fallback = "") {
  return (process.env[name] ?? fallback).trim();
}

function configuredAdminIds() {
  return new Set(env("ADMIN_IDS").split(",").map(x => x.trim()).filter(x => /^\d+$/.test(x)));
}

function validateTelegramInitData(initData, botToken) {
  if (!initData || !botToken) return null;

  try {
    const params = new URLSearchParams(initData);
    const receivedHash = params.get("hash");
    if (!receivedHash || !/^[a-f0-9]{64}$/i.test(receivedHash)) return null;
    params.delete("hash");

    const dataCheckString = [...params.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, value]) => `${key}=${value}`)
      .join("\n");

    const secretKey = createHmac("sha256", "WebAppData").update(botToken).digest();
    const calculatedHash = createHmac("sha256", secretKey).update(dataCheckString).digest();
    const received = Buffer.from(receivedHash, "hex");
    if (received.length !== calculatedHash.length || !timingSafeEqual(received, calculatedHash)) return null;

    const authDate = Number(params.get("auth_date"));
    const now = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(authDate) || authDate <= 0 || now - authDate > 86400 || authDate - now > 60) return null;

    const telegramUser = JSON.parse(params.get("user") || "{}");
    const id = String(telegramUser.id ?? "");
    if (!/^\d+$/.test(id)) return null;
    return {
      id,
      username: String(telegramUser.username ?? "").slice(0, 64),
      firstName: String(telegramUser.first_name ?? "").slice(0, 64),
      lastName: String(telegramUser.last_name ?? "").slice(0, 64)
    };
  } catch {
    return null;
  }
}

export async function requireTelegramUser(request) {
  const devMode = env("DEV_MODE").toLowerCase() === "true";
  const isProduction = env("CONTEXT").toLowerCase() === "production";
  if (devMode && !isProduction) {
    const id = env("DEV_ADMIN_ID", "1");
    if (!/^\d+$/.test(id)) throw new Error("DEV_ADMIN_ID должен содержать числовой Telegram ID.");
    return { id, username: "local_admin", firstName: "Локальный админ", lastName: "", isAdmin: true };
  }

  const token = env("BOT_TOKEN");
  if (!token) {
    const error = new Error("На Netlify не задан BOT_TOKEN.");
    error.status = 503;
    throw error;
  }

  const initData = request.headers.get("x-telegram-init-data") || "";
  const user = validateTelegramInitData(initData, token);
  if (!user) {
    const error = new Error("Открой приложение через кнопку в Telegram-боте.");
    error.status = 401;
    throw error;
  }

  return { ...user, isAdmin: configuredAdminIds().has(user.id) };
}

export async function requireAdmin(request) {
  const user = await requireTelegramUser(request);
  if (!user.isAdmin) {
    const error = new Error("Эта панель доступна только администратору.");
    error.status = 403;
    throw error;
  }
  return user;
}

export async function getSettings() {
  const settings = await STORE.get("settings", { type: "json", consistency: "strong" });
  if (!settings || !Array.isArray(settings.participants)) return { ...DEFAULT_SETTINGS };
  return {
    participants: settings.participants,
    days: Number.isInteger(settings.days) ? settings.days : 1
  };
}

function parseParticipantEntry(value) {
  const raw = String(value ?? "").trim();
  const separator = raw.lastIndexOf("|");
  if (separator < 1) {
    const error = new Error("Каждого участника укажи в формате: Имя | Telegram ID. ID можно получить командой /id у бота.");
    error.status = 422;
    throw error;
  }
  const name = raw.slice(0, separator).trim().replace(/\s+/g, " ");
  const userId = raw.slice(separator + 1).trim();
  if (!name || name.length > 40 || !/^\d+$/.test(userId) || !Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) {
    const error = new Error("Проверь строку участника: нужно Имя | числовой Telegram ID.");
    error.status = 422;
    throw error;
  }
  return { name, userId };
}

export function participantLabel(value) {
  const raw = String(value ?? "");
  const separator = raw.lastIndexOf("|");
  return (separator < 0 ? raw : raw.slice(0, separator)).trim();
}

export async function saveSettings(participants, days) {
  const clean = [];
  const seenIds = new Set();

  for (const raw of participants) {
    if (!String(raw ?? "").trim()) continue;
    const { name, userId } = parseParticipantEntry(raw);
    if (!seenIds.has(userId)) {
      seenIds.add(userId);
      clean.push(`${name} | ${userId}`);
    }
  }

  if (!clean.length) {
    const error = new Error("Добавь хотя бы одного участника в формате: Имя | Telegram ID.");
    error.status = 422;
    throw error;
  }
  if (clean.length > 100) {
    const error = new Error("Максимум 100 участников.");
    error.status = 422;
    throw error;
  }
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    const error = new Error("Количество дней должно быть от 1 до 365.");
    error.status = 422;
    throw error;
  }

  const settings = { participants: clean, days };
  await STORE.setJSON("settings", settings);
  return settings;
}

function formatUtcDate(date) {
  return date.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "");
}

async function telegramApiCall(method, payload) {
  const token = env("BOT_TOKEN");
  if (!token) throw new Error("BOT_TOKEN не настроен в Netlify.");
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

async function grantWinnerAdmin(participantEntry, days, drawId) {
  const targetChat = env("TARGET_CHAT_ID");
  if (!targetChat) {
    return {
      status: "not_configured",
      message: "Канал ещё не подключён: администратору нужно настроить TARGET_CHAT_ID в Netlify."
    };
  }

  const { name, userId } = parseParticipantEntry(participantEntry);
  const numericUserId = Number(userId);
  let grantKey = null;
  let grantRecord = null;
  let promoted = false;

  try {
    const member = await telegramApiCall("getChatMember", {
      chat_id: targetChat,
      user_id: numericUserId
    });

    if (member.status === "creator" || member.status === "administrator") {
      return {
        status: "already_admin",
        message: `${name} уже является администратором канала. Существующие права не менялись.`
      };
    }
    if (member.status === "left" || member.status === "kicked") {
      return {
        status: "not_member",
        message: `${name} должен сначала вступить в канал, чтобы получить временные права.`
      };
    }

    const now = Date.now();
    const expiresAt = now + days * 24 * 60 * 60 * 1000;
    grantKey = `admin-grants/${String(now).padStart(13, "0")}-${randomUUID()}`;
    grantRecord = {
      draw_id: drawId,
      channel_id: targetChat,
      user_id: userId,
      user_name: name,
      granted_at: new Date(now).toISOString(),
      expires_at_ms: expiresAt,
      expires_at: new Date(expiresAt).toISOString(),
      status: "pending"
    };

    // Save the expiry record before changing Telegram rights. The scheduler can still
    // revoke a grant if a later storage update fails.
    await STORE.setJSON(grantKey, grantRecord);

    await telegramApiCall("promoteChatMember", {
      chat_id: targetChat,
      user_id: numericUserId,
      is_anonymous: false,
      can_change_info: false,
      can_post_messages: true,
      can_edit_messages: false,
      can_delete_messages: false,
      can_invite_users: false,
      can_restrict_members: false,
      can_promote_members: false,
      can_post_stories: false,
      can_edit_stories: false,
      can_delete_stories: false,
      can_manage_direct_messages: false
    });
    promoted = true;

    grantRecord.status = "active";
    await STORE.setJSON(grantKey, grantRecord);

    return {
      status: "granted",
      expires_at: grantRecord.expires_at,
      message: `Права администратора для публикации постов выданы на ${days} дн. До ${formatUtcDate(new Date(expiresAt))} UTC. Бот снимет их автоматически.`
    };
  } catch (error) {
    console.warn("Could not grant temporary channel admin rights:", error);
    if (grantKey && grantRecord && !promoted) {
      try {
        await STORE.setJSON(grantKey, { ...grantRecord, status: "failed", error: String(error.message || error).slice(0, 300) });
      } catch (storageError) {
        console.error("Could not mark failed admin grant:", storageError);
      }
    }
    if (promoted) {
      // Keep the pending record so the expiry scheduler can still remove the rights.
      return {
        status: "pending",
        expires_at: grantRecord?.expires_at,
        message: "Права, возможно, уже выданы. Запись об окончании срока сохранена для автоматической проверки."
      };
    }
    return {
      status: "failed",
      message: "Не удалось выдать права. Проверь, что победитель вступил в канал, бот добавлен администратором с правом «Добавлять администраторов», а TARGET_CHAT_ID указан верно."
    };
  }
}

export async function createDraw(spinner) {
  const settings = await getSettings();
  if (!settings.participants.length) {
    const error = new Error("Администратор ещё не добавил участников. Попробуй позже.");
    error.status = 400;
    throw error;
  }

  const winnerIndex = randomInt(settings.participants.length);
  const now = new Date();
  const id = randomUUID().slice(0, 8).toUpperCase();
  const winnerEntry = settings.participants[winnerIndex];
  const winner = parseParticipantEntry(winnerEntry);
  const spinnerLabel = spinner.username
    ? `@${spinner.username}`
    : [spinner.firstName, spinner.lastName].filter(Boolean).join(" ") || `ID ${spinner.id}`;
  const result = {
    id,
    created_at: formatUtcDate(now),
    winner: winner.name,
    winner_user_id: winner.userId,
    winner_index: winnerIndex,
    days: settings.days,
    participants: settings.participants,
    participant_count: settings.participants.length,
    spun_by: spinnerLabel,
    spinner_id: String(spinner.id),
    admin_grant: { status: "processing", message: "Проверяю выдачу временных прав канала…" }
  };

  const key = `draws/${String(now.getTime()).padStart(13, "0")}-${randomUUID()}`;
  await STORE.setJSON(key, result);
  result.admin_grant = await grantWinnerAdmin(winnerEntry, settings.days, id);
  await STORE.setJSON(key, result);

  const notified = await notifyAdmins(result);
  // Participants receive only public names and this spin's result, never IDs or history.
  return {
    id: result.id,
    created_at: result.created_at,
    winner: result.winner,
    winner_index: result.winner_index,
    days: result.days,
    participant_count: result.participant_count,
    participants: result.participants.map(participantLabel),
    admin_grant: result.admin_grant,
    notified: spinner.isAdmin ? notified : undefined
  };
}

export async function getHistory(limit = 50) {
  const listing = await STORE.list({ prefix: "draws/" });
  const keys = (listing.blobs || [])
    .map(item => item.key)
    .sort((a, b) => b.localeCompare(a))
    .slice(0, limit);
  const records = await Promise.all(keys.map(key => STORE.get(key, { type: "json", consistency: "strong" })));
  return records.filter(Boolean).map(item => ({
    id: item.id,
    created_at: item.created_at,
    winner: item.winner,
    days: item.days,
    participant_count: item.participant_count ?? (item.participants || []).length,
    spun_by: item.spun_by || "Неизвестно",
    admin_grant_status: item.admin_grant?.status || "unknown",
    admin_expires_at: item.admin_grant?.expires_at || null
  }));
}

async function notifyAdmins(result) {
  const token = env("BOT_TOKEN");
  if (!token) return 0;

  // Results go only to configured administrator private chats, never to the public channel.
  const destinations = [...configuredAdminIds()];
  if (!destinations.length) return 0;

  const text = [
    `🎡 Результат розыгрыша №${result.id}`,
    `🏆 Победитель: ${result.winner}`,
    `⭐ Срок: ${result.days} дн.`,
    `👥 Участников: ${result.participant_count}`,
    `🎯 Крутил: ${result.spun_by}`,
    `🔐 Права канала: ${result.admin_grant?.message || "Неизвестный статус"}`,
    `🕒 ${result.created_at} UTC`
  ].join("\n");

  let sent = 0;
  for (const chatId of destinations) {
    try {
      const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text }),
        signal: AbortSignal.timeout(8000)
      });
      if (response.ok) sent += 1;
      else console.warn("Telegram sendMessage failed for an admin destination:", await response.text());
    } catch (error) {
      console.warn("Telegram admin notification failed:", error);
    }
  }
  return sent;
}

export function getEnv(name) {
  return env(name);
}
