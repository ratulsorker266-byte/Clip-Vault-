import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  increment,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type { CloudDownloadMeta, SavedVideoRecord, UserProfileRecord } from '../types/video';

const app = initializeApp(firebaseConfig);
export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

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

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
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
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();

function safeText(value: string | null | undefined, fallback: string, maxLength: number): string {
  const cleaned = (value || '').trim();
  if (!cleaned) return fallback;
  return cleaned.slice(0, maxLength);
}

export async function ensureUserProfile(user: User): Promise<{ isNewAccount: boolean }> {
  const profilePath = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  const displayName = safeText(
    user.displayName || user.email?.split('@')[0],
    'ClipVault User',
    120,
  );
  const email = safeText(user.email, 'user@example.com', 320);
  const photoURL =
    user.photoURL && user.photoURL.length <= 1024 ? user.photoURL : undefined;

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        email,
        displayName,
        ...(photoURL ? { photoURL } : {}),
        totalDownloads: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return { isNewAccount: true };
    }

    await updateDoc(ref, {
      email,
      displayName,
      ...(photoURL ? { photoURL } : {}),
      updatedAt: serverTimestamp(),
    });
    return { isNewAccount: false };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, profilePath);
  }
}

export async function signInWithGoogleAccount(): Promise<{
  user: User;
  isNewAccount: boolean;
}> {
  const result = await signInWithPopup(auth, googleProvider);
  const { isNewAccount } = await ensureUserProfile(result.user);
  return { user: result.user, isNewAccount };
}

export async function signOutAccount(): Promise<void> {
  await signOut(auth);
}

export function subscribeUserProfile(
  uid: string,
  onData: (profile: UserProfileRecord | null) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  const path = `users/${uid}`;
  return onSnapshot(
    doc(db, 'users', uid),
    (snap) => {
      if (!snap.exists()) {
        onData(null);
        return;
      }
      const data = snap.data() as UserProfileRecord;
      onData(data);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) onError(wrapped);
      }
    },
  );
}

export function subscribeUserDownloads(
  uid: string,
  onData: (items: CloudDownloadMeta[]) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  const path = `users/${uid}/downloads`;
  const q = query(collection(db, 'users', uid, 'downloads'), where('uid', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const rows = snapshot.docs.map((d) => d.data() as CloudDownloadMeta);
      rows.sort((a, b) => b.downloadedAt - a.downloadedAt);
      onData(rows);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) onError(wrapped);
      }
    },
  );
}

export async function syncSavedDownloadToCloud(
  uid: string,
  record: SavedVideoRecord,
): Promise<void> {
  const downloadPath = `users/${uid}/downloads/${record.id}`;
  try {
    const downloadRef = doc(db, 'users', uid, 'downloads', record.id);
    const existingSnap = await getDoc(downloadRef);
    const rawSourceUrl = safeText(record.sourceUrl, 'https://example.com', 2048);
    const validSourceUrl = rawSourceUrl.length >= 8 ? rawSourceUrl : 'https://example.com';

    const payload: Record<string, unknown> = {
      id: record.id,
      uid,
      title: safeText(record.title, 'Saved Video', 200),
      author: safeText(record.author, 'Unknown', 120),
      platform: safeText(record.platform, 'Web', 80),
      sourceUrl: validSourceUrl,
      qualityLabel: safeText(record.qualityLabel, 'Original', 80),
      resolution: safeText(record.resolution, 'HD', 40),
      format: safeText(record.format, 'MP4', 16),
      fileSize: Math.max(0, Math.min(21474836480, Math.round(record.fileSize || 0))),
      filename: safeText(record.filename, 'clipvault-video.mp4', 200),
      downloadedAt: Math.max(1, Math.round(record.downloadedAt || Date.now())),
      createdAt: serverTimestamp(),
    };

    if (
      typeof record.durationSeconds === 'number' &&
      Number.isFinite(record.durationSeconds) &&
      record.durationSeconds >= 0
    ) {
      payload.durationSeconds = Math.min(864000, Math.round(record.durationSeconds));
    }

    if (typeof record.isFavorite === 'boolean') {
      payload.isFavorite = record.isFavorite;
    }

    if (typeof record.folder === 'string' && record.folder.trim()) {
      payload.folder = record.folder.trim().slice(0, 40);
    }

    if (!existingSnap.exists()) {
      await setDoc(downloadRef, payload);
      await updateDoc(doc(db, 'users', uid), {
        totalDownloads: increment(1),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, downloadPath);
  }
}

export async function renameCloudDownloadTitle(
  uid: string,
  downloadId: string,
  newTitle: string,
): Promise<void> {
  const path = `users/${uid}/downloads/${downloadId}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'downloads', downloadId), {
      title: safeText(newTitle, 'Saved Video', 200),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateCloudDownloadOrganization(
  uid: string,
  downloadId: string,
  patch: { isFavorite?: boolean; folder?: string },
): Promise<void> {
  const path = `users/${uid}/downloads/${downloadId}`;
  const updates: Record<string, unknown> = {};
  if (typeof patch.isFavorite === 'boolean') {
    updates.isFavorite = patch.isFavorite;
  }
  if (patch.folder !== undefined) {
    updates.folder = patch.folder.trim().slice(0, 40);
  }
  if (Object.keys(updates).length === 0) return;

  try {
    await updateDoc(doc(db, 'users', uid, 'downloads', downloadId), updates);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteCloudDownloadMeta(
  uid: string,
  downloadId: string,
): Promise<void> {
  const path = `users/${uid}/downloads/${downloadId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'downloads', downloadId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}
