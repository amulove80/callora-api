import { prisma } from '../lib/prisma.js';

/**
 * Ledger-backed wallet operations.
 * balanceMinor on Wallet is a cache; ledger is source of truth.
 */

async function ensureWallet(userId, tx = prisma) {
  let wallet = await tx.wallet.findUnique({ where: { userId } });
  if (!wallet) {
    wallet = await tx.wallet.create({
      data: { userId, currency: 'USD', balanceMinor: 0, promoBalanceMinor: 0 },
    });
  }
  return wallet;
}

async function ensureUserLedgerAccount(userId, tx = prisma) {
  const code = `user_wallet:${userId}`;
  let account = await tx.ledgerAccount.findUnique({ where: { code } });
  if (!account) {
    account = await tx.ledgerAccount.create({
      data: {
        code,
        name: `User wallet ${userId}`,
        type: 'liability',
        currency: 'USD',
      },
    });
  }
  return account;
}

/**
 * Credit wallet (recharge, promo, referral).
 */
export async function creditWallet({
  userId,
  amountMinor,
  type,
  description,
  referenceType,
  referenceId,
  idempotencyKey,
}) {
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) {
    throw new Error('amountMinor must be a positive integer');
  }

  return prisma.$transaction(async (tx) => {
    if (idempotencyKey) {
      const existing = await tx.ledgerTransaction.findUnique({
        where: { idempotencyKey },
      });
      if (existing) {
        return ensureWallet(userId, tx);
      }
    }

    const wallet = await ensureWallet(userId, tx);
    const userAccount = await ensureUserLedgerAccount(userId, tx);

    let platformCode =
      type === 'RECHARGE' ? 'platform_cash' : 'promo_liability';
    let platform = await tx.ledgerAccount.findUnique({ where: { code: platformCode } });
    if (!platform) {
      platform = await tx.ledgerAccount.create({
        data: {
          code: platformCode,
          name: platformCode,
          type: type === 'RECHARGE' ? 'asset' : 'liability',
          currency: 'USD',
        },
      });
    }

    const ledgerTx = await tx.ledgerTransaction.create({
      data: {
        type,
        description,
        referenceType,
        referenceId,
        idempotencyKey,
        createdBy: userId,
        entries: {
          create: [
            {
              accountId: userAccount.id,
              direction: 'credit',
              amountMinor,
              currency: 'USD',
            },
            {
              accountId: platform.id,
              direction: 'debit',
              amountMinor,
              currency: 'USD',
            },
          ],
        },
      },
    });

    const updated = await tx.wallet.update({
      where: { id: wallet.id },
      data: {
        balanceMinor: { increment: amountMinor },
        version: { increment: 1 },
      },
    });

    return { wallet: updated, ledgerTxId: ledgerTx.id };
  });
}

/**
 * Debit wallet for a completed call. Fails if insufficient balance.
 */
export async function debitWalletForCall({
  userId,
  amountMinor,
  callSessionId,
  description,
}) {
  if (!Number.isInteger(amountMinor) || amountMinor < 0) {
    throw new Error('invalid amount');
  }
  if (amountMinor === 0) {
    return ensureWallet(userId);
  }

  return prisma.$transaction(async (tx) => {
    const wallet = await ensureWallet(userId, tx);
    if (wallet.balanceMinor < amountMinor) {
      throw new Error('INSUFFICIENT_BALANCE');
    }

    const userAccount = await ensureUserLedgerAccount(userId, tx);
    let revenue = await tx.ledgerAccount.findUnique({
      where: { code: 'platform_revenue' },
    });
    if (!revenue) {
      revenue = await tx.ledgerAccount.create({
        data: {
          code: 'platform_revenue',
          name: 'Platform revenue',
          type: 'revenue',
          currency: 'USD',
        },
      });
    }

    await tx.ledgerTransaction.create({
      data: {
        type: 'CALL_DEBIT',
        description: description || `Call ${callSessionId}`,
        referenceType: 'call_session',
        referenceId: callSessionId,
        createdBy: userId,
        entries: {
          create: [
            {
              accountId: userAccount.id,
              direction: 'debit',
              amountMinor,
              currency: 'USD',
            },
            {
              accountId: revenue.id,
              direction: 'credit',
              amountMinor,
              currency: 'USD',
            },
          ],
        },
      },
    });

    return tx.wallet.update({
      where: { id: wallet.id },
      data: {
        balanceMinor: { decrement: amountMinor },
        version: { increment: 1 },
      },
    });
  });
}

export async function getBalance(userId) {
  const wallet = await ensureWallet(userId);
  return {
    balanceMinor: wallet.balanceMinor,
    promoBalanceMinor: wallet.promoBalanceMinor,
    currency: wallet.currency,
  };
}
EOF