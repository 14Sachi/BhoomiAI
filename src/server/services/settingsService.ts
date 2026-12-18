import { getSystemSettings, recordAuditLog } from '../../pipeline/orchestrator.ts';
import type { SystemValidationSettings } from '../../types/bhoomi.ts';
import { saveValidationConfig } from '../repositories/settingsRepository.ts';

export async function loadSystemValidationSettings() {
  return getSystemSettings();
}

export async function updateSystemValidationSettings(params: {
  settings: SystemValidationSettings;
  actor: { id: number; fullName: string };
}): Promise<{ ok: true; settings: SystemValidationSettings } | { ok: false; status: 400; error: string }> {
  if (params.settings.mediumConfidenceThreshold >= params.settings.highConfidenceThreshold) {
    return {
      ok: false,
      status: 400,
      error: 'Medium confidence threshold must be strictly lower than high confidence threshold.',
    };
  }

  try {
    new RegExp(params.settings.surveyNumberPattern);
  } catch {
    return {
      ok: false,
      status: 400,
      error: 'Survey number validation pattern is not a valid regular expression.',
    };
  }

  await saveValidationConfig(
    params.settings as unknown as Record<string, unknown>,
    params.actor.id,
  );

  await recordAuditLog({
    actorUserId: params.actor.id,
    actorLabel: `${params.actor.fullName} (administrator)`,
    action: 'settings_updated',
    entityType: 'system_settings',
    entityId: null,
    details: params.settings as unknown as Record<string, unknown>,
  });

  return { ok: true, settings: params.settings };
}
