// WebGPU bring-up. Returns either a ready device/context or a reason the host
// can't run, so main.js can show a graceful fallback instead of a blank canvas.

export async function initGPU(canvas, onLost) {
  if (!navigator.gpu) {
    return { ok: false, reason: 'no-webgpu' };
  }
  let adapter;
  try {
    adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  } catch (e) {
    return { ok: false, reason: 'init-error', error: e };
  }
  if (!adapter) {
    return { ok: false, reason: 'no-adapter' };
  }

  let device;
  try {
    device = await adapter.requestDevice();
  } catch (e) {
    return { ok: false, reason: 'init-error', error: e };
  }

  device.lost.then((info) => {
    // 'destroyed' means we tore it down on purpose; anything else is a real loss.
    if (info.reason !== 'destroyed' && onLost) onLost(info);
  });

  const context = canvas.getContext('webgpu');
  if (!context) {
    return { ok: false, reason: 'init-error' };
  }
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({
    device,
    format,
    alphaMode: 'opaque',
    // COPY_SRC lets us read the frame back for PNG snapshots.
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });

  return { ok: true, device, context, format, adapter };
}
