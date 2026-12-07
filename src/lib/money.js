/** Integer minor-unit money helpers. Never use floats for money. */

export function billableSeconds(durationSeconds, incrementSeconds = 6, minimumSeconds = 0) {
  if (durationSeconds <= 0) return 0;
  const inc = Math.max(1, incrementSeconds);
  const rounded = Math.ceil(durationSeconds / inc) * inc;
  return Math.max(rounded, minimumSeconds);
}

export function callCostMinor({
  billableSecs,
  pricePerMinuteMinor,
  connectionFeeMinor = 0,
  minimumChargeMinor = 0,
}) {
  const usage = Math.ceil((billableSecs * pricePerMinuteMinor) / 60);
  return Math.max(usage + connectionFeeMinor, minimumChargeMinor);
}

export function formatMoney(minor, currency = 'USD') {
  const v = (minor / 100).toFixed(2);
  return currency === 'USD' ? `$${v}` : `${v} ${currency}`;
}
EOF