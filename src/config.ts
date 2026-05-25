import * as admin from 'firebase-admin';
import { Pool } from 'pg';
import * as dotenv from 'dotenv';

dotenv.config();

// --- Firebase Admin SDK ---
if (!admin.apps.length) {
  const credential = process.env.GOOGLE_APPLICATION_CREDENTIALS
    ? admin.credential.applicationDefault()
    : admin.credential.cert({
        projectId:   process.env.FIREBASE_PROJECT_ID,
        clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
        privateKey:  process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n'),
      } as admin.ServiceAccount);

  admin.initializeApp({ credential });
}

export const firestore = admin.firestore();

// --- PostgreSQL Pool ---
export const pgPool = new Pool({
  host:     process.env.PG_HOST     || 'localhost',
  port:     parseInt(process.env.PG_PORT || '5432'),
  database: process.env.PG_DATABASE,
  user:     process.env.PG_USER,
  password: process.env.PG_PASSWORD,
  max: 5,
  idleTimeoutMillis:    30_000,
  connectionTimeoutMillis: 5_000,
});

export const DRY_RUN = process.env.DRY_RUN === 'true';
