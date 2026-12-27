import { AssistantTools } from '../ai-gateway/assistant/assistant.tools';
import { WhatsAppBookingService } from '../channels/whatsapp-booking.service';
import { PATIENT_MARKET_SIGNAL_VAR } from './patient-market-signal';

/** W542: both Marketplace booking-hold call sites (assistant hold_slot, WhatsApp slot pick) state the owner's patient market as the fourth createIntent argument. */
const profiles = () => ({ marketOf: jest.fn(async () => 'AE') });
const slot = '2030-01-01T10:00:00.000Z';

describe('booking hold call sites state the patient market (AH-C2 F2 residual)', () => {
  afterEach(() => { delete process.env[PATIENT_MARKET_SIGNAL_VAR]; });

  it('assistant hold_slot', async () => {
    const createIntent = jest.fn(async () => ({ id: 'b1', holdExpiresAt: null }));
    const t: any = Object.create(AssistantTools.prototype);
    Object.assign(t, { zoneReads: { of: () => ({ findUnique: jest.fn(async () => ({ market: 'AE' })) }) }, booking: { createIntent, release: jest.fn() }, confirms: { revokeFor: jest.fn() } });
    const tc: any = { sub: 'sub_1', lang: 'en', sessionId: 's', ctx: { idsSeen: ['p1', `p1@${slot}`], shown: { providers: [{ id: 'p1', typeId: 't1' }], slots: [{ startsAt: slot, endsAt: slot }] } } };
    await t.hold({ providerId: 'p1', startsAt: slot }, tc);
    expect(createIntent).toHaveBeenCalledTimes(1);
    expect((createIntent.mock.calls[0] as unknown[]).slice(2)).toEqual([{}, { patientMarket: 'AE' }]);
    process.env[PATIENT_MARKET_SIGNAL_VAR] = 'false';
    await t.hold({ providerId: 'p1', startsAt: slot }, { ...tc, ctx: { ...tc.ctx, pendingHold: undefined } });
    expect((createIntent.mock.calls[1] as unknown[]).slice(2)).toEqual([{}, {}]);
  });

  it('WhatsApp slot pick', async () => {
    const createIntent = jest.fn(async () => ({ id: 'b2' }));
    const s: any = Object.create(WhatsAppBookingService.prototype);
    Object.assign(s, { profiles: profiles(), booking: { createIntent }, save: jest.fn(), reply: jest.fn() });
    await s.onSlot({ id: 'c1' }, 'sub_1', 'en', { providerId: 'p1', typeId: 't1', slots: [{ startsAt: slot, endsAt: slot }] }, '1');
    expect((createIntent.mock.calls[0] as unknown[]).slice(2)).toEqual([{}, { patientMarket: 'AE' }]);
  });
});
