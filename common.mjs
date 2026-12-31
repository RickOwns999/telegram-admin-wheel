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

export async function saveSettings(participants, days) {
  const clean = [];
  const seen = new Set();
  for (const raw of participants) {
    const name = String(raw ?? "").trim().replace(/\s+/g, " ");
    if (!name) continue;
    if (name.length > 40) {
      const error = new Error("Имя участника — максимум 40 символов.");
      error.status = 422;
      throw error;
    }
    const key = name.toLocaleLowerCase("ru-RU");
    if (!seen.has(key)) {
      seen.add(key);
      clean.push(name);
    }
  }

  if (!clean.length) {
    const error = new Error("Добавь хотя бы одного участника.");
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
  const spinnerLabel = spinner.username
    ? `@${spinner.username}`
    : [spinner.firstName, spinner.lastName].filter(Boolean).join(" ") || `ID ${spinner.id}`;
  const result = {
    id,
    created_at: formatUtcDate(now),
    winner: settings.participants[winnerIndex],
    winner_index: winnerIndex,
    days: settings.days,
    participants: settings.participants,
    participant_count: settings.participants.length,
    spun_by: spinnerLabel,
    spinner_id: String(spinner.id)
  };

  const key = `draws/${String(now.getTime()).padStart(13, "0")}-${randomUUID()}`;
  await STORE.setJSON(key, result);
  const notified = await notifyAdmins(result);
  // Public response contains this draw only. The history and settings are never sent to non-admins.
  return {
    id: result.id,
    created_at: result.created_at,
    winner: result.winner,
    winner_index: result.winner_index,
    days: result.days,
    participant_count: result.participant_count,
    participants: result.participants,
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
    spun_by: item.spun_by || "Неизвестно"
  }));
}

async function notifyAdmins(result) {
  const token = env("BOT_TOKEN");
  if (!token) return 0;

  // Never publish other participants' results to a public/group chat.
  const destinations = [...configuredAdminIds()];
  if (!destinations.length) return 0;

  const text = [
    `🎡 Результат розыгрыша №${result.id}`,
    `🏆 Победитель: ${result.winner}`,
    `⭐ Дней админки: ${result.days}`,
    `👥 Участников: ${result.participant_count}`,
    `🎯 Крутил: ${result.spun_by}`,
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
