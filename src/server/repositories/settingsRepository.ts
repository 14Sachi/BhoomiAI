import { db } from '../../db/index.ts';
import { systemSettings } from '../../db/schema.ts';

export async function saveValidationConfig(
  value: Record<string, unknown>,
  updatedByUserId: number,
): Promise<void> {
  await db
    .insert(systemSettings)
    .values({
      key: 'validation_config',
      value,
      updatedByUserId,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: {
        value,
        updatedByUserId,
        updatedAt: new Date(),
      },
    });
}
