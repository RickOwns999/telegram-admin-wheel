import { timingSafeEqual } from "node:crypto";
import { getEnv, json } from "./lib/common.mjs";

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ""));
  const right = Buffer.from(String(b || ""));
  return left.length === right.length && timingSafeEqual(left, right);
}

async function telegramCall(method, payload) {
  const token = getEnv("BOT_TOKEN");
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) console.warn(`Telegram ${method} returned HTTP ${response.status}`);
  return response;
}

export default async function handler(request) {
  if (request.method !== "POST") return json({ detail: "Метод не поддерживается." }, 405);
  const token = getEnv("BOT_TOKEN");
  const webhookSecret = getEnv("TELEGRAM_WEBHOOK_SECRET");
  if (!token || !webhookSecret) return json({ detail: "Webhook не настроен." }, 503);

  const receivedSecret = request.headers.get("x-telegram-bot-api-secret-token") || "";
  if (!safeEqual(receivedSecret, webhookSecret)) return json({ detail: "Доступ запрещён." }, 401);

  try {
    const update = await request.json();

    // When the bot is added to a channel, send the channel ID to the person who added it.
    const membershipChange = update?.my_chat_member;
    if (membershipChange?.chat?.type === "channel") {
      const actorId = membershipChange.from?.id;
      if (actorId) {
        await telegramCall("sendMessage", {
          chat_id: actorId,
          text: `Бот подключён к каналу «${membershipChange.chat.title || "без названия"}». ID канала: ${membershipChange.chat.id}.\nДобавь этот ID в Netlify как TARGET_CHAT_ID.\nПроверь, что у бота есть права «Публиковать сообщения» и «Добавлять администраторов».`
        });
      }
      return json({ ok: true });
    }

    const message = update?.message;
    const chatId = message?.chat?.id;
    const text = String(message?.text || "").trim();
    if (!chatId || !text.startsWith("/")) return json({ ok: true });

    const command = text.split(/\s+/)[0].split("@")[0].toLowerCase();
    const webappUrl = getEnv("WEBAPP_URL");

    if (command === "/start") {
      const payload = {
        chat_id: chatId,
        text: webappUrl
          ? "Привет! Нажми кнопку ниже, чтобы открыть колесо дней админки."
          : "Бот работает, но WEBAPP_URL ещё не настроен."
      };
      if (webappUrl) {
        payload.reply_markup = {
          keyboard: [[{ text: "Открыть колесо 🎡", web_app: { url: webappUrl } }]],
          resize_keyboard: true,
          is_persistent: true
        };
      }
      await telegramCall("sendMessage", payload);
    } else if (command === "/id") {
      await telegramCall("sendMessage", {
        chat_id: chatId,
        text: `Твой Telegram ID: ${message.from?.id ?? "не найден"}\nID этого чата: ${chatId}`
      });
    } else if (command === "/help") {
      await telegramCall("sendMessage", {
        chat_id: chatId,
        text: "Команды:\n/start — открыть колесо\n/id — показать твой Telegram ID\n/help — помощь"
      });
    }
    return json({ ok: true });
  } catch (error) {
    console.error("Telegram webhook error:", error);
    // Return 200 to avoid Telegram retry storms for malformed or nonessential updates.
    return json({ ok: true });
  }
}
