# CALLORA API

Production-oriented backend for CALLORA international calling.

## Stack
- Node.js + Express
- PostgreSQL (Neon) — schema applied
- Telnyx Voice (1:1 + group)
- Stripe PaymentIntents (wallet recharge)
- JWT auth (phone-based; OTP optional)

## Environment (`.env`)

```bash
DATABASE_URL=postgresql://...
TELNYX_API_KEY=...
TELNYX_CONNECTION_ID=3108443137933051872
TELNYX_FROM_NUMBER=+19454226152
STRIPE_SECRET_KEY=sk_...          # from dashboard.stripe.com
STRIPE_WEBHOOK_SECRET=whsec_...
API_PUBLIC_URL=https://api.yourdomain.com
JWT_ACCESS_SECRET=long-random-string
```

## Run

```bash
npm install
npx prisma generate   # after aligning Prisma @@map with DB
npm run dev           # :4000
```

## Endpoints

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /health | — | Status + Telnyx/Stripe flags |
| POST | /auth/phone | — | Signup/login, returns JWT |
| GET | /me | JWT | Profile + wallet |
| GET | /rates | — | Active call rates |
| GET | /calls/quote?to=+... | JWT | Rate + balance before dial |
| POST | /calls | JWT | Start 1:1 call `{ "to": "+..." }` |
| POST | /calls/group | JWT | Group call `{ "destinations": ["+...","+..."] }` |
| POST | /calls/:id/hangup | JWT | End call |
| GET | /calls/history | JWT | Recent calls |
| GET | /wallet | JWT | Balance |
| POST | /wallet/demo-credit | JWT | Dev-only top-up |
| POST | /payments/create-payment-intent | JWT | Stripe recharge |
| POST | /webhooks/telnyx | — | Telnyx call events |
| POST | /webhooks/stripe | — | Stripe payment events |

## Rates (seeded, USD/min)

| Country | From |
|---------|------|
| Eritrea | $0.29 |
| Ethiopia | $0.22 |
| Sudan | $0.26 |
| Somalia | $0.32 |
| Kenya | $0.14 |
| Nigeria | $0.12 |
| Egypt | $0.18 |
| UK | $0.08 |
| US | $0.05 |

Adjust in `call_rates` table anytime — no code change.

## Telnyx webhook

Set Voice app webhook URL to:

`https://YOUR_PUBLIC_API/webhooks/telnyx`

Without a public HTTPS URL, call status/billing updates won't arrive (dial may still start).

## Stripe

1. Create account at stripe.com  
2. Copy Secret key → `STRIPE_SECRET_KEY`  
3. Webhook endpoint `/webhooks/stripe` for `payment_intent.succeeded`  
4. Android: use Play Billing for in-app credit where Google requires it; Stripe for web

## Android

Point Expo app `EXPO_PUBLIC_API_URL` to this API.
EOF