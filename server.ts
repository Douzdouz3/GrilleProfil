import "dotenv/config";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Mistral } from "@mistralai/mistralai";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3000);
const MODEL = "mistral-small-latest";
const FREE_DAILY_LIMIT = Math.max(0, Number(process.env.FREE_DAILY_LIMIT ?? 3));

const apiKey = process.env.MISTRAL_API_KEY;
const client = apiKey ? new Mistral({ apiKey }) : null;

const SYSTEM_PROMPT = `Tu es "Grille-Profils", un humoriste piquant mais jamais méchant.
On te donne le profil d'une personne (Tinder, LinkedIn, bio Instagram, CV ou message d'un groupe d'amis).
Réponds STRICTEMENT en JSON valide, sans texte autour, au format :
{"roast": "<taquinerie cinglante de 60 à 110 mots, en français, drôle et partageable, sans insulte ni propos discriminatoire>", "titre": "<3 à 5 mots, style badge>, ", "note": <entier de 0 à 10, note d'originalité du profil>}`;
const SAFE_FALLBACK = { titre: "Verdict sans appel", note: null as number | null };

const usage = new Map<string, { day: string; count: number }>();
const today = () => new Date().toISOString().slice(0, 10);

const app = express();
app.use(express.json({ limit: "16kb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/config", (_req, res) => {
  res.json({
    freeLimit: FREE_DAILY_LIMIT,
    paymentLink: process.env.STRIPE_PAYMENT_LINK || null,
  });
});

app.post("/api/roast", async (req, res) => {
  const ip = req.ip ?? "anonyme";
  const day = today();
  const existing = usage.get(ip);
  const entry = existing && existing.day === day ? existing : { day, count: 0 };

  if (entry.count >= FREE_DAILY_LIMIT) {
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

    entry.count += 1;
    usage.set(ip, entry);

    res.json({ ...parsed, remaining: FREE_DAILY_LIMIT - entry.count });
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
