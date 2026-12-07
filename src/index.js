import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';

import authRoutes from './routes/auth.js';
import callRoutes from './routes/calls.js';
import walletRoutes from './routes/wallet.js';
import stripeRoutes, { handleStripeWebhook } from './routes/stripe.js';
import webhookRoutes from './routes/webhooks.js';
import { listRates, seedDefaultRates } from './services/rates.js';
import { isTelnyxConfigured } from './services/telnyx.js';
import { requireAuth } from './middleware/auth.js';
import { prisma } from './lib/prisma.js';

const app = express();
const PORT = process.env.PORT || 4000;

app.use(helmet());
app.use(
  cors({
    origin: true,
    credentials: true,
  })
);

// Stripe webhook needs raw body — register before json parser
app.post(
  '/webhooks/stripe',
  express.raw({ type: 'application/json' }),
  (req, res, next) => {
    req.rawBody = req.body;
    try {
      req.body = JSON.parse(req.body.toString());
    } catch {
      /* keep buffer */
    }
    return handleStripeWebhook(req, res).catch(next);
  }
);

app.use(express.json({ limit: '1mb' }));

app.use(
  '/auth',
  rateLimit({ windowMs: 60_000, max: 30, standardHeaders: true })
);
app.use(
  '/calls',
  rateLimit({ windowMs: 60_000, max: 60, standardHeaders: true })
);

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    brand: process.env.BRAND_NAME || 'CALLORA',
    telnyx: isTelnyxConfigured(),
    stripe: Boolean(process.env.STRIPE_SECRET_KEY),
    time: new Date().toISOString(),
  });
});

app.use('/auth', authRoutes);
app.use('/calls', callRoutes);
app.use('/wallet', walletRoutes);
app.use('/payments', stripeRoutes);
app.use('/webhooks', webhookRoutes);

app.get('/rates', async (_req, res) => {
  try {
    const rates = await listRates();
    res.json({ rates });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/me', requireAuth, async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.userId },
    include: { profile: true, wallet: true },
  });
  if (!user) return res.status(404).json({ error: 'Not found' });
  res.json({
    id: user.id,
    phoneE164: user.phoneE164,
    referralCode: user.referralCode,
    displayName: user.profile?.displayName,
    wallet: user.wallet,
  });
});

async function boot() {
  try {
    await seedDefaultRates();
    console.log('Rates seeded');
  } catch (e) {
    console.warn('Rate seed skipped/failed:', e.message);
  }

  app.listen(PORT, () => {
    console.log(`CALLORA API on :${PORT}`);
    console.log(`Telnyx configured: ${isTelnyxConfigured()}`);
    console.log(`Stripe configured: ${Boolean(process.env.STRIPE_SECRET_KEY)}`);
  });
}

boot();
EOF