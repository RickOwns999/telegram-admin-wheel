import { json } from "./lib/common.mjs";

export default async function handler() {
  return json({ ok: true, service: "telegram-admin-wheel", timestamp: new Date().toISOString() });
}
