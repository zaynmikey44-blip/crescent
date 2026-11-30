import type { User } from 'firebase/auth';
import { getDb, handleFirestoreError, OperationType } from './firebase';

const MAX_FAVORITES = 50;
const VALID_ID_REGEX = /^[a-zA-Z0-9_-]+$/;

function isValidFavId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= 100 &&
    VALID_ID_REGEX.test(value)
  );
}

export function sanitizeFavorites(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const item of raw) {
    if (!isValidFavId(item) || seen.has(item)) continue;
    seen.add(item);
    cleaned.push(item);
    if (cleaned.length >= MAX_FAVORITES) break;
  }
  return cleaned;
}

export function subscribeUserFavorites(
  uid: string,
  onFavorites: (favorites: string[], exists: boolean) => void,
  onError?: (error: Error) => void
): () => void {
  let cancelled = false;
  let unsub: (() => void) | null = null;
  const path = `users/${uid}`;

  void (async () => {
    try {
      const [db, { doc, onSnapshot }] = await Promise.all([
        getDb(),
        import('firebase/firestore'),
      ]);
      if (cancelled) return;
      const userRef = doc(db, 'users', uid);
      unsub = onSnapshot(
        userRef,
        (snapshot) => {
          if (!snapshot.exists()) {
            onFavorites([], false);
            return;
          }
          const data = snapshot.data();
          onFavorites(sanitizeFavorites(data?.favorites), true);
        },
        (error) => {
          try {
            handleFirestoreError(error, OperationType.GET, path);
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

export async function ensureUserFirestoreDoc(
  user: User,
  seedFavorites: string[] = []
): Promise<string[]> {
  const path = `users/${user.uid}`;
  const [db, { doc, getDoc, serverTimestamp, setDoc }] = await Promise.all([
    getDb(),
    import('firebase/firestore'),
  ]);
  const userRef = doc(db, 'users', user.uid);

  let snap;
  try {
    snap = await getDoc(userRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  if (snap.exists()) {
    return sanitizeFavorites(snap.data()?.favorites);
  }

  const initialFavorites = sanitizeFavorites(seedFavorites);
  const payload: Record<string, unknown> = {
    uid: user.uid,
    email: (user.email || '').slice(0, 180),
    favorites: initialFavorites,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (user.displayName && user.displayName.trim()) {
    payload.displayName = user.displayName.trim().slice(0, 120);
  }

  try {
    await setDoc(userRef, payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }

  return initialFavorites;
}

export async function toggleUserFavoriteInFirestore(
  user: User,
  productId: string,
  currentlyFavorited?: boolean
): Promise<{ saved: boolean; favorites: string[] }> {
  if (!isValidFavId(productId)) {
    throw new Error('Invalid product identifier.');
  }

  const path = `users/${user.uid}`;
  const [db, { doc, getDoc, serverTimestamp, updateDoc }] = await Promise.all([
    getDb(),
    import('firebase/firestore'),
  ]);
  const userRef = doc(db, 'users', user.uid);

  let snap;
  try {
    snap = await getDoc(userRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  if (!snap.exists()) {
    const shouldSave = currentlyFavorited === undefined ? true : !currentlyFavorited;
    const initialFavorites = shouldSave ? [productId] : [];
    const created = await ensureUserFirestoreDoc(user, initialFavorites);
    return { saved: shouldSave, favorites: created };
  }

  const currentFavorites = sanitizeFavorites(snap.data()?.favorites);
  const existsInList = currentFavorites.includes(productId);
  const shouldRemove = currentlyFavorited ?? existsInList;

  let nextFavorites: string[];
  let saved: boolean;

  if (shouldRemove) {
    nextFavorites = currentFavorites.filter((id) => id !== productId);
    saved = false;
  } else {
    if (currentFavorites.length >= MAX_FAVORITES) {
      throw new Error(`Favorites list is limited to ${MAX_FAVORITES} pieces.`);
    }
    nextFavorites = [productId, ...currentFavorites];
    saved = true;
  }

  const updatePayload: Record<string, unknown> = {
    favorites: nextFavorites,
    email: (user.email || snap.data()?.email || '').slice(0, 180),
    updatedAt: serverTimestamp(),
  };

  if (user.displayName && user.displayName.trim()) {
    updatePayload.displayName = user.displayName.trim().slice(0, 120);
  }

  try {
    await updateDoc(userRef, updatePayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }

  return { saved, favorites: nextFavorites };
}

export async function addUserFavoriteInFirestore(
  user: User,
  productId: string
): Promise<string[]> {
  if (!isValidFavId(productId)) {
    throw new Error('Invalid product identifier.');
  }

  const path = `users/${user.uid}`;
  const [db, { doc, getDoc, serverTimestamp, updateDoc }] = await Promise.all([
    getDb(),
    import('firebase/firestore'),
  ]);
  const userRef = doc(db, 'users', user.uid);

  let snap;
  try {
    snap = await getDoc(userRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  if (!snap.exists()) {
    return ensureUserFirestoreDoc(user, [productId]);
  }

  const currentFavorites = sanitizeFavorites(snap.data()?.favorites);
  if (currentFavorites.includes(productId)) {
    return currentFavorites;
  }

  if (currentFavorites.length >= MAX_FAVORITES) {
    return currentFavorites;
  }

  const nextFavorites = [productId, ...currentFavorites];
  const updatePayload: Record<string, unknown> = {
    favorites: nextFavorites,
    email: (user.email || snap.data()?.email || '').slice(0, 180),
    updatedAt: serverTimestamp(),
  };

  if (user.displayName && user.displayName.trim()) {
    updatePayload.displayName = user.displayName.trim().slice(0, 120);
  }

  try {
    await updateDoc(userRef, updatePayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }

  return nextFavorites;
}
