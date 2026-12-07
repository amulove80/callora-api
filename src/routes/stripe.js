import { Router } from 'express';
import Stripe from 'stripe';
import { requireAuth } from '../middleware/auth.js';
import { creditWallet } from '../services/wallet.js';
import { prisma } from '../lib/prisma.js';

const router = Router();

function getStripe() {
  if (!process.env.STRIPE_SECRET_KEY) return null;
  return new Stripe(process.env.STRIPE_SECRET_KEY);
}

/** Create PaymentIntent for wallet recharge */
router.post('/create-payment-intent', requireAuth, async (req, res) => {
  const stripe = getStripe();
  if (!stripe) {
    return res.status(503).json({
      error: 'Stripe not configured',
      message: 'Set STRIPE_SECRET_KEY to enable card payments',
    });
  }

  const amountMinor = parseInt(req.body.amountMinor, 10);
  if (!Number.isInteger(amountMinor) || amountMinor < 100 || amountMinor > 50000) {
    return res.status(400).json({ error: 'amountMinor must be 100–50000 cents' });
  }

  try {
    const intent = await stripe.paymentIntents.create({
      amount: amountMinor,
      currency: 'usd',
      metadata: {
        userId: req.userId,
        purpose: 'wallet_recharge',
      },
      automatic_payment_methods: { enabled: true },
    });

    await prisma.paymentTransaction.create({
      data: {
        userId: req.userId,
        provider: 'stripe',
        providerPaymentId: intent.id,
        amountMinor,
        currency: 'USD',
        status: 'PENDING',
        description: 'Wallet recharge',
      },
    });

    res.json({
      clientSecret: intent.client_secret,
      paymentIntentId: intent.id,
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

/**
 * Stripe webhook — credit wallet on payment_intent.succeeded
 * Mount with express.raw for signature verification in production.
 */
export async function handleStripeWebhook(req, res) {
  const stripe = getStripe();
  if (!stripe) return res.status(503).send('Stripe not configured');

  let event = req.body;
  const sig = req.headers['stripe-signature'];
  if (process.env.STRIPE_WEBHOOK_SECRET && sig) {
    try {
      event = stripe.webhooks.constructEvent(
        req.rawBody || req.body,
        sig,
        process.env.STRIPE_WEBHOOK_SECRET
      );
    } catch (err) {
      console.error('Stripe signature failed', err.message);
      return res.status(400).send(`Webhook Error: ${err.message}`);
    }
  }

  if (event.type === 'payment_intent.succeeded') {
    const pi = event.data.object;
    const userId = pi.metadata?.userId;
    const amountMinor = pi.amount;

    if (userId && amountMinor) {
      await prisma.paymentTransaction.updateMany({
        where: { providerPaymentId: pi.id },
        data: { status: 'SUCCEEDED' },
      });

      await creditWallet({
        userId,
        amountMinor,
        type: 'RECHARGE',
        description: 'Stripe wallet recharge',
        referenceType: 'payment',
        referenceId: pi.id,
        idempotencyKey: `stripe:${pi.id}`,
      });
    }
  }

  res.json({ received: true });
}

router.get('/status', (_req, res) => {
  res.json({
    configured: Boolean(process.env.STRIPE_SECRET_KEY),
  });
});

export default router;
EOF