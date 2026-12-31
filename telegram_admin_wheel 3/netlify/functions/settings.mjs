import { errorResponse, json, requireAdmin, saveSettings } from "./lib/common.mjs";

export default async function handler(request) {
  if (request.method !== "POST") return json({ detail: "Метод не поддерживается." }, 405);
  try {
    await requireAdmin(request);
    let body;
    try { body = await request.json(); } catch {
      return json({ detail: "Некорректный JSON-запрос." }, 400);
    }
    if (!Array.isArray(body.participants)) {
      return json({ detail: "Нужен список участников." }, 422);
    }
    const settings = await saveSettings(body.participants, Number(body.days));
    return json({ ok: true, ...settings });
  } catch (error) {
    return errorResponse(error);
  }
}
