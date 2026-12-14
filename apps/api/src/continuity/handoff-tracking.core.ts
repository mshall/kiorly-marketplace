/**
 * Depth Master 12.2 (slice L): handoff tracking on top of slice G's chain. Pure rules, no I/O, no AI.
 * For each referral chain: sender, recipient, accepted or declined, the accountable owner, elapsed time, the last CONFIRMED update (an event the recipient
 * or a responsible person produced, never a message we sent), and the corrective actions that are safe. Nothing here closes a handoff the recipient has not
 * confirmed, rewrites content, or deletes history. The exception queue itself stays the one in `handoff.core.ts` (not re-derived here).
 */
import { evaluateHandoff, foldEvents, stageIndex, type HandoffConfig, type HandoffEvent, type OwnerRole, type Stage, DEFAULT_HANDOFF_CONFIG } from './handoff.core';

export type Party = { type: 'FACILITY' | 'PERSON'; id: string } | null;
export type TrackedState = 'SENT' | 'ACCEPTED' | 'IN_PROGRESS' | 'DECLINED' | 'COMPLETED';
export type CorrectiveAction = 'RESEND_SAME_MESSAGE' | 'ASK_FOR_UPDATE' | 'REASSIGN_OWNER' | 'REROUTE_TO_ANOTHER_RECIPIENT' | 'CONTACT_PATIENT' | 'RECORD_PHONE_CONFIRMATION';
export type Health = 'ON_TRACK' | 'STALE' | 'DECLINED_NEEDS_ACTION' | 'EXCEPTION_OPEN' | 'DONE';

export interface TrackInput {
  ref: string;
  sender: Party;
  recipient: Party;
  events: readonly HandoffEvent[];
  /** The recipient declined (an explicit event from the partner). Absent when the partner has no decline signal. */
  declinedAt?: Date | null;
  /** Person or role accountable now, if one was claimed in the exception queue. */
  claimedBy?: string | null;
}

export interface Tracking {
  ref: string;
  sender: Party;
  recipient: Party;
  state: TrackedState;
  stage: Stage;
  ownerRole: OwnerRole;
  ownerId: string | null;
  sentAt: Date;
  elapsedMinutes: number;
  lastConfirmedAt: Date | null;
  minutesSinceConfirmed: number | null;
  health: Health;
  openExceptionKinds: string[];
  safeActions: CorrectiveAction[];
}

const H = 3_600_000;
/** Stages that prove the partner or a responsible person acted. ISSUED is ours. */
const CONFIRMING: readonly Stage[] = ['ACCEPTED', 'SCHEDULED', 'ATTENDED', 'PROCESSED', 'RELEASED', 'DOCTOR_REVIEWED', 'FOLLOW_UP_DONE'];

export function trackChain(i: TrackInput, now: Date, cfg: HandoffConfig = DEFAULT_HANDOFF_CONFIG): Tracking {
  const evald = evaluateHandoff(i.ref, i.events, now, cfg);
  const state = foldEvents(i.events);
  const issued = state.reached.get('ISSUED') ?? [...i.events].map((e) => e.at).sort((a, b) => a.getTime() - b.getTime())[0] ?? now;
  const confirmed = [...state.reached.entries()].filter(([s]) => CONFIRMING.includes(s)).map(([, at]) => at).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  const top = stageIndex(state.stage);
  const done = state.reached.has('FOLLOW_UP_DONE');
  const tracked: TrackedState = done ? 'COMPLETED' : i.declinedAt ? 'DECLINED' : top >= stageIndex('SCHEDULED') ? 'IN_PROGRESS' : top >= stageIndex('ACCEPTED') ? 'ACCEPTED' : 'SENT';
  // the owner is the first open exception's owner role; otherwise whoever must act on the NEXT stage (before scheduling: the ordering team; after: the performing team)
  const ownerRole: OwnerRole = evald.exceptions[0]?.ownerRole ?? (top >= stageIndex('SCHEDULED') ? 'performing_team' : 'ordering_team');
  const minutes = (a: Date) => Math.max(0, Math.floor((now.getTime() - a.getTime()) / 60_000));
  const waitLimit = cfg.maxHoursToNext[state.stage];
  const lastAt = confirmed ?? issued;
  const stale = !done && waitLimit !== undefined && now.getTime() - lastAt.getTime() > waitLimit * H;

  let health: Health = 'ON_TRACK';
  let safeActions: CorrectiveAction[] = [];
  if (tracked === 'COMPLETED') health = 'DONE';
  else if (tracked === 'DECLINED') { health = 'DECLINED_NEEDS_ACTION'; safeActions = ['REROUTE_TO_ANOTHER_RECIPIENT', 'CONTACT_PATIENT', 'REASSIGN_OWNER']; }
  else if (evald.exceptions.length) { health = 'EXCEPTION_OPEN'; safeActions = ['ASK_FOR_UPDATE', 'RECORD_PHONE_CONFIRMATION', 'REASSIGN_OWNER']; }
  else if (stale) { health = 'STALE'; safeActions = ['ASK_FOR_UPDATE', 'RECORD_PHONE_CONFIRMATION', 'REASSIGN_OWNER']; }
  // a failed patient notification can be re-sent (same message, same dedupe key); that is the only replay offered
  if (evald.exceptions.some((e) => e.kind === 'NOTIFICATION_FAILED') && !safeActions.includes('RESEND_SAME_MESSAGE')) safeActions.unshift('RESEND_SAME_MESSAGE');

  return {
    ref: i.ref, sender: i.sender, recipient: i.recipient, state: tracked, stage: state.stage, ownerRole, ownerId: i.claimedBy ?? null,
    sentAt: issued, elapsedMinutes: minutes(issued), lastConfirmedAt: confirmed, minutesSinceConfirmed: confirmed ? minutes(confirmed) : null,
    health, openExceptionKinds: evald.exceptions.map((e) => e.kind), safeActions,
  };
}
