// All bind-group layouts and pipelines. Particles live in one storage buffer,
// bound read_write in the compute passes and read-only in the vertex stage.
import { SIM_WGSL, SPRITE_WGSL, FULLSCREEN_WGSL } from './shaders.js';

const TRAIL_FORMAT = 'rgba16float';

export function createPipelines(device, swapFormat) {
  const sim = device.createShaderModule({ code: SIM_WGSL, label: 'sim' });
  const sprite = device.createShaderModule({ code: SPRITE_WGSL, label: 'sprite' });
  const full = device.createShaderModule({ code: FULLSCREEN_WGSL, label: 'fullscreen' });

  const computeBGL = device.createBindGroupLayout({
    label: 'computeBGL',
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
    ],
  });
  const renderBGL = device.createBindGroupLayout({
    label: 'renderBGL',
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      {
        binding: 1,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform' },
      },
    ],
  });
  const blitBGL = device.createBindGroupLayout({
    label: 'blitBGL',
    entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
    ],
  });

  const computePL = device.createPipelineLayout({ bindGroupLayouts: [computeBGL] });
  const renderPL = device.createPipelineLayout({ bindGroupLayouts: [renderBGL] });
  const emptyPL = device.createPipelineLayout({ bindGroupLayouts: [] });
  const blitPL = device.createPipelineLayout({ bindGroupLayouts: [blitBGL] });

  const velPipeline = device.createComputePipeline({
    label: 'velocity',
    layout: computePL,
    compute: { module: sim, entryPoint: 'computeVelocity' },
  });
  const intPipeline = device.createComputePipeline({
    label: 'integrate',
    layout: computePL,
    compute: { module: sim, entryPoint: 'integrate' },
  });

  const additive = {
    color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
  };
  const spritePipeline = device.createRenderPipeline({
    label: 'sprite',
    layout: renderPL,
    vertex: { module: sprite, entryPoint: 'vs' },
    fragment: { module: sprite, entryPoint: 'fs', targets: [{ format: TRAIL_FORMAT, blend: additive }] },
    primitive: { topology: 'triangle-list' },
  });

  // dst *= (1 - blendConstant); src is ignored. blend constant set per-frame.
  const decay = {
    color: { srcFactor: 'zero', dstFactor: 'one-minus-constant', operation: 'add' },
    alpha: { srcFactor: 'zero', dstFactor: 'one-minus-constant', operation: 'add' },
  };
  const fadePipeline = device.createRenderPipeline({
    label: 'fade',
    layout: emptyPL,
    vertex: { module: full, entryPoint: 'vsTri' },
    fragment: { module: full, entryPoint: 'fsFade', targets: [{ format: TRAIL_FORMAT, blend: decay }] },
    primitive: { topology: 'triangle-list' },
  });

  const blitPipeline = device.createRenderPipeline({
    label: 'blit',
    layout: blitPL,
    vertex: { module: full, entryPoint: 'vsTri' },
    fragment: { module: full, entryPoint: 'fsBlit', targets: [{ format: swapFormat }] },
    primitive: { topology: 'triangle-list' },
  });

  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });

  return {
    velPipeline, intPipeline, spritePipeline, fadePipeline, blitPipeline,
    computeBGL, renderBGL, blitBGL, sampler, trailFormat: TRAIL_FORMAT,
  };
}

export function makeTrail(device, w, h) {
  return device.createTexture({
    label: 'trail',
    size: [w, h],
    format: TRAIL_FORMAT,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
}
