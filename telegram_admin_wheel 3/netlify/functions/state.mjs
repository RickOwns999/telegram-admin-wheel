import { errorResponse, getHistory, getSettings, json, participantLabel, requireTelegramUser } from "./lib/common.mjs";

export default async function handler(request) {
  if (request.method !== "GET") return json({ detail: "Метод не поддерживается." }, 405);
  try {
    const user = await requireTelegramUser(request);
    const settings = await getSettings();
    if (!user.isAdmin) {
      // Participants receive only the wheel data needed to spin. No draw history or admin configuration UI.
      return json({ role: "participant", participants: settings.participants.map(participantLabel), days: settings.days });
    }
    const history = await getHistory(50);
    return json({ role: "admin", participants: settings.participants, days: settings.days, history });
  } catch (error) {
    return errorResponse(error);
  }
}
