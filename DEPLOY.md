# Deploy CALLORA API to Railway

## 1. Push code to GitHub

Create a new GitHub repo (e.g. callora-api), then:

```bash
cd callora-api
git init
git add src package.json Dockerfile railway.toml README.md
git commit -m "CALLORA API"
git branch -M main
git remote add origin https://github.com/YOUR_USER/callora-api.git
git push -u origin main
```

Do NOT commit `.env` (secrets go in Railway UI only).

## 2. Railway

1. https://railway.app → Login with GitHub
2. New Project → Deploy from GitHub repo → select callora-api
3. Railway builds automatically

## 3. Variables (Railway → Variables)

```
DATABASE_URL=postgresql://neondb_owner:...@...neon.tech/neondb?sslmode=require
TELNYX_API_KEY=KEY...
TELNYX_CONNECTION_ID=3108443137933051872
TELNYX_FROM_NUMBER=+19454226152
JWT_ACCESS_SECRET=pick-a-long-random-string-at-least-32-chars
API_PUBLIC_URL=https://YOUR-SERVICE.up.railway.app
FORCE_SIMULATE=false
NODE_ENV=production
PORT=4000
```

After first deploy, copy the public URL Railway shows and set API_PUBLIC_URL to that exact URL, then redeploy.

Optional Stripe:
```
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
```

## 4. Verify

Open: https://YOUR-SERVICE.up.railway.app/health

Expect: `{"ok":true,"brand":"CALLORA","telnyx":true,...}`

## 5. Telnyx webhook

Portal → Voice app CALLORA → Webhook URL:
https://YOUR-SERVICE.up.railway.app/webhooks/telnyx

## 6. Android

In apps/mobile, set:
EXPO_PUBLIC_API_URL=https://YOUR-SERVICE.up.railway.app
