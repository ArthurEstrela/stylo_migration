/**
 * Migration step 2 — Clients
 *
 * Reads: Firestore `users` collection where role == "client"
 *
 * Writes:
 *   1. clients
 *   2. users                      (auth record)
 *   3. client_favorite_providers  (ElementCollection — migrated here because
 *                                  providers are already in the registry from step 1)
 *
 * Registry population:
 *   registry.setClient(fbAuthUID, pgClientId)
 *   registry.setUser(fbAuthUID, pgUserId)
 */

import type { PoolClient } from 'pg';
import { firestore } from '../config';
import { registry } from '../registry';
import {
  newUUID, toPgDate, toPgDateOnly, str,
  log, warn, err,
} from '../utils';

export async function migrateClients(client: PoolClient): Promise<void> {
  log('👤 [2/7] Migrating Clients...');

  const snapshot = await firestore
    .collection('users')
    .where('role', '==', 'client')
    .get();

  log(`   Found ${snapshot.docs.length} clients.`);

  let ok = 0, ko = 0;

  for (const doc of snapshot.docs) {
    const d    = doc.data();
    const fbId = doc.id;
    const now  = new Date().toISOString();

    try {
      const pgClientId = newUUID();
      const pgUserId   = newUUID();

      const docNumber = str(d.cpf) ?? null;
      const docType   = docNumber ? 'CPF' : null;

      // ── 1. clients ───────────────────────────────────────────────────
      await client.query(
        `INSERT INTO clients (
          id, name, email, phone_number,
          document_number, document_type,
          date_of_birth, gender,
          no_show_count,
          created_at, updated_at, created_by
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
        ON CONFLICT (id) DO NOTHING`,
        [
          pgClientId,
          str(d.name)        ?? 'Cliente',
          str(d.email),
          str(d.phoneNumber),
          docNumber, docType,
          toPgDateOnly(d.dateOfBirth),
          normaliseGender(d.gender),
          0,   // no_show_count: starts at zero
          toPgDate(d.createdAt) ?? now,
          now,
          'migration',
        ]
      );

      // ── 2. users (auth record) ───────────────────────────────────────
      await client.query(
        `INSERT INTO users (
          id, email, name, password, role, active,
          phone_number, profile_picture_url, firebase_id,
          client_id, created_at, updated_at, created_by
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
        ON CONFLICT (email) DO NOTHING`,
        [
          pgUserId,
          str(d.email),
          str(d.name) ?? 'Cliente',
          '$2a$10$PLACEHOLDER__MUST_RESET',
          'CLIENT',
          true,
          str(d.phoneNumber),
          str(d.profilePictureUrl),
          fbId,
          pgClientId,
          toPgDate(d.createdAt) ?? now,
          now,
          'migration',
        ]
      );

      // ── 3. client_favorite_providers ────────────────────────────────
      // In Firestore the field is named "favoriteProfessionals" but the
      // values are actually provider UIDs (service provider Firebase Auth UIDs).
      const favorites: unknown[] = Array.isArray(d.favoriteProfessionals)
        ? d.favoriteProfessionals
        : [];

      for (const fbFavId of favorites) {
        const pgProviderId = registry.getProvider(String(fbFavId));
        if (!pgProviderId) {
          warn(`   Client ${fbId}: favorite provider ${fbFavId} not in registry — skipped.`);
          continue;
        }
        await client.query(
          `INSERT INTO client_favorite_providers (client_id, provider_id)
           VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [pgClientId, pgProviderId]
        );
      }

      registry.setClient(fbId, pgClientId);
      registry.setUser(fbId, pgUserId);

      ok++;
    } catch (e) {
      err(`   Client ${fbId}: migration failed`, e);
      ko++;
    }
  }

  log(`   ✅ Clients: ${ok} ok, ${ko} errors.`);
}

function normaliseGender(gender: unknown): string | null {
  switch (gender) {
    case 'Masculino':          return 'Masculino';
    case 'Feminino':           return 'Feminino';
    case 'Outro':              return 'Outro';
    case 'Prefiro não dizer':  return 'Prefiro nao dizer';
    default:                   return null;
  }
}
