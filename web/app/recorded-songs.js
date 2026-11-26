/** 录音元数据与音频分开读取，浏览列表无需加载整库音频。 */
async function transaction(stores, mode, work) {
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open('karaoke-recorded-songs', 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('works', {keyPath: 'id'});
      open.result.createObjectStore('voices');
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      const request = work(tx);
      tx.oncomplete = () => resolve(request?.result);
      tx.onabort = () => reject(tx.error || new Error('录音存储中断'));
    });
  } finally {
    db.close();
  }
}

export function saveTake(meta, voice) {
  return transaction(['works', 'voices'], 'readwrite', tx => {
    tx.objectStore('works').add(meta);
    return tx.objectStore('voices').add(voice, meta.id);
  });
}

export function listTakes() {
  return transaction(['works'], 'readonly', tx => tx.objectStore('works').getAll());
}

export function loadVoice(id) {
  return transaction(['voices'], 'readonly', tx => tx.objectStore('voices').get(id));
}

const correctedKey = id => 'corrected:' + id;

export function loadCorrection(id) {
  return transaction(['voices'], 'readonly', tx => tx.objectStore('voices').get(correctedKey(id)));
}

export function saveCorrection(id, blob) {
  return transaction(['works', 'voices'], 'readwrite', tx => {
    const request = tx.objectStore('works').getKey(id);
    request.onsuccess = () => {
      if (request.result !== undefined) tx.objectStore('voices').put(blob, correctedKey(id));
      else tx.abort();
    };
  });
}

export function deleteTake(id) {
  return transaction(['works', 'voices'], 'readwrite', tx => {
    tx.objectStore('works').delete(id);
    tx.objectStore('voices').delete(correctedKey(id));
    return tx.objectStore('voices').delete(id);
  });
}
