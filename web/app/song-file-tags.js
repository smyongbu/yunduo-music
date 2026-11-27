// 仅当用户导入音频时在本机读取文件标签。
import {makeCover} from './recording-cover.js';
let reader;
function loadReader() {
  if (!reader) reader=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src=new URL('./vendor/jsmediatags/jsmediatags.min.js',import.meta.url).href;
    script.onload=()=>resolve(window.jsmediatags);
    script.onerror=()=>{ reader=null;reject(Error('标签读取器载入失败')); };
    document.head.append(script);
  });
  return reader;
}
async function tagSource(file) {
  const code=new TextDecoder('ascii');
  const head=new Uint8Array(await file.slice(0,12).arrayBuffer());
  if (code.decode(head.subarray(0,4))!=='RIFF' || code.decode(head.subarray(8))!=='WAVE') return file;
  let offset=12;
  while (offset+8<=file.size) {
    const header=await file.slice(offset,offset+8).arrayBuffer();
    const id=code.decode(header.slice(0,4));
    const size=new DataView(header).getUint32(4,true);
    offset+=8;
    if (offset+size>file.size) break;
    if (id.toLowerCase()==='id3 ') return file.slice(offset,offset+size);
    offset+=size+(size%2);
  }
  return null;
}
export async function fileTags(file) {
  const result={};
  try {
    const source=await tagSource(file);
    if (!source) return result;
    const lib=await loadReader();
    const {tags}=await new Promise((resolve,reject)=>lib.read(source,{onSuccess:resolve,onError:reject}));
    for (const key of ['title','artist','album','genre']) {
      if (typeof tags[key]==='string' && tags[key].trim()) result[key]=tags[key].trim();
    }
    if (tags.picture?.data?.length) {
      const picture=await makeCover(new Blob([new Uint8Array(tags.picture.data)],{type:tags.picture.format}));
      const reader=new FileReader();
      result.cover=await new Promise((resolve,reject)=>{reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(picture);});
    }
  } catch { /* 无标签的文件仍可导入、录制和编辑。 */ }
  return result;
}
