import { forbidden } from '@kiorly/platform/common/errors';
import { ORGANIZER_VAR, organizerOn } from './patient-organizer-flags';

export const ensureOrganizer = (): void => {
  if (!organizerOn()) throw forbidden('FEATURE_DISABLED', 'The Personal Health Organizer is not enabled in this environment', { key: ORGANIZER_VAR });
};
