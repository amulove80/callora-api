import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { getBalance, creditWallet } from '../services/wallet.js';
import { prisma } from '../lib/prisma.js';

const router = Router();

router.get('/', requireAuth, async (req, res) => {
  try {
    const balance = await getBalance(req.userId);
    res.json(balance);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to load wallet' });
  }
});

router.get('/transactions', requireAuth, async (req, res) => {
  try {
    const account = await prisma.ledgerAccount.findUnique({
      where: { code: `user_wallet:${req.userId}` },
    });
    if (!account) return res.json({ transactions: [] });

    const entries = await prisma.ledgerEntry.findMany({
      where: { accountId: account.id },
      include: { transaction: true },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    res.json({
      transactions: entries.map((e) => ({
        id: e.id,
        direction: e.direction,
        amountMinor: e.amountMinor,
        type: e.transaction.type,
        description: e.transaction.description,
        createdAt: e.createdAt,
      })),
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to load transactions' });
  }
});

/**
 * Demo credit endpoint — only in development.
 * Production recharges go through Stripe webhooks.
 */
router.post('/demo-credit', requireAuth, async (req, res) => {
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_DEMO_CREDIT !== 'true') {
    return res.status(403).json({ error: 'Demo credit disabled' });
  }
  const amountMinor = Math.min(
    Math.max(parseInt(req.body.amountMinor || '500', 10) || 500, 100),
    10000
  );
  const result = await creditWallet({
    userId: req.userId,
    amountMinor,
    type: 'RECHARGE',
    description: 'Demo wallet credit',
    referenceType: 'demo',
    referenceId: `${req.userId}:${Date.now()}`,
    idempotencyKey: `demo:${req.userId}:${Date.now()}`,
  });
  res.json({ wallet: result.wallet });
});

export default router;
EOF