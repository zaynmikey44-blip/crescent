import { apiRequest } from './api';
import { auth, getDb, handleFirestoreError, OperationType } from './firebase';
import { isValidWaitlistEmail, normalizeWaitlistEmail } from './waitlist';
import type { EarlyAccessCustomer } from '../types/crescent';

export interface EarlyAccessRegistrationResult {
  registered: boolean;
  immediateDelivery: boolean;
  deliveryStatus: 'pending' | 'sending' | 'sent' | 'failed';
  scheduledDeliveryFormatted?: string;
  message: string;
}

export async function registerCustomerForEarlyAccessPassword(
  rawEmail: string
): Promise<EarlyAccessRegistrationResult> {
  const normalized = normalizeWaitlistEmail(rawEmail);
  if (!isValidWaitlistEmail(normalized)) {
    throw new Error('Please enter a valid email address.');
  }

  // Authoritative server-side registration: validates email, saves to database immediately, and dispatches via Resend
  return await apiRequest<EarlyAccessRegistrationResult>('/api/early-access/register-email', {
    method: 'POST',
    body: {
      email: normalized,
    },
  });
}

export async function syncEarlyAccessStatusToFirestore(
  customers: EarlyAccessCustomer[]
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || user.email?.toLowerCase() !== 'zaynmikey44@gmail.com') {
    return;
  }
  if (customers.length === 0) return;

  try {
    const [db, { doc, getDoc, serverTimestamp, setDoc, updateDoc }] = await Promise.all([
      getDb(),
      import('firebase/firestore'),
    ]);

    for (const c of customers) {
      const docId = c.firestore_doc_id || c.id;
      if (!/^[a-f0-9]{64}$/.test(docId)) continue;
      const targetRef = doc(db, 'early_access_customers', docId);
      const nextStatus: 'pending' | 'sent' | 'failed' =
        c.delivery_status === 'sent'
          ? 'sent'
          : c.delivery_status === 'failed'
            ? 'failed'
            : 'pending';
      const nextSentIso = (c.sent_at || '').slice(0, 40);
      const nextErr = (c.delivery_error || '').slice(0, 300);

      try {
        const snap = await getDoc(targetRef);
        if (!snap.exists()) {
          await setDoc(targetRef, {
            email: c.email.trim().toLowerCase(),
            eligible: Boolean(c.eligible),
            source: 'Early Access',
            deliveryStatus: 'pending',
            sentAtIso: '',
            deliveryError: '',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          if (nextStatus !== 'pending' || nextSentIso || nextErr) {
            await updateDoc(targetRef, {
              eligible: Boolean(c.eligible),
              deliveryStatus: nextStatus,
              sentAtIso: nextSentIso,
              deliveryError: nextErr,
              updatedAt: serverTimestamp(),
            });
          }
          continue;
        }

        const data = snap.data();
        if (
          data?.deliveryStatus !== nextStatus ||
          (data?.sentAtIso || '') !== nextSentIso ||
          (data?.deliveryError || '') !== nextErr ||
          Boolean(data?.eligible) !== Boolean(c.eligible)
        ) {
          await updateDoc(targetRef, {
            eligible: Boolean(c.eligible),
            deliveryStatus: nextStatus,
            sentAtIso: nextSentIso,
            deliveryError: nextErr,
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        console.warn(`Firestore sync skipped for ${docId}:`, err);
      }
    }
  } catch (err) {
    console.warn('Firestore Early Access sync skipped:', err);
  }
}

export async function deleteEarlyAccessCustomerFromFirestore(docId: string): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || user.email?.toLowerCase() !== 'zaynmikey44@gmail.com') {
    return;
  }
  if (!/^[a-f0-9]{64}$/.test(docId)) return;

  const path = `early_access_customers/${docId}`;
  const [db, { deleteDoc, doc }] = await Promise.all([
    getDb(),
    import('firebase/firestore'),
  ]);

  try {
    await deleteDoc(doc(db, 'early_access_customers', docId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
