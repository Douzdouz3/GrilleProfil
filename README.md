# GrilleProfil 🔥
L'utilisateur colle son profil (Tinder, LinkedIn, bio Insta, CV, message de groupe) et l'IA le grille avec humour via `mistral-small-latest` (SDK officiel TypeScript `@mistralai/mistralai`).

## Boucle virale + monétisation

- **Partage** : bouton « Copier le verdict » et « Partager le défi » (Web Share API avec fallback presse-papier) → chaque roast partagé ramène de nouveaux visiteurs.
- **Paywall** : 3 roasts gratuits par jour (limite appliquée côté serveur par IP), ensuite un pass journée à 2,99 € via un lien de paiement Stripe.
- **Sécurité** : `MISTRAL_API_KEY` vit uniquement côté serveur, jamais exposée au navigateur.

## Installation

```bash
npm install
cp .env.example .env   # puis renseignez MISTRAL_API_KEY dans .env
```

Optionnel dans `.env` :
- `STRIPE_PAYMENT_LINK` : lien de paiement Stripe (ex. `https://buy.stripe.com/...`) pour activer le paywall.
- `FREE_DAILY_LIMIT` : nombre de roasts gratuits par jour (défaut `3`).
- `PORT` : port d'écoute (défaut `3000`).

## Lancement

```bash
npm run dev
# → http://localhost:3000
```

## Structure

- `server.ts` — serveur Express : sert l'interface, expose `POST /api/roast` (appel Mistral côté serveur) et `GET /api/config`.
- `public/index.html` — interface de chat autonome (aucun framework, une seule page).
