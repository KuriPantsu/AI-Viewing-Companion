export type FilmBinding = { video_id: string; source_version: string };
export type ViewingPreference = { mode: 'auto' | 'story' | 'fan'; series?: string; season?: number; episode?: number };
export type FilmMaterials = {
  binding?: FilmBinding; subtitle?: File; subtitleOffset?: number; subtitleBinding?: boolean;
  subtitleKind?: 'track' | 'ocr'; embeddedEmpty?: boolean;
  viewing?: ViewingPreference;
};

export async function digest(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

export function fileKey(file: File): Promise<string> {
  return digest(JSON.stringify([file.name, file.size, file.lastModified]));
}

let database: Promise<IDBDatabase> | undefined;
function openLibrary(): Promise<IDBDatabase> {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('viewing-companion-films', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('materials');
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); database = undefined; };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch(error => { database = undefined; throw error; });
  return database;
}

export async function readMaterials(selection: string): Promise<FilmMaterials | undefined> {
  const db = await openLibrary();
  return new Promise((resolve, reject) => {
    const request = db.transaction('materials').objectStore('materials').get(selection);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function saveMaterials(selection: string, materials: FilmMaterials): Promise<void> {
  const db = await openLibrary();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('materials', 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.objectStore('materials').put(materials, selection);
  });
}
