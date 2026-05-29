// PNG export. The copy of the swapchain texture has to happen inside the same
// frame the texture is current, so main.js encodes the copyTextureToBuffer and
// then hands the mapped bytes here to de-pad, colour-correct and download.
import { slugify } from '../ui/names.js';

const align = (n, a) => Math.ceil(n / a) * a;

export function makeReadback(device, width, height) {
  const bytesPerRow = align(width * 4, 256);
  return {
    width,
    height,
    bytesPerRow,
    buffer: device.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    }),
  };
}

export async function savePng(rb, format, name) {
  const { width, height, bytesPerRow } = rb;
  const out = new Uint8ClampedArray(width * height * 4);
  try {
    await rb.buffer.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(rb.buffer.getMappedRange());
    const swap = format.startsWith('bgra'); // swapchain is usually BGRA
    for (let y = 0; y < height; y++) {
      const row = y * bytesPerRow;
      for (let x = 0; x < width; x++) {
        const s = row + x * 4;
        const d = (y * width + x) * 4;
        if (swap) {
          out[d] = src[s + 2];
          out[d + 1] = src[s + 1];
          out[d + 2] = src[s];
        } else {
          out[d] = src[s];
          out[d + 1] = src[s + 1];
          out[d + 2] = src[s + 2];
        }
        out[d + 3] = 255;
      }
    }
    rb.buffer.unmap();
  } finally {
    rb.buffer.destroy(); // always release, even if mapAsync rejected (device lost)
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.putImageData(new ImageData(out, width, height), 0, 0);

  // Watermark, scaled to the image so it reads on any resolution.
  const pad = Math.round(height * 0.022);
  const fs = Math.max(13, Math.round(height * 0.018));
  ctx.font = `600 ${fs}px "Space Grotesk", system-ui, sans-serif`;
  ctx.textBaseline = 'bottom';
  ctx.shadowColor = 'rgba(0,0,0,0.6)';
  ctx.shadowBlur = fs * 0.5;
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.fillText('Primordium', pad, height - pad - fs * 1.15);
  ctx.shadowBlur = 0;
  ctx.font = `400 ${Math.round(fs * 0.78)}px "Space Grotesk", system-ui, sans-serif`;
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.fillText(name, pad, height - pad);

  const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `primordium-${slugify(name)}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
