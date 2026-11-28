import type { SavedVideoRecord } from '../types/video';

const DB_NAME = 'clipvault_gallery_v1';
const DB_VERSION = 1;
const STORE_NAME = 'videos';

function openGalleryDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('downloadedAt', 'downloadedAt', { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open local gallery storage.'));
  });
}

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      const already = await navigator.storage.persisted();
      if (already) return true;
      return await navigator.storage.persist();
    }
  } catch {
    // Ignore unsupported environments
  }
  return false;
}

export async function saveVideoToGallery(record: SavedVideoRecord): Promise<void> {
  void requestPersistentStorage();
  const db = await openGalleryDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Failed to save video into gallery.'));
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error || new Error('Saving video to gallery was aborted.'));
    };
  });
}

export async function getAllSavedVideos(): Promise<SavedVideoRecord[]> {
  const db = await openGalleryDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const request = tx.objectStore(STORE_NAME).getAll();
    request.onsuccess = () => {
      const items = (request.result as SavedVideoRecord[]) || [];
      items.sort((a, b) => b.downloadedAt - a.downloadedAt);
      db.close();
      resolve(items);
    };
    request.onerror = () => {
      db.close();
      reject(request.error || new Error('Failed to load gallery videos.'));
    };
  });
}

export async function deleteSavedVideo(id: string): Promise<void> {
  const db = await openGalleryDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Failed to remove video from gallery.'));
    };
  });
}

export async function updateSavedVideoTitle(id: string, newTitle: string): Promise<void> {
  const db = await openGalleryDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const getReq = store.get(id);
    getReq.onsuccess = () => {
      const record = getReq.result as SavedVideoRecord | undefined;
      if (record) {
        record.title = newTitle.trim() || record.title;
        store.put(record);
      }
    };
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Failed to update video title.'));
    };
  });
}

export async function updateSavedVideoOrganization(
  id: string,
  patch: { isFavorite?: boolean; folder?: string },
): Promise<void> {
  const db = await openGalleryDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const getReq = store.get(id);
    getReq.onsuccess = () => {
      const record = getReq.result as SavedVideoRecord | undefined;
      if (record) {
        if (typeof patch.isFavorite === 'boolean') {
          record.isFavorite = patch.isFavorite;
        }
        if (patch.folder !== undefined) {
          const cleanFolder = patch.folder.trim().slice(0, 40);
          if (cleanFolder) {
            record.folder = cleanFolder;
          } else {
            delete record.folder;
          }
        }
        store.put(record);
      }
    };
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Failed to update video folder or favorite.'));
    };
  });
}

export async function clearAllSavedVideos(): Promise<void> {
  const db = await openGalleryDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).clear();
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Failed to clear gallery.'));
    };
  });
}

export function triggerBrowserFileDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  window.setTimeout(() => {
    document.body.removeChild(anchor);
    URL.revokeObjectURL(objectUrl);
  }, 2000);
}
