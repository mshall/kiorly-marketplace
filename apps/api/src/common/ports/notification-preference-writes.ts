import { Inject, Injectable, Optional } from '@nestjs/common';
import { ApiError } from '@kiorly/platform/common/errors';
import { commsOwnerPort } from '@kiorly/platform/comms-owner-port';

/**
 * Q-308 C10 slice S3a (Marketplace): the ONE writer of a person's channel opt-out (`NotificationPreference`, kept by the comms owner). The write goes through the comms owner
 * port (`COMMS_OWNER_PORT`, `setPreference`, backend-components 0.41.0; the register names `PatientIdentityPort` for the table, but `EngagementService.setPreference` behind
 * `comms-owner` is the owner method of the same rows, as the coordinator ruling `20261228T0925Z` item 3 allows): LOCAL in this process while `COMMS_OWNER_PORT_REMOTE` is unset, a
 * signed call to the comms owner when it is `true`. Never a local `notificationPreference` write. Sibling of `NotificationPreferenceReads`.
 *  - only ever `enabled: false`, source `STOP_KEYWORD`, no quiet hours: this writer cannot turn a channel on;
 *  - fail closed: no port wired, an owner that refuses, errors, does not answer within `deadlineMs`, or answers something that is not the confirmed switch (still enabled, another
 *    channel) is the typed 503 `OWNER_PORT_UNAVAILABLE`: the opt-out is NOT reported as recorded; the caller queues it in the outbox for replay (the hub drops a redelivered inbound as a duplicate);
 *  - duplicate command idempotent: the key is the owner recipe over (sub, channel, nonce) and the nonce is the inbound log id, so a replay of the same inbound repeats the same key.
 */
export const PREFERENCE_WRITE_DEADLINE_MS = 8000; // the PORT_DEFS timeout of `comms-owner.setPreference`
export const preferenceWriteUnavailable = (reason: string) => new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'The preference owner did not answer; try again later', { port: 'comms-owner', reason });

@Injectable()
export class NotificationPreferenceWrites {
  deadlineMs = PREFERENCE_WRITE_DEADLINE_MS;

  constructor(@Optional() @Inject(commsOwnerPort.COMMS_OWNER_PORT) private readonly port?: Pick<commsOwnerPort.CommsOwnerPort, 'setPreference'> | null) {}

  async optOut(sub: string, channel: commsOwnerPort.CommsChannel, nonce: string): Promise<void> {
    const port = this.port;
    if (!port) throw preferenceWriteUnavailable('PORT_NOT_WIRED');
    if (typeof sub !== 'string' || !sub.trim()) throw preferenceWriteUnavailable('BAD_SUBJECT');
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('COMMS_OWNER_DEADLINE')), this.deadlineMs); timer.unref?.(); });
    try {
      const view = await Promise.race([port.setPreference({ sub, channel, enabled: false, source: 'STOP_KEYWORD', idempotencyKey: commsOwnerPort.commsOwnerKey.setPreference(sub, channel, nonce), issuedAt: new Date().toISOString() }), deadline]);
      if (!view || typeof view !== 'object' || view.channel !== channel || view.enabled !== false) throw preferenceWriteUnavailable('BAD_RESPONSE');
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw preferenceWriteUnavailable((e as Error)?.message === 'COMMS_OWNER_DEADLINE' ? 'DEADLINE' : 'OWNER_ERROR');
    } finally {
      clearTimeout(timer);
    }
  }
}
