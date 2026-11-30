export type QualityTier = 'high' | 'balanced' | 'low';

export interface QualityProfile {
  tier: QualityTier;
  isSoftwareGl: boolean;
  dprCap: number;
  antialias: boolean;
  shadowsEnabled: boolean;
  keyShadowSize: number;
  spotShadowSize: number;
  maxAnisotropy: number;
  clothSegX: number;
  clothSegY: number;
  garmentTexMaxDim: number;
  garmentNormalMaxDim: number;
  archTexSize: number;
  floorTexSize: number;
  usePhysicalGarmentMat: boolean;
  useEnvPmrem: boolean;
  hoverThrottleMs: number;
}

export interface QualityDetectionInputs {
  gpuRenderer?: string;
  hardwareConcurrency?: number;
  deviceMemory?: number;
  viewportWidth?: number;
  devicePixelRatio?: number;
  prefersReducedMotion?: boolean;
  isTouchPrimary?: boolean;
}

const SOFTWARE_GL_REGEX = /SwiftShader|llvmpipe|softpipe|Software|Basic Render|Microsoft Basic/i;
const HIGH_END_GPU_REGEX =
  /RTX|GTX\s*(16|20|30|40)|RX\s*(6|7|9)\d{3}|Radeon Pro|Apple\s*M[1-9]|Apple GPU|Arc\s*A/i;
const LOW_END_GPU_REGEX = /Mali-4|Mali-T|Adreno\s*\(TM\)\s*[345]|PowerVR|GMA|HD Graphics [234]/i;

export function classifyQualityTier(inputs: QualityDetectionInputs): QualityProfile {
  const gpu = (inputs.gpuRenderer || '').trim();
  const cores =
    typeof inputs.hardwareConcurrency === 'number' && inputs.hardwareConcurrency > 0
      ? inputs.hardwareConcurrency
      : 4;
  const memory =
    typeof inputs.deviceMemory === 'number' && inputs.deviceMemory > 0
      ? inputs.deviceMemory
      : 4;
  const width = inputs.viewportWidth || 1280;
  const reducedMotion = Boolean(inputs.prefersReducedMotion);
  const isTouchPrimary = Boolean(inputs.isTouchPrimary);

  const isSoftwareGl = gpu.length > 0 && SOFTWARE_GL_REGEX.test(gpu);

  let tier: QualityTier = 'balanced';

  if (isSoftwareGl || reducedMotion || cores <= 2 || memory <= 2 || LOW_END_GPU_REGEX.test(gpu)) {
    tier = 'low';
  } else if (
    !isTouchPrimary &&
    width >= 1024 &&
    (HIGH_END_GPU_REGEX.test(gpu) || (cores >= 8 && memory >= 8))
  ) {
    tier = 'high';
  } else if (cores >= 4 && memory >= 4) {
    tier = 'balanced';
  }

  if (tier === 'high') {
    return {
      tier: 'high',
      isSoftwareGl: false,
      dprCap: 1.75,
      antialias: true,
      shadowsEnabled: true,
      keyShadowSize: 1536,
      spotShadowSize: 1024,
      maxAnisotropy: 4,
      clothSegX: 28,
      clothSegY: 36,
      garmentTexMaxDim: 512,
      garmentNormalMaxDim: 192,
      archTexSize: 512,
      floorTexSize: 768,
      usePhysicalGarmentMat: true,
      useEnvPmrem: true,
      hoverThrottleMs: 55,
    };
  }

  if (tier === 'balanced') {
    return {
      tier: 'balanced',
      isSoftwareGl: false,
      dprCap: width < 768 ? 1.35 : 1.4,
      antialias: true,
      shadowsEnabled: true,
      keyShadowSize: 1024,
      spotShadowSize: 512,
      maxAnisotropy: 2,
      clothSegX: 20,
      clothSegY: 26,
      garmentTexMaxDim: 416,
      garmentNormalMaxDim: 144,
      archTexSize: 384,
      floorTexSize: 512,
      usePhysicalGarmentMat: true,
      useEnvPmrem: true,
      hoverThrottleMs: 75,
    };
  }

  return {
    tier: 'low',
    isSoftwareGl,
    dprCap: 1.0,
    antialias: false,
    shadowsEnabled: false,
    keyShadowSize: 512,
    spotShadowSize: 256,
    maxAnisotropy: 1,
    clothSegX: 14,
    clothSegY: 18,
    garmentTexMaxDim: 320,
    garmentNormalMaxDim: 112,
    archTexSize: 256,
    floorTexSize: 384,
    usePhysicalGarmentMat: false,
    useEnvPmrem: !isSoftwareGl,
    hoverThrottleMs: 110,
  };
}

export function extractGpuRendererString(
  gl: WebGLRenderingContext | WebGL2RenderingContext | null | undefined
): string {
  if (!gl) return '';
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    return String(gl.getParameter(param) || '');
  } catch {
    return '';
  }
}

export function getInitialQualityHint(viewportWidth: number, prefersReducedMotion: boolean): QualityProfile {
  const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { deviceMemory?: number }) : undefined;
  const isTouchPrimary =
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(pointer: coarse)').matches);

  return classifyQualityTier({
    hardwareConcurrency: nav?.hardwareConcurrency,
    deviceMemory: nav?.deviceMemory,
    viewportWidth,
    devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio : 1,
    prefersReducedMotion,
    isTouchPrimary,
  });
}

export function inspectRendererQuality(
  gl: WebGLRenderingContext | WebGL2RenderingContext | null | undefined,
  viewportWidth: number,
  prefersReducedMotion: boolean
): QualityProfile {
  const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { deviceMemory?: number }) : undefined;
  const isTouchPrimary =
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(pointer: coarse)').matches);

  return classifyQualityTier({
    gpuRenderer: extractGpuRendererString(gl),
    hardwareConcurrency: nav?.hardwareConcurrency,
    deviceMemory: nav?.deviceMemory,
    viewportWidth,
    devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio : 1,
    prefersReducedMotion,
    isTouchPrimary,
  });
}

export function computeBoutiqueStreetFov(aspect: number): number {
  if (!Number.isFinite(aspect) || aspect <= 0) return 50;
  if (aspect < 0.65) return 60;
  if (aspect < 0.95) return 54;
  if (aspect < 1.35) return 52;
  if (aspect < 1.95) return 50;
  return 52;
}

export interface BoutiqueStreetFraming {
  fov: number;
  streetPos: [number, number, number];
  streetTarget: [number, number, number];
  maxStreetZ: number;
}

export function computeBoutiqueStreetFraming(aspect: number): BoutiqueStreetFraming {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  const fov = computeBoutiqueStreetFov(safeAspect);

  // Portrait mobile: pull back slightly so flanking piers & illuminated crown fit within narrow horizontal frustum
  if (safeAspect < 0.78) {
    return {
      fov,
      streetPos: [0, 2.75, 20.6],
      streetTarget: [0, 5.1, 1.8],
      maxStreetZ: 24.5,
    };
  }

  // Tablet / near-square displays
  if (safeAspect < 1.3) {
    return {
      fov,
      streetPos: [0, 3.1, 21.4],
      streetTarget: [0, 5.3, 1.8],
      maxStreetZ: 24.5,
    };
  }

  // Standard laptops & widescreen desktops (16:10, 16:9, ultrawide)
  return {
    fov,
    streetPos: [0, 3.45, 22.4],
    streetTarget: [0, 5.55, 2.0],
    maxStreetZ: 24.5,
  };
}

