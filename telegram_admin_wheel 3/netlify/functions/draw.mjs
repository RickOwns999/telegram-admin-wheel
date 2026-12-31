import { createDraw, errorResponse, json, requireTelegramUser } from "./lib/common.mjs";

export default async function handler(request) {
  if (request.method !== "POST") return json({ detail: "Метод не поддерживается." }, 405);
  try {
    const spinner = await requireTelegramUser(request);
    const result = await createDraw(spinner);
    return json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
