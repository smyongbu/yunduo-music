// 保存一份正方形缩略图，原始照片和音频独立。
export async function makeCover(file) {
  const url = URL.createObjectURL(file);
  const image = new Image();
  try {
    image.src = url;
    await image.decode();
    const side = Math.min(image.naturalWidth,image.naturalHeight);
    if (!side) throw Error();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = Math.min(side,384);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(image,(image.naturalWidth-side)/2,(image.naturalHeight-side)/2,side,side,0,0,canvas.width,canvas.height);
    return await new Promise((resolve,reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(Error()),'image/jpeg',.86));
  } catch {
    throw Error('图片无法读取，请换一张 JPG、PNG 或 WebP 图片。');
  } finally {
    URL.revokeObjectURL(url);
  }
}
