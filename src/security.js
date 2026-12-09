import crypto from 'crypto';

const otpStore = new Map(); // phone -> { hash, exp, attempts }
const loginHits = new Map(); // ip -> { count, reset }

export function hashOtp(code) {
  return crypto.createHash('sha256').update(String(code)).digest('hex');
}

export function createOtp(phone) {
  const code = String(Math.floor(100000 + Math.random() * 900000));
  otpStore.set(phone, {
    hash: hashOtp(code),
    exp: Date.now() + 10 * 60 * 1000,
    attempts: 0,
  });
  return code;
}

export function verifyOtpCode(phone, code) {
  const row = otpStore.get(phone);
  if (!row) return false;
  if (Date.now() > row.exp) {
    otpStore.delete(phone);
    return false;
  }
  row.attempts += 1;
  if (row.attempts > 5) {
    otpStore.delete(phone);
    return false;
  }
  if (row.hash !== hashOtp(code)) return false;
  otpStore.delete(phone);
  return true;
}

export function rateLimitIp(ip, limit = 20, windowMs = 60_000) {
  const now = Date.now();
  let g = loginHits.get(ip);
  if (!g || now > g.reset) {
    g = { count: 0, reset: now + windowMs };
    loginHits.set(ip, g);
  }
  g.count += 1;
  return g.count <= limit;
}

/** Stripe signature validation */
export function verifyStripeSignature(rawBody, signature, secret) {
  if (!secret || !signature) return false;
  const parts = Object.fromEntries(
    signature.split(',').map((p) => {
      const [k, v] = p.split('=');
      return [k, v];
    })
  );
  const ts = parts.t;
  const sig = parts.v1;
  if (!ts || !sig) return false;
  const payload = `${ts}.${rawBody}`;
  const expected = crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  } catch {
    return false;
  }
}
