import { Global, Inject, Injectable, Module, Optional } from '@nestjs/common';
import { commsOwnerPort } from '@kiorly/platform/comms-owner-port';
import { EngagementService } from '@kiorly/platform/engagement/engagement-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';

/**
 * Q-306 C10 slice S3c part 1 (Marketplace): the ONE reader of a person's channel switch (`NotificationPreference`, kept by the comms owner). Every read goes through the comms
 * owner port (`COMMS_OWNER_PORT`, backend-components 0.41.0): LOCAL in this process while `COMMS_OWNER_PORT_REMOTE` is unset (the owner's own store on this database), a signed
 * call to the comms owner when it is `true`. Never a local `notificationPreference` read.
 *  - fail closed: an owner that refuses, errors, does not answer within `deadlineMs`, or answers something malformed (no item for the channel, a non-boolean switch, an hour that is
 *    not an integer 0 to 23) is `PREFERENCE_UNKNOWN`: not enabled, so a send that needs the switch is not made. No port wired is the same answer.
 *  - no stored row: the owner answers its default (`source: 'DEFAULT'`: enabled, no own quiet hours), which is what the callers did with a missing row before.
 */
export interface ChannelPreference { enabled: boolean; known: boolean; quietStart: number | null; quietEnd: number | null }
export const PREFERENCE_UNKNOWN: Readonly<ChannelPreference> = Object.freeze({ enabled: false, known: false, quietStart: null, quietEnd: null });
/** The `comms-owner.getPreferences` port timeout (backend-components `PORT_DEFS`); LOCAL calls get the same bound. */
export const PREFERENCE_READ_DEADLINE_MS = 3000;

const isHour = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 23);

@Injectable()
export class NotificationPreferenceReads {
  deadlineMs = PREFERENCE_READ_DEADLINE_MS;

  constructor(@Optional() @Inject(commsOwnerPort.COMMS_OWNER_PORT) private readonly port?: Pick<commsOwnerPort.CommsOwnerPort, 'getPreferences'> | null) {}

  /** The switch and own quiet hours of one subject on one channel; `PREFERENCE_UNKNOWN` whenever the owner did not give a well-formed answer in time. */
  async channel(sub: string, channel: commsOwnerPort.CommsChannel): Promise<ChannelPreference> {
    const port = this.port;
    if (!port) return { ...PREFERENCE_UNKNOWN };
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('COMMS_OWNER_DEADLINE')), this.deadlineMs); timer.unref?.(); });
    try {
      // readPreferenceFailClosed turns any rejection (including the deadline) and a missing or non-boolean switch into "not enabled, not known"
      const p = await commsOwnerPort.readPreferenceFailClosed({ getPreferences: (q) => Promise.race([port.getPreferences(q), deadline]) }, { sub, channel });
      return p.known && isHour(p.quietStart) && isHour(p.quietEnd) ? p : { ...PREFERENCE_UNKNOWN };
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Global so the converted services need no module import. Binds `COMMS_OWNER_PORT` through the library module: LOCAL (default) wraps the owner's `EngagementService` and
 * `PrismaCommsOwnerStore` on this database; `COMMS_OWNER_PORT_REMOTE=true` is the signed remote client (boot refuses it without the owner URL and secret). Not served from here.
 */
@Global()
@Module({
  imports: [commsOwnerPort.CommsOwnerPortModule.register({ local: { inject: [EngagementService, PrismaService], useFactory: (engagement: EngagementService, prisma: PrismaService) => ({ engagement, store: new commsOwnerPort.PrismaCommsOwnerStore(prisma as never) }) } })],
  providers: [NotificationPreferenceReads],
  exports: [NotificationPreferenceReads],
})
export class NotificationPreferenceReadsModule {}
