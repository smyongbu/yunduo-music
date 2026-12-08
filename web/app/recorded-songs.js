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

export function saveTake(meta, voice, cover) {
  return transaction(['works', 'voices'], 'readwrite', tx => {
    tx.objectStore('works').add(meta);
    const media = tx.objectStore('voices');
    if (cover) media.add(cover, coverKey(meta.id));
    return media.add(voice, meta.id);
  });
}

export async function listTakes() {
  let corrected;
  const rows = await transaction(['works', 'voices'], 'readonly', tx => {
    // 旧作品也通过已有音频键判断状态，列表不读取音频内容。
    corrected = tx.objectStore('voices').getAllKeys(IDBKeyRange.bound('corrected:', 'corrected;', false, true));
    return tx.objectStore('works').getAll();
  });
  const keys = new Set(corrected.result);
  return rows.map(row => ({...row, hasCorrection:keys.has(correctedKey(row.id))}));
}

export function loadVoice(id) {
  return transaction(['voices'], 'readonly', tx => tx.objectStore('voices').get(id));
}

const correctedKey = id => 'corrected:' + id;
const coverKey = id => 'cover:' + id;

export function loadCover(id) {
  return transaction(['voices'], 'readonly', tx => tx.objectStore('voices').get(coverKey(id)));
}

export function saveCover(id, customCover, image) {
  return transaction(['works','voices'], 'readwrite', tx => {
    const works = tx.objectStore('works');
    const request = works.get(id);
    request.onsuccess = () => {
      if (!request.result) { tx.abort(); return; }
      works.put({...request.result, customCover});
      const media = tx.objectStore('voices');
      if (image) media.put(image, coverKey(id));
      else media.delete(coverKey(id));
    };
  });
}

export function saveWork(id,work) {
  return transaction(['works'],'readwrite',tx=>{
    const works=tx.objectStore('works'), current=works.get(id);
    current.onsuccess=()=>{
      if (!current.result) { tx.abort(); return; }
      works.put({...current.result,work});
    };
  });
}
export function loadCorrection(id) {
  return transaction(['voices'], 'readonly', tx => tx.objectStore('voices').get(correctedKey(id)));
}

export function saveCorrection(id, blob, error = '') {
  return transaction(['works', 'voices'], 'readwrite', tx => {
    const works = tx.objectStore('works');
    const request = works.get(id);
    request.onsuccess = () => {
      if (!request.result) { tx.abort(); return; }
      works.put({...request.result, correctionError:error});
      if (blob) tx.objectStore('voices').put(blob, correctedKey(id));
    };
  });
}

export function deleteTake(id) {
  return transaction(['works', 'voices'], 'readwrite', tx => {
    tx.objectStore('works').delete(id);
    tx.objectStore('voices').delete(coverKey(id));
    tx.objectStore('voices').delete(correctedKey(id));
    return tx.objectStore('voices').delete(id);
  });
}
