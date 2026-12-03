# GrilleProfil 🔥
L'utilisateur colle son profil (Tinder, LinkedIn, bio Insta, CV, message de groupe) et l'IA le grille avec humour.

Deux moteurs IA au choix (le premier configuré gagne) :
- **`GROQ_API_KEY`** — 100 % gratuit, sans carte bancaire ([console.groq.com/keys](https://console.groq.com/keys)), ~14 000 requêtes/jour. Modèle par défaut : `llama-3.3-70b-versatile` (personnalisable via `GROQ_MODEL`).
- **`MISTRAL_API_KEY`** — `mistral-small-latest` via le SDK officiel TypeScript `@mistralai/mistralai` (nécessite pay-as-you-go sur console.mistral.ai).

## Boucle virale + monétisation

- **Partage** : chaque verdict a sa page publique `/s?d=...` avec **carte OG générée à la demande** (image 1200×630 avec le titre et la note) → les partages X/WhatsApp/Discord affichent une carte accrocheuse qui ramène des visiteurs.
- **Paywall** : 3 roasts gratuits par jour (limite appliquée côté serveur par IP), puis au choix un **pass journée à 2,99 €** ou un **abonnement mensuel** (Stripe Checkout, gérés côté serveur). Le pass est un token signé HMAC par le serveur (non falsifiable), vérifié à chaque appel.
- **Sécurité** : les clés IA et Stripe vivent uniquement côté serveur, jamais exposées au navigateur.

## Installation

```bash
npm install
cp .env.example .env   # puis renseignez MISTRAL_API_KEY dans .env
```

Optionnel dans `.env` :
- `STRIPE_SECRET_KEY` : clé secrète Stripe (`sk_test_...` en test, `sk_live_...` en production) → active le vrai tunnel de paiement Stripe Checkout.
- `SUBSCRIPTION_PRICE_CENTS` : prix mensuel en centimes (ex. `499` = 4,99 €/mois) → ajoute l'option abonnement au paywall.
- `STRIPE_PAYMENT_LINK` : alternative sans code — lien de paiement Stripe simple.
- `APP_URL` : URL publique de l'app (ex. `https://grille-mon-profil.fly.dev`) pour les redirections Stripe en production.
- `PASS_SECRET` : secret HMAC pour signer les pass (dérivé de `MISTRAL_API_KEY` si absent — définissez-le pour qu'il survive aux rotations de clé).
- `FREE_DAILY_LIMIT` : nombre de roasts gratuits par jour (défaut `3`).
- `PORT` : port d'écoute (défaut `3000`).

## 💰 Activer les paiements (5 minutes)

1. Créez un compte sur [stripe.com](https://stripe.com) (gratuit, facturation à l'usage).
2. **Test** : `Développeurs → Clés API` → copiez la clé secrète de test `sk_test_...` dans `STRIPE_SECRET_KEY`.
3. Lancez l'app, épuisez vos 3 roasts gratuits, cliquez « Payer maintenant » → page Stripe Checkout.
4. Payez avec la carte de test `4242 4242 4242 4242` (date future, CVC quelconque) → retour sur l'app, badge « PASS ACTIF », roasts illimités.
5. **Production** : activez votre compte Stripe (identité + IBAN pour les virements), remplacez par `sk_live_...` et définissez `APP_URL` sur votre domaine.

L'argent arrive sur votre compte bancaire Stripe (virements automatiques, par défaut tous les 7 jours). Pour l'abonnement mensuel, mettez aussi `SUBSCRIPTION_PRICE_CENTS=499` dans `.env` (annulable par le client à tout moment depuis Stripe).

## 🚀 Déployer (10 minutes)

Le dépôt contient un `Dockerfile` prêt à l'emploi — trois options :**

**Railway (le plus simple)**
1. [railway.com](https://railway.com) → « New Project » → « Deploy from GitHub repo » → sélectionnez `GrilleProfil` (le Dockerfile est détecté automatiquement).
2. Onglet « Variables » : ajoutez `MISTRAL_API_KEY`, `STRIPE_SECRET_KEY`, `SUBSCRIPTION_PRICE_CENTS`, `PASS_SECRET` (chaîne aléatoire), `APP_URL` (l'URL publique fournie par Railway).
3. « Settings → Networking → Generate Domain » → votre app est en ligne.

**Fly.io** : `fly launch` (détecte le Dockerfile) puis `fly secrets set MISTRAL_API_KEY=... STRIPE_SECRET_KEY=...` et `fly deploy`.

**Render** : « New → Web Service » → connectez le dépôt → environnement Docker → ajoutez les variables d'environnement.

Ensuite mettez `APP_URL=https://votre-domaine` pour que les images OG et les redirections Stripe pointent au bon endroit.

## 📈 Pistes pour maximiser les revenus

- **Prix** : 2,99 € le pass journée est un bon prix d'impulsion ; testez 1,99 € (volume) vs 4,99 € (marge).
- **Abonnement** : ajoutez plus tard un pass « semaine/mois » via `mode: "subscription"` dans `server.ts`.
- **Virailité** : la note /10 partagée est le hook — ajoutez une image OG dynamique (verdict en carte) pour des partages encore plus cliquables sur X/WhatsApp.
- **Volume** : chaque roast coûte ~0,001 € avec `mistral-small-latest` → marge très large dès le premier pass vendu.

## Lancement

```bash
npm run dev
# → http://localhost:3000
```

## Structure

- `server.ts` — serveur Express : sert l'interface, expose `POST /api/roast` (appel Mistral côté serveur), `POST /api/checkout` (Stripe Checkout), `GET /api/verify` (validation du paiement → pass signé) et `GET /api/config`.
- `public/index.html` — interface de chat autonome (aucun framework, une seule page).
- `GET /s?d=...` — page de partage publique d'un verdict (meta OG dynamiques + CTA).
- `GET /api/og` — carte OG 1200×630 en PNG, générée à la demande.
- `Dockerfile` — image de production prête pour Railway / Fly.io / Render.
