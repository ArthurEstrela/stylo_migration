/**
 * Migration step 1 — Service Providers
 *
 * Reads: Firestore `users` collection where role == "serviceProvider"
 *
 * Writes (in order, to respect FK constraints):
 *   1. service_providers
 *   2. provider_payment_methods  (ElementCollection)
 *   3. users                     (auth record for the owner)
 *   4. services                  (embedded array inside provider doc)
 *
 * Registry population:
 *   registry.setProvider(fbAuthUID, pgProviderId)
 *   registry.setUser(fbAuthUID, pgUserId)
 *   registry.setService(fbServiceId, pgServiceId)
 */

import type { PoolClient } from 'pg';
import { firestore } from '../config';
import { registry } from '../registry';
import {
  newUUID, toPgDate, str,
  createSlug, mapSubscriptionStatus, mapPaymentMethodEnum,
  log, warn, err,
} from '../utils';

interface FbService {
  id?: string;
  name?: string;
  description?: string;
  duration?: number;
  price?: number;
}

interface FbAddress {
  street?: string;
  number?: string;
  neighborhood?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  lat?: number;
  lng?: number;
}

export async function migrateServiceProviders(client: PoolClient): Promise<void> {
  log('🏪 [1/7] Migrating Service Providers...');

  const snapshot = await firestore
    .collection('users')
    .where('role', '==', 'serviceProvider')
    .get();

  log(`   Found ${snapshot.docs.length} service providers.`);

  let ok = 0, ko = 0;

  for (const doc of snapshot.docs) {
    const d    = doc.data();
    const fbId = doc.id;
    const now  = new Date().toISOString();

    try {
      const pgProviderId = newUUID();
      const pgUserId     = newUUID();

      const businessName = str(d.businessName) || str(d.name) || 'Estabelecimento';
      const slug = str(d.publicProfileSlug) || createSlug(businessName) + '-' + fbId.slice(0, 6);

      // Document (CPF / CNPJ)
      const docNumber = str(d.cnpj) || str(d.cpf) || null;
      const docType   = docNumber
        ? (str(d.documentType)?.toUpperCase() || (d.cnpj ? 'CNPJ' : 'CPF'))
        : null;

      const address = (d.businessAddress ?? {}) as FbAddress;

      // ── 1. service_providers ─────────────────────────────────────────
      await client.query(
        `INSERT INTO service_providers (
          id, business_name, owner_email,
          document_number, document_type,
          business_phone, public_profile_slug,
          logo_url, banner_url,
          address_street, address_number, address_neighborhood,
          address_city,   address_state,  address_zip_code,
          address_lat,    address_lng,
          pix_key, pix_key_type,
          social_instagram, social_facebook, social_website, social_whatsapp,
          subscription_status, trial_ends_at, stripe_customer_id,
          cancellation_min_hours, booking_window_days, slot_interval,
          appointment_buffer_minutes, appointment_tolerance_minutes,
          commissions_enabled, require_appointment_approval,
          average_rating, total_reviews,
          is_active, online_payments_enabled, platform_fee_percentage,
          created_at, updated_at, created_by
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,
          $11,$12,$13,$14,$15,$16,$17,$18,$19,$20,
          $21,$22,$23,$24,$25,$26,$27,$28,$29,$30,
          $31,$32,$33,$34,$35,$36,$37,$38,$39,$40
        ) ON CONFLICT (id) DO NOTHING`,
        [
          pgProviderId,
          businessName,
          str(d.email),
          docNumber, docType,
          str(d.businessPhone) ?? str(d.phoneNumber),
          slug,
          str(d.logoUrl), str(d.bannerUrl),
          str(address.street),       str(address.number),
          str(address.neighborhood), str(address.city),
          str(address.state),        str(address.zipCode),
          address.lat  ?? null,
          address.lng  ?? null,
          str(d.pixKey), str(d.pixKeyType),
          str(d.socialLinks?.instagram), str(d.socialLinks?.facebook),
          str(d.socialLinks?.website),   str(d.socialLinks?.whatsapp),
          mapSubscriptionStatus(d.subscriptionStatus),
          toPgDate(d.trialEndsAt),
          str(d.stripeSubscriptionId) ?? str(d.stripeCustomerId),
          d.cancellationMinHours  ?? 2,
          d.bookingWindowDays     ?? 30,
          d.slotInterval          ?? 15,
          0,     // appointment_buffer_minutes
          0,     // appointment_tolerance_minutes
          false, // commissions_enabled (safe default)
          true,  // require_appointment_approval (safe default)
          0.0,   // average_rating (recalculated in step 5)
          0,     // total_reviews  (recalculated in step 5)
          true,  // is_active
          false, // online_payments_enabled
          2.00,  // platform_fee_percentage
          toPgDate(d.createdAt) ?? now,
          now,
          'migration',
        ]
      );

      // ── 2. provider_payment_methods ──────────────────────────────────
      const methods: unknown[] = Array.isArray(d.paymentMethods) ? d.paymentMethods : [];
      for (const m of methods) {
        const pgMethod = mapPaymentMethodEnum(String(m));
        if (pgMethod) {
          await client.query(
            `INSERT INTO provider_payment_methods (provider_id, payment_method)
             VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [pgProviderId, pgMethod]
          );
        }
      }

      // ── 3. users (owner auth record) ─────────────────────────────────
      await client.query(
        `INSERT INTO users (
          id, email, name, password, role, active,
          phone_number, profile_picture_url, firebase_id,
          provider_id, created_at, updated_at, created_by
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
        ON CONFLICT (email) DO NOTHING`,
        [
          pgUserId,
          str(d.email),
          str(d.name) ?? businessName,
          '$2a$10$PLACEHOLDER__MUST_RESET',   // bcrypt placeholder — user resets via "Forgot Password"
          'SERVICE_PROVIDER',
          true,
          str(d.phoneNumber),
          str(d.profilePictureUrl),
          fbId,        // firebase_id preserved for cross-reference
          pgProviderId,
          toPgDate(d.createdAt) ?? now,
          now,
          'migration',
        ]
      );

      // ── 4. services (embedded array inside the provider doc) ─────────
      const services: FbService[] = Array.isArray(d.services) ? d.services : [];
      for (const svc of services) {
        if (!svc.name) continue;

        const pgServiceId = newUUID();

        await client.query(
          `INSERT INTO services (
            id, name, description, price, duration_minutes,
            provider_id, is_active,
            created_at, updated_at, created_by
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
          ON CONFLICT (id) DO NOTHING`,
          [
            pgServiceId,
            str(svc.name) ?? 'Serviço',
            str(svc.description),
            svc.price    ?? 0,
            svc.duration ?? 60,
            pgProviderId,
            true,
            toPgDate(d.createdAt) ?? now,
            now,
            'migration',
          ]
        );

        // Register the mapping using the original frontend-generated UUID
        if (svc.id) registry.setService(svc.id, pgServiceId);
      }

      // Register IDs for downstream migrations
      registry.setProvider(fbId, pgProviderId);
      registry.setUser(fbId, pgUserId);

      ok++;
    } catch (e) {
      err(`   Provider ${fbId} (${d.businessName ?? d.name}): migration failed`, e);
      ko++;
    }
  }

  log(`   ✅ Service Providers: ${ok} ok, ${ko} errors.`);
}
