import { decideRecall, DEFAULT_RECALL_POLICY, type RecallCandidate } from './recall.core';
import { TEMPLATES } from '@kiorly/platform/engagement/templates';

const now = new Date('2027-04-10T09:00:00Z');
const h = 3_600_000;
const cand = (o: Partial<RecallCandidate> = {}): RecallCandidate => ({ ref: 'r1', sub: 's', kind: 'FOLLOW_UP', dueAt: new Date(now.getTime() - 24 * h), providerApproved: true, stepState: 'OPEN', attempts: 0, lastAttemptAt: null, ...o });
const none = { optedOutAll: false, optedOutKinds: [] as never[] };

describe('recall decisions', () => {
  it('queues a due follow-up once per attempt with a stable dedupe key', () => {
    const d = decideRecall(cand(), none, now);
    expect(d).toEqual({ send: true, kind: 'FOLLOW_UP', dedupeKey: 'recall:FOLLOW_UP:r1:1', attempt: 1, template: 'FOLLOW_UP_DUE' });
    expect(decideRecall(cand(), none, now)).toEqual(d);
  });

  it('opt-out beats everything: all, or one kind', () => {
    expect(decideRecall(cand(), { optedOutAll: true, optedOutKinds: [] }, now)).toEqual({ send: false, reason: 'OPTED_OUT' });
    expect(decideRecall(cand(), { optedOutAll: false, optedOutKinds: ['FOLLOW_UP'] }, now)).toEqual({ send: false, reason: 'OPTED_OUT' });
    expect(decideRecall(cand({ kind: 'MISSED_VISIT', dueAt: new Date(now.getTime() - 48 * h) }), { optedOutAll: false, optedOutKinds: ['FOLLOW_UP'] }, now).send).toBe(true);
  });

  it('repeat care and vaccination exist only on a provider instruction', () => {
    expect(decideRecall(cand({ kind: 'REPEAT_CARE', providerApproved: false }), none, now)).toEqual({ send: false, reason: 'NOT_PROVIDER_APPROVED' });
    expect(decideRecall(cand({ kind: 'VACCINATION', providerApproved: false }), none, now).send).toBe(false);
    expect(decideRecall(cand({ kind: 'VACCINATION', providerApproved: true }), none, now)).toMatchObject({ send: true, template: 'RECALL_VACCINATION' });
  });

  it('a resolved step (booked, attended, declined, done elsewhere, cancelled) is never nagged', () => {
    for (const s of ['BOOKED', 'ATTENDED', 'DECLINED', 'DONE_ELSEWHERE', 'CANCELLED'] as const) expect(decideRecall(cand({ stepState: s }), none, now)).toEqual({ send: false, reason: 'RESOLVED' });
  });

  it('caps attempts and spaces them', () => {
    expect(decideRecall(cand({ attempts: DEFAULT_RECALL_POLICY.maxAttempts }), none, now)).toEqual({ send: false, reason: 'ATTEMPTS_EXHAUSTED' });
    expect(decideRecall(cand({ attempts: 1, lastAttemptAt: new Date(now.getTime() - 10 * h) }), none, now)).toEqual({ send: false, reason: 'TOO_SOON' });
    expect(decideRecall(cand({ attempts: 1, lastAttemptAt: new Date(now.getTime() - 80 * h) }), none, now)).toMatchObject({ send: true, attempt: 2, dedupeKey: 'recall:FOLLOW_UP:r1:2' });
  });

  it('missed-visit recovery waits its delay and is not due before it', () => {
    expect(decideRecall(cand({ kind: 'MISSED_VISIT', dueAt: new Date(now.getTime() - 2 * h) }), none, now)).toEqual({ send: false, reason: 'NOT_DUE' });
    expect(decideRecall(cand({ kind: 'MISSED_VISIT', dueAt: new Date(now.getTime() - 30 * h) }), none, now)).toMatchObject({ send: true, template: 'RECALL_MISSED_VISIT' });
  });

  it('not due yet', () => {
    expect(decideRecall(cand({ dueAt: new Date(now.getTime() + h) }), none, now)).toEqual({ send: false, reason: 'NOT_DUE' });
  });
});

describe('recall wording', () => {
  it('uses the reminder purpose (consent, quiet hours, opt-out), is not marketing, and carries no health content or placeholders', () => {
    for (const k of ['RECALL_REPEAT_CARE', 'RECALL_VACCINATION', 'RECALL_MISSED_VISIT', 'FOLLOW_UP_DUE'] as const) {
      const t = TEMPLATES[k];
      expect(t.reminder).toBe(true);
      expect(t.marketing).toBeFalsy();
      expect(`${t.en} ${t.ar}`).not.toMatch(/\{|diabet|cancer|insulin|vaccine|lab |scan|dr\.|دكتور|سكر|تطعيم|تحليل|أشعة/i);
    }
  });
});
