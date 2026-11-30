import type { Unsubscribe } from 'firebase/firestore';
import { getDb, handleFirestoreError, OperationType } from './firebase';
import type { OrderItem, OrderStatus, PaymentStatus } from '../types/crescent';

const COLLECTION = 'order_tracking';
const VALID_ID_REGEX = /^[a-zA-Z0-9_-]+$/;
const VALID_ORDER_STATUSES: ReadonlySet<OrderStatus> = new Set([
  'awaiting_verification',
  'processing',
  'confirmed',
  'declined',
  'shipped',
  'delivered',
  'cancelled',
]);
const VALID_PAYMENT_STATUSES: ReadonlySet<PaymentStatus> = new Set([
  'pending',
  'paid',
  'failed',
  'refunded',
]);

export interface OrderTrackingItemRecord {
  itemId: string;
  productId: string;
  name: string;
  price: number;
  size: string;
  quantity: number;
  frontImageUrl: string;
}

export interface OrderTrackingRecord {
  orderId: string;
  orderNumber: string;
  customerId: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  shippingAddress: string;
  shippingCity: string;
  shippingCountry: string;
  transactionRef: string;
  subtotal: number;
  total: number;
  currency: string;
  orderStatus: OrderStatus;
  paymentStatus: PaymentStatus;
  trackingNote: string;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface OrderTrackingDetail {
  order: OrderTrackingRecord;
  items: OrderTrackingItemRecord[];
}

function toIsoTimestamp(val: unknown): string | null {
  if (
    val &&
    typeof val === 'object' &&
    'toDate' in val &&
    typeof (val as { toDate: () => Date }).toDate === 'function'
  ) {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string' && val.trim()) {
    return val;
  }
  return null;
}

function sanitizeId(raw: string, maxLen: number, label: string): string {
  const trimmed = raw.trim().slice(0, maxLen);
  if (!trimmed || !VALID_ID_REGEX.test(trimmed)) {
    throw new Error(`Invalid ${label} format for Firestore order tracking.`);
  }
  return trimmed;
}

function sanitizeStr(raw: string | undefined, maxLen: number): string {
  return String(raw || '').trim().slice(0, maxLen);
}

function sanitizeNum(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0;
}

function sanitizeCurrency(raw: string | undefined): string {
  const clean = String(raw || 'MAD').trim().toUpperCase().slice(0, 5);
  return clean.length >= 3 ? clean : 'MAD';
}

function mapDocToOrderTracking(
  docId: string,
  d: Record<string, unknown>,
  fallbackCustomerId = ''
): OrderTrackingRecord {
  const rawOrderStatus = String(d.orderStatus || 'processing') as OrderStatus;
  const rawPaymentStatus = String(d.paymentStatus || 'pending') as PaymentStatus;
  return {
    orderId: String(d.orderId || docId),
    orderNumber: String(d.orderNumber || ''),
    customerId: String(d.customerId || fallbackCustomerId),
    customerName: String(d.customerName || ''),
    customerEmail: String(d.customerEmail || ''),
    customerPhone: String(d.customerPhone || ''),
    shippingAddress: String(d.shippingAddress || ''),
    shippingCity: String(d.shippingCity || ''),
    shippingCountry: String(d.shippingCountry || ''),
    transactionRef: String(d.transactionRef || ''),
    subtotal: sanitizeNum(d.subtotal),
    total: sanitizeNum(d.total),
    currency: sanitizeCurrency(typeof d.currency === 'string' ? d.currency : 'MAD'),
    orderStatus: VALID_ORDER_STATUSES.has(rawOrderStatus) ? rawOrderStatus : 'processing',
    paymentStatus: VALID_PAYMENT_STATUSES.has(rawPaymentStatus) ? rawPaymentStatus : 'pending',
    trackingNote: String(d.trackingNote || ''),
    createdAt: toIsoTimestamp(d.createdAt),
    updatedAt: toIsoTimestamp(d.updatedAt),
  };
}

export function subscribeCustomerOrderTracking(
  customerId: string,
  onData: (records: OrderTrackingRecord[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const safeUid = sanitizeId(customerId, 128, 'customerId');
  let cancelled = false;
  let unsub: Unsubscribe | null = null;

  void (async () => {
    try {
      const [db, { collection, onSnapshot, query, where }] = await Promise.all([
        getDb(),
        import('firebase/firestore'),
      ]);
      if (cancelled) return;
      const q = query(collection(db, COLLECTION), where('customerId', '==', safeUid));
      unsub = onSnapshot(
        q,
        (snapshot) => {
          const records = snapshot.docs.map((docSnap) =>
            mapDocToOrderTracking(docSnap.id, docSnap.data() as Record<string, unknown>, safeUid)
          );

          records.sort((a, b) => {
            const ta = a.updatedAt || a.createdAt || '';
            const tb = b.updatedAt || b.createdAt || '';
            return tb.localeCompare(ta);
          });

          onData(records);
        },
        (error) => {
          try {
            handleFirestoreError(error, OperationType.LIST, COLLECTION);
          } catch (wrapped) {
            if (onError && wrapped instanceof Error) {
              onError(wrapped);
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

export async function fetchFirestoreOrderDetail(
  orderIdRaw: string,
  customerIdRaw: string
): Promise<OrderTrackingDetail | null> {
  const orderId = sanitizeId(orderIdRaw, 100, 'orderId');
  const customerId = sanitizeId(customerIdRaw, 128, 'customerId');
  const docPath = `${COLLECTION}/${orderId}`;
  const itemsPath = `${COLLECTION}/${orderId}/items`;

  const [db, { collection, doc, getDoc, getDocs, query, where }] = await Promise.all([
    getDb(),
    import('firebase/firestore'),
  ]);

  let orderSnap;
  try {
    orderSnap = await getDoc(doc(db, COLLECTION, orderId));
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, docPath);
  }

  if (!orderSnap.exists()) {
    return null;
  }

  const order = mapDocToOrderTracking(
    orderSnap.id,
    orderSnap.data() as Record<string, unknown>,
    customerId
  );

  let itemsSnap;
  try {
    const itemsQuery = query(
      collection(db, COLLECTION, orderId, 'items'),
      where('customerId', '==', customerId)
    );
    itemsSnap = await getDocs(itemsQuery);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, itemsPath);
  }

  const items: OrderTrackingItemRecord[] = itemsSnap.docs.map((dSnap) => {
    const data = dSnap.data() as Record<string, unknown>;
    return {
      itemId: dSnap.id,
      productId: String(data.productId || ''),
      name: String(data.name || ''),
      price: sanitizeNum(data.price),
      size: String(data.size || ''),
      quantity: Math.max(1, Math.min(20, Math.round(Number(data.quantity || 1)))),
      frontImageUrl: String(data.frontImageUrl || ''),
    };
  });

  return { order, items };
}

async function syncOrderItemsSubcollection(input: {
  orderId: string;
  customerId: string;
  items: OrderItem[];
}): Promise<void> {
  const [db, { doc, setDoc }] = await Promise.all([
    getDb(),
    import('firebase/firestore'),
  ]);
  const boundedItems = input.items.slice(0, 30);
  for (let idx = 0; idx < boundedItems.length; idx += 1) {
    const item = boundedItems[idx];
    const itemId = `item_${idx}`;
    const itemPath = `${COLLECTION}/${input.orderId}/items/${itemId}`;
    const productId = sanitizeId(item.productId || `prod_${idx}`, 100, 'productId');
    try {
      await setDoc(doc(db, COLLECTION, input.orderId, 'items', itemId), {
        orderId: input.orderId,
        customerId: input.customerId,
        productId,
        name: sanitizeStr(item.name || 'CRESCENT Piece', 160) || 'CRESCENT Piece',
        price: sanitizeNum(item.price),
        size: sanitizeStr(item.size || 'OS', 16) || 'OS',
        quantity: Math.max(1, Math.min(20, Math.round(Number(item.quantity || 1)))),
        frontImageUrl: sanitizeStr(item.front_image_url, 500),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, itemPath);
    }
  }
}

export async function initializeCustomerOrderTracking(input: {
  orderId: string;
  orderNumber: string;
  customerId: string;
  customerName?: string;
  customerEmail?: string;
  customerPhone?: string;
  shippingAddress?: string;
  shippingCity?: string;
  shippingCountry?: string;
  subtotal?: number;
  total?: number;
  currency?: string;
  orderStatus?: 'processing' | 'awaiting_verification';
  items?: OrderItem[];
}): Promise<void> {
  const orderId = sanitizeId(input.orderId, 100, 'orderId');
  const orderNumber = sanitizeId(input.orderNumber, 40, 'orderNumber');
  const customerId = sanitizeId(input.customerId, 128, 'customerId');
  const initialStatus =
    input.orderStatus === 'awaiting_verification' ? 'awaiting_verification' : 'processing';
  const docPath = `${COLLECTION}/${orderId}`;
  const [db, { doc, getDoc, serverTimestamp, setDoc }] = await Promise.all([
    getDb(),
    import('firebase/firestore'),
  ]);
  const ref = doc(db, COLLECTION, orderId);

  let alreadyExists = false;
  try {
    const existing = await getDoc(ref);
    alreadyExists = existing.exists();
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (!msg.toLowerCase().includes('permission') && !msg.toLowerCase().includes('insufficient')) {
      handleFirestoreError(error, OperationType.GET, docPath);
    }
  }

  if (!alreadyExists) {
    try {
      await setDoc(ref, {
        orderId,
        orderNumber,
        customerId,
        customerName: sanitizeStr(input.customerName, 120),
        customerEmail: sanitizeStr(input.customerEmail, 180),
        customerPhone: sanitizeStr(input.customerPhone, 30),
        shippingAddress: sanitizeStr(input.shippingAddress, 250),
        shippingCity: sanitizeStr(input.shippingCity, 100),
        shippingCountry: sanitizeStr(input.shippingCountry, 100),
        transactionRef: '',
        subtotal: sanitizeNum(input.subtotal),
        total: sanitizeNum(input.total),
        currency: sanitizeCurrency(input.currency),
        orderStatus: initialStatus,
        paymentStatus: 'pending',
        trackingNote: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, docPath);
    }
  }

  if (input.items && input.items.length > 0) {
    await syncOrderItemsSubcollection({
      orderId,
      customerId,
      items: input.items,
    });
  }
}

export async function upsertAdminOrderTracking(input: {
  orderId: string;
  orderNumber: string;
  customerId: string;
  customerName?: string;
  customerEmail?: string;
  customerPhone?: string;
  shippingAddress?: string;
  shippingCity?: string;
  shippingCountry?: string;
  transactionRef?: string;
  subtotal?: number;
  total?: number;
  currency?: string;
  orderStatus: OrderStatus;
  paymentStatus: PaymentStatus;
  trackingNote?: string;
  items?: OrderItem[];
}): Promise<void> {
  const orderId = sanitizeId(input.orderId, 100, 'orderId');
  const orderNumber = sanitizeId(input.orderNumber, 40, 'orderNumber');
  const customerId = sanitizeId(input.customerId, 128, 'customerId');
  const orderStatus = VALID_ORDER_STATUSES.has(input.orderStatus) ? input.orderStatus : 'processing';
  const paymentStatus = VALID_PAYMENT_STATUSES.has(input.paymentStatus) ? input.paymentStatus : 'pending';
  const docPath = `${COLLECTION}/${orderId}`;
  const [db, { doc, getDoc, serverTimestamp, setDoc, updateDoc }] = await Promise.all([
    getDb(),
    import('firebase/firestore'),
  ]);
  const ref = doc(db, COLLECTION, orderId);

  let exists = false;
  try {
    const snap = await getDoc(ref);
    exists = snap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, docPath);
  }

  const mutableFields = {
    customerName: sanitizeStr(input.customerName, 120),
    customerEmail: sanitizeStr(input.customerEmail, 180),
    customerPhone: sanitizeStr(input.customerPhone, 30),
    shippingAddress: sanitizeStr(input.shippingAddress, 250),
    shippingCity: sanitizeStr(input.shippingCity, 100),
    shippingCountry: sanitizeStr(input.shippingCountry, 100),
    transactionRef: sanitizeStr(input.transactionRef, 128),
    subtotal: sanitizeNum(input.subtotal),
    total: sanitizeNum(input.total),
    currency: sanitizeCurrency(input.currency),
    orderStatus,
    paymentStatus,
    trackingNote: sanitizeStr(input.trackingNote, 240),
    updatedAt: serverTimestamp(),
  };

  if (exists) {
    try {
      await updateDoc(ref, mutableFields);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, docPath);
    }
  } else {
    try {
      await setDoc(ref, {
        orderId,
        orderNumber,
        customerId,
        ...mutableFields,
        createdAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, docPath);
    }
  }

  if (input.items && input.items.length > 0) {
    await syncOrderItemsSubcollection({
      orderId,
      customerId,
      items: input.items,
    });
  }
}
