// 作品使用 PCM WAV，LIST 兼容普通播放器，ID3 保存 Unicode 标签和封面。
import { recordingTiming } from './recording-timing.js';

const utf8 = new TextEncoder();
function bytes(...parts) {
  const out = new Uint8Array(parts.reduce((n,p) => n + p.length,0));
  let offset = 0;
  for (const part of parts) { out.set(part,offset); offset += part.length; }
  return out;
}
function sizeLE(n) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0,n,true);
  return out;
}
function syncSize(n) {
  return Uint8Array.of(n >>> 21 & 127,n >>> 14 & 127,n >>> 7 & 127,n & 127);
}
function millisecondsBE(n) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0,n);
  return out;
}
function chunk(id,data) {
  return bytes(utf8.encode(id),sizeLE(data.length),data,new Uint8Array(data.length % 2));
}
function frame(id,data) {
  return bytes(utf8.encode(id),syncSize(data.length),[0,0],data);
}
function lrcTimestamp(ms) {
  const minutes = String(Math.floor(ms / 60000)).padStart(2,'0');
  const seconds = String(Math.floor(ms / 1000) % 60).padStart(2,'0');
  const fraction = String(ms % 1000).padStart(3,'0');
  return `[${minutes}:${seconds}.${fraction}]`;
}
function lyricFrames(work) {
  const language = utf8.encode('und');
  const cues = [];
  const lyricCues = Array.isArray(work.lyricCues) ? work.lyricCues : [];
  for (const cue of lyricCues) {
    if (!cue || !Number.isFinite(cue.time) || cue.time < 0 || typeof cue.text !== 'string') continue;
    const milliseconds = Math.round(cue.time * 1000);
    const text = cue.text.replaceAll('\0','').replace(/\r\n?/g,'\n').trim();
    if (milliseconds <= 0xffffffff) cues.push({milliseconds,text});
  }
  if (!cues.some(cue => cue.text)) {
    return work.lyrics ? [frame('USLT',bytes([3],language,[0],utf8.encode(work.lyrics)))] : [];
  }
  cues.sort((a,b) => a.milliseconds - b.milliseconds);
  // SYLT 用毫秒记录每句的开始时间。USLT 中的 LRC 供只识别文字歌词的播放器解析。
  const entries = cues.map(({milliseconds,text},index) =>
    bytes(utf8.encode(index ? '\n'+text : text),[0],millisecondsBE(milliseconds)));
  const lrc = cues.map(({milliseconds,text}) => lrcTimestamp(milliseconds)+text.replaceAll('\n',' ')).join('\n');
  const frames = [
    frame('USLT',bytes([3],language,[0],utf8.encode(lrc))),
    frame('SYLT',bytes([3],language,[2,1,0],...entries))
  ];
  if (work.lyrics) {
    frames.push(frame('TXXX',bytes([3],utf8.encode('UNSYNCEDLYRICS'),[0],utf8.encode(work.lyrics))));
  }
  return frames;
}
export async function waveTags(work,photo) {
  const frames = [], info = [];
  for (const [field,id,key] of [['title','TIT2','INAM'],['artist','TPE1','IART'],['album','TALB','IPRD'],['genre','TCON','IGNR']]) {
    if (!work[field]) continue;
    const value = utf8.encode(work[field]);
    frames.push(frame(id,bytes([3],value)));
    info.push(chunk(key,bytes(value,[0])));
  }
  frames.push(...lyricFrames(work));
  if (photo) frames.push(frame('APIC',bytes([3],utf8.encode('image/jpeg'),[0,3,0],new Uint8Array(await photo.arrayBuffer()))));
  const body = bytes(...frames);
  return bytes(chunk('LIST',bytes(utf8.encode('INFO'),...info)),chunk('id3 ',bytes(utf8.encode('ID3'),[4,0,0],syncSize(body.length),body)));
}
export async function coverJpeg(url,preset) {
  const img = new Image();
  img.src = url || new URL('./take-sleeves.jpg',import.meta.url).href;
  await img.decode();
  const atlas = !url;
  const size = atlas ? Math.min(img.width,img.height)/2 : Math.min(img.width,img.height);
  const x = atlas ? preset%2 * img.width/2 : (img.width-size)/2;
  const y = atlas ? Math.floor(preset/2)*img.height/2 : (img.height-size)/2;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 384;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0,0,384,384);
  ctx.drawImage(img,x,y,size,size,0,0,384,384);
  return new Promise((resolve,reject)=>canvas.toBlob(b=>b ? resolve(b) : reject(Error('封面读取失败')),'image/jpeg',.88));
}
export async function renderWave(voice,backingUrl,row,tags,trim,denoise=false,vocalGain=1) {
  const rate = 44100;
  const decoder = new OfflineAudioContext(2,1,rate);
  let audio = await decoder.decodeAudioData(await voice.arrayBuffer());
  const first = trim ? Math.max(0,Math.round(trim.start*rate)) : 0;
  const last = trim ? Math.min(audio.length,Math.round(trim.end*rate)) : audio.length;
  if (last<=first) throw Error('选段超出音轨范围，请重新选择起止点。');
  let startFrame=first, frameCount=last-first;
  if (denoise) {
    const {VocalFilter} = await import('./vocal-filter.js');
    const data = Array.from({length:Math.min(2,audio.numberOfChannels)},(_,c)=>audio.getChannelData(c));
    const begin = backingUrl && !trim ? Math.round(Math.max(row.delay || 0,0)*rate) : first;
    new VocalFilter(rate).process(data,data,begin,last);
  }
  if (backingUrl) {
    const response = await fetch(backingUrl);
    if (!response.ok) throw Error('伴奏读取失败，请重试或单独导出清唱。');
    const backing = await decoder.decodeAudioData(await response.arrayBuffer());
    const delay = Math.min(Math.max(row.delay || 0,0),audio.duration);
    const begin=trim ? first/rate : delay;
    const ctx = new OfflineAudioContext(2,trim ? frameCount : Math.max(1,audio.length-Math.floor(delay*rate)),rate);
    function add(buffer,offset,speed,volume) {
      const node=ctx.createBufferSource(), gain=ctx.createGain();
      node.buffer=buffer; node.playbackRate.value=speed; gain.gain.value=volume;
      node.connect(gain).connect(ctx.destination);
      if (offset<buffer.duration) node.start(Math.max(0,-offset/speed),Math.max(0,offset));
    }
    add(audio,begin,1,.85);
    const timeline = recordingTiming({...row,delay});
    add(backing,timeline.songTime(begin),timeline.rate,.45);
    audio=await ctx.startRendering();
    startFrame=0;
    frameCount=audio.length;
  }
  const channels = Array.from({length:Math.min(audio.numberOfChannels,2)},(_,i)=>audio.getChannelData(i));
  const block = channels.length*2, length=frameCount*block;
  const format = bytes([1,0,channels.length,0],sizeLE(rate),sizeLE(rate*block),[block,0,16,0]);
  const parts = [utf8.encode('RIFF'),sizeLE(36+length+tags.length),utf8.encode('WAVE'),chunk('fmt ',format),utf8.encode('data'),sizeLE(length)];
  for (let start=0;start<frameCount;start+=32768) {
    const frames=Math.min(32768,frameCount-start), pcm=new DataView(new ArrayBuffer(frames*block));
    for(let i=0;i<frames;i++) for(let c=0;c<channels.length;c++){
      const sample=Math.max(-1,Math.min(1,channels[c][startFrame+start+i]*vocalGain));
      pcm.setInt16(i*block+c*2,Math.round(sample*(sample<0?32768:32767)),true);
    }
    parts.push(pcm);
  }
  return new Blob([...parts,tags],{type:'audio/wav'});
}
