import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { quoteRate } from '../services/rates.js';
import { getBalance, debitWalletForCall } from '../services/wallet.js';
import { dialCall, dialGroupCall, hangupCall } from '../services/telnyx.js';
import { billableSeconds, callCostMinor } from '../lib/money.js';

const router = Router();

function webhookBase(req) {
  return (
    process.env.API_PUBLIC_URL ||
    process.env.API_URL ||
    `${req.protocol}://${req.get('host')}`
  );
}

/** Quote rate before dial */
router.get('/quote', requireAuth, async (req, res) => {
  try {
    const to = String(req.query.to || '');
    if (!/^\+[1-9]\d{6,14}$/.test(to)) {
      return res.status(400).json({ error: 'Invalid E.164 number' });
    }
    const rate = await quoteRate(to);
    const balance = await getBalance(req.userId);
    res.json({ rate, balance });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Quote failed' });
  }
});

/** Start 1:1 outbound call */
router.post('/', requireAuth, async (req, res) => {
  try {
    const schema = z.object({
      to: z.string().regex(/^\+[1-9]\d{6,14}$/),
    });
    const { to } = schema.parse(req.body);

    const balance = await getBalance(req.userId);
    if (balance.balanceMinor < 50) {
      return res.status(402).json({ error: 'Insufficient balance', balance });
    }

    const rate = await quoteRate(to);
    const session = await prisma.callSession.create({
      data: {
        callerId: req.userId,
        direction: 'OUTBOUND',
        type: 'APP_TO_PHONE',
        status: 'INITIATED',
        destinationE164: to,
        destinationCountry: rate.countryIso2,
        isGroup: false,
        currency: rate.currency,
      },
    });

    const webhookUrl = `${webhookBase(req)}/webhooks/telnyx`;
    const dial = await dialCall({
      to,
      callSessionId: session.id,
      webhookUrl,
    });

    await prisma.providerCall.create({
      data: {
        callSessionId: session.id,
        providerId: 'telnyx',
        providerCallId: dial.providerCallId,
        status: dial.status,
      },
    });

    res.status(201).json({
      callSessionId: session.id,
      status: session.status,
      rate,
      providerCallId: dial.providerCallId,
      simulated: dial.simulated || false,
    });
  } catch (e) {
    if (e.name === 'ZodError') return res.status(400).json({ error: e.errors });
    console.error(e);
    res.status(500).json({ error: e.message || 'Call failed' });
  }
});

/** Start group / conference call */
router.post('/group', requireAuth, async (req, res) => {
  try {
    const schema = z.object({
      destinations: z
        .array(z.string().regex(/^\+[1-9]\d{6,14}$/))
        .min(2)
        .max(8),
    });
    const { destinations } = schema.parse(req.body);

    const balance = await getBalance(req.userId);
    if (balance.balanceMinor < 100) {
      return res.status(402).json({ error: 'Insufficient balance for group call' });
    }

    const rates = await Promise.all(destinations.map((d) => quoteRate(d)));
    const session = await prisma.callSession.create({
      data: {
        callerId: req.userId,
        direction: 'OUTBOUND',
        type: 'GROUP',
        status: 'INITIATED',
        destinationE164: destinations[0],
        destinations,
        isGroup: true,
        currency: 'USD',
        participants: {
          create: destinations.map((phoneE164) => ({
            phoneE164,
            role: 'callee',
            status: 'pending',
          })),
        },
      },
    });

    const webhookUrl = `${webhookBase(req)}/webhooks/telnyx`;
    const group = await dialGroupCall({
      destinations,
      callSessionId: session.id,
      webhookUrl,
    });

    for (const leg of group.legs) {
      await prisma.providerCall.create({
        data: {
          callSessionId: session.id,
          providerId: 'telnyx',
          providerCallId: leg.providerCallId,
          status: leg.status,
        },
      });
    }

    await prisma.callSession.update({
      where: { id: session.id },
      data: { conferenceName: group.conferenceName },
    });

    res.status(201).json({
      callSessionId: session.id,
      conferenceName: group.conferenceName,
      legs: group.legs,
      rates,
    });
  } catch (e) {
    if (e.name === 'ZodError') return res.status(400).json({ error: e.errors });
    console.error(e);
    res.status(500).json({ error: e.message || 'Group call failed' });
  }
});

/** Hang up */
router.post('/:id/hangup', requireAuth, async (req, res) => {
  try {
    const session = await prisma.callSession.findFirst({
      where: { id: req.params.id, callerId: req.userId },
      include: { providerCalls: true },
    });
    if (!session) return res.status(404).json({ error: 'Not found' });

    for (const pc of session.providerCalls) {
      try {
        await hangupCall(pc.providerCallId);
      } catch (err) {
        console.error('hangup leg', err.message);
      }
    }

    await prisma.callSession.update({
      where: { id: session.id },
      data: { status: 'COMPLETED', endedAt: new Date() },
    });

    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Hangup failed' });
  }
});

/** Call history */
router.get('/history', requireAuth, async (req, res) => {
  const calls = await prisma.callSession.findMany({
    where: { callerId: req.userId },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  res.json({ calls });
});

/**
 * Finalize billing for a completed call (used by webhook handler too).
 */
export async function finalizeCallBilling(sessionId, durationSeconds) {
  const session = await prisma.callSession.findUnique({
    where: { id: sessionId },
  });
  if (!session || session.costMinor > 0) return session;

  const rate = session.destinationE164
    ? await quoteRate(session.destinationE164)
    : {
        customerPricePerMinute: 25,
        connectionFee: 0,
        billingIncrementSeconds: 6,
        minimumCharge: 0,
      };

  const billable = billableSeconds(
    durationSeconds || 0,
    rate.billingIncrementSeconds || 6
  );
  const cost = callCostMinor({
    billableSecs: billable,
    pricePerMinuteMinor: rate.customerPricePerMinute,
    connectionFeeMinor: rate.connectionFee || 0,
    minimumChargeMinor: rate.minimumCharge || 0,
  });

  try {
    await debitWalletForCall({
      userId: session.callerId,
      amountMinor: cost,
      callSessionId: session.id,
      description: `Call to ${session.destinationE164}`,
    });
  } catch (e) {
    if (e.message === 'INSUFFICIENT_BALANCE') {
      console.warn('Insufficient balance at finalize', session.id);
    } else throw e;
  }

  return prisma.callSession.update({
    where: { id: session.id },
    data: {
      status: 'COMPLETED',
      durationSeconds: durationSeconds || 0,
      billableSeconds: billable,
      costMinor: cost,
      endedAt: new Date(),
    },
  });
}

export default router;
EOF