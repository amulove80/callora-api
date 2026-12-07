import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { mapTelnyxState, joinConference } from '../services/telnyx.js';
import { finalizeCallBilling } from './calls.js';

const router = Router();

router.post('/telnyx', async (req, res) => {
  try {
    const body = req.body;
    const eventType = body?.data?.event_type || 'unknown';
    const payload = body?.data?.payload || {};
    const callControlId = payload.call_control_id;
    const state = mapTelnyxState(payload.state);

    await prisma.webhookEvent.create({
      data: {
        provider: 'telnyx',
        eventId: body?.data?.id || null,
        eventType,
        payload: body,
        processedAt: new Date(),
      },
    }).catch(() => {});

    if (!callControlId) {
      return res.json({ ok: true });
    }

    const providerCall = await prisma.providerCall.findFirst({
      where: { providerCallId: callControlId },
      include: { callSession: true },
    });

    if (!providerCall) {
      return res.json({ ok: true, note: 'unknown call' });
    }

    await prisma.providerCall.update({
      where: { id: providerCall.id },
      data: {
        status: state.toLowerCase(),
        rawStatus: payload.state,
        answeredAt:
          state === 'ANSWERED' ? new Date() : providerCall.answeredAt,
        endedAt:
          state === 'COMPLETED' || state === 'FAILED'
            ? new Date()
            : providerCall.endedAt,
      },
    });

    // Join conference on answer for group legs
    if (eventType === 'call.answered' && payload.client_state) {
      try {
        const cs = JSON.parse(
          Buffer.from(payload.client_state, 'base64').toString('utf8')
        );
        if (cs.isGroup && cs.conferenceName) {
          await joinConference(cs.conferenceName, callControlId);
        }
      } catch {
        /* ignore */
      }
    }

    const sessionUpdate = { status: state };
    if (state === 'ANSWERED') sessionUpdate.answeredAt = new Date();
    if (state === 'RINGING') sessionUpdate.status = 'RINGING';
    if (state === 'COMPLETED' || state === 'FAILED' || state === 'BUSY' || state === 'NO_ANSWER') {
      sessionUpdate.endedAt = new Date();
    }

    await prisma.callSession.update({
      where: { id: providerCall.callSessionId },
      data: sessionUpdate,
    });

    // Bill on hangup
    if (eventType === 'call.hangup' || state === 'COMPLETED') {
      const start = providerCall.answeredAt || providerCall.callSession.answeredAt;
      let duration = 0;
      if (start) {
        duration = Math.max(
          0,
          Math.floor((Date.now() - new Date(start).getTime()) / 1000)
        );
      }
      if (payload.start_time && payload.end_time) {
        duration = Math.max(
          0,
          Math.floor(
            (new Date(payload.end_time) - new Date(payload.start_time)) / 1000
          )
        );
      }
      await finalizeCallBilling(providerCall.callSessionId, duration);
    }

    res.json({ ok: true });
  } catch (e) {
    console.error('Telnyx webhook error', e);
    res.status(500).json({ error: 'webhook processing failed' });
  }
});

export default router;
EOF