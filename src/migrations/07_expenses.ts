/**
 * Migration step 7 — Expenses
 *
 * Reads: Firestore `expenses` collection (flat, top-level)
 *        data.providerId = Firebase Auth UID of the service provider
 *
 * FK resolution:
 *   data.providerId → pg service_providers.id  (REQUIRED)
 *
 * Field mapping:
 *   Firestore `type` ("one-time" | "recurring") → pg `type` ("ONE_TIME" | "RECURRING")
 *   New pg field `paid` is defaulted to false (unknown from Firestore model)
 */

import type { PoolClient } from 'pg';
import { firestore } from '../config';
import { registry } from '../registry';
import { newUUID, toPgDate, str, log, warn, err } from '../utils';

export async function migrateExpenses(client: PoolClient): Promise<void> {
  log('💸 [7/7] Migrating Expenses...');

  const snapshot = await firestore.collection('expenses').get();

  log(`   Found ${snapshot.docs.length} expenses.`);

  let ok = 0, ko = 0, skipped = 0;

  for (const doc of snapshot.docs) {
    const d    = doc.data();
    const fbId = doc.id;
    const now  = new Date().toISOString();

    const pgProviderId = registry.getProvider(d.providerId);
    if (!pgProviderId) {
      warn(`   Expense ${fbId}: provider "${d.providerId}" not in registry — skipped.`);
      skipped++;
      continue;
    }

    try {
      await client.query(
        `INSERT INTO expenses (
          id, service_provider_id,
          description, amount, date,
          category, type, frequency,
          paid,
          created_at, updated_at, created_by
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
        ON CONFLICT (id) DO NOTHING`,
        [
          newUUID(),
          pgProviderId,
          str(d.description),
          d.amount ?? 0,
          toPgDate(d.date) ?? now,
          str(d.category),
          mapExpenseType(d.type),
          str(d.frequency),
          false,  // paid: Firestore model had no paid/unpaid concept
          toPgDate(d.createdAt) ?? now,
          now,
          'migration',
        ]
      );
      ok++;
    } catch (e) {
      err(`   Expense ${fbId}: migration failed`, e);
      ko++;
    }
  }

  log(`   ✅ Expenses: ${ok} ok, ${skipped} skipped, ${ko} errors.`);
}

function mapExpenseType(type: unknown): string {
  switch (type) {
    case 'one-time':  return 'ONE_TIME';
    case 'recurring': return 'RECURRING';
    default:          return 'ONE_TIME';
  }
}
