import "dotenv/config";
import crypto from "node:crypto";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Mistral } from "@mistralai/mistralai";
import Stripe from "stripe";
import { createCanvas } from "@napi-rs/canvas";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3000);
const MODEL = "mistral-small-latest";
const FREE_DAILY_LIMIT = Math.max(0, Number(process.env.FREE_DAILY_LIMIT ?? 3));
const PASS_PRICE_CENTS = 299;
const SUBSCRIPTION_PRICE_CENTS = process.env.SUBSCRIPTION_PRICE_CENTS
  ? Number(process.env.SUBSCRIPTION_PRICE_CENTS)
  : null;

const apiKey = process.env.MISTRAL_API_KEY;
const client = apiKey ? new Mistral({ apiKey }) : null;

const groqKey = process.env.GROQ_API_KEY || "";
const GROQ_MODEL = process.env.GROQ_MODEL || "llama-3.3-70b-versatile";
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";

type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

async function chatComplete(messages: ChatMessage[]): Promise<string> {
  if (groqKey) {
    const r = await fetch(GROQ_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${groqKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: GROQ_MODEL, messages, temperature: 0.9 }),
    });
    if (!r.ok) {
      const err = new Error(`Groq responded ${r.status}`) as Error & { statusCode?: number };
      err.statusCode = r.status;
      throw err;
    }
    const data = (await r.json()) as { choices?: { message?: { content?: string } }[] };
    return data.choices?.[0]?.message?.content ?? "";
  }
  if (client) {
    const response = await client.chat.complete({ model: MODEL, temperature: 0.9, messages });
    const raw = response.choices?.[0]?.message?.content;
    return typeof raw === "string" ? raw : "";
  }
  const err = new Error("no provider configured") as Error & { noProvider?: boolean };
  err.noProvider = true;
  throw err;
}

const stripeKey = process.env.STRIPE_SECRET_KEY;
const stripe = stripeKey ? new Stripe(stripeKey) : null;

const PASS_SECRET =
  process.env.PASS_SECRET ||
  (apiKey ? crypto.createHash("sha256").update(`${apiKey}:pass`).digest("hex") : "");

const SYSTEM_PROMPT = `Tu es "Grille-Profils", un humoriste piquant mais jamais méchant.
On te donne le profil d'une personne (Tinder, LinkedIn, bio Instagram, CV ou message d'un groupe d'amis).
Réponds STRICTEMENT en JSON valide, sans texte autour, au format :
{"roast": "<taquinerie cinglante de 60 à 110 mots, en français, drôle et partageable, sans insulte ni propos discriminatoire>", "titre": "<3 à 5 mots, style badge>", "note": <entier de 0 à 10, note d'originalité du profil>}`;
const SAFE_FALLBACK = { titre: "Verdict sans appel", note: null as number | null };

const usage = new Map<string, { day: string; count: number }>();
const today = () => new Date().toISOString().slice(0, 10);
const inDays = (days: number) => new Date(Date.now() + days * 24 * 3600 * 1000).toISOString().slice(0, 10);

function signPass(expires: string): string {
  const sig = crypto.createHmac("sha256", PASS_SECRET).update(expires).digest("hex");
  return `${expires}.${sig}`;
}
function verifyPass(token: string | undefined): boolean {
  if (!token || !PASS_SECRET) return false;
  const [expires, sig] = token.split(".");
  if (!expires || !sig) return false;
  const expected = crypto.createHmac("sha256", PASS_SECRET).update(expires).digest("hex");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  return expires >= today();
}

const app = express();
app.use(express.json({ limit: "16kb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/config", (_req, res) => {
  res.json({
    freeLimit: FREE_DAILY_LIMIT,
    priceCents: PASS_PRICE_CENTS,
    checkoutEnabled: Boolean(stripe),
    subscriptionEnabled: Boolean(stripe && SUBSCRIPTION_PRICE_CENTS),
    subscriptionPriceCents: SUBSCRIPTION_PRICE_CENTS,
    paymentLink: process.env.STRIPE_PAYMENT_LINK || null,
  });
});

app.post("/api/checkout", async (req, res) => {
  if (!stripe) {
    return res.status(501).json({
      error: "stripe_not_configured",
      message: "STRIPE_SECRET_KEY n'est pas configurée sur le serveur.",
    });
  }
  const plan = req.body?.plan === "month" ? "month" : "day";
  if (plan === "month" && !SUBSCRIPTION_PRICE_CENTS) {
    return res.status(501).json({
      error: "subscription_not_configured",
      message: "L'abonnement n'est pas activé (SUBSCRIPTION_PRICE_CENTS manquant).",
    });
  }
  const origin = process.env.APP_URL || `${req.protocol}://${req.get("host")}`;
  try {
    const session = await stripe.checkout.sessions.create(
      plan === "month"
        ? {
            mode: "subscription",
            line_items: [
              {
                quantity: 1,
                price_data: {
                  currency: "eur",
                  unit_amount: SUBSCRIPTION_PRICE_CENTS!,
                  recurring: { interval: "month" },
                  product_data: { name: "Pass illimité — Grille mon profil 🔥" },
                },
              },
            ],
            success_url: `${origin}/?session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${origin}/`,
          }
        : {
            mode: "payment",
            line_items: [
              {
                quantity: 1,
                price_data: {
                  currency: "eur",
                  unit_amount: PASS_PRICE_CENTS,
                  product_data: { name: "Pass journée — Grille mon profil 🔥" },
                },
              },
            ],
            success_url: `${origin}/?session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${origin}/`,
          },
    );
    res.json({ url: session.url });
  } catch {
    res.status(502).json({
      error: "stripe_error",
      message: "La création du paiement a échoué. Réessaie dans un instant.",
    });
  }
});

app.get("/api/verify", async (req, res) => {
  const sessionId = req.query.session_id;
  if (!stripe) {
    return res.status(501).json({ error: "stripe_not_configured", message: "Paiement non activé." });
  }
  if (typeof sessionId !== "string" || !sessionId) {
    return res.status(400).json({ error: "bad_request", message: "session_id requis." });
  }
  try {
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    const paid =
      session.mode === "subscription"
        ? session.status === "complete"
        : session.payment_status === "paid";
    if (!paid) {
      return res.status(402).json({ error: "unpaid", message: "Paiement non confirmé." });
    }
    const expires = session.mode === "subscription" ? inDays(32) : inDays(1);
    res.json({ pass: signPass(expires), expires });
  } catch {
    res.status(502).json({ error: "stripe_error", message: "Vérification du paiement impossible." });
  }
});

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

app.get("/s", (req, res) => {
  const data = typeof req.query.d === "string" ? req.query.d : "";
  let shared: { t?: unknown; n?: unknown; r?: unknown } = {};
  try {
    if (data.length < 4096) shared = JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
  } catch {
    shared = {};
  }
  const titre = typeof shared.t === "string" ? shared.t.slice(0, 60) : "Verdict sans appel";
  const note = typeof shared.n === "number" ? Math.min(10, Math.max(0, Math.round(shared.n))) : null;
  const roast = typeof shared.r === "string" ? shared.r.slice(0, 1200) : "";
  const origin = process.env.APP_URL || `${req.protocol}://${req.get("host")}`;
  const ogParams = new URLSearchParams({ titre, ...(note !== null ? { note: String(note) } : {}) });
  const title = note !== null ? `J'ai obtenu ${note}/10 — « ${titre} »` : titre;
  res.send(`<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(title)}</title>
<meta property="og:title" content="${escapeHtml(title)}" />
<meta property="og:description" content="L'IA a grillé ce profil. Viens prendre ton verdict 🔥" />
<meta property="og:image" content="${escapeHtml(`${origin}/api/og?${ogParams}`)}" />
<meta property="og:url" content="${escapeHtml(`${origin}/s?d=${encodeURIComponent(data)}`)}" />
<meta name="twitter:card" content="summary_large_image" />
<style>
  body { font-family: system-ui, sans-serif; background: #0d0b14; color: #f4f1ea; display: flex; justify-content: center; padding: 40px 16px; }
  main { max-width: 640px; width: 100%; }
  .card { background: #17131f; border: 1px solid #2a2338; border-radius: 18px; padding: 24px; }
  .badge { display: inline-flex; gap: 10px; background: #241b31; border: 1px solid #3a3148; padding: 8px 16px; border-radius: 999px; margin-bottom: 14px; }
  .note { font-weight: 800; color: #ff5c39; font-size: 1.3rem; }
  p { line-height: 1.65; white-space: pre-wrap; }
  a.cta { display: block; text-align: center; margin-top: 24px; background: linear-gradient(90deg, #ff5c39, #ff2e88); color: #fff; font-weight: 700; padding: 15px; border-radius: 12px; text-decoration: none; }
</style>
</head>
<body>
<main>
  <div class="card">
    <div class="badge"><span>${escapeHtml(titre)}</span><span class="note">${note !== null ? `${note}/10` : ""}</span></div>
    <p>${escapeHtml(roast)}</p>
  </div>
  <a class="cta" href="/">🔥 Me faire griller à mon tour</a>
</main>
</body>
</html>`);
});

app.get("/api/og", (req, res) => {
  const titre = (typeof req.query.titre === "string" ? req.query.titre : "Verdict sans appel").slice(0, 60);
  const note = typeof req.query.note === "string" ? req.query.note.replace(/[^0-9]/g, "").slice(0, 2) : "";

  const canvas = createCanvas(1200, 630);
  const ctx = canvas.getContext("2d");
  const gradient = ctx.createLinearGradient(0, 0, 1200, 630);
  gradient.addColorStop(0, "#0d0b14");
  gradient.addColorStop(1, "#41173a");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 1200, 630);

  ctx.fillStyle = "#ff5c39";
  ctx.font = "bold 40px sans-serif";
  ctx.fillText("🔥 Grille mon profil", 80, 100);

  ctx.fillStyle = "#f4f1ea";
  ctx.font = "bold 68px sans-serif";
  const words = titre.split(/\s+/);
  let line = "";
  let y = 260;
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > 1040 && line) {
      ctx.fillText(line, 80, y);
      line = word;
      y += 84;
      if (y > 420) break;
    } else {
      line = test;
    }
  }
  if (line && y <= 420) ctx.fillText(line, 80, y);

  if (note) {
    ctx.fillStyle = "#ff5c39";
    ctx.font = "bold 170px sans-serif";
    ctx.fillText(`${note}/10`, 80, 560);
  }

  ctx.fillStyle = "#9a93a8";
  ctx.font = "30px sans-serif";
  ctx.fillText("Et toi, quelle note pour ton profil ?", 80, 610);

  canvas
    .encode("png")
    .then((png) => {
      res.setHeader("Content-Type", "image/png");
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.send(png);
    })
    .catch(() => res.status(500).json({ error: "og_error" }));
});

app.post("/api/roast", async (req, res) => {
  const ip = req.ip ?? "anonyme";
  const day = today();
  const existing = usage.get(ip);
  const entry = existing && existing.day === day ? existing : { day, count: 0 };

  const auth = req.headers.authorization;
  const passToken = auth?.startsWith("Bearer ") ? auth.slice(7) : undefined;
  const hasPass = verifyPass(passToken);

  if (!hasPass && entry.count >= FREE_DAILY_LIMIT) {
    return res.status(402).json({
      error: "limit_reached",
      message: `Limite de ${FREE_DAILY_LIMIT} roasts gratuits par jour atteinte.`,
    });
  }

  const target = typeof req.body?.target === "string" ? req.body.target : "profil";
  const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
  if (text.length < 20 || text.length > 2000) {
    return res.status(400).json({
      error: "bad_request",
      message: "Envoie un texte de 20 à 2000 caractères.",
    });
  }
  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: `Cible : ${target}\n\nProfil à griller :\n${text}` },
  ];

  try {
    const content = await chatComplete(messages);
    const parsed = parseVerdict(content);

    if (!hasPass) {
      entry.count += 1;
      usage.set(ip, entry);
    }

    res.json({ ...parsed, remaining: hasPass ? null : FREE_DAILY_LIMIT - entry.count });
  } catch (err) {
    const status = (err as { statusCode?: number })?.statusCode;
    if ((err as { noProvider?: boolean })?.noProvider) {
      return res.status(500).json({
        error: "missing_key",
        message: "Aucune clé IA configurée : ajoute GROQ_API_KEY (gratuit) ou MISTRAL_API_KEY au serveur.",
      });
    }
    const provider = groqKey ? "Groq" : "Mistral";
    const detail =
      status === 401
        ? "Clé API invalide ou expirée. Recrée-la et mets-la à jour sur le serveur."
        : status === 403
          ? "La clé API n'a pas les droits nécessaires pour ce modèle."
          : status === 402
            ? "Le compte lié à cette clé n'a pas d'accès API activé."
            : status === 429
              ? "Limite de débit atteinte. Attends un instant puis réessaie."
              : `L'appel à ${provider} a échoué. Réessaie dans un instant.`;
    console.error(`${provider} call failed${status ? ` with status ${status}` : ""}`);
    res.status(502).json({ error: "upstream_error", message: detail, status: status ?? null });
  }
});

function parseVerdict(content: string): { roast: string; titre: string; note: number | null } {
  const cleaned = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/, "");
  try {
    const data = JSON.parse(cleaned) as Record<string, unknown>;
    const roast = typeof data.roast === "string" && data.roast.trim() ? data.roast.trim() : cleaned;
    const titre = typeof data.titre === "string" && data.titre.trim() ? data.titre.trim() : SAFE_FALLBACK.titre;
    const note =
      typeof data.note === "number" && Number.isFinite(data.note)
        ? Math.min(10, Math.max(0, Math.round(data.note)))
        : SAFE_FALLBACK.note;
    return { roast, titre, note };
  } catch {
    return { roast: cleaned || "Aucune réponse générée.", ...SAFE_FALLBACK };
  }
}

app.listen(PORT, () => {
  console.log(`🔥 Grille mon profil lancé sur http://localhost:${PORT}`);
});
