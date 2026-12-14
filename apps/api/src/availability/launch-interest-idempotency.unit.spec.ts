import { cleanInterest } from './launch-interest';

/**
 * #191 / #199 contract, in-memory: one launch-interest row per (market, service, kind, contact).
 * Duplicate notify is idempotent. Withdraw is repeatable with a neutral second answer.
 * Withdrawn rows are excluded from a launch send. No I/O, no production SMS.
 */
type Status = 'ACTIVE' | 'WITHDRAWN';
interface Row {
  key: string;
  withdrawToken: string;
  status: Status;
  notifiedAt: Date | null;
}

class LaunchInterestStore {
  private readonly byKey = new Map<string, Row>();
  private readonly byToken = new Map<string, Row>();
  private seq = 0;

  register(input: { market: string; service?: string; contact: string; consent: boolean; kind?: 'LAUNCH' | 'COVERAGE' }) {
    const c = cleanInterest(input);
    const key = `${c.market}:${c.service}:${c.kind}:${c.contact}`;
    const existing = this.byKey.get(key);
    if (existing) {
      if (existing.status === 'WITHDRAWN') existing.status = 'ACTIVE';
      return { status: 'REGISTERED' as const, withdrawToken: existing.withdrawToken, duplicate: true };
    }
    const withdrawToken = `tok_${++this.seq}_${c.contact}`;
    const row: Row = { key, withdrawToken, status: 'ACTIVE', notifiedAt: null };
    this.byKey.set(key, row);
    this.byToken.set(withdrawToken, row);
    return { status: 'REGISTERED' as const, withdrawToken, duplicate: false };
  }

  withdraw(token: string) {
    const row = this.byToken.get(token);
    if (!row || row.status === 'WITHDRAWN') return { status: 'ALREADY_WITHDRAWN' as const };
    row.status = 'WITHDRAWN';
    return { status: 'WITHDRAWN' as const };
  }

  waiting(market: string) {
    return [...this.byKey.values()].filter((r) => r.key.startsWith(`${market}:`) && r.status === 'ACTIVE').length;
  }

  send(market: string) {
    const due = [...this.byKey.values()].filter((r) => r.key.startsWith(`${market}:`) && r.status === 'ACTIVE' && !r.notifiedAt);
    for (const r of due) r.notifiedAt = new Date();
    return { sent: due.length };
  }
}

describe('launch interest duplicate notify / withdraw (#191/#199)', () => {
  const contact = '01012345678';

  it('a second notify for the same contact keeps one row and the same withdraw token', () => {
    const s = new LaunchInterestStore();
    const a = s.register({ market: 'eg', service: 'lab', contact, consent: true });
    const b = s.register({ market: 'EG', service: 'lab', contact: '+201012345678', consent: true });
    expect(a.status).toBe('REGISTERED');
    expect(b.duplicate).toBe(true);
    expect(b.withdrawToken).toBe(a.withdrawToken);
    expect(s.waiting('EG')).toBe(1);
  });

  it('withdraw then a second withdraw answers ALREADY_WITHDRAWN and is excluded from send', () => {
    const s = new LaunchInterestStore();
    const a = s.register({ market: 'EG', service: 'any', contact, consent: true });
    expect(s.withdraw(a.withdrawToken)).toEqual({ status: 'WITHDRAWN' });
    expect(s.withdraw(a.withdrawToken)).toEqual({ status: 'ALREADY_WITHDRAWN' });
    expect(s.waiting('EG')).toBe(0);
    expect(s.send('EG')).toEqual({ sent: 0 });
  });

  it('a withdrawn sign-up can re-consent once; send still goes to the live row only', () => {
    const s = new LaunchInterestStore();
    const a = s.register({ market: 'EG', service: 'doctors', contact, consent: true });
    s.withdraw(a.withdrawToken);
    const again = s.register({ market: 'EG', service: 'doctors', contact, consent: true });
    expect(again.withdrawToken).toBe(a.withdrawToken);
    expect(s.waiting('EG')).toBe(1);
    expect(s.send('EG')).toEqual({ sent: 1 });
    expect(s.send('EG')).toEqual({ sent: 0 });
  });
});
