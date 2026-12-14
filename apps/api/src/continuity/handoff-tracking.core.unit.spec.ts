import { trackChain } from './handoff-tracking.core';
import { DEFAULT_HANDOFF_CONFIG, type HandoffEvent } from './handoff.core';

const now = new Date('2026-12-12T10:00:00Z');
const H = 3_600_000;
const ago = (h: number) => new Date(now.getTime() - h * H);
const ev = (stage: HandoffEvent['stage'], h: number, o: Partial<HandoffEvent> = {}): HandoffEvent => ({ eventId: `${stage}:${h}:${o.version ?? 1}`, stage, at: ago(h), ...o });
const cfg = { ...DEFAULT_HANDOFF_CONFIG, required: ['ISSUED', 'SCHEDULED', 'RELEASED', 'DOCTOR_REVIEWED'] as const };
const base = { ref: 'lab:abc123', sender: { type: 'FACILITY' as const, id: 'clinic1' }, recipient: { type: 'FACILITY' as const, id: 'lab1' } };

describe('handoff tracking (12.2)', () => {
  it('just issued: sent, on track, owner is the ordering team, no confirmed update yet', () => {
    const t = trackChain({ ...base, events: [ev('ISSUED', 2)] }, now, cfg);
    expect(t).toMatchObject({ state: 'SENT', health: 'ON_TRACK', ownerRole: 'ordering_team', elapsedMinutes: 120, lastConfirmedAt: null, minutesSinceConfirmed: null, safeActions: [] });
    expect(t.sender).toEqual(base.sender);
    expect(t.recipient).toEqual(base.recipient);
  });
  it('never accepted past the limit: an exception is open, owner stays accountable, safe actions only', () => {
    const t = trackChain({ ...base, events: [ev('ISSUED', 100)] }, now, cfg);
    expect(t.state).toBe('SENT');
    expect(t.health).toBe('EXCEPTION_OPEN');
    expect(t.openExceptionKinds).toEqual(['OVERDUE_HANDOFF']);
    expect(t.safeActions).toEqual(['ASK_FOR_UPDATE', 'RECORD_PHONE_CONFIRMATION', 'REASSIGN_OWNER']);
  });
  it('waiting after release longer than the target without an exception is stale, measured from the last confirmed update', () => {
    const t = trackChain({ ...base, events: [ev('ISSUED', 40), ev('SCHEDULED', 39), ev('RELEASED', 30, { version: 1 })] }, now, cfg);
    expect(t.health).toBe('STALE');
    expect(t.minutesSinceConfirmed).toBe(1800);
  });
  it('accepted and scheduled: the last confirmed update is the latest partner event, not our send', () => {
    const t = trackChain({ ...base, events: [ev('ISSUED', 30), ev('ACCEPTED', 20), ev('SCHEDULED', 5)] }, now, cfg);
    expect(t.state).toBe('IN_PROGRESS');
    expect(t.ownerRole).toBe('performing_team');
    expect(t.minutesSinceConfirmed).toBe(300);
    expect(t.health).toBe('ON_TRACK');
  });
  it('declined by the partner needs action and never offers to close it', () => {
    const t = trackChain({ ...base, events: [ev('ISSUED', 5)], declinedAt: ago(1) }, now, cfg);
    expect(t.state).toBe('DECLINED');
    expect(t.health).toBe('DECLINED_NEEDS_ACTION');
    expect(t.safeActions).toEqual(['REROUTE_TO_ANOTHER_RECIPIENT', 'CONTACT_PATIENT', 'REASSIGN_OWNER']);
  });
  it('a failed patient notification offers a resend of the same message first', () => {
    const t = trackChain({ ...base, events: [ev('ISSUED', 60), ev('SCHEDULED', 50), ev('RELEASED', 10, { version: 1 }), ev('PATIENT_NOTIFIED', 9, { version: 1, failed: true })] }, now, cfg);
    expect(t.openExceptionKinds).toContain('NOTIFICATION_FAILED');
    expect(t.safeActions[0]).toBe('RESEND_SAME_MESSAGE');
  });
  it('an unreviewed released result keeps the chain open under the ordering team until the review event of the latest version', () => {
    const open = trackChain({ ...base, events: [ev('ISSUED', 200), ev('SCHEDULED', 190), ev('ATTENDED', 150), ev('RELEASED', 100, { version: 1 })] }, now, cfg);
    expect(open.openExceptionKinds).toContain('UNREVIEWED_RESULT');
    expect(open.ownerRole).toBe('ordering_team');
    const closed = trackChain({ ...base, events: [ev('ISSUED', 200), ev('SCHEDULED', 190), ev('ATTENDED', 150), ev('RELEASED', 100, { version: 1 }), ev('DOCTOR_REVIEWED', 90, { version: 1 })] }, now, cfg);
    expect(closed.openExceptionKinds).not.toContain('UNREVIEWED_RESULT');
  });
  it('follow-up done is completed with no actions', () => {
    const t = trackChain({ ...base, events: [ev('ISSUED', 300), ev('FOLLOW_UP_DONE', 1)] }, now, cfg);
    expect(t).toMatchObject({ state: 'COMPLETED', health: 'DONE', safeActions: [] });
  });
  it('a duplicated event changes nothing', () => {
    const a = trackChain({ ...base, events: [ev('ISSUED', 30), ev('ACCEPTED', 20)] }, now, cfg);
    const b = trackChain({ ...base, events: [ev('ISSUED', 30), ev('ACCEPTED', 20), ev('ACCEPTED', 20)] }, now, cfg);
    expect(b).toEqual(a);
  });
});
