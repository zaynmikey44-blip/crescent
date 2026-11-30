import { eq } from 'drizzle-orm';
import { db } from './index.ts';
import { users } from './schema.ts';
import type { CustomerProfile } from '../types/crescent.ts';

function mapUserToProfile(row: typeof users.$inferSelect): CustomerProfile {
  return {
    id: row.uid,
    email: row.email,
    full_name: row.fullName,
    phone: row.phone,
    address_line: row.addressLine,
    city: row.city,
    country: row.country,
    created_at: row.createdAt,
  };
}

export async function getOrCreateUser(uid: string, email: string): Promise<CustomerProfile> {
  try {
    const result = await db
      .insert(users)
      .values({
        uid,
        email: email.trim().toLowerCase(),
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email: email.trim().toLowerCase(),
        },
      })
      .returning();

    return mapUserToProfile(result[0]);
  } catch (error) {
    console.error('Failed to upsert user record:', error);
    throw new Error('Unable to synchronize user profile.', { cause: error });
  }
}

export async function getUserProfileByUid(uid: string): Promise<CustomerProfile | null> {
  try {
    const rows = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
    return rows[0] ? mapUserToProfile(rows[0]) : null;
  } catch (error) {
    console.error('Failed to query user profile:', error);
    throw new Error('Unable to load customer profile.', { cause: error });
  }
}

export async function updateUserProfileByUid(
  uid: string,
  email: string,
  patch: Partial<Pick<CustomerProfile, 'full_name' | 'phone' | 'address_line' | 'city' | 'country'>>
): Promise<CustomerProfile> {
  try {
    const current = await getOrCreateUser(uid, email);
    const result = await db
      .update(users)
      .set({
        fullName: patch.full_name ?? current.full_name,
        phone: patch.phone ?? current.phone,
        addressLine: patch.address_line ?? current.address_line,
        city: patch.city ?? current.city,
        country: patch.country ?? current.country,
      })
      .where(eq(users.uid, uid))
      .returning();

    return mapUserToProfile(result[0]);
  } catch (error) {
    console.error('Failed to update user profile:', error);
    throw new Error('Unable to save customer profile.', { cause: error });
  }
}
