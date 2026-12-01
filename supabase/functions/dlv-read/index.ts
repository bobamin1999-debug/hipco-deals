// HIPCO Delivery: reads a photo of a delivery order (Bon de Livraison) and returns its details as JSON.
// Called from the app's "photo" button. Only delivery-team editors can use it.
// Needs one secret in Supabase -> Edge Functions -> Secrets: ANTHROPIC_API_KEY (from console.anthropic.com, entered by a person).
// Without that secret the app simply hides the photo option and orders are typed by hand.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const MODEL = "claude-sonnet-5-5";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405);
  const key = Deno.env.get("ANTHROPIC_API_KEY");

  // who is calling: must be signed in and an editor on the delivery team
  const auth = req.headers.get("Authorization") || "";
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
  const { data: isEditor } = await sb.rpc("dlv_is_editor");
  if (isEditor !== true) return json({ ok: false, error: "not allowed" }, 403);

  let body: any = {};
  try { body = await req.json(); } catch (_) { return json({ ok: false, error: "bad request" }, 400); }
  if (body.ping) return json({ ok: !!key });
  if (!key) return json({ ok: false, error: "photo reading is not set up" }, 503);

  const images = Array.isArray(body.images) ? body.images.slice(0, 4) : [];
  const prompt = String(body.prompt || "").slice(0, 8000);
  if (!images.length || !prompt) return json({ ok: false, error: "no image" }, 400);
  const okType = (t: string) => ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(t) ? t : "image/jpeg";
  const content: any[] = images.map((im: any) => ({ type: "image", source: { type: "base64", media_type: okType(String(im.type)), data: String(im.data) } }));
  content.push({ type: "text", text: prompt + "\nReply with the JSON object only, no other text." });

  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, max_tokens: 2000, messages: [{ role: "user", content }] }),
  });
  if (r.status === 429) return json({ ok: false, error: "busy" }, 429);
  if (!r.ok) return json({ ok: false, error: "reader error " + r.status }, 502);
  const out = await r.json();
  const text = (out.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return json({ ok: false, error: "could not read" }, 422);
  try { return json({ ok: true, result: JSON.parse(m[0]) }); }
  catch (_) { return json({ ok: false, error: "could not read" }, 422); }
});
