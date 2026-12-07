import { prisma } from '../lib/prisma.js';

/** Competitive starting rates (customer price, minor units per minute). Admin can change in DB. */
export const DEFAULT_RATES = [
  { countryIso2: 'ER', name: 'Eritrea', prefix: '291', customerPricePerMinute: 29, providerCostPerMinute: 18 },
  { countryIso2: 'ET', name: 'Ethiopia', prefix: '251', customerPricePerMinute: 22, providerCostPerMinute: 12 },
  { countryIso2: 'SD', name: 'Sudan', prefix: '249', customerPricePerMinute: 26, providerCostPerMinute: 15 },
  { countryIso2: 'SO', name: 'Somalia', prefix: '252', customerPricePerMinute: 32, providerCostPerMinute: 20 },
  { countryIso2: 'DJ', name: 'Djibouti', prefix: '253', customerPricePerMinute: 28, providerCostPerMinute: 16 },
  { countryIso2: 'KE', name: 'Kenya', prefix: '254', customerPricePerMinute: 14, providerCostPerMinute: 7 },
  { countryIso2: 'UG', name: 'Uganda', prefix: '256', customerPricePerMinute: 16, providerCostPerMinute: 8 },
  { countryIso2: 'NG', name: 'Nigeria', prefix: '234', customerPricePerMinute: 12, providerCostPerMinute: 6 },
  { countryIso2: 'GH', name: 'Ghana', prefix: '233', customerPricePerMinute: 14, providerCostPerMinute: 7 },
  { countryIso2: 'EG', name: 'Egypt', prefix: '20', customerPricePerMinute: 18, providerCostPerMinute: 9 },
  { countryIso2: 'US', name: 'United States', prefix: '1', customerPricePerMinute: 5, providerCostPerMinute: 2 },
  { countryIso2: 'CA', name: 'Canada', prefix: '1', customerPricePerMinute: 5, providerCostPerMinute: 2 },
  { countryIso2: 'GB', name: 'United Kingdom', prefix: '44', customerPricePerMinute: 8, providerCostPerMinute: 3 },
];

export async function seedDefaultRates() {
  for (const r of DEFAULT_RATES) {
    const existing = await prisma.callRate.findFirst({
      where: { countryIso2: r.countryIso2, prefix: r.prefix, isActive: true },
    });
    if (!existing) {
      await prisma.callRate.create({
        data: {
          countryIso2: r.countryIso2,
          prefix: r.prefix,
          providerCostPerMinute: r.providerCostPerMinute,
          customerPricePerMinute: r.customerPricePerMinute,
          connectionFee: 0,
          billingIncrementSeconds: 6,
          minimumCharge: 0,
          currency: 'USD',
          isActive: true,
        },
      });
    }
  }
}

/**
 * Longest-prefix match for E.164 destination.
 */
export async function quoteRate(e164) {
  const digits = e164.replace(/\D/g, '');
  const rates = await prisma.callRate.findMany({
    where: { isActive: true },
    orderBy: { prefix: 'desc' },
  });

  // Prefer longer prefix match
  const sorted = rates.sort((a, b) => b.prefix.length - a.prefix.length);
  for (const rate of sorted) {
    if (digits.startsWith(rate.prefix)) {
      return {
        countryIso2: rate.countryIso2,
        prefix: rate.prefix,
        customerPricePerMinute: rate.customerPricePerMinute,
        connectionFee: rate.connectionFee,
        billingIncrementSeconds: rate.billingIncrementSeconds,
        minimumCharge: rate.minimumCharge,
        currency: rate.currency,
        estimatedCostForOneMinute:
          rate.customerPricePerMinute + rate.connectionFee,
      };
    }
  }

  // Fallback default international
  return {
    countryIso2: 'XX',
    prefix: '',
    customerPricePerMinute: 35,
    connectionFee: 0,
    billingIncrementSeconds: 6,
    minimumCharge: 0,
    currency: 'USD',
    estimatedCostForOneMinute: 35,
  };
}

export async function listRates() {
  return prisma.callRate.findMany({
    where: { isActive: true },
    orderBy: { countryIso2: 'asc' },
  });
}
EOF