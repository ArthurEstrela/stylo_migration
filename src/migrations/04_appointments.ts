/**
 * Migration step 4 — Appointments
 *
 * Reads: Firestore `appointments` collection (flat, top-level)
 *
 * FK resolution (all from registry):
 *   data.providerId       → pg service_providers.id  (REQUIRED — skip if missing)
 *   data.clientId         → pg clients.id            (nullable — walk-in clients)
 *   data.professionalId   → pg professionals.id      (subcollection doc ID)
 *
 * Writes:
 *   1. appointments
 *   2. appointment_services  (ManyToMany — services linked to this appointment)
 *
 * Registry population:
 *   registry.setAppointment(fbApptDocId, pgApptId)   ← needed by step 5 (reviews)
 *
 * Notes on field mapping:
 *   Firestore `rejectionReason`     → pg `cancellation_reason`
 *   Firestore `reminderOffsetMinutes` → pg `reminder_minutes`
 *   Firestore `reminderTime` (exact timestamp) is dropped — the JPA model
 *     stores only the offset in minutes; the backend recalculates the exact time.
 */

import type { PoolClient } from 'pg';
import { firestore } from '../config';
import { registry } from '../registry';
import {
  newUUID, toPgDate, str,
  mapAppointmentStatus, mapPaymentMethod,
  log, warn, err,
} from '../utils';

export async function migrateAppointments(client: PoolClient): Promise<void> {
  log('📅 [4/7] Migrating Appointments...');

  const snapshot = await firestore.collection('appointments').get();

  log(`   Found ${snapshot.docs.length} appointments.`);

  let ok = 0, ko = 0, skipped = 0;

  for (const doc of snapshot.docs) {
    const d     = doc.data();
    const fbId  = doc.id;
    const now   = new Date().toISOString();

    // ── Resolve required FK ───────────────────────────────────────────────
    const pgProviderId = registry.getProvider(d.providerId);
    if (!pgProviderId) {
      warn(`   Appointment ${fbId}: provider "${d.providerId}" not in registry — skipped.`);
      skipped++;
      continue;
    }

    const startTime = toPgDate(d.startTime);
    if (!startTime) {
      warn(`   Appointment ${fbId}: invalid startTime — skipped.`);
      skipped++;
      continue;
    }

    try {
      const pgApptId = newUUID();

      // Nullable FKs — log missing ones but don't skip
      const pgClientId       = d.clientId       ? registry.getClient(d.clientId)             : null;
      const pgProfessionalId = d.professionalId ? registry.getProfessional(d.professionalId) : null;

      if (d.clientId && !pgClientId) {
        warn(`   Appointment ${fbId}: client "${d.clientId}" not in registry — stored as walk-in.`);
      }
      if (d.professionalId && !pgProfessionalId) {
        warn(`   Appointment ${fbId}: professional "${d.professionalId}" not in registry — FK set to NULL.`);
      }

      // ── 1. appointments ───────────────────────────────────────────────
      await client.query(
        `INSERT INTO appointments (
          id,
          provider_id,     client_id,       professional_id,
          client_name,     client_phone,    business_name,   professional_name,
          start_time,      end_time,
          status,          payment_method,
          total_price,     final_price,     discount_amount,
          notes,
          reminder_minutes, reminder_sent,
          is_personal_block,
          cancellation_reason,
          completed_at,
          created_at, updated_at, created_by
        ) VALUES (
          $1,
          $2,$3,$4,
          $5,$6,$7,$8,
          $9,$10,
          $11,$12,
          $13,$14,$15,
          $16,
          $17,$18,
          $19,
          $20,
          $21,
          $22,$23,$24
        ) ON CONFLICT (id) DO NOTHING`,
        [
          pgApptId,
          pgProviderId, pgClientId ?? null, pgProfessionalId ?? null,
          str(d.clientName),   str(d.clientPhone),
          str(d.businessName), str(d.professionalName),
          startTime,
          toPgDate(d.endTime) ?? startTime,
          mapAppointmentStatus(d.status),
          mapPaymentMethod(d.paymentMethod),
          d.totalPrice  ?? 0,
          d.finalPrice  ?? d.totalPrice ?? 0,
          0,  // discount_amount — not stored in Firestore
          str(d.notes),
          // reminderTime (exact timestamp) is intentionally dropped;
          // only the offset in minutes is preserved per the new model
          d.reminderOffsetMinutes ?? d.reminderMinutes ?? null,
          d.reminderSent ?? false,
          d.isPersonalBlock ?? false,
          str(d.rejectionReason) ?? str(d.cancellationReason),
          toPgDate(d.completedAt),
          toPgDate(d.createdAt) ?? now,
          now,
          'migration',
        ]
      );

      // ── 2. appointment_services (ManyToMany) ──────────────────────────
      const services: unknown[] = Array.isArray(d.services) ? d.services : [];
      for (const svc of services) {
        const fbSvcId = typeof svc === 'string' ? svc : (svc as { id?: string })?.id;
        if (!fbSvcId) continue;
        const pgSvcId = registry.getService(fbSvcId);
        if (!pgSvcId) {
          warn(`   Appointment ${fbId}: service "${fbSvcId}" not in registry — link skipped.`);
          continue;
        }
        await client.query(
          `INSERT INTO appointment_services (appointment_id, service_id)
           VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [pgApptId, pgSvcId]
        );
      }

      registry.setAppointment(fbId, pgApptId);
      ok++;
    } catch (e) {
      err(`   Appointment ${fbId}: migration failed`, e);
      ko++;
    }
  }

  log(`   ✅ Appointments: ${ok} ok, ${skipped} skipped, ${ko} errors.`);
}
