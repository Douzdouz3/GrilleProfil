import "dotenv/config";
import crypto from "node:crypto";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Mistral } from "@mistralai/mistralai";
import Stripe from "stripe";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3000);
const MODEL = "mistral-small-latest";
const FREE_DAILY_LIMIT = Math.max(0, Number(process.env.FREE_DAILY_LIMIT ?? 3));
const PASS_PRICE_CENTS = 299;

const apiKey = process.env.MISTRAL_API_KEY;
const client = apiKey ? new Mistral({ apiKey }) : null;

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
const tomorrow = () => new Date(Date.now() + 24 * 3600 * 1000).toISOString().slice(0, 10);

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
  const origin = process.env.APP_URL || `${req.protocol}://${req.get("host")}`;
  try {
    const session = await stripe.checkout.sessions.create({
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
    });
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
    if (session.payment_status !== "paid") {
      return res.status(402).json({ error: "unpaid", message: "Paiement non confirmé." });
    }
    const expires = tomorrow();
    res.json({ pass: signPass(expires), expires });
  } catch {
    res.status(502).json({ error: "stripe_error", message: "Vérification du paiement impossible." });
  }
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
  if (!client) {
    return res.status(500).json({
      error: "missing_key",
      message: "MISTRAL_API_KEY n'est pas configurée sur le serveur.",
    });
  }

  try {
    const response = await client.chat.complete({
      model: MODEL,
      temperature: 0.9,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: `Cible : ${target}\n\nProfil à griller :\n${text}` },
      ],
    });

    const raw = response.choices?.[0]?.message?.content;
    const content = typeof raw === "string" ? raw : "";
    const parsed = parseVerdict(content);

    if (!hasPass) {
      entry.count += 1;
      usage.set(ip, entry);
    }

    res.json({ ...parsed, remaining: hasPass ? null : FREE_DAILY_LIMIT - entry.count });
  } catch {
    res.status(502).json({
      error: "upstream_error",
      message: "L'appel à Mistral a échoué. Réessaie dans un instant.",
    });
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
