// enrich-lead: AI research on ONE lead (public information only). It never sends any email.
// Called from the dashboard by a logged-in member. Writes: lead score + reason, unverified contacts,
// a timeline entry tagged "AI". Everything the AI adds is marked so a human can check it.
import { createClient } from "npm:@supabase/supabase-js@2";

const MODEL = Deno.env.get("GEMINI_MODEL") || "gemini-3.6-flash";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const SYSTEM = `You are a research assistant for Surface Paints Private Limited (SPPL), Lucknow, India.
SPPL makes industrial liquid coatings and powder coatings (epoxy and polyurethane systems, primers, bituminous coatings, railway coach paints). SPPL is RDSO approved and registered on GeM.
Your job: research ONE company using public web sources and say how good a sales lead it is for SPPL.
Rules:
- Use only information you can find on the public web. Never invent facts, people, emails or phone numbers.
- Only list a contact email or phone if it is printed on an official company page or an official public document. Never guess an email pattern.
- If you are not sure, leave the field null or empty and say so in "confidence".
- Do not claim SPPL supplies camouflage (CARC) or infrared-reflective coatings. Do not promise approvals SPPL does not hold.
- Answer with ONE JSON object only. No markdown, no text outside the JSON.`;

function buildPrompt(lead: any, contacts: any[], stageName: string) {
  const known = contacts.map((c) => `${c.name}${c.designation ? " (" + c.designation + ")" : ""}`).join("; ") || "none";
  return `Research this company for SPPL.

Company: ${lead.company_name}
Track: ${lead.track === "international_jv" ? "International partner / JV (look for fit as a technology or distribution partner for India)" : "Domestic OEM / customer in India (look for paint and coating needs)"}
Industry tag: ${lead.industry}
Country: ${lead.country}
Website: ${lead.website || "unknown"}
Current stage in our pipeline: ${stageName}
Our notes: ${lead.notes || "none"}
Next step we planned: ${lead.next_step || "none"}
Contacts we already know: ${known}

Return this JSON (use null when unknown):
{
  "company_summary": "2-3 plain sentences on what the company does",
  "coating_needs": ["what paints/coatings they likely buy or need, only if supported by sources"],
  "decision_maker_roles": ["job titles who usually decide on coatings or vendor approval"],
  "contacts": [{"name": "", "designation": "", "department": "", "email": null, "phone": null}],
  "timezone": "IANA time zone like Europe/Berlin or Asia/Kolkata, or null",
  "website": "official website or null",
  "lead_score": "hot | warm | cold",
  "score_reason": "one or two sentences. hot = real, current opportunity or active engagement; warm = good fit but no active buying signal; cold = weak fit or no information",
  "confidence": "high | medium | low, with one short reason"
}`;
}

function extractJson(text: string) {
  const s = text.indexOf("{");
  const e = text.lastIndexOf("}");
  if (s === -1 || e <= s) throw new Error("AI did not return JSON");
  return JSON.parse(text.slice(s, e + 1));
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const clean = (v: unknown, max = 300) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

function validTz(tz: string | null) {
  if (!tz) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; }
}

async function callGemini(prompt: string) {
  const key = Deno.env.get("GEMINI_API_KEY");
  if (!key) throw new Error("GEMINI_API_KEY secret is missing");
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      tools: [{ google_search: {} }],
      generationConfig: { temperature: 0.2 },
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${body?.error?.message || JSON.stringify(body).slice(0, 300)}`);
  const cand = body?.candidates?.[0];
  const text = (cand?.content?.parts || []).map((p: any) => p.text || "").join("");
  if (!text) throw new Error("Gemini returned no text (" + (cand?.finishReason || "no candidate") + ")");
  const sources = (cand?.groundingMetadata?.groundingChunks || [])
    .map((c: any) => c.web ? { title: c.web.title || "", url: c.web.uri || "" } : null)
    .filter(Boolean)
    .slice(0, 8);
  return { text, sources };
}

const json = (obj: unknown, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { ...CORS, "content-type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  try {
    // 1. Who is calling? Only an active, logged-in member of Lead Hub.
    const auth = req.headers.get("authorization") || "";
    const jwt = auth.replace(/^Bearer\s+/i, "");
    if (!jwt) return json({ error: "Not signed in" }, 401);
    const url = Deno.env.get("SUPABASE_URL")!;
    const anon = req.headers.get("apikey") || Deno.env.get("SUPABASE_ANON_KEY") || "";
    const sb = createClient(url, anon, { global: { headers: { Authorization: `Bearer ${jwt}` } } });
    const { data: u, error: ue } = await sb.auth.getUser(jwt);
    if (ue || !u?.user) return json({ error: "Not signed in" }, 401);
    const { data: me } = await sb.from("profiles").select("id, full_name, is_active").eq("id", u.user.id).maybeSingle();
    if (!me || !me.is_active) return json({ error: "Not an active Lead Hub user" }, 403);

    const { lead_id } = await req.json().catch(() => ({}));
    if (!lead_id) return json({ error: "lead_id is required" }, 400);

    // 2. Load the lead.
    const { data: lead, error: le } = await sb.from("leads").select("*").eq("id", lead_id).maybeSingle();
    if (le || !lead) return json({ error: "Lead not found" }, 404);
    const [{ data: contacts }, { data: stage }] = await Promise.all([
      sb.from("contacts").select("*").eq("lead_id", lead_id),
      sb.from("stages").select("name").eq("id", lead.stage_id).maybeSingle(),
    ]);

    // 3. Ask Gemini (with Google Search) and read the answer.
    const g = await callGemini(buildPrompt(lead, contacts || [], stage?.name || ""));
    const r = extractJson(g.text);

    // 4. Save, always marked as AI work and unverified.
    const score = ["hot", "warm", "cold"].includes(r.lead_score) ? r.lead_score : null;
    const reason = clean(r.score_reason, 500);
    const update: Record<string, unknown> = {};
    if (score && !lead.lead_score) { update.lead_score = score; update.score_reason = reason ? "AI: " + reason : "AI score"; }
    else if (score && String(lead.score_reason || "").startsWith("AI")) { update.lead_score = score; update.score_reason = reason ? "AI: " + reason : "AI score"; }
    const tz = clean(r.timezone, 60);
    if (tz && validTz(tz) && (!lead.timezone || lead.timezone === "UTC")) update.timezone = tz;
    const web = clean(r.website, 200);
    if (web && !lead.website && /^https?:\/\//i.test(web)) update.website = web;
    if (Object.keys(update).length) await sb.from("leads").update(update).eq("id", lead_id);

    const have = new Set((contacts || []).map((c: any) => (c.email || "").toLowerCase()).filter(Boolean));
    const haveNames = new Set((contacts || []).map((c: any) => (c.name || "").toLowerCase()));
    let added = 0;
    for (const c of Array.isArray(r.contacts) ? r.contacts.slice(0, 5) : []) {
      const name = clean(c.name, 120);
      if (!name || haveNames.has(name.toLowerCase())) continue;
      const email = clean(c.email, 160);
      const okEmail = email && EMAIL_RE.test(email) && !have.has(email.toLowerCase()) ? email.toLowerCase() : null;
      const { error } = await sb.from("contacts").insert({
        lead_id, name, designation: clean(c.designation, 120), department: clean(c.department, 120),
        email: okEmail, phone: clean(c.phone, 40), verified: false, is_primary: false,
      });
      if (!error) { added++; if (okEmail) have.add(okEmail); }
    }

    const lines = [
      clean(r.company_summary, 700),
      Array.isArray(r.coating_needs) && r.coating_needs.length ? "Likely needs: " + r.coating_needs.slice(0, 6).join("; ") : null,
      Array.isArray(r.decision_maker_roles) && r.decision_maker_roles.length ? "Who decides: " + r.decision_maker_roles.slice(0, 6).join("; ") : null,
      score ? `Score: ${score}. ${reason || ""}` : null,
      r.confidence ? "Confidence: " + clean(r.confidence, 200) : null,
      added ? `${added} contact(s) added, all unverified. Please check before use.` : null,
    ].filter(Boolean).join("\n");

    await sb.from("activities").insert({
      lead_id, type: "note", actor_type: "ai", actor_id: me.id, actor_name: "AI agent (Gemini)",
      subject: "AI enrichment", content: lines,
      metadata: { model: MODEL, sources: g.sources, triggered_by: me.full_name, contacts_added: added },
    });

    return json({ ok: true, score, contacts_added: added, summary: clean(r.company_summary, 300) });
  } catch (e) {
    return json({ error: String((e as Error)?.message || e) }, 500);
  }
});
