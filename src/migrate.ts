/**
 * ============================================================
 * Stylo — ETL Migration: Firestore (NoSQL) → PostgreSQL
 * ============================================================
 *
 * Execution order (respects FK dependencies):
 *   1. service_providers + services + users (owners)
 *   2. clients            + users
 *   3. professionals      + users  + professional_services
 *   4. appointments       + appointment_services
 *   5. reviews            (+ recalculates provider averages)
 *   6. notifications
 *   7. expenses
 *
 * EXCLUDED BY DESIGN:
 *   - DailyAvailability / professional_availabilities
 *     Users will reconfigure their schedules in the new system.
 *
 * HOW TO RUN:
 *   1. Copy .env.example to .env and fill in your credentials.
 *   2. npm install
 *   3. DRY_RUN=true npm run migrate    ← safe first run, no DB changes
 *   4. DRY_RUN=false npm run migrate   ← real migration
 *
 * PASSWORD POLICY:
 *   All migrated user records receive a bcrypt placeholder password.
 *   Users must reset their password via "Forgot Password" on first login.
 *   The firebase_id column on the `users` table preserves the original
 *   Firebase Auth UID so the app can cross-reference during transition.
 */

import * as dotenv from 'dotenv';
dotenv.config();

import { pgPool, DRY_RUN } from './config';
import { registry } from './registry';
import { log, err } from './utils';

import { migrateServiceProviders } from './migrations/01_serviceProviders';
import { migrateClients          } from './migrations/02_clients';
import { migrateProfessionals    } from './migrations/03_professionals';
import { migrateAppointments     } from './migrations/04_appointments';
import { migrateReviews          } from './migrations/05_reviews';
import { migrateNotifications    } from './migrations/06_notifications';
import { migrateExpenses         } from './migrations/07_expenses';

async function main(): Promise<void> {
  const startedAt = Date.now();

  log('');
  log('═'.repeat(60));
  log('  Stylo — Firestore → PostgreSQL Migration');
  log(`  Mode : ${DRY_RUN ? '🔍 DRY RUN  (no changes will be committed)' : '🚀 LIVE     (changes WILL be committed)'}`);
  log('═'.repeat(60));
  log('');

  const client = await pgPool.connect();

  try {
    await client.query('BEGIN');

    // ── Migration pipeline (order matters!) ──────────────────────────
    await migrateServiceProviders(client);
    await migrateClients(client);
    await migrateProfessionals(client);
    await migrateAppointments(client);
    await migrateReviews(client);
    await migrateNotifications(client);
    await migrateExpenses(client);

    // ── Summary ───────────────────────────────────────────────────────
    const stats = registry.stats();
    const elapsed = ((Date.now() - startedAt) / 1_000).toFixed(1);

    log('');
    log('─'.repeat(60));
    log('  Registry summary (records mapped to new UUIDs):');
    log(`    Users           : ${stats.users}`);
    log(`    Service Providers: ${stats.providers}`);
    log(`    Clients         : ${stats.clients}`);
    log(`    Professionals   : ${stats.professionals}`);
    log(`    Services        : ${stats.services}`);
    log(`    Appointments    : ${stats.appointments}`);
    log(`  Total time        : ${elapsed}s`);
    log('─'.repeat(60));

    if (DRY_RUN) {
      await client.query('ROLLBACK');
      log('');
      log('🔍 DRY RUN complete — all changes rolled back. No data was written.');
      log('   Set DRY_RUN=false in your .env to execute the real migration.');
    } else {
      await client.query('COMMIT');
      log('');
      log('✅ Migration committed successfully!');
      log('');
      log('⚠️  NEXT STEPS:');
      log('   1. Verify row counts in PostgreSQL match Firestore document counts.');
      log('   2. Notify users to reset their passwords (firebase_id is preserved');
      log('      so the "Forgot Password" flow can still match their account).');
      log('   3. Users must manually reconfigure their DailyAvailability');
      log('      (schedules were intentionally excluded from this migration).');
    }
  } catch (e) {
    await client.query('ROLLBACK');
    err('Fatal error — transaction rolled back. No data was written.', e);
    process.exit(1);
  } finally {
    client.release();
    await pgPool.end();
  }
}

main();
