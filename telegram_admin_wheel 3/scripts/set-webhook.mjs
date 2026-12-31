const token = process.env.BOT_TOKEN?.trim();
const webappUrl = process.env.WEBAPP_URL?.trim();
const secret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();

if (!token || !webappUrl || !secret) {
  console.error("В .env должны быть заданы BOT_TOKEN, WEBAPP_URL и TELEGRAM_WEBHOOK_SECRET.");
  process.exit(1);
}
if (!/^https:\/\//i.test(webappUrl)) {
  console.error("WEBAPP_URL должен начинаться с https://");
  process.exit(1);
}
if (!/^[A-Za-z0-9_-]{1,256}$/.test(secret)) {
  console.error("TELEGRAM_WEBHOOK_SECRET: используй 1–256 символов A–Z, a–z, 0–9, _ или -.");
  process.exit(1);
}

const endpoint = `${webappUrl.replace(/\/$/, "")}/api/telegram`;
const response = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ url: endpoint, secret_token: secret, drop_pending_updates: true })
});
const result = await response.json().catch(() => ({}));
if (!response.ok || !result.ok) {
  console.error("Не удалось настроить webhook:", result.description || response.statusText);
  process.exit(1);
}
console.log(`Webhook настроен: ${endpoint}`);
