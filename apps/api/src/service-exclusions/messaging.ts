import type { RootExclusion } from '@kiorly/platform/service-profile/service-profile-public';

/**
 * Exclusion slot for the MessageLog (P12-02, steps -3b and -7) relation. OWNED by that PR: it edits only this file (plus its own tests and generated files); another PR that needs a change here sends a mailbox REQUEST.
 * An entry is { module, reason, servedBy } with the P12 task id in `reason`, and is returned only when `slotActive(env, '<own flag>')` (default OFF, TEST first; the OpenAPI export forces the declared view), so merging the PR
 * excludes nothing on a running container. Empty in H0: behaviour-neutral.
 */
export const messagingExclusions = (_env: Record<string, string | undefined> = process.env): readonly RootExclusion[] => [];
