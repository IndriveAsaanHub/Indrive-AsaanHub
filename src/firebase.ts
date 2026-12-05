import { initializeApp, getApps, getApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  onAuthStateChanged,
  User,
  type Auth,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDocFromServer,
  collection,
  onSnapshot,
  query,
  orderBy,
  setDoc,
  deleteDoc,
  serverTimestamp,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

let app: FirebaseApp | null = null;
let dbInstance: Firestore | null = null;
let authInstance: Auth | null = null;

try {
  app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
  const databaseId = (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId;
  dbInstance = databaseId ? getFirestore(app, databaseId) : getFirestore(app);
  authInstance = getAuth(app);
} catch {
  app = null;
  dbInstance = null;
  authInstance = null;
}

export const db = dbInstance as Firestore;
export const auth = authInstance as Auth;

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  throw new Error(JSON.stringify(errInfo));
}

export async function testFirestoreConnection(): Promise<boolean> {
  if (!dbInstance) return false;
  try {
    await getDocFromServer(doc(dbInstance, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      return false;
    }
    return true;
  }
}

const sheetsProvider = new GoogleAuthProvider();
sheetsProvider.addScope('https://www.googleapis.com/auth/spreadsheets');

let isSigningIn = false;
let cachedAccessToken: string | null = null;

export function initGoogleAuth(
  onAuthSuccess?: (user: User, token: string | null) => void,
  onAuthFailure?: () => void
) {
  if (!authInstance) {
    if (onAuthFailure) onAuthFailure();
    return () => {};
  }
  return onAuthStateChanged(authInstance, (user: User | null) => {
    if (user) {
      if (onAuthSuccess) onAuthSuccess(user, cachedAccessToken);
    } else if (!isSigningIn) {
      cachedAccessToken = null;
      if (onAuthFailure) onAuthFailure();
    }
  });
}

export async function googleSignInForSheets(): Promise<{
  user: User;
  accessToken: string;
}> {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, sheetsProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Failed to obtain Google Sheets access token');
    }
    cachedAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedAccessToken };
  } finally {
    isSigningIn = false;
  }
}

export function getCachedSheetsAccessToken(): string | null {
  return cachedAccessToken;
}

export async function signOutGoogle(): Promise<void> {
  await auth.signOut();
  cachedAccessToken = null;
}

export interface FirestoreTopDriver {
  id: string;
  name: string;
  city: string;
  vehicle: 'Bike' | 'Rickshaw' | 'Car';
  ridesCompleted: number;
  rating: number;
  level: 'Legend' | 'Platinum' | 'Gold' | 'Silver' | 'Bronze';
  rank: number;
  avatarUrl?: string;
}

export function subscribeToTopDrivers(
  onData: (drivers: FirestoreTopDriver[]) => void,
  onFallback: () => void
): () => void {
  if (!dbInstance) {
    onFallback();
    return () => {};
  }
  const colPath = 'top_drivers';
  try {
    const q = query(collection(dbInstance, colPath), orderBy('rank', 'asc'));

    return onSnapshot(
      q,
      (snapshot) => {
        if (snapshot.empty) {
          onFallback();
          return;
        }
        const list: FirestoreTopDriver[] = snapshot.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            name: String(data.name || ''),
            city: String(data.city || 'Lahore'),
            vehicle: (data.vehicle as 'Bike' | 'Rickshaw' | 'Car') || 'Bike',
            ridesCompleted: Number(data.ridesCompleted || 0),
            rating: Number(data.rating || 5),
            level: (data.level as FirestoreTopDriver['level']) || 'Gold',
            rank: Number(data.rank || 1),
            avatarUrl: data.avatarUrl ? String(data.avatarUrl) : undefined,
          };
        });
        onData(list);
      },
      () => {
        onFallback();
      }
    );
  } catch {
    onFallback();
    return () => {};
  }
}

export async function syncDriverToFirestore(driver: FirestoreTopDriver): Promise<void> {
  const colPath = 'top_drivers';
  try {
    await setDoc(doc(db, colPath, driver.id), {
      name: driver.name.slice(0, 60),
      city: driver.city.slice(0, 40),
      vehicle: driver.vehicle,
      ridesCompleted: Math.max(0, Math.min(100000, Math.round(driver.ridesCompleted))),
      rating: Math.max(1, Math.min(5, Number(driver.rating))),
      level: driver.level,
      rank: Math.max(1, Math.min(100, Math.round(driver.rank))),
      ...(driver.avatarUrl ? { avatarUrl: driver.avatarUrl.slice(0, 300) } : {}),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `${colPath}/${driver.id}`);
  }
}

export async function deleteDriverFromFirestore(driverId: string): Promise<void> {
  const colPath = 'top_drivers';
  try {
    await deleteDoc(doc(db, colPath, driverId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `${colPath}/${driverId}`);
  }
}
