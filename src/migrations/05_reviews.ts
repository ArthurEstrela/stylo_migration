/**
 * Migration step 5 �� Reviews
 *
 * Reads: Firestore `reviews` collection (flat, top-level)
 *
 * FK resolution:
 *   data.appointmentId    → pg appointments.id  (REQUIRED)
 *   data.clientId         → pg clients.id       (REQUIRED)
 *   data.serviceProviderId → pg service_providers.id (REQUIRED)
 *   data.professionalId   → pg professionals.id (REQUIRED)
 *
 * After inserting reviews, recalculates average_rating / total_reviews
 * on the service_providers table in a single UPDATE ... FROM subquery.
 */

import type { PoolClient } from 'pg';
import { firestore } from '../config';
import { registry } from '../registry';
import { newUUID, toPgDate, str, log, warn, err } from '../utils';

export async function migrateReviews(client: PoolClient): Promise<void> {
  log('⭐ [5/7] Migrating Reviews...');

  const snapshot = await firestore.collection('reviews').get();

  log(`   Found ${snapshot.docs.length} reviews.`);

  let ok = 0, ko = 0, skipped = 0;

  for (const doc of snapshot.docs) {
    const d    = doc.data();
    const fbId = doc.id;
    const now  = new Date().toISOString();

    const pgApptId   = registry.getAppointment(d.appointmentId);
    const pgClientId = registry.getClient(d.clientId);
    const pgProvId   = registry.getProvider(d.serviceProviderId);
    const pgProfId   = registry.getProfessional(d.professionalId);

    if (!pgApptId || !pgClientId || !pgProvId || !pgProfId) {
      warn(
        `   Review ${fbId}: missing FK — ` +
        `appt=${pgApptId ? '✓' : '✗'} ` +
        `client=${pgClientId ? '✓' : '✗'} ` +
        `provider=${pgProvId ? '✓' : '✗'} ` +
        `professional=${pgProfId ? '✓' : '✗'} — skipped.`
      );
      skipped++;
      continue;
    }

    try {
      await client.query(
        `INSERT INTO reviews (
          id, appointment_id,
          client_id,       client_name,
          service_provider_id,
          professional_id, professional_name,
          rating, comment,
          created_at, updated_at, created_by
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
        ON CONFLICT (id) DO NOTHING`,
        [
          newUUID(),
          pgApptId,
          pgClientId, str(d.clientName),
          pgProvId,
          pgProfId,   str(d.professionalName),
          d.rating  ?? 5,
          str(d.comment),
          toPgDate(d.createdAt) ?? now,
          now,
          'migration',
        ]
      );
      ok++;
    } catch (e) {
      err(`   Review ${fbId}: migration failed`, e);
      ko++;
    }
  }

  // ── Recalculate provider averages ──────────────────────────────────────
  log('   Recalculating provider average ratings...');
  await client.query(`
    UPDATE service_providers sp
    SET
      average_rating = sub.avg_rating,
      total_reviews  = sub.total
    FROM (
      SELECT
        service_provider_id,
        ROUND(AVG(rating)::NUMERIC, 2) AS avg_rating,
        COUNT(*)                       AS total
      FROM reviews
      GROUP BY service_provider_id
    ) sub
    WHERE sp.id = sub.service_provider_id
  `);

  log(`   ✅ Reviews: ${ok} ok, ${skipped} skipped, ${ko} errors.`);
}
