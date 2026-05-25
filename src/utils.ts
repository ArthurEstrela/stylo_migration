import { randomUUID } from 'crypto';

export function newUUID(): string {
  return randomUUID();
}

/**
 * Converts any Firestore date representation to a JS Date.
 *
 * Handles:
 *  - Admin SDK Timestamp objects (have .toDate())
 *  - Plain objects from REST exports { _seconds, _nanoseconds }
 *  - Plain objects                  { seconds, nanoseconds }
 *  - JS Date instances
 *  - ISO strings / Unix ms numbers
 */
export function toDate(value: unknown): Date | null {
  if (!value) return null;

  if (typeof value === 'object' && value !== null) {
    const obj = value as Record<string, unknown>;

    if (typeof obj.toDate === 'function') {
      // Admin SDK Timestamp
      return (obj as { toDate(): Date }).toDate();
    }
    if (typeof obj._seconds === 'number') {
      return new Date(obj._seconds * 1_000 + Math.floor(((obj._nanoseconds as number) || 0) / 1_000_000));
    }
    if (typeof obj.seconds === 'number') {
      return new Date(obj.seconds * 1_000 + Math.floor(((obj.nanoseconds as number) || 0) / 1_000_000));
    }
  }

  if (value instanceof Date) return isNaN(value.getTime()) ? null : value;

  if (typeof value === 'string' || typeof value === 'number') {
    const d = new Date(value);
    return isNaN(d.getTime()) ? null : d;
  }

  return null;
}

/** Returns an ISO-8601 string for PostgreSQL TIMESTAMP columns, or null. */
export function toPgDate(value: unknown): string | null {
  const d = toDate(value);
  return d ? d.toISOString() : null;
}

/** Returns an ISO date-only string (YYYY-MM-DD), or null. */
export function toPgDateOnly(value: unknown): string | null {
  const d = toDate(value);
  return d ? d.toISOString().split('T')[0] : null;
}

/** Trims a string; returns fallback (default null) for empty/non-string values. */
export function str(value: unknown, fallback: string | null = null): string | null {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

/** Maps Firestore appointment status → PostgreSQL AppointmentStatus enum. */
export function mapAppointmentStatus(status: unknown): string {
  switch (status) {
    case 'pending':   return 'PENDING';
    case 'scheduled': return 'SCHEDULED';
    case 'completed': return 'COMPLETED';
    case 'cancelled': return 'CANCELLED';
    default:          return 'SCHEDULED';
  }
}

/** Maps Firestore payment method → PostgreSQL PaymentMethod enum. */
export function mapPaymentMethod(method: unknown): string | null {
  switch (method) {
    case 'pix':         return 'PIX';
    case 'credit_card': return 'CREDIT_CARD';
    case 'debit_card':  return 'DEBIT_CARD';
    case 'cash':        return 'CASH';
    default:            return null;
  }
}

/** Maps Firestore subscriptionStatus → uppercase PG string. */
export function mapSubscriptionStatus(status: unknown): string {
  switch (status) {
    case 'active':    return 'ACTIVE';
    case 'trial':     return 'TRIAL';
    case 'cancelled': return 'CANCELLED';
    case 'past_due':  return 'PAST_DUE';
    case 'expired':   return 'EXPIRED';
    case 'free':      return 'FREE';
    default:          return 'TRIAL';
  }
}

/** Maps Firestore payment method string → PG enum for provider_payment_methods. */
export function mapPaymentMethodEnum(method: string): string | null {
  switch (method) {
    case 'pix':         return 'PIX';
    case 'credit_card': return 'CREDIT_CARD';
    case 'debit_card':  return 'DEBIT_CARD';
    case 'cash':        return 'CASH';
    default:            return null;
  }
}

/** Generates a URL-safe slug (mirrors the frontend createSlug helper). */
export function createSlug(text: string): string {
  const a = 'àáâäæãåāăąçćčđďèéêëēėęěğǵḧîïíīįìłḿñńǹňôöòóœøōõőṕŕřßśšşșťțûüùúūǘůűųẃẍÿýžźż·/_,:;';
  const b = 'aaaaaaaaaacccddeeeeeeeegghiiiiiilmnnnnoooooooooprrsssssttuuuuuuuuuwxyyzzz------';
  const p = new RegExp(a.split('').join('|'), 'g');
  return text
    .toString()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(p, (c) => b.charAt(a.indexOf(c)))
    .replace(/&/g, '-e-')
    .replace(/[^\w-]+/g, '')
    .replace(/--+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '');
}

export function log(msg: string):  void { console.log(`[${ts()}] ${msg}`); }
export function warn(msg: string): void { console.warn(`[${ts()}] ⚠️  ${msg}`); }
export function err(msg: string, e?: unknown): void { console.error(`[${ts()}] ❌  ${msg}`, e ?? ''); }

function ts() { return new Date().toISOString(); }
