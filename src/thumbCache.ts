/**
 * Persistent IndexedDB thumbnail cache with in-memory fast path and automatic LRU eviction.
 * Keeps cached thumbnails in the device's local WebView storage (never touching Vault or iCloud Sync).
 */

const DB_NAME = "ios-inline-video-thumb-cache";
const DB_VERSION = 2;
const STORE_NAME = "thumbnails";
const LAST_USED_INDEX = "lastUsed";

export const THUMB_CACHE_MAX_ENTRIES = 500;
const THUMB_CACHE_PRUNE_TARGET = 450;
const MEMORY_CACHE_MAX_ENTRIES = 200;
const TOUCH_INTERVAL_MS = 60 * 60 * 1000; // Refresh lastUsed timestamp at most once per hour

interface ThumbCacheRecord {
	key: string;
	dataUrl: string;
	lastUsed: number;
}

export interface ThumbCacheStats {
	count: number;
	estimatedBytes: number;
}

const memoryCache = new Map<string, string>();
let dbPromise: Promise<IDBDatabase | null> | null = null;
let pruneTimer: number | null = null;

function setMemoryCache(key: string, dataUrl: string): void {
	if (memoryCache.has(key)) {
		memoryCache.delete(key);
	}
	memoryCache.set(key, dataUrl);
	while (memoryCache.size > MEMORY_CACHE_MAX_ENTRIES) {
		const oldestKey = memoryCache.keys().next().value;
		if (oldestKey === undefined) {
			break;
		}
		memoryCache.delete(oldestKey);
	}
}

function openCacheDb(): Promise<IDBDatabase | null> {
	if (dbPromise) {
		return dbPromise;
	}
	if (typeof indexedDB === "undefined") {
		return Promise.resolve(null);
	}

	dbPromise = new Promise<IDBDatabase | null>((resolve) => {
		try {
			const request = indexedDB.open(DB_NAME, DB_VERSION);
			request.onupgradeneeded = (event) => {
				const db = request.result;
				let store: IDBObjectStore;
				if (!db.objectStoreNames.contains(STORE_NAME)) {
					store = db.createObjectStore(STORE_NAME, { keyPath: "key" });
				} else {
					store = request.transaction!.objectStore(STORE_NAME);
				}
				if (!store.indexNames.contains(LAST_USED_INDEX)) {
					store.createIndex(LAST_USED_INDEX, "lastUsed", { unique: false });
				}
				// v1.4.1 migration: clear any black unrendered thumbnails cached in v1.4.0
				if (event.oldVersion > 0 && event.oldVersion < 2) {
					store.clear();
				}
			};
			request.onsuccess = () => {
				const db = request.result;
				db.onversionchange = () => {
					db.close();
					dbPromise = null;
				};
				resolve(db);
			};
			request.onerror = () => {
				dbPromise = null;
				resolve(null);
			};
			request.onblocked = () => {
				resolve(null);
			};
		} catch {
			dbPromise = null;
			resolve(null);
		}
	});

	return dbPromise;
}

export function getMemoryCachedThumbnail(key: string): string | null {
	const hit = memoryCache.get(key);
	if (!hit) {
		return null;
	}
	// Refresh LRU position in Map
	memoryCache.delete(key);
	memoryCache.set(key, hit);
	return hit;
}

export async function getCachedThumbnail(key: string): Promise<string | null> {
	const memHit = getMemoryCachedThumbnail(key);
	if (memHit) {
		return memHit;
	}

	const db = await openCacheDb();
	if (!db) {
		return null;
	}

	return new Promise<string | null>((resolve) => {
		try {
			const tx = db.transaction(STORE_NAME, "readonly");
			const store = tx.objectStore(STORE_NAME);
			const req = store.get(key);
			req.onsuccess = () => {
				const record = req.result as ThumbCacheRecord | undefined;
				if (!record || typeof record.dataUrl !== "string" || record.dataUrl.length <= 32) {
					resolve(null);
					return;
				}
				setMemoryCache(key, record.dataUrl);
				if (Date.now() - (record.lastUsed || 0) > TOUCH_INTERVAL_MS) {
					touchRecordLastUsed(db, record);
				}
				resolve(record.dataUrl);
			};
			req.onerror = () => resolve(null);
		} catch {
			resolve(null);
		}
	});
}

function touchRecordLastUsed(db: IDBDatabase, record: ThumbCacheRecord): void {
	try {
		const tx = db.transaction(STORE_NAME, "readwrite");
		const store = tx.objectStore(STORE_NAME);
		store.put({
			key: record.key,
			dataUrl: record.dataUrl,
			lastUsed: Date.now(),
		} satisfies ThumbCacheRecord);
	} catch {
		// Non-critical LRU touch failure
	}
}

export async function setCachedThumbnail(key: string, dataUrl: string): Promise<void> {
	if (!dataUrl || dataUrl.length <= 32) {
		return;
	}
	setMemoryCache(key, dataUrl);

	const db = await openCacheDb();
	if (!db) {
		return;
	}

	await new Promise<void>((resolve) => {
		try {
			const tx = db.transaction(STORE_NAME, "readwrite");
			const store = tx.objectStore(STORE_NAME);
			store.put({
				key,
				dataUrl,
				lastUsed: Date.now(),
			} satisfies ThumbCacheRecord);
			tx.oncomplete = () => resolve();
			tx.onerror = () => resolve();
			tx.onabort = () => resolve();
		} catch {
			resolve();
		}
	});

	schedulePrune(db);
}

function schedulePrune(db: IDBDatabase): void {
	if (pruneTimer !== null) {
		return;
	}
	pruneTimer = window.setTimeout(() => {
		pruneTimer = null;
		pruneOldEntries(db).catch(() => {});
	}, 2000);
}

async function pruneOldEntries(db: IDBDatabase): Promise<void> {
	return new Promise<void>((resolve) => {
		try {
			const tx = db.transaction(STORE_NAME, "readwrite");
			const store = tx.objectStore(STORE_NAME);
			const countReq = store.count();

			countReq.onsuccess = () => {
				const total = countReq.result;
				if (total <= THUMB_CACHE_MAX_ENTRIES) {
					return;
				}
				let toDelete = total - THUMB_CACHE_PRUNE_TARGET;
				const index = store.index(LAST_USED_INDEX);
				const cursorReq = index.openCursor();
				cursorReq.onsuccess = () => {
					const cursor = cursorReq.result;
					if (!cursor || toDelete <= 0) {
						return;
					}
					const rec = cursor.value as ThumbCacheRecord | undefined;
					if (rec?.key) {
						memoryCache.delete(rec.key);
					}
					cursor.delete();
					toDelete--;
					cursor.continue();
				};
			};

			tx.oncomplete = () => resolve();
			tx.onerror = () => resolve();
			tx.onabort = () => resolve();
		} catch {
			resolve();
		}
	});
}

export async function clearThumbnailCache(): Promise<void> {
	memoryCache.clear();
	if (pruneTimer !== null) {
		window.clearTimeout(pruneTimer);
		pruneTimer = null;
	}

	const db = await openCacheDb();
	if (!db) {
		return;
	}

	await new Promise<void>((resolve) => {
		try {
			const tx = db.transaction(STORE_NAME, "readwrite");
			tx.objectStore(STORE_NAME).clear();
			tx.oncomplete = () => resolve();
			tx.onerror = () => resolve();
			tx.onabort = () => resolve();
		} catch {
			resolve();
		}
	});
}

export async function getThumbnailCacheStats(): Promise<ThumbCacheStats> {
	const db = await openCacheDb();
	if (!db) {
		let bytes = 0;
		for (const val of memoryCache.values()) {
			bytes += val.length;
		}
		return { count: memoryCache.size, estimatedBytes: bytes };
	}

	return new Promise<ThumbCacheStats>((resolve) => {
		try {
			const tx = db.transaction(STORE_NAME, "readonly");
			const store = tx.objectStore(STORE_NAME);
			let count = 0;
			let estimatedBytes = 0;
			const cursorReq = store.openCursor();
			cursorReq.onsuccess = () => {
				const cursor = cursorReq.result;
				if (!cursor) {
					resolve({ count, estimatedBytes });
					return;
				}
				const rec = cursor.value as ThumbCacheRecord | undefined;
				count++;
				if (rec?.dataUrl) {
					estimatedBytes += rec.dataUrl.length;
				}
				cursor.continue();
			};
			cursorReq.onerror = () => resolve({ count: 0, estimatedBytes: 0 });
		} catch {
			resolve({ count: 0, estimatedBytes: 0 });
		}
	});
}
