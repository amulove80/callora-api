import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { signAccessToken } from '../middleware/auth.js';
import { creditWallet } from '../services/wallet.js';

const router = Router();

function makeReferralCode() {
  return Math.random().toString(36).slice(2, 10).toUpperCase();
}

/** Demo auth: phone-based signup/login without OTP (OTP can be added with Twilio Verify). */
router.post('/phone', async (req, res) => {
  try {
    const schema = z.object({
      phoneE164: z.string().regex(/^\+[1-9]\d{6,14}$/),
      displayName: z.string().max(80).optional(),
      referralCode: z.string().max(16).optional(),
    });
    const body = schema.parse(req.body);

    let user = await prisma.user.findUnique({
      where: { phoneE164: body.phoneE164 },
    });

    let isNew = false;
    if (!user) {
      isNew = true;
      let referredById = null;
      if (body.referralCode) {
        const ref = await prisma.user.findUnique({
          where: { referralCode: body.referralCode.toUpperCase() },
        });
        if (ref) referredById = ref.id;
      }

      user = await prisma.user.create({
        data: {
          phoneE164: body.phoneE164,
          status: 'ACTIVE',
          phoneVerifiedAt: new Date(),
          referralCode: makeReferralCode(),
          referredById,
          profile: {
            create: { displayName: body.displayName || null },
          },
          wallet: {
            create: { currency: 'USD', balanceMinor: 0 },
          },
        },
      });

      // Starter promo credit $1.00
      await creditWallet({
        userId: user.id,
        amountMinor: 100,
        type: 'PROMOTIONAL_CREDIT',
        description: 'Welcome credit',
        referenceType: 'signup',
        referenceId: user.id,
        idempotencyKey: `welcome:${user.id}`,
      });
    }

    const token = signAccessToken(user);
    res.json({
      token,
      isNew,
      user: {
        id: user.id,
        phoneE164: user.phoneE164,
        referralCode: user.referralCode,
      },
    });
  } catch (e) {
    if (e.name === 'ZodError') {
      return res.status(400).json({ error: e.errors });
    }
    console.error(e);
    res.status(500).json({ error: 'Auth failed' });
  }
});

export default router;
EOF