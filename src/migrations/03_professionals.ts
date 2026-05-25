/**
 * Migration step 3 — Professionals
 *
 * Firestore structure:
 *   serviceProviders/{fbProviderId}/professionals/{fbProfDocId}  ← main data
 *   users/{fbAuthUID}  where role == "professional"              ← auth record
 *     └── professionalId field points to fbProfDocId above
 *
 * Strategy:
 *   1. Pre-load all professional user records from `users` collection into a
 *      lookup map keyed by `professionalId` (= subcollection doc ID).
 *   2. For each provider in the registry, fetch their professionals subcollection.
 *   3. For each professional doc: create a PG professionals row, create a PG
 *      users row (using the Auth UID when available), and link services.
 *
 * Writes:
 *   1. professionals
 *   2. users            (auth record — only if not already in registry)
 *   3. professional_services  (ManyToMany join table)
 *
 * Registry population:
 *   registry.setProfessional(fbProfDocId, pgProfId)
 *   registry.setUser(fbAuthUID, pgUserId)   ← when Auth UID is found
 */

import type { PoolClient } from 'pg';
import { firestore } from '../config';
import { registry } from '../registry';
import {
  newUUID, toPgDate, str,
  log, warn, err,
} from '../utils';

interface ProfUserRecord {
  fbAuthUID:         string;
  email?:            string;
  name?:             string;
  profilePictureUrl?: string;
  createdAt?:        unknown;
}

export async function migrateProfessionals(client: PoolClient): Promise<void> {
  log('💇 [3/7] Migrating Professionals...');

  // ── Pre-load professional user records ───────────────────────────────────
  // key = subcollection doc ID (professionalId field in user doc)
  const profUserByDocId = new Map<string, ProfUserRecord>();

  const profUserSnap = await firestore
    .collection('users')
    .where('role', '==', 'professional')
    .get();

  for (const userDoc of profUserSnap.docs) {
    const ud = userDoc.data();
    if (ud.professionalId) {
      profUserByDocId.set(ud.professionalId as string, {
        fbAuthUID:         userDoc.id,
        email:             str(ud.email)            ?? undefined,
        name:              str(ud.name)             ?? undefined,
        profilePictureUrl: str(ud.profilePictureUrl) ?? undefined,
        createdAt:         ud.createdAt,
      });
    }
  }

  log(`   Pre-loaded ${profUserByDocId.size} professional user records.`);

  const providerMap = registry.getProviderMap();
  let totalFound = 0, ok = 0, ko = 0;

  for (const [fbProviderId, pgProviderId] of providerMap.entries()) {
    let snap;
    try {
      snap = await firestore
        .collection('serviceProviders')
        .doc(fbProviderId)
        .collection('professionals')
        .get();
    } catch {
      // Provider has no professionals subcollection — skip silently
      continue;
    }

    if (snap.empty) continue;

    for (const profDoc of snap.docs) {
      const d          = profDoc.data();
      const fbProfDocId = profDoc.id;   // subcollection document ID
      totalFound++;
      const now = new Date().toISOString();

      try {
        const pgProfId = newUUID();

        // Resolve the auth user record for this professional
        const userRecord = profUserByDocId.get(fbProfDocId);
        const fbAuthUID  = userRecord?.fbAuthUID ?? fbProfDocId;
        const email      = userRecord?.email ?? str(d.email) ?? `prof.${fbProfDocId.slice(0, 8)}@migration.internal`;
        const name       = userRecord?.name  ?? str(d.name)  ?? 'Profissional';
        const avatarUrl  = userRecord?.profilePictureUrl ?? str(d.photoURL) ?? str(d.avatarUrl);
        const createdAt  = toPgDate(userRecord?.createdAt ?? d.createdAt) ?? now;

        // ── 1. professionals ─────────────────────────────────────────
        await client.query(
          `INSERT INTO professionals (
            id, name, email, avatar_url, bio,
            provider_id, is_owner, slot_interval,
            active, created_at, updated_at, created_by
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
          ON CONFLICT (id) DO NOTHING`,
          [
            pgProfId,
            name, email, avatarUrl,
            str(d.bio),
            pgProviderId,
            d.isOwner === true,
            d.slotInterval ?? null,
            true,
            createdAt, now, 'migration',
          ]
        );

        // ── 2. users (auth record) ───────────────────────────────────
        // Only insert if we haven't already seen this auth UID
        if (!registry.getUser(fbAuthUID)) {
          const pgUserId = newUUID();

          await client.query(
            `INSERT INTO users (
              id, email, name, password, role, active,
              profile_picture_url, firebase_id,
              provider_id, professional_id,
              created_at, updated_at, created_by
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
            ON CONFLICT (email) DO NOTHING`,
            [
              pgUserId, email, name,
              '$2a$10$PLACEHOLDER__MUST_RESET',
              'PROFESSIONAL', true,
              avatarUrl, fbAuthUID,
              pgProviderId, pgProfId,
              createdAt, now, 'migration',
            ]
          );

          registry.setUser(fbAuthUID, pgUserId);
        } else {
          // Auth user was already inserted; update the professional_id link
          await client.query(
            `UPDATE users SET professional_id = $1
             WHERE id = $2 AND professional_id IS NULL`,
            [pgProfId, registry.getUser(fbAuthUID)]
          );
        }

        // ── 3. professional_services (ManyToMany join) ───────────────
        const services: unknown[] = Array.isArray(d.services) ? d.services : [];
        for (const svc of services) {
          const fbSvcId = typeof svc === 'string' ? svc : (svc as { id?: string })?.id;
          if (!fbSvcId) continue;
          const pgSvcId = registry.getService(fbSvcId);
          if (!pgSvcId) {
            warn(`   Professional ${fbProfDocId}: service ${fbSvcId} not in registry — skipped.`);
            continue;
          }
          await client.query(
            `INSERT INTO professional_services (professional_id, service_id)
             VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [pgProfId, pgSvcId]
          );
        }

        registry.setProfessional(fbProfDocId, pgProfId);
        ok++;
      } catch (e) {
        err(`   Professional ${fbProfDocId} (provider ${fbProviderId}): migration failed`, e);
        ko++;
      }
    }
  }

  log(`   Found ${totalFound} professionals across all providers.`);
  log(`   ✅ Professionals: ${ok} ok, ${ko} errors.`);
}
