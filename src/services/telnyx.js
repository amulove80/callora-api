/**
 * Telnyx Voice adapter for CALLORA.
 * Uses env: TELNYX_API_KEY, TELNYX_CONNECTION_ID, TELNYX_FROM_NUMBER
 */

const BASE = 'https://api.telnyx.com/v2';

function headers() {
  return {
    Authorization: `Bearer ${process.env.TELNYX_API_KEY}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
}

export function isTelnyxConfigured() {
  return Boolean(
    process.env.TELNYX_API_KEY &&
      process.env.TELNYX_CONNECTION_ID &&
      process.env.TELNYX_FROM_NUMBER &&
      process.env.FORCE_SIMULATE !== 'true'
  );
}

export async function dialCall({ to, callSessionId, webhookUrl, clientState = {} }) {
  if (!isTelnyxConfigured()) {
    const id = `sim_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    return { providerCallId: id, status: 'initiated', simulated: true };
  }

  const body = {
    connection_id: process.env.TELNYX_CONNECTION_ID,
    to,
    from: process.env.TELNYX_FROM_NUMBER,
    webhook_url: webhookUrl,
    timeout_secs: 60,
    client_state: Buffer.from(
      JSON.stringify({ callSessionId, ...clientState })
    ).toString('base64'),
  };

  const res = await fetch(`${BASE}/calls`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Telnyx dial failed (${res.status}): ${err}`);
  }

  const json = await res.json();
  return {
    providerCallId: json.data.call_control_id,
    status: 'initiated',
    simulated: false,
    raw: json.data,
  };
}

export async function dialGroupCall({ destinations, callSessionId, webhookUrl }) {
  const conferenceName = `callora-${callSessionId.slice(0, 8)}`;
  const legs = [];

  for (const to of destinations) {
    const result = await dialCall({
      to,
      callSessionId,
      webhookUrl,
      clientState: { isGroup: true, conferenceName },
    });
    legs.push({ destination: to, ...result });
  }

  return { conferenceName, legs };
}

export async function hangupCall(callControlId) {
  if (!isTelnyxConfigured() || String(callControlId).startsWith('sim_')) {
    return;
  }
  const res = await fetch(
    `${BASE}/calls/${encodeURIComponent(callControlId)}/actions/hangup`,
    { method: 'POST', headers: headers(), body: '{}' }
  );
  if (!res.ok && res.status !== 404) {
    const err = await res.text();
    throw new Error(`Telnyx hangup failed: ${err}`);
  }
}

export async function joinConference(conferenceName, callControlId) {
  if (!isTelnyxConfigured()) return;
  const res = await fetch(
    `${BASE}/conferences/${encodeURIComponent(conferenceName)}/actions/join`,
    {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ call_control_id: callControlId }),
    }
  );
  if (!res.ok) {
    const err = await res.text();
    console.error('joinConference failed', err);
  }
}

export function mapTelnyxState(state) {
  switch ((state || '').toLowerCase()) {
    case 'initiated':
    case 'trying':
      return 'INITIATED';
    case 'ringing':
      return 'RINGING';
    case 'answered':
    case 'bridged':
    case 'active':
      return 'ANSWERED';
    case 'hangup':
    case 'completed':
      return 'COMPLETED';
    case 'busy':
      return 'BUSY';
    case 'noanswer':
    case 'no_answer':
      return 'NO_ANSWER';
    case 'canceled':
    case 'cancelled':
      return 'CANCELED';
    default:
      return 'FAILED';
  }
}
EOF