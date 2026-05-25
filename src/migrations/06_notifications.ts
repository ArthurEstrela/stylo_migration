/**
 * Migration step 6 — Notifications
 *
 * Reads: Firestore `notifications` collection (flat, top-level)
 *        data.userId = Firebase Auth UID of the recipient
 *
 * FK resolution:
 *   data.userId → pg users.id  (REQUIRED — skip if user not in registry)
 *
 * Note: The notifications table has no firebase_id column; we generate
 *       fresh UUIDs. Historical notification IDs are not needed as reference.
 */

import type { PoolClient } from 'pg';
import { firestore } from '../config';
import { registry } from '../registry';
import { newUUID, toPgDate, str, log, warn, err } from '../utils';

export async function migrateNotifications(client: PoolClient): Promise<void> {
  log('🔔 [6/7] Migrating Notifications...');

  const snapshot = await firestore.collection('notifications').get();

  log(`   Found ${snapshot.docs.length} notifications.`);

  let ok = 0, ko = 0, skipped = 0;

  for (const doc of snapshot.docs) {
    const d    = doc.data();
    const fbId = doc.id;
    const now  = new Date().toISOString();

    const pgUserId = registry.getUser(d.userId);
    if (!pgUserId) {
      warn(`   Notification ${fbId}: user "${d.userId}" not in registry — skipped.`);
      skipped++;
      continue;
    }

    try {
      await client.query(
        `INSERT INTO notifications (
          id, user_id, title, message, link,
          is_read, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (id) DO NOTHING`,
        [
          newUUID(),
          pgUserId,
          str(d.title)   ?? 'Notificação',
          str(d.message) ?? '',
          str(d.link),
          d.isRead ?? false,
          toPgDate(d.createdAt) ?? now,
        ]
      );
      ok++;
    } catch (e) {
      err(`   Notification ${fbId}: migration failed`, e);
      ko++;
    }
  }

  log(`   ✅ Notifications: ${ok} ok, ${skipped} skipped, ${ko} errors.`);
}
