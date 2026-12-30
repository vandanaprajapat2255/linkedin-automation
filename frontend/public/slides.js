// Draws branded 1080x1080 images and builds a PDF carousel in the browser. No paid image service needed.
const NAVY = '#0b1f4d';
const YELLOW = '#ffc400';
const SIZE = 1080;

function wrap(ctx, text, maxWidth) {
  const lines = [];
  for (const part of String(text).split('\n')) {
    let line = '';
    for (const word of part.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (ctx.measureText(next).width > maxWidth && line) { lines.push(line); line = word; } else line = next;
    }
    lines.push(line);
  }
  return lines;
}

function write(ctx, text, y, { size, weight, color, maxLines }) {
  let px = size;
  let lines;
  do {
    ctx.font = `${weight} ${px}px Poppins, sans-serif`;
    lines = wrap(ctx, text, SIZE - 180);
    px -= 2;
  } while ((lines.length > maxLines || lines.some((l) => ctx.measureText(l).width > SIZE - 180)) && px > 22);
  ctx.fillStyle = color;
  for (const line of lines) { ctx.fillText(line, 90, y); y += (px + 2) * 1.3; }
  return y;
}

export async function drawSlide({ heading, body }, index, total) {
  await Promise.all([document.fonts.load('700 60px Poppins'), document.fonts.load('400 40px Poppins')]).catch(() => {});
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  const dark = index === 0 || index === total - 1;
  ctx.fillStyle = dark ? NAVY : '#ffffff';
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.fillStyle = YELLOW;
  ctx.fillRect(90, 110, 140, 14);
  ctx.textBaseline = 'top';
  const y = write(ctx, heading, 200, { size: dark ? 82 : 66, weight: 700, color: dark ? '#ffffff' : NAVY, maxLines: 4 });
  write(ctx, body || '', y + 40, { size: 42, weight: 400, color: dark ? '#d9e1f7' : '#33415c', maxLines: 9 });
  ctx.font = '600 30px Poppins, sans-serif';
  ctx.fillStyle = dark ? YELLOW : NAVY;
  ctx.fillText('Innovative AI Solutions', 90, SIZE - 110);
  if (total > 1) {
    ctx.textAlign = 'right';
    ctx.fillText(`${index + 1} / ${total}`, SIZE - 90, SIZE - 110);
  }
  return canvas;
}

export const pngBase64 = (canvas) => canvas.toDataURL('image/png').split(',')[1];

// Minimal PDF: one full-page JPEG per slide.
export function pdfBase64(canvases) {
  const enc = new TextEncoder();
  const parts = [];
  const offsets = [];
  let length = 0;
  const push = (data) => { const b = typeof data === 'string' ? enc.encode(data) : data; parts.push(b); length += b.length; };
  const object = (n, head, stream) => {
    offsets[n] = length;
    push(`${n} 0 obj\n${head}\n`);
    if (stream) { push('stream\n'); push(stream); push('\nendstream\n'); }
    push('endobj\n');
  };
  push('%PDF-1.4\n');
  const kids = canvases.map((_, i) => `${3 + i * 3} 0 R`).join(' ');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, `<< /Type /Pages /Kids [${kids}] /Count ${canvases.length} >>`);
  canvases.forEach((canvas, i) => {
    const page = 3 + i * 3;
    const jpeg = Uint8Array.from(atob(canvas.toDataURL('image/jpeg', 0.9).split(',')[1]), (c) => c.charCodeAt(0));
    const draw = enc.encode('q 1080 0 0 1080 0 0 cm /Im Do Q');
    object(page, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1080 1080] /Resources << /XObject << /Im ${page + 2} 0 R >> >> /Contents ${page + 1} 0 R >>`);
    object(page + 1, `<< /Length ${draw.length} >>`, draw);
    object(page + 2, `<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`, jpeg);
  });
  const total = 3 + canvases.length * 3;
  const xref = length;
  push(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for (let n = 1; n < total; n++) push(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  const all = new Uint8Array(length);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  let binary = '';
  for (let i = 0; i < all.length; i += 0x8000) binary += String.fromCharCode(...all.subarray(i, i + 0x8000));
  return btoa(binary);
}
