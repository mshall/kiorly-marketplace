import { conflict } from '@kiorly/platform/common/errors';

/**
 * The marketplace side of the provider intent `partnerEnrolment.create` (docs/PROVIDER_INTENTS_CONTRACT.md in @kiorly/platform). The caller sends a BUSINESS key, so a retry from another
 * process replays instead of issuing a second code. With the in-process service the key is ignored and the answer always carries the one-time code (nothing changes). Over HTTP the provider
 * redacts the code from its stored copy: a replay answers `code: null`. The code was then never shown to anyone, so a new code is issued under the next key (`<key>:r1`); the first
 * enrolment stays unused and expires with its ttl. A second replay is a 409 rather than an enrolment nobody can read.
 */
type CreateInput = { kind: string; label: string; orgRef?: string; ttlHours?: number };
type Enrolments = { create: (actor: string, i: CreateInput & { idempotencyKey?: string }, db?: any) => Promise<{ id: string; kind: string; code: string | null }> };

export async function issueEnrolment(h: Enrolments, actor: string, input: CreateInput, key: string, db?: any): Promise<{ id: string; kind: string; code: string }> {
  for (const k of [key, `${key}:r1`]) {
    const e = await h.create(actor, { ...input, idempotencyKey: k }, db);
    if (e.code) return { ...e, code: e.code };
  }
  throw conflict('ENROLMENT_CODE_UNAVAILABLE', 'The enrolment code could not be issued: try again');
}
