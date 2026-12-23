// Origin Private File System (OPFS) Local Staging Cache
// Works around Chromium/Android Issue 586133901 (Android Photo Picker sparse-file mtime bug),
// where content://media/picker File handles randomly fail with NotReadableError / ERR_UPLOAD_FILE_CHANGED
// as soon as video decoder allocation triggers memory reclaim.
//
// Streaming each picked File into OPFS *before* opening any <video> decoder copies the bytes
// to Chrome's own private disk storage (NOT RAM), making clips permanently readable for editing & export.

const CACHE_DIR_NAME = 'cm_clip_cache';
let cacheDirPromise = null;

export function isOpfsSupported() {
  return Boolean(
    typeof navigator !== 'undefined' &&
      navigator.storage &&
      typeof navigator.storage.getDirectory === 'function'
  );
}

async function getCacheDir() {
  if (!isOpfsSupported()) return null;
  if (!cacheDirPromise) {
    cacheDirPromise = (async () => {
      try {
        const root = await navigator.storage.getDirectory();
        return await root.getDirectoryHandle(CACHE_DIR_NAME, { create: true });
      } catch {
        return null;
      }
    })();
  }
  return cacheDirPromise;
}

export async function clearOpfsCache() {
  if (!isOpfsSupported()) return;
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(CACHE_DIR_NAME, { recursive: true }).catch(() => {});
  } catch {
    // ignore if directory does not exist yet
  }
  cacheDirPromise = null;
}

export async function removeOpfsFile(cacheKey) {
  if (!cacheKey) return;
  try {
    const dir = await getCacheDir();
    if (dir) {
      await dir.removeEntry(cacheKey).catch(() => {});
    }
  } catch {
    // ignore
  }
}

export async function hasQuotaForFile(byteSize) {
  try {
    if (!navigator.storage || typeof navigator.storage.estimate !== 'function') {
      return true;
    }
    const { quota, usage } = await navigator.storage.estimate();
    if (!Number.isFinite(quota) || !Number.isFinite(usage)) return true;
    const free = quota - usage;
    // Keep at least 250MB headroom
    return free > byteSize + 250 * 1024 * 1024;
  } catch {
    return true;
  }
}

export function looksLikeAndroidPhotoPickerFile(file) {
  // Android Photo Picker synthesizes numeric filenames like 1000087646.mp4
  return /^\d{7,}\.[a-z0-9]+$/i.test(file?.name || '');
}

// Stream-copy a picked File into OPFS disk storage and return a permanent local File handle.
export async function stageFileToOpfs(file, idPrefix) {
  const dir = await getCacheDir();
  if (!dir) {
    return { file, cacheKey: null, staged: false, reason: 'OPFS unavailable' };
  }

  const enoughSpace = await hasQuotaForFile(file.size || 0);
  if (!enoughSpace) {
    return { file, cacheKey: null, staged: false, reason: 'Low browser storage quota' };
  }

  const extMatch = (file.name || '').match(/\.[a-z0-9]{1,6}$/i);
  const ext = extMatch ? extMatch[0].toLowerCase() : '.mp4';
  const cacheKey = `${idPrefix}${ext}`;

  let fileHandle = null;
  let writable = null;
  try {
    fileHandle = await dir.getFileHandle(cacheKey, { create: true });
    if (typeof fileHandle.createWritable !== 'function') {
      return { file, cacheKey: null, staged: false, reason: 'OPFS createWritable unavailable' };
    }

    writable = await fileHandle.createWritable();

    if (typeof file.stream === 'function') {
      await file.stream().pipeTo(writable);
      writable = null; // pipeTo closes the writable stream automatically
    } else {
      // Chunked slice fallback (4MB chunks so RAM stays tiny)
      const chunkSize = 4 * 1024 * 1024;
      for (let offset = 0; offset < file.size; offset += chunkSize) {
        const buf = await file.slice(offset, Math.min(file.size, offset + chunkSize)).arrayBuffer();
        await writable.write(buf);
      }
      await writable.close();
      writable = null;
    }

    const stagedFile = await fileHandle.getFile();
    return { file: stagedFile, cacheKey, staged: true, reason: '' };
  } catch (err) {
    if (writable) {
      await writable.abort().catch(() => {});
    }
    await removeOpfsFile(cacheKey);
    throw err;
  }
}
