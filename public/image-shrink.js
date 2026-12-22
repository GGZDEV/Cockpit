// CO-149 : photo réduite dans le navigateur avant l'envoi (module Image, fond d'un module) : une capture de 6 Mo
// alourdissait chaque premier chargement de l'accueil. Au plus MAX_SIDE pixels de côté, en WebP (JPEG sinon).
export const MAX_SIDE = 1920, LIGHT = 400 * 1024;
export function fitWithin(width, height, max = MAX_SIDE) {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
const encode = (canvas, type) => new Promise(resolve => canvas.toBlob(resolve, type, .85));
// Le fichier d'origine est gardé s'il est déjà léger, animé (GIF), illisible ici, ou plus petit que le résultat.
export async function shrinkImage(file) {
  if (file.type === 'image/gif' || file.size <= LIGHT) return file;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
    const size = fitWithin(bitmap.width, bitmap.height), canvas = Object.assign(document.createElement('canvas'), size);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, size.width, size.height);
    let out = await encode(canvas, 'image/webp');
    // Safari n'encode pas le WebP et rend un PNG : JPEG pour une photo JPEG, sinon ce PNG réduit (il garde la transparence).
    if (out?.type !== 'image/webp' && file.type === 'image/jpeg') out = await encode(canvas, 'image/jpeg');
    return out && out.size < file.size ? out : file;
  } catch { return file; } finally { bitmap?.close?.(); }
}
