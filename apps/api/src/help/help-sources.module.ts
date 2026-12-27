import { Module, type OnModuleInit } from '@nestjs/common';
import { registerContentSources } from '@kiorly/platform/content-i18n/content-i18n-sources-public';
import { helpSourceItems } from '@kiorly/platform/help/help.module';
import { HELP_BUNDLE } from '@kiorly/platform/help/content/help-bundle.generated';

/**
 * Keeps the HELP_ARTICLE translation sources registered in the marketplace process whether or not HelpModule is mounted (P12-07 S5, flag
 * `SERVICE_EXCLUSIONS_HELP_STATUS_OWNER`). At the pinned platform build the only registration is `HelpModule.onModuleInit`; with the slot ON that module is
 * not mounted, so the translation workflow (ContentI18nModule, which stays mounted) would see 0 help-article sources instead of 75.
 * The provider is the platform's own `helpSourceItems(BUNDLE)`, registered under the same name as HelpModule: `registerContentSources` is a keyed Map set,
 * so with HelpModule mounted (flag OFF) the second registration replaces the first with an identical provider: no duplicates, no behaviour change.
 * No controller, no route, no guard, no schema: additive and flag-independent (always mounted; rollback = remove this module from serviceExtras).
 * Retire when the platform pin registers HELP_ARTICLE at import time or from an always-mounted module.
 */
@Module({})
export class HelpSourcesModule implements OnModuleInit {
  onModuleInit(): void { registerContentSources('HELP_ARTICLE', () => helpSourceItems(HELP_BUNDLE)); }
}
