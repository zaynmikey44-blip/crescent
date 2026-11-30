import { apiRequest } from './api';
import { getDb, handleFirestoreError, OperationType } from './firebase';
import type { WaitlistEntry } from '../types/crescent';

const STRICT_EMAIL_REGEX = /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/;

export function normalizeWaitlistEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidWaitlistEmail(raw: string): boolean {
  const email = normalizeWaitlistEmail(raw);
  if (email.length < 5 || email.length > 180) return false;
  if (!STRICT_EMAIL_REGEX.test(email)) return false;
  if (email.includes('..') || email.startsWith('.')) return false;
  const domain = email.split('@')[1] || '';
  if (!domain || domain.startsWith('.') || domain.startsWith('-')) return false;
  return true;
}

export async function registerWaitlistEmail(rawEmail: string): Promise<{
  email: string;
  id: string;
}> {
  const normalized = normalizeWaitlistEmail(rawEmail);
  if (!isValidWaitlistEmail(normalized)) {
    throw new Error('Please enter a valid email address.');
  }

  // Server-side validation + IP rate limiting before writing to Firestore
  const validated = await apiRequest<{ valid: boolean; email: string; docId: string }>(
    '/api/waitlist/validate',
    {
      method: 'POST',
      body: { email: normalized },
    }
  );

  const docId = validated.docId;
  const cleanEmail = validated.email;
  const path = `waitlist/${docId}`;

  const [db, { doc, serverTimestamp, setDoc }] = await Promise.all([
    getDb(),
    import('firebase/firestore'),
  ]);

  try {
    await setDoc(doc(db, 'waitlist', docId), {
      email: cleanEmail,
      source: 'Early Access',
      status: 'subscribed',
      createdAt: serverTimestamp(),
    });
    return { email: cleanEmail, id: docId };
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code || '')
        : '';
    const message = error instanceof Error ? error.message : String(error);

    // Since allow update is strictly disabled on /waitlist/{entryId} and email hashes are unique,
    // an existing email triggers permission-denied on setDoc without ever exposing waitlist reads.
    if (
      code === 'permission-denied' ||
      message.toLowerCase().includes('missing or insufficient permissions')
    ) {
      throw new Error('This email address is already registered on the waitlist.');
    }

    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export function subscribeWaitlistEntries(
  onEntries: (entries: WaitlistEntry[]) => void,
  onError?: (error: Error) => void
): () => void {
  let cancelled = false;
  let unsub: (() => void) | null = null;
  const path = 'waitlist';

  void (async () => {
    try {
      const [db, { collection, onSnapshot, orderBy, query }] = await Promise.all([
        getDb(),
        import('firebase/firestore'),
      ]);
      if (cancelled) return;

      const q = query(collection(db, path), orderBy('createdAt', 'desc'));
      unsub = onSnapshot(
        q,
        (snapshot) => {
          const rows: WaitlistEntry[] = snapshot.docs.map((docSnap) => {
            const data = docSnap.data();
            const rawTs = data?.createdAt as { toDate?: () => Date } | string | undefined;
            let createdAtIso = '';
            if (rawTs && typeof rawTs === 'object' && typeof rawTs.toDate === 'function') {
              createdAtIso = rawTs.toDate().toISOString();
            } else if (typeof rawTs === 'string') {
              createdAtIso = rawTs;
            }
            return {
              id: docSnap.id,
              email: typeof data?.email === 'string' ? data.email : '',
              source: typeof data?.source === 'string' ? data.source : 'Early Access',
              status: typeof data?.status === 'string' ? data.status : 'subscribed',
              created_at: createdAtIso,
            };
          });
          onEntries(rows);
        },
        (error) => {
          try {
            handleFirestoreError(error, OperationType.LIST, path);
          } catch (wrapped) {
            if (onError) {
              onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
            }
          }
        }
      );
    } catch (err) {
      if (!cancelled && onError) {
        onError(err instanceof Error ? err : new Error(String(err)));
      }
    }
  })();

  return () => {
    cancelled = true;
    if (unsub) unsub();
  };
}

export async function deleteWaitlistEntry(entryId: string): Promise<void> {
  const path = `waitlist/${entryId}`;
  const [db, { deleteDoc, doc }] = await Promise.all([
    getDb(),
    import('firebase/firestore'),
  ]);

  try {
    await deleteDoc(doc(db, 'waitlist', entryId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
