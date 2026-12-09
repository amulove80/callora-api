import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import { query } from './db.js';
import { createOtp, verifyOtpCode, rateLimitIp } from './security.js';

const app = express();
const PORT = process.env.PORT || 4000;
const JWT_SECRET = process.env.JWT_ACCESS_SECRET || 'callora-dev-secret-change-me';
const TELNYX_BASE = 'https://api.telnyx.com/v2';

app.use(helmet());
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '1mb' }));

function signToken(userId, phone) {
  return jwt.sign({ sub: userId, phone }, JWT_SECRET, { expiresIn: '30d' });
}

function auth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Unauthorized' });
  try {
    req.userId = jwt.verify(token, JWT_SECRET).sub;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid token' });
  }
}

function telnyxConfigured() {
  return Boolean(
    process.env.TELNYX_API_KEY &&
      process.env.TELNYX_CONNECTION_ID &&
      process.env.TELNYX_FROM_NUMBER &&
      process.env.FORCE_SIMULATE !== 'true'
  );
}

async function telnyxDial(to, callSessionId, extraState = {}) {
  if (!telnyxConfigured()) {
    return {
      providerCallId: `sim_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      simulated: true,
    };
  }
  const webhookUrl = `${process.env.API_PUBLIC_URL || ''}/webhooks/telnyx`;
  const res = await fetch(`${TELNYX_BASE}/calls`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.TELNYX_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      connection_id: process.env.TELNYX_CONNECTION_ID,
      to,
      from: process.env.TELNYX_FROM_NUMBER,
      webhook_url: webhookUrl || undefined,
      timeout_secs: 60,
      client_state: Buffer.from(
        JSON.stringify({ callSessionId, ...extraState })
      ).toString('base64'),
    }),
  });
  if (!res.ok) throw new Error(`Telnyx: ${await res.text()}`);
  const json = await res.json();
  return { providerCallId: json.data.call_control_id, simulated: false };
}

async function quoteRate(e164) {
  const digits = e164.replace(/\D/g, '');
  const { rows } = await query(
    `SELECT country_iso2, prefix, customer_price_per_minute, connection_fee,
            billing_increment_seconds, minimum_charge, currency
     FROM call_rates WHERE is_active = true`
  );
  rows.sort((a, b) => b.prefix.length - a.prefix.length);
  for (const r of rows) {
    if (digits.startsWith(r.prefix)) {
      return {
        countryIso2: r.country_iso2,
        prefix: r.prefix,
        customerPricePerMinute: r.customer_price_per_minute,
        connectionFee: r.connection_fee,
        billingIncrementSeconds: r.billing_increment_seconds,
        minimumCharge: r.minimum_charge,
        currency: r.currency,
      };
    }
  }
  return {
    countryIso2: 'XX',
    prefix: '',
    customerPricePerMinute: 35,
    connectionFee: 0,
    billingIncrementSeconds: 6,
    minimumCharge: 0,
    currency: 'USD',
  };
}

async function getBalance(userId) {
  const { rows } = await query(
    `SELECT balance_minor, promo_balance_minor, currency FROM wallets WHERE user_id = $1`,
    [userId]
  );
  if (!rows[0]) return { balanceMinor: 0, promoBalanceMinor: 0, currency: 'USD' };
  return {
    balanceMinor: rows[0].balance_minor,
    promoBalanceMinor: rows[0].promo_balance_minor,
    currency: rows[0].currency,
  };
}

async function creditWallet(userId, amountMinor, description) {
  await query(
    `INSERT INTO wallets (user_id, currency, balance_minor)
     VALUES ($1, 'USD', $2)
     ON CONFLICT (user_id) DO UPDATE
     SET balance_minor = wallets.balance_minor + $2, updated_at = now()`,
    [userId, amountMinor]
  );
  return getBalance(userId);
}

// ── Routes ──────────────────────────────────────────────

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    brand: 'CALLORA',
    telnyx: telnyxConfigured(),
    stripe: Boolean(process.env.STRIPE_SECRET_KEY),
    time: new Date().toISOString(),
  });
});

app.get('/rates', async (_req, res) => {
  try {
    const { rows } = await query(
      `SELECT country_iso2, prefix, customer_price_per_minute, currency
       FROM call_rates WHERE is_active = true ORDER BY country_iso2`
    );
    res.json({
      rates: rows.map((r) => ({
        countryIso2: r.country_iso2,
        prefix: r.prefix,
        customerPricePerMinute: r.customer_price_per_minute,
        currency: r.currency,
      })),
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});


app.post('/auth/otp/request', async (req, res) => {
  try {
    const ip = req.headers['x-forwarded-for']?.toString().split(',')[0] || req.ip;
    if (!rateLimitIp(ip, 10, 60_000)) {
      return res.status(429).json({ error: 'Too many requests' });
    }
    const phoneE164 = String(req.body?.phoneE164 || '');
    if (!/^\+[1-9]\d{6,14}$/.test(phoneE164)) {
      return res.status(400).json({ error: 'Invalid phone' });
    }
    const code = createOtp(phoneE164);
    // SMS: integrate Telnyx Messaging when sender number configured
    if (process.env.TELNYX_SMS_FROM && process.env.TELNYX_API_KEY) {
      try {
        await fetch('https://api.telnyx.com/v2/messages', {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + process.env.TELNYX_API_KEY,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: process.env.TELNYX_SMS_FROM,
            to: phoneE164,
            text: 'CALLORA code: ' + code + ' (expires in 10 minutes)',
          }),
        });
      } catch (e) {
        console.error('SMS send failed', e.message);
      }
    } else {
      console.log('[CALLORA OTP]', phoneE164, code);
    }
    const payload = { ok: true };
    if (process.env.NODE_ENV !== 'production' || process.env.OTP_DEV_RETURN === 'true') {
      payload.devCode = code;
    }
    res.json(payload);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/auth/otp/verify', async (req, res) => {
  try {
    const ip = req.headers['x-forwarded-for']?.toString().split(',')[0] || req.ip;
    if (!rateLimitIp(ip, 20, 60_000)) {
      return res.status(429).json({ error: 'Too many requests' });
    }
    const phoneE164 = String(req.body?.phoneE164 || '');
    const code = String(req.body?.code || '');
    if (!/^\+[1-9]\d{6,14}$/.test(phoneE164) || !code) {
      return res.status(400).json({ error: 'Invalid request' });
    }
    if (!verifyOtpCode(phoneE164, code)) {
      return res.status(401).json({ error: 'Invalid or expired code' });
    }
    // reuse login body logic by internal redirect - call same DB path
    let { rows } = await query(
      `SELECT id, phone_e164, referral_code FROM users WHERE phone_e164 = $1`,
      [phoneE164]
    );
    let user = rows[0];
    if (!user) {
      const id = randomUUID();
      const refCode = Math.random().toString(36).slice(2, 10).toUpperCase();
      await query(
        `INSERT INTO users (id, phone_e164, status, phone_verified_at, referral_code)
         VALUES ($1, $2, 'ACTIVE', now(), $3)`,
        [id, phoneE164, refCode]
      );
      await query(`INSERT INTO user_profiles (user_id, display_name) VALUES ($1, $2)`, [id, null]);
      await query(
        `INSERT INTO wallets (user_id, currency, balance_minor) VALUES ($1, 'USD', 100)`,
        [id]
      );
      user = { id, phone_e164: phoneE164, referral_code: refCode };
    }
    const token = signToken(user.id, user.phone_e164);
    res.json({
      token,
      user: {
        id: user.id,
        phoneE164: user.phone_e164,
        referralCode: user.referral_code,
      },
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

app.post('/auth/phone', async (req, res) => {
  try {
    const body = z
      .object({
        phoneE164: z.string().regex(/^\+[1-9]\d{6,14}$/),
        displayName: z.string().max(80).optional(),
        referralCode: z.string().max(16).optional(),
      })
      .parse(req.body);

    let { rows } = await query(
      `SELECT id, phone_e164, referral_code FROM users WHERE phone_e164 = $1`,
      [body.phoneE164]
    );
    let user = rows[0];
    let isNew = false;

    if (!user) {
      isNew = true;
      const id = randomUUID();
      const refCode = Math.random().toString(36).slice(2, 10).toUpperCase();
      await query(
        `INSERT INTO users (id, phone_e164, status, phone_verified_at, referral_code)
         VALUES ($1, $2, 'ACTIVE', now(), $3)`,
        [id, body.phoneE164, refCode]
      );
      await query(
        `INSERT INTO user_profiles (user_id, display_name) VALUES ($1, $2)`,
        [id, body.displayName || null]
      );
      await query(
        `INSERT INTO wallets (user_id, currency, balance_minor) VALUES ($1, 'USD', 100)`,
        [id]
      );
      user = { id, phone_e164: body.phoneE164, referral_code: refCode };
    }

    const token = signToken(user.id, user.phone_e164);
    res.json({
      token,
      isNew,
      user: {
        id: user.id,
        phoneE164: user.phone_e164,
        referralCode: user.referral_code,
      },
    });
  } catch (e) {
    if (e.name === 'ZodError') return res.status(400).json({ error: e.errors });
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

app.get('/me', auth, async (req, res) => {
  const { rows } = await query(
    `SELECT u.id, u.phone_e164, u.referral_code, p.display_name,
            w.balance_minor, w.currency
     FROM users u
     LEFT JOIN user_profiles p ON p.user_id = u.id
     LEFT JOIN wallets w ON w.user_id = u.id
     WHERE u.id = $1`,
    [req.userId]
  );
  const u = rows[0];
  if (!u) return res.status(404).json({ error: 'Not found' });
  res.json({
    id: u.id,
    phoneE164: u.phone_e164,
    referralCode: u.referral_code,
    displayName: u.display_name,
    wallet: { balanceMinor: u.balance_minor || 0, currency: u.currency || 'USD' },
  });
});

app.get('/wallet', auth, async (req, res) => {
  res.json(await getBalance(req.userId));
});

app.post('/wallet/demo-credit', auth, async (req, res) => {
  const amount = Math.min(Math.max(parseInt(req.body.amountMinor || '500', 10), 100), 10000);
  const balance = await creditWallet(req.userId, amount, 'Demo credit');
  res.json({ wallet: balance });
});

app.get('/calls/quote', auth, async (req, res) => {
  const to = String(req.query.to || '');
  if (!/^\+[1-9]\d{6,14}$/.test(to)) {
    return res.status(400).json({ error: 'Invalid number' });
  }
  const rate = await quoteRate(to);
  const balance = await getBalance(req.userId);
  res.json({ rate, balance });
});

app.post('/calls', auth, async (req, res) => {
  try {
    const { to } = z
      .object({ to: z.string().regex(/^\+[1-9]\d{6,14}$/) })
      .parse(req.body);

    const balance = await getBalance(req.userId);
    if (balance.balanceMinor < 50) {
      return res.status(402).json({ error: 'Insufficient balance', balance });
    }
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { rows: recentCalls } = await query(
      `SELECT count(*)::int AS c FROM call_sessions WHERE caller_id = $1 AND created_at > $2`,
      [req.userId, hourAgo]
    );
    if ((recentCalls[0]?.c || 0) >= Number(process.env.MAX_CALLS_PER_HOUR || 30)) {
      return res.status(429).json({ error: 'Call rate limit — try later' });
    }

    const rate = await quoteRate(to);
    const sessionId = randomUUID();
    await query(
      `INSERT INTO call_sessions
       (id, caller_id, direction, type, status, destination_e164, destination_country, is_group, currency)
       VALUES ($1, $2, 'OUTBOUND', 'APP_TO_PHONE', 'INITIATED', $3, $4, false, $5)`,
      [sessionId, req.userId, to, rate.countryIso2, rate.currency]
    );

    const dial = await telnyxDial(to, sessionId);
    await query(
      `INSERT INTO provider_calls (call_session_id, provider_id, provider_call_id, status)
       VALUES ($1, 'telnyx', $2, 'initiated')`,
      [sessionId, dial.providerCallId]
    );

    res.status(201).json({
      callSessionId: sessionId,
      status: 'INITIATED',
      rate,
      providerCallId: dial.providerCallId,
      simulated: dial.simulated,
    });
  } catch (e) {
    if (e.name === 'ZodError') return res.status(400).json({ error: e.errors });
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

app.post('/calls/group', auth, async (req, res) => {
  try {
    const { destinations } = z
      .object({
        destinations: z.array(z.string().regex(/^\+[1-9]\d{6,14}$/)).min(2).max(8),
      })
      .parse(req.body);

    const balance = await getBalance(req.userId);
    if (balance.balanceMinor < 100) {
      return res.status(402).json({ error: 'Insufficient balance' });
    }

    const sessionId = randomUUID();
    const conferenceName = `callora-${sessionId.slice(0, 8)}`;
    await query(
      `INSERT INTO call_sessions
       (id, caller_id, direction, type, status, destination_e164, destinations, is_group, conference_name, currency)
       VALUES ($1, $2, 'OUTBOUND', 'GROUP', 'INITIATED', $3, $4::jsonb, true, $5, 'USD')`,
      [sessionId, req.userId, destinations[0], JSON.stringify(destinations), conferenceName]
    );

    const legs = [];
    for (const to of destinations) {
      const dial = await telnyxDial(to, sessionId, {
        isGroup: true,
        conferenceName,
      });
      await query(
        `INSERT INTO provider_calls (call_session_id, provider_id, provider_call_id, status)
         VALUES ($1, 'telnyx', $2, 'initiated')`,
        [sessionId, dial.providerCallId]
      );
      legs.push({ destination: to, providerCallId: dial.providerCallId, simulated: dial.simulated });
    }

    res.status(201).json({ callSessionId: sessionId, conferenceName, legs });
  } catch (e) {
    if (e.name === 'ZodError') return res.status(400).json({ error: e.errors });
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

app.post('/calls/:id/hangup', auth, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT provider_call_id FROM provider_calls pc
       JOIN call_sessions cs ON cs.id = pc.call_session_id
       WHERE cs.id = $1 AND cs.caller_id = $2`,
      [req.params.id, req.userId]
    );
    for (const r of rows) {
      if (telnyxConfigured() && !String(r.provider_call_id).startsWith('sim_')) {
        await fetch(
          `${TELNYX_BASE}/calls/${encodeURIComponent(r.provider_call_id)}/actions/hangup`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${process.env.TELNYX_API_KEY}`,
              'Content-Type': 'application/json',
            },
            body: '{}',
          }
        ).catch(() => {});
      }
    }
    await query(
      `UPDATE call_sessions SET status = 'COMPLETED', ended_at = now() WHERE id = $1`,
      [req.params.id]
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/calls/history', auth, async (req, res) => {
  const { rows } = await query(
    `SELECT id, destination_e164, status, duration_seconds, cost_minor, currency, created_at, is_group
     FROM call_sessions WHERE caller_id = $1 ORDER BY created_at DESC LIMIT 50`,
    [req.userId]
  );
  res.json({
    calls: rows.map((r) => ({
      id: r.id,
      destinationE164: r.destination_e164,
      status: r.status,
      durationSeconds: r.duration_seconds,
      costMinor: r.cost_minor,
      currency: r.currency,
      createdAt: r.created_at,
      isGroup: r.is_group,
    })),
  });
});

app.post('/webhooks/telnyx', async (req, res) => {
  try {
    const payload = req.body?.data?.payload || {};
    const eventType = req.body?.data?.event_type || 'unknown';
    const callControlId = payload.call_control_id;
    await query(
      `INSERT INTO webhook_events (provider, event_id, event_type, payload, processed_at)
       VALUES ('telnyx', $1, $2, $3::jsonb, now())`,
      [req.body?.data?.id || null, eventType, JSON.stringify(req.body || {})]
    ).catch(() => {});

    if (callControlId) {
      await query(
        `UPDATE provider_calls SET status = $1, updated_at = now() WHERE provider_call_id = $2`,
        [payload.state || eventType, callControlId]
      ).catch(() => {});
    }
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'webhook failed' });
  }
});

// Stripe PaymentIntent (optional)
app.post('/payments/create-payment-intent', auth, async (req, res) => {
  if (!process.env.STRIPE_SECRET_KEY) {
    return res.status(503).json({ error: 'Stripe not configured' });
  }
  try {
    const Stripe = (await import('stripe')).default;
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
    const amountMinor = parseInt(req.body.amountMinor, 10);
    if (!Number.isInteger(amountMinor) || amountMinor < 100 || amountMinor > 50000) {
      return res.status(400).json({ error: 'Invalid amount' });
    }
    const intent = await stripe.paymentIntents.create({
      amount: amountMinor,
      currency: 'usd',
      metadata: { userId: req.userId, purpose: 'wallet_recharge' },
      automatic_payment_methods: { enabled: true },
    });
    res.json({ clientSecret: intent.client_secret, paymentIntentId: intent.id });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.listen(PORT, () => {
  console.log(`CALLORA API :${PORT} telnyx=${telnyxConfigured()}`);
});
