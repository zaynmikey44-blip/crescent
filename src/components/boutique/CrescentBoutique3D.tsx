import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Grid,
} from 'lucide-react';
import { formatMoney } from '../../lib/api';
import {
  computeBoutiqueStreetFraming,
  getInitialQualityHint,
  inspectRendererQuality,
} from '../../lib/qualityProfile';
import type { Product } from '../../types/crescent';
import {
  SCRIPT_LOGO_URL,
  type Garment3DTextures,
  createArchitecturalConcreteTextures,
  createGarment3DTextures,
  createProductCardCanvasTexture,
  createShowroomStoneFloorTexture,
  createStreetSurfaceTextures,
  createSunburstLogoTexture,
} from './textures';

export type BoutiqueZone =
  | 'streetView'
  | 'entranceGlass'
  | 'showroom'
  | 'checkoutStair'
  | 'upperMezzanine';
export type LightingPreset = 'twilight' | 'gallery' | 'noir';
export type MoveDirection = 'forward' | 'back' | 'left' | 'right';

interface CameraStation {
  pos: THREE.Vector3;
  target: THREE.Vector3;
  label: string;
  subtitle: string;
}

const ZONE_ORDER: BoutiqueZone[] = [
  'streetView',
  'entranceGlass',
  'showroom',
  'checkoutStair',
  'upperMezzanine',
];

const CAMERA_STATIONS: Record<BoutiqueZone, CameraStation> = {
  streetView: {
    pos: new THREE.Vector3(0, 3.45, 22.4),
    target: new THREE.Vector3(0, 5.55, 2.0),
    label: 'Street Front',
    subtitle: 'Three-story matte-black flagship elevation · Scroll down to shop',
  },
  entranceGlass: {
    pos: new THREE.Vector3(0, 2.05, 8.2),
    target: new THREE.Vector3(0, 2.45, -2.5),
    label: 'Entrance Glass',
    subtitle: 'Closed floor-to-ceiling glass double doors & showroom sightline',
  },
  showroom: {
    pos: new THREE.Vector3(0, 1.95, 4.15),
    target: new THREE.Vector3(0, 2.15, -4.5),
    label: 'Showroom',
    subtitle: 'Double-height concrete atrium, rails & glass display vitrines',
  },
  checkoutStair: {
    pos: new THREE.Vector3(-0.6, 1.9, 3.2),
    target: new THREE.Vector3(0.4, 2.05, -2.9),
    label: 'Checkout & Stair',
    subtitle: 'Minimalist monolith counter & cantilevered architectural stair',
  },
  upperMezzanine: {
    pos: new THREE.Vector3(0, 5.15, 2.1),
    target: new THREE.Vector3(0, 4.25, -5.6),
    label: 'Upper Level',
    subtitle: 'Level 2 mezzanine gallery overlooking the double-height boutique',
  },
};

const _camVec = new THREE.Vector3();

function computeYawPitchFromTarget(
  pos: THREE.Vector3,
  target: THREE.Vector3
): { yaw: number; pitch: number } {
  const dx = target.x - pos.x;
  const dy = target.y - pos.y;
  const dz = target.z - pos.z;
  const horizDist = Math.max(0.0001, Math.hypot(dx, dz));
  const yaw = Math.atan2(-dx, -dz);
  const pitch = Math.atan2(dy, horizDist);
  return { yaw, pitch };
}

function clampAngleShortest(current: number, target: number): number {
  let diff = (target - current) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff;
}

function clampBoutiquePosition(pos: THREE.Vector3): void {
  pos.x = THREE.MathUtils.clamp(pos.x, -6.1, 6.1);
  pos.z = THREE.MathUtils.clamp(pos.z, -5.8, 24.5);

  // If indoors (z < 5.0), keep clear of walls and obstacles
  if (pos.z < 5.05) {
    pos.x = THREE.MathUtils.clamp(pos.x, -5.8, 5.8);
    // Keep clear of minimalist checkout monolith at (-3.75, -1.85)
    if (pos.y < 3.0 && Math.abs(pos.x - -3.75) < 1.65 && Math.abs(pos.z - -1.85) < 0.8) {
      pos.z = pos.z >= -1.85 ? -1.05 : -2.65;
    }
  }
}

function buildCrescentShape(outerR: number, innerR: number, offsetX: number): THREE.Shape {
  const shape = new THREE.Shape();
  shape.absarc(0, 0, outerR, -Math.PI * 0.68, Math.PI * 0.68, false);
  shape.absarc(offsetX, 0, innerR, Math.PI * 0.6, -Math.PI * 0.6, true);
  shape.closePath();
  return shape;
}

function buildSculptedRayShape(innerR: number, outerR: number, halfAngle: number): THREE.Shape {
  const shape = new THREE.Shape();
  const innerHalfW = innerR * Math.sin(halfAngle);
  const outerHalfW = outerR * Math.sin(halfAngle * 1.15);
  shape.moveTo(-innerHalfW, innerR);
  shape.lineTo(innerHalfW, innerR);
  shape.lineTo(outerHalfW, outerR);
  shape.lineTo(outerHalfW * 0.45, outerR * 1.04);
  shape.lineTo(-outerHalfW * 0.35, outerR * 0.96);
  shape.lineTo(-outerHalfW, outerR * 1.02);
  shape.closePath();
  return shape;
}

/**
 * Sculpts a genuine 3D fitted garment torso shell using the uploaded garment silhouette's
 * inward signed-distance field so seams taper cleanly while shoulders, chest, and drape
 * preserve realistic volume without altering the original graphics or silhouette.
 */
function buildVolumetricGarmentShell(
  w: number,
  h: number,
  texData: Garment3DTextures,
  sideDir: 1 | -1,
  maxDepth = 0.088,
  mirrorHoriz = false,
  targetSegX = 24,
  targetSegY = 32
): THREE.PlaneGeometry {
  const segX = Math.max(12, Math.min(targetSegX, texData.volumeCols - 1));
  const segY = Math.max(14, Math.min(targetSegY, texData.volumeRows - 1));
  const geo = new THREE.PlaneGeometry(w, h, segX, segY);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const cols = texData.volumeCols;
  const rows = texData.volumeRows;

  for (let row = 0; row <= segY; row++) {
    const vNorm = row / segY;
    const vCenter = 1 - vNorm * 2;
    const vr = Math.min(rows - 1, Math.round(vNorm * (rows - 1)));

    for (let col = 0; col <= segX; col++) {
      const idx = row * (segX + 1) + col;
      const uNorm = col / segX;
      const uCenter = uNorm * 2 - 1;
      const rawUc = Math.min(cols - 1, Math.round(uNorm * (cols - 1)));
      const uc = mirrorHoriz ? cols - 1 - rawUc : rawUc;

      const puff = texData.volumeField[vr * cols + uc] || 0;
      const torsoArch = Math.cos(uCenter * Math.PI * 0.35) * 0.016 * (puff > 0.05 ? 1 : 0);
      const fold = Math.sin(uCenter * Math.PI * 4.0) * 0.007 * puff * (0.7 - 0.3 * vCenter);
      const depth = (puff * maxDepth + torsoArch + fold) * sideDir;

      const x = pos.getX(idx);
      const y = pos.getY(idx);
      const shoulderSlope = vCenter > 0.5 ? -Math.abs(uCenter) * 0.018 * ((vCenter - 0.5) / 0.5) : 0;

      pos.setX(idx, x);
      pos.setY(idx, y + shoulderSlope);
      pos.setZ(idx, depth);
      if (mirrorHoriz) {
        uv.setX(idx, 1 - uv.getX(idx));
      }
    }
  }

  geo.computeVertexNormals();
  return geo;
}

interface ProductDisplaySlot {
  group: THREE.Group;
  product: Product;
  basePos: THREE.Vector3;
  baseRotY: number;
  normal: THREE.Vector3;
  hoverAmt: number;
}

interface CrescentBoutique3DProps {
  products: Product[];
  selectedProductId?: string | null;
  onSelectProduct: (product: Product) => void;
  onSwitchToGrid: () => void;
  decorOnly?: boolean;
  onScrollToShop?: () => void;
  introMode?: boolean;
  onIntroComplete?: () => void;
}

export const CrescentBoutique3D: React.FC<CrescentBoutique3DProps> = ({
  products,
  selectedProductId = null,
  onSelectProduct,
  onSwitchToGrid,
  decorOnly = false,
  onScrollToShop,
  introMode = false,
  onIntroComplete,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [zone, setZone] = useState<BoutiqueZone>('streetView');
  const [lighting, setLighting] = useState<LightingPreset>('twilight');
  const [dockCollapsed, setDockCollapsed] = useState<boolean>(false);
  const [hoveredLabel, setHoveredLabel] = useState<string | null>(null);
  const [inspectingProductName, setInspectingProductName] = useState<string | null>(null);
  const [webglUnavailable, setWebglUnavailable] = useState<boolean>(false);
  const [introFading, setIntroFading] = useState<boolean>(false);

  const productsRef = useRef<Product[]>(products);
  const onSelectRef = useRef(onSelectProduct);
  const decorOnlyRef = useRef(decorOnly);
  decorOnlyRef.current = decorOnly;
  const introModeRef = useRef(introMode);
  introModeRef.current = introMode;
  const onIntroCompleteRef = useRef(onIntroComplete);
  onIntroCompleteRef.current = onIntroComplete;
  const activeMovesRef = useRef<Set<MoveDirection>>(new Set());
  const zoneTargetRef = useRef<BoutiqueZone>('streetView');
  const transitionGoalRef = useRef<{ pos: THREE.Vector3; yaw: number; pitch: number } | null>(null);
  const lightingRef = useRef<LightingPreset>('twilight');
  const requestRenderFnRef = useRef<(() => void) | null>(null);
  const applyLightingFnRef = useRef<((preset: LightingPreset) => void) | null>(null);
  const rebuildProductsFnRef = useRef<((items: Product[]) => void) | null>(null);
  const resetInspectFnRef = useRef<(() => void) | null>(null);
  const syncModeFnRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    productsRef.current = products;
    rebuildProductsFnRef.current?.(products);
  }, [products]);

  useEffect(() => {
    onSelectRef.current = onSelectProduct;
  }, [onSelectProduct]);

  useEffect(() => {
    if (!selectedProductId) {
      resetInspectFnRef.current?.();
      requestRenderFnRef.current?.();
    }
  }, [selectedProductId]);

  useEffect(() => {
    syncModeFnRef.current?.();
  }, [introMode, decorOnly]);

  useEffect(() => {
    if (webglUnavailable && introMode) {
      onIntroCompleteRef.current?.();
    }
  }, [webglUnavailable, introMode]);

  const getResolvedStation = (nextZone: BoutiqueZone): CameraStation => {
    if (nextZone !== 'streetView') return CAMERA_STATIONS[nextZone];
    const container = mountRef.current;
    const w = container?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1280);
    const h = container?.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 720);
    const framing = computeBoutiqueStreetFraming(w / Math.max(1, h));
    return {
      ...CAMERA_STATIONS.streetView,
      pos: new THREE.Vector3(...framing.streetPos),
      target: new THREE.Vector3(...framing.streetTarget),
    };
  };

  const navigateToZone = (nextZone: BoutiqueZone) => {
    setZone(nextZone);
    zoneTargetRef.current = nextZone;
    const station = getResolvedStation(nextZone);
    const { yaw, pitch } = computeYawPitchFromTarget(station.pos, station.target);
    transitionGoalRef.current = { pos: station.pos.clone(), yaw, pitch };
    resetInspectFnRef.current?.();
    requestRenderFnRef.current?.();
  };

  const handleMoveStart = (dir: MoveDirection) => {
    transitionGoalRef.current = null;
    resetInspectFnRef.current?.();
    activeMovesRef.current.add(dir);
    requestRenderFnRef.current?.();
  };

  const handleMoveEnd = (dir: MoveDirection) => {
    activeMovesRef.current.delete(dir);
  };

  const handleLightingChange = (preset: LightingPreset) => {
    setLighting(preset);
    lightingRef.current = preset;
    applyLightingFnRef.current?.(preset);
  };

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const width = Math.max(2, container.clientWidth || window.innerWidth);
    const height = Math.max(2, container.clientHeight || window.innerHeight);
    const aspect = width / height;
    const initialHint = getInitialQualityHint(width, prefersReducedMotion);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: initialHint.antialias,
        powerPreference: initialHint.tier === 'high' ? 'high-performance' : 'default',
        stencil: false,
      });
    } catch {
      try {
        renderer = new THREE.WebGLRenderer({
          antialias: false,
          powerPreference: 'default',
          stencil: false,
        });
      } catch {
        if (introModeRef.current) {
          onIntroCompleteRef.current?.();
        } else {
          setWebglUnavailable(true);
        }
        return;
      }
    }

    const quality = inspectRendererQuality(renderer.getContext(), width, prefersReducedMotion);
    const isSoftwareGl = quality.isSoftwareGl;
    const effectiveAniso = Math.min(
      quality.maxAnisotropy,
      Math.max(1, renderer.capabilities.getMaxAnisotropy())
    );

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, quality.dprCap));
    renderer.setSize(width, height, false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.18;
    renderer.shadowMap.enabled = quality.shadowsEnabled;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x06070a);
    scene.fog = new THREE.FogExp2(0x06070a, 0.0155);

    const disposables: Array<{ dispose: () => void }> = [];

    if (quality.useEnvPmrem) {
      const pmremGenerator = new THREE.PMREMGenerator(renderer);
      const roomEnv = new RoomEnvironment();
      const envTarget = pmremGenerator.fromScene(roomEnv, 0.04);
      scene.environment = envTarget.texture;
      disposables.push(envTarget);
      roomEnv.dispose();
      pmremGenerator.dispose();
    }

    const initialFraming = computeBoutiqueStreetFraming(aspect);
    const camera = new THREE.PerspectiveCamera(initialFraming.fov, aspect, 0.1, 72);
    const camPos = new THREE.Vector3(...initialFraming.streetPos);
    const initialStreetTarget = new THREE.Vector3(...initialFraming.streetTarget);
    const initialAngles = computeYawPitchFromTarget(camPos, initialStreetTarget);
    let camYaw = initialAngles.yaw;
    let camPitch = initialAngles.pitch;
    let targetYaw = camYaw;
    let targetPitch = camPitch;

    camera.rotation.order = 'YXZ';
    camera.position.copy(camPos);
    camera.rotation.set(camPitch, camYaw, 0);
    const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
      disposables.push(g);
      return g;
    };
    const trackMat = <T extends THREE.Material>(m: T): T => {
      disposables.push(m);
      return m;
    };
    const trackTex = <T extends THREE.Texture>(t: T): T => {
      disposables.push(t);
      return t;
    };

    const triggerRender = () => {
      requestRenderFnRef.current?.();
    };

    // Procedural Textures (Resolution scaled cleanly by adaptive quality tier)
    const facadeConcreteTex = createArchitecturalConcreteTextures(
      effectiveAniso,
      [14, 14, 17],
      3,
      4,
      quality.archTexSize
    );
    trackTex(facadeConcreteTex.map);
    trackTex(facadeConcreteTex.normalMap);
    trackTex(facadeConcreteTex.roughnessMap);

    const interiorConcreteTex = createArchitecturalConcreteTextures(
      effectiveAniso,
      [32, 33, 37],
      3,
      2,
      quality.archTexSize
    );
    trackTex(interiorConcreteTex.map);
    trackTex(interiorConcreteTex.normalMap);
    trackTex(interiorConcreteTex.roughnessMap);

    const {
      map: floorMap,
      roughnessMap: floorRoughMap,
      normalMap: floorNormalMap,
    } = createShowroomStoneFloorTexture(triggerRender, effectiveAniso, quality.floorTexSize);
    trackTex(floorMap);
    trackTex(floorRoughMap);
    trackTex(floorNormalMap);

    const streetTex = createStreetSurfaceTextures(effectiveAniso, quality.archTexSize);
    trackTex(streetTex.map);
    trackTex(streetTex.roughnessMap);
    trackTex(streetTex.normalMap);

    const sunburstLogoTex = trackTex(
      createSunburstLogoTexture(triggerRender, effectiveAniso, quality.archTexSize)
    );

    const texLoader = new THREE.TextureLoader();
    const scriptLogoTex = texLoader.load(SCRIPT_LOGO_URL, (loaded) => {
      loaded.colorSpace = THREE.SRGBColorSpace;
      loaded.anisotropy = effectiveAniso;
      triggerRender();
    });
    trackTex(scriptLogoTex);

    // Architectural Material Palette: Matte Black, Charcoal Concrete, Dark Stone, Warm Metallic Lighting
    const matteBlackFacadeMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: facadeConcreteTex.map,
        normalMap: facadeConcreteTex.normalMap,
        normalScale: new THREE.Vector2(1.15, 1.15),
        roughnessMap: facadeConcreteTex.roughnessMap,
        color: 0x202126,
        roughness: 0.9,
        metalness: 0.08,
      })
    );

    const interiorConcreteMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: interiorConcreteTex.map,
        normalMap: interiorConcreteTex.normalMap,
        normalScale: new THREE.Vector2(1.0, 1.0),
        roughnessMap: interiorConcreteTex.roughnessMap,
        color: 0x3b3d44,
        roughness: 0.84,
        metalness: 0.06,
      })
    );

    const darkStoneMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x121317,
        roughness: 0.34,
        metalness: 0.24,
      })
    );

    const blackSteelMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x141418,
        roughness: 0.38,
        metalness: 0.86,
      })
    );

    const warmBronzeAccentMat = trackMat(
      quality.usePhysicalGarmentMat
        ? new THREE.MeshPhysicalMaterial({
            color: 0xd1b38a,
            roughness: 0.24,
            metalness: 0.94,
            anisotropy: 0.65,
          })
        : new THREE.MeshStandardMaterial({
            color: 0xd1b38a,
            roughness: 0.26,
            metalness: 0.9,
          })
    );

    const brushedTitaniumMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xcbd0d8,
        roughness: 0.2,
        metalness: 0.95,
      })
    );

    const neighborBuildingMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x111216,
        roughness: 0.92,
        metalness: 0.06,
      })
    );

    const showroomFloorMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: floorMap,
        roughnessMap: floorRoughMap,
        normalMap: floorNormalMap,
        normalScale: new THREE.Vector2(0.8, 0.8),
        roughness: 0.56,
        metalness: 0.14,
      })
    );

    const streetAsphaltMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: streetTex.map,
        roughnessMap: streetTex.roughnessMap,
        normalMap: streetTex.normalMap,
        normalScale: new THREE.Vector2(0.75, 0.75),
        roughness: 0.65,
        metalness: 0.12,
      })
    );

    const sidewalkBasaltMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: interiorConcreteTex.map,
        normalMap: interiorConcreteTex.normalMap,
        color: 0x24262b,
        roughness: 0.72,
        metalness: 0.1,
      })
    );

    const velvetHangerMat = trackMat(
      quality.usePhysicalGarmentMat
        ? new THREE.MeshPhysicalMaterial({
            color: 0x131317,
            roughness: 0.9,
            metalness: 0.0,
            sheen: 0.85,
            sheenRoughness: 0.6,
            sheenColor: new THREE.Color(0x9ca3af),
          })
        : new THREE.MeshStandardMaterial({
            color: 0x18181d,
            roughness: 0.88,
            metalness: 0.04,
          })
    );

    // Warm Architectural Lighting Strips & Bulbs (Warm Metallic Glow ~2900K)
    const warmLedStripMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xfff1dc,
        emissive: 0xffd296,
        emissiveIntensity: 2.35,
        roughness: 0.18,
      })
    );

    const softArchitecturalGlowMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xf7e7cf,
        emissive: 0xecc48c,
        emissiveIntensity: 1.35,
        roughness: 0.25,
      })
    );

    // Crystal-Clear Reflective Storefront Glass (adaptive clearcoat/standard shaders per tier)
    const storefrontGlassMat = trackMat(
      quality.usePhysicalGarmentMat
        ? new THREE.MeshPhysicalMaterial({
            color: 0xe6edf5,
            transparent: true,
            opacity: 0.13,
            roughness: 0.035,
            metalness: 0.12,
            clearcoat: 1.0,
            clearcoatRoughness: 0.03,
            ior: 1.52,
            reflectivity: 1.0,
            envMapIntensity: 1.75,
            depthWrite: false,
            side: THREE.DoubleSide,
          })
        : new THREE.MeshStandardMaterial({
            color: 0xe6edf5,
            transparent: true,
            opacity: 0.15,
            roughness: 0.05,
            metalness: 0.25,
            depthWrite: false,
            side: THREE.DoubleSide,
          })
    );

    const vitrineGlassMat = trackMat(
      quality.tier === 'high'
        ? new THREE.MeshPhysicalMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.16,
            roughness: 0.05,
            metalness: 0.1,
            clearcoat: 1.0,
            clearcoatRoughness: 0.04,
            envMapIntensity: 1.5,
            depthWrite: false,
            side: THREE.DoubleSide,
          })
        : new THREE.MeshStandardMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.16,
            roughness: 0.06,
            metalness: 0.22,
            depthWrite: false,
            side: THREE.DoubleSide,
          })
    );

    const upperSlitGlassMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1a1816,
        emissive: 0x2b1d0f,
        emissiveIntensity: 0.65,
        roughness: 0.08,
        metalness: 0.35,
      })
    );

    // Subtle specular reflection sheen streak for closed glass panels
    const glassReflectionSheenMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xdbe6f4,
        transparent: true,
        opacity: 0.045,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );

    // Custom Illuminated CRESCENT Architectural Logo Materials
    const facadeScriptGlowMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: scriptLogoTex,
        transparent: true,
        alphaTest: 0.1,
        roughness: 0.15,
        metalness: 0.78,
        color: 0xfff8ee,
        emissive: 0xffdfaf,
        emissiveMap: scriptLogoTex,
        emissiveIntensity: 2.1,
        side: THREE.DoubleSide,
      })
    );

    const facadeScriptBodyMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: scriptLogoTex,
        color: 0x1c1c20,
        transparent: true,
        alphaTest: 0.12,
        roughness: 0.32,
        metalness: 0.88,
        side: THREE.DoubleSide,
      })
    );

    const sunburstReliefMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: sunburstLogoTex,
        transparent: true,
        alphaTest: 0.08,
        roughness: 0.24,
        metalness: 0.88,
        emissive: 0xe8cfb0,
        emissiveMap: sunburstLogoTex,
        emissiveIntensity: 0.6,
        side: THREE.DoubleSide,
      })
    );

    // Sculpted 3D Emblem Geometries
    const crescentExtrudeGeo = trackGeo(
      new THREE.ExtrudeGeometry(buildCrescentShape(0.32, 0.26, 0.14), {
        depth: 0.1,
        bevelEnabled: true,
        bevelThickness: 0.022,
        bevelSize: 0.018,
        bevelSegments: 3,
      })
    );
    crescentExtrudeGeo.center();

    const sunburstRayGeo = trackGeo(
      new THREE.ExtrudeGeometry(buildSculptedRayShape(0.45, 0.84, 0.095), {
        depth: 0.06,
        bevelEnabled: true,
        bevelThickness: 0.012,
        bevelSize: 0.01,
        bevelSegments: 2,
      })
    );
    sunburstRayGeo.translate(0, 0, -0.03);

    const buildArchitecturalLogoInstallation = (
      scale = 1,
      includeHaloWash = true
    ): THREE.Group => {
      const logoGroup = new THREE.Group();

      // 1. Recessed Anodized Steel Architectural Niche
      const surround = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(5.2 * scale, 1.58 * scale, 0.08)),
        blackSteelMat
      );
      logoGroup.add(surround);

      const recessedPanel = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(4.96 * scale, 1.38 * scale, 0.05)),
        darkStoneMat
      );
      recessedPanel.position.z = 0.03;
      logoGroup.add(recessedPanel);

      // Warm thin architectural perimeter light slot inside the niche
      const topSlot = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(4.86 * scale, 0.022 * scale, 0.02)),
        warmLedStripMat
      );
      topSlot.position.set(0, 0.65 * scale, 0.062);
      logoGroup.add(topSlot);

      const botSlot = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(4.86 * scale, 0.022 * scale, 0.02)),
        warmLedStripMat
      );
      botSlot.position.set(0, -0.65 * scale, 0.062);
      logoGroup.add(botSlot);

      // 2. Sculpted 3D Brushed-Metallic Crescent Crest Behind Center Script
      const crest = new THREE.Group();
      crest.position.set(0, 0.02 * scale, 0.085);
      crest.scale.setScalar(0.55 * scale);
      const crescentMesh = new THREE.Mesh(crescentExtrudeGeo, warmBronzeAccentMat);
      crescentMesh.position.set(0.03, 0, 0.02);
      crest.add(crescentMesh);
      for (let i = 0; i < 12; i++) {
        const ray = new THREE.Mesh(sunburstRayGeo, warmBronzeAccentMat);
        ray.rotation.z = (i / 12) * Math.PI * 2;
        crest.add(ray);
      }
      const crestPlate = new THREE.Mesh(
        trackGeo(new THREE.PlaneGeometry(1.7, 1.3)),
        sunburstReliefMat
      );
      crestPlate.position.z = 0.06;
      crest.add(crestPlate);
      logoGroup.add(crest);

      // 3. Machined Standoff Pins & Extruded Multi-Layer Illuminated CRESCENT Wordmark
      const scriptW = 3.2 * scale;
      const scriptH = 1.15 * scale;
      for (const sx of [-1.05 * scale, 1.05 * scale]) {
        for (const sy of [-0.26 * scale, 0.26 * scale]) {
          const pin = new THREE.Mesh(
            trackGeo(new THREE.CylinderGeometry(0.016 * scale, 0.016 * scale, 0.14, 10)),
            brushedTitaniumMat
          );
          pin.rotation.x = Math.PI / 2;
          pin.position.set(sx, sy, 0.12);
          logoGroup.add(pin);
        }
      }

      for (let i = 0; i < 5; i++) {
        const bodyLayer = new THREE.Mesh(
          trackGeo(new THREE.PlaneGeometry(scriptW, scriptH)),
          facadeScriptBodyMat
        );
        bodyLayer.position.set(0, 0, 0.145 + i * 0.013);
        logoGroup.add(bodyLayer);
      }

      const frontSign = new THREE.Mesh(
        trackGeo(new THREE.PlaneGeometry(scriptW, scriptH)),
        facadeScriptGlowMat
      );
      frontSign.position.set(0, 0, 0.215);
      logoGroup.add(frontSign);

      if (includeHaloWash) {
        const haloMat = trackMat(
          new THREE.MeshBasicMaterial({
            color: 0xffe4bd,
            transparent: true,
            opacity: 0.14,
            depthWrite: false,
          })
        );
        const halo = new THREE.Mesh(
          trackGeo(new THREE.PlaneGeometry(3.4 * scale, 0.95 * scale)),
          haloMat
        );
        halo.position.set(0, 0, 0.07);
        logoGroup.add(halo);
      }

      return logoGroup;
    };

    // ============================================================================
    // 1. URBAN STREET, SIDEWALK & ADJACENT CONTEXT (NO FLOATING VOID)
    // ============================================================================
    const streetRoad = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(76, 28)),
      streetAsphaltMat
    );
    streetRoad.rotation.x = -Math.PI / 2;
    streetRoad.position.set(0, -0.16, 23.0);
    streetRoad.receiveShadow = true;
    scene.add(streetRoad);

    const sidewalk = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(76, 0.16, 5.4)),
      sidewalkBasaltMat
    );
    sidewalk.position.set(0, -0.08, 7.9);
    sidewalk.receiveShadow = true;
    scene.add(sidewalk);

    // Brushed steel sidewalk threshold reveal right in front of the closed glass doors
    const entryMatStrip = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(3.2, 0.018, 1.35)),
      darkStoneMat
    );
    entryMatStrip.position.set(0, 0.008, 5.95);
    scene.add(entryMatStrip);

    // Adjacent darker urban brutalist context buildings (left & right wings)
    for (const side of [-1, 1]) {
      const neighbor = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(20, 14.5, 13.0)),
        neighborBuildingMat
      );
      neighbor.position.set(side * 17.5, 7.1, -0.8);
      neighbor.receiveShadow = true;
      scene.add(neighbor);

      // Subtle architectural concrete setback pilaster
      const dividerFin = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(0.28, 13.6, 13.3)),
        blackSteelMat
      );
      dividerFin.position.set(side * 7.45, 6.7, -0.65);
      scene.add(dividerFin);
    }

    // ============================================================================
    // 2. THREE-STORY MATTE-BLACK BRUTALIST EXTERIOR ARCHITECTURE
    // ============================================================================
    const exteriorGroup = new THREE.Group();
    scene.add(exteriorGroup);

    // Ground & Double-Height Flanking Brutalist Concrete Piers (y = 0 to 6.2m)
    for (const side of [-1, 1]) {
      const pier = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(2.78, 6.2, 1.2)),
        matteBlackFacadeMat
      );
      pier.position.set(side * 5.95, 3.1, 5.55);
      pier.castShadow = true;
      pier.receiveShadow = true;
      exteriorGroup.add(pier);

      // Recessed vertical brutalist steel shadow-gap fins on piers
      for (const fx of [4.85, 5.65, 6.45, 7.1]) {
        const fin = new THREE.Mesh(
          trackGeo(new THREE.BoxGeometry(0.06, 6.18, 0.14)),
          blackSteelMat
        );
        fin.position.set(side * fx, 3.1, 6.17);
        exteriorGroup.add(fin);
      }

      // Vertical architectural warm sconce grazing each exterior pier
      const sconceSlot = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(0.04, 2.2, 0.05)),
        warmLedStripMat
      );
      sconceSlot.position.set(side * 5.2, 2.55, 6.17);
      exteriorGroup.add(sconceSlot);
    }

    // Deep Portal Soffit Overhang above Entrance (y = 5.85m to 6.35m)
    const portalLintel = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(14.7, 0.52, 1.25)),
      matteBlackFacadeMat
    );
    portalLintel.position.set(0, 6.1, 5.58);
    portalLintel.castShadow = true;
    portalLintel.receiveShadow = true;
    exteriorGroup.add(portalLintel);

    // Recessed warm downlight strip tucked under the portal soffit
    const soffitGlowStrip = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(9.0, 0.03, 0.06)),
      warmLedStripMat
    );
    soffitGlowStrip.position.set(0, 5.83, 5.72);
    exteriorGroup.add(soffitGlowStrip);

    // Story 2 Monolithic Brutalist Matte-Black Concrete Mass (y = 6.36m to 9.65m)
    const story2Facade = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(14.7, 3.25, 1.28)),
      matteBlackFacadeMat
    );
    story2Facade.position.set(0, 7.98, 5.62);
    story2Facade.castShadow = true;
    story2Facade.receiveShadow = true;
    exteriorGroup.add(story2Facade);

    // Horizontal Architectural Steel Reveal Shadow-Gap between Story 1 & 2 and Story 2 & 3
    for (const ry of [6.36, 9.62, 12.6]) {
      const revealBeam = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(14.76, 0.09, 1.34)),
        blackSteelMat
      );
      revealBeam.position.set(0, ry, 5.64);
      exteriorGroup.add(revealBeam);
    }

    // Subtle warm bronze architectural hairline trim on parapet & story reveals
    const bronzeParapetLine = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(14.78, 0.035, 1.36)),
      warmBronzeAccentMat
    );
    bronzeParapetLine.position.set(0, 12.66, 5.65);
    exteriorGroup.add(bronzeParapetLine);

    // Story 3 Matte-Black Architectural Facade with 4 Recessed Slit Windows (y = 9.66m to 12.6m)
    const story3Back = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(14.7, 2.94, 0.9)),
      matteBlackFacadeMat
    );
    story3Back.position.set(0, 11.13, 5.4);
    exteriorGroup.add(story3Back);

    // Heavy Concrete Columns Framing Story 3 Slit Windows
    for (const colX of [-6.85, -3.95, 0, 3.95, 6.85]) {
      const colW = colX === 0 ? 2.4 : colX === -6.85 || colX === 6.85 ? 1.0 : 1.7;
      const pier3 = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(colW, 2.94, 0.42)),
        matteBlackFacadeMat
      );
      pier3.position.set(colX, 11.13, 6.06);
      pier3.castShadow = true;
      pier3.receiveShadow = true;
      exteriorGroup.add(pier3);
    }

    for (const winX of [-5.58, -2.15, 2.15, 5.58]) {
      const slitGlass = new THREE.Mesh(
        trackGeo(new THREE.PlaneGeometry(1.55, 2.15)),
        upperSlitGlassMat
      );
      slitGlass.position.set(winX, 11.1, 5.9);
      exteriorGroup.add(slitGlass);

      const slitFrameTop = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(1.65, 0.08, 0.2)),
        blackSteelMat
      );
      slitFrameTop.position.set(winX, 12.2, 5.96);
      exteriorGroup.add(slitFrameTop);

      const slitFrameBot = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(1.65, 0.08, 0.2)),
        blackSteelMat
      );
      slitFrameBot.position.set(winX, 10.0, 5.96);
      exteriorGroup.add(slitFrameBot);
    }

    // Cantilevered Crown Parapet Roof Slab (y = 12.6m to 13.05m)
    const parapetCap = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(14.85, 0.42, 1.48)),
      matteBlackFacadeMat
    );
    parapetCap.position.set(0, 12.88, 5.7);
    parapetCap.castShadow = true;
    exteriorGroup.add(parapetCap);

    // Side & Rear Structural Shell Enclosing the Boutique Volume (z = -7.0 to +5.2)
    const leftOuterWall = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.45, 13.1, 12.4)),
      matteBlackFacadeMat
    );
    leftOuterWall.position.set(-7.1, 6.55, -0.9);
    exteriorGroup.add(leftOuterWall);

    const rightOuterWall = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.45, 13.1, 12.4)),
      matteBlackFacadeMat
    );
    rightOuterWall.position.set(7.1, 6.55, -0.9);
    exteriorGroup.add(rightOuterWall);

    const roofSlab = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(14.6, 0.4, 12.6)),
      matteBlackFacadeMat
    );
    roofSlab.position.set(0, 12.9, -0.9);
    exteriorGroup.add(roofSlab);

    // Large Custom Illuminated CRESCENT Architectural Installation Above the Entrance
    const facadeLogoInstall = buildArchitecturalLogoInstallation(1.06, true);
    facadeLogoInstall.position.set(0, 7.98, 6.27);
    exteriorGroup.add(facadeLogoInstall);

    // Subtle vertical brutalist architectural blade fins flanking the facade sign
    for (const bx of [-3.35, 3.35]) {
      const blade = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(0.08, 3.1, 0.24)),
        blackSteelMat
      );
      blade.position.set(bx, 7.98, 6.26);
      exteriorGroup.add(blade);
    }

    // ============================================================================
    // 3. FLOOR-TO-CEILING CLOSED GLASS DOUBLE DOORS & CURTAIN WALL (z = 5.22m)
    // ============================================================================
    const storefrontGlazingGroup = new THREE.Group();
    storefrontGlazingGroup.position.z = 5.22;
    scene.add(storefrontGlazingGroup);

    // Structural Black Steel Mullions & Transoms (Floor-to-Ceiling 5.84m)
    const transomBar = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(9.2, 0.11, 0.12)),
      blackSteelMat
    );
    transomBar.position.set(0, 4.38, 0);
    storefrontGlazingGroup.add(transomBar);

    const headTrack = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(9.2, 0.12, 0.14)),
      blackSteelMat
    );
    headTrack.position.set(0, 5.82, 0);
    storefrontGlazingGroup.add(headTrack);

    for (const mx of [-4.56, -2.95, -1.36, 1.36, 2.95, 4.56]) {
      const mullion = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(0.09, 5.86, 0.12)),
        blackSteelMat
      );
      mullion.position.set(mx, 2.93, 0);
      storefrontGlazingGroup.add(mullion);
    }

    // Flanking Storefront Floor-to-Ceiling Transparent Glass Bays
    for (const gx of [-3.76, -2.16, 2.16, 3.76]) {
      const pane = new THREE.Mesh(
        trackGeo(new THREE.PlaneGeometry(1.52, 5.76)),
        storefrontGlassMat
      );
      pane.position.set(gx, 2.9, 0);
      pane.renderOrder = 6;
      storefrontGlazingGroup.add(pane);

      const sheen = new THREE.Mesh(
        trackGeo(new THREE.PlaneGeometry(0.55, 5.6)),
        glassReflectionSheenMat
      );
      sheen.position.set(gx - 0.35, 2.9, 0.01);
      sheen.renderOrder = 6;
      storefrontGlazingGroup.add(sheen);
    }

    // Center Closed Transom Glass above the Double Doors
    const upperDoorTransom = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(2.64, 1.38)),
      storefrontGlassMat
    );
    upperDoorTransom.position.set(0, 5.1, 0);
    upperDoorTransom.renderOrder = 6;
    storefrontGlazingGroup.add(upperDoorTransom);

    // CLOSED Glass Double Doors mounted on outer hinge pivots (stay closed on street view, swing inward smoothly during intro entry)
    const doorPivots: Array<{ pivot: THREE.Group; side: -1 | 1 }> = [];
    for (const side of [-1, 1] as const) {
      const doorPivot = new THREE.Group();
      doorPivot.position.set(side * 1.32, 2.18, 0);
      storefrontGlazingGroup.add(doorPivot);
      doorPivots.push({ pivot: doorPivot, side });

      const doorLeaf = new THREE.Group();
      doorLeaf.position.set(side * -0.655, 0, 0);

      // Door transparent glass pane
      const doorGlass = new THREE.Mesh(
        trackGeo(new THREE.PlaneGeometry(1.24, 4.24)),
        storefrontGlassMat
      );
      doorGlass.renderOrder = 6;
      doorLeaf.add(doorGlass);

      // Subtle diagonal reflection glint across closed glass door
      const doorSheen = new THREE.Mesh(
        trackGeo(new THREE.PlaneGeometry(0.42, 4.1)),
        glassReflectionSheenMat
      );
      doorSheen.position.set(side * -0.22, 0, 0.012);
      doorSheen.renderOrder = 6;
      doorLeaf.add(doorSheen);

      // Slim black steel perimeter frame around each closed door leaf
      for (const sx of [-0.63, 0.63]) {
        const stile = new THREE.Mesh(
          trackGeo(new THREE.BoxGeometry(0.042, 4.32, 0.075)),
          blackSteelMat
        );
        stile.position.set(sx, 0, 0);
        doorLeaf.add(stile);
      }
      const topRail = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(1.3, 0.065, 0.075)),
        blackSteelMat
      );
      topRail.position.set(0, 2.13, 0);
      doorLeaf.add(topRail);

      const kickPlate = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(1.3, 0.14, 0.085)),
        blackSteelMat
      );
      kickPlate.position.set(0, -2.11, 0);
      doorLeaf.add(kickPlate);

      // Architectural Floor-to-Mid Vertical Pull Handles (Exterior + Interior)
      const handleX = side * -0.49;
      for (const zSide of [-1, 1]) {
        const pullBar = new THREE.Mesh(
          trackGeo(new THREE.CylinderGeometry(0.017, 0.017, 1.55, 14)),
          warmBronzeAccentMat
        );
        pullBar.position.set(handleX, -0.45, zSide * 0.095);
        doorLeaf.add(pullBar);

        for (const hy of [-1.05, 0.15]) {
          const standoff = new THREE.Mesh(
            trackGeo(new THREE.CylinderGeometry(0.014, 0.014, 0.095, 10)),
            blackSteelMat
          );
          standoff.rotation.x = Math.PI / 2;
          standoff.position.set(handleX, hy, zSide * 0.048);
          doorLeaf.add(standoff);
        }
      }

      doorPivot.add(doorLeaf);
    }

    // Center Meeting Lock-Stile Shadow Seal (fades/tucks on door open)
    const centerDoorSeal = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.016, 4.32, 0.06)),
      blackSteelMat
    );
    centerDoorSeal.position.set(0, 2.18, 0);
    storefrontGlazingGroup.add(centerDoorSeal);

    // ============================================================================
    // 4. TWO-LEVEL INTERIOR SHOWROOM (DOUBLE-HEIGHT CONCRETE & DARK STONE ATRIUM)
    // ============================================================================
    const interiorGroup = new THREE.Group();
    scene.add(interiorGroup);

    // Main Showroom Dark Honed Stone Slab Floor
    const interiorFloor = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(13.8, 12.2)),
      showroomFloorMat
    );
    interiorFloor.rotation.x = -Math.PI / 2;
    interiorFloor.position.set(0, 0.005, -0.8);
    interiorFloor.receiveShadow = true;
    interiorGroup.add(interiorFloor);

    // Double-Height Ceiling (y = 6.22m) with Black Track Lighting Channels
    const showroomCeiling = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(13.8, 12.2)),
      blackSteelMat
    );
    showroomCeiling.rotation.x = Math.PI / 2;
    showroomCeiling.position.set(0, 6.22, -0.8);
    interiorGroup.add(showroomCeiling);

    // Track Lighting Beams + Warm Architectural Spotlight Cans Hanging From Double-Height Ceiling
    for (const trackZ of [2.6, -0.2, -3.2]) {
      const railBeam = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(11.6, 0.07, 0.09)),
        blackSteelMat
      );
      railBeam.position.set(0, 6.08, trackZ);
      interiorGroup.add(railBeam);

      for (const sx of [-4.6, -2.4, 0, 2.4, 4.6]) {
        const can = new THREE.Mesh(
          trackGeo(new THREE.CylinderGeometry(0.065, 0.075, 0.22, 12)),
          blackSteelMat
        );
        can.position.set(sx, 5.94, trackZ);
        can.rotation.x = 0.22;
        interiorGroup.add(can);

        const lens = new THREE.Mesh(
          trackGeo(new THREE.CylinderGeometry(0.052, 0.052, 0.02, 12)),
          warmLedStripMat
        );
        lens.position.set(sx, 5.83, trackZ - 0.02);
        lens.rotation.x = 0.22;
        interiorGroup.add(lens);
      }
    }

    // Interior Architectural Concrete & Dark Stone Perimeter Walls
    const buildShowroomWall = (
      x: number,
      z: number,
      rotY: number,
      w: number,
      h: number
    ) => {
      const wg = new THREE.Group();
      wg.position.set(x, 0, z);
      wg.rotation.y = rotY;

      const concreteSurf = new THREE.Mesh(
        trackGeo(new THREE.PlaneGeometry(w, h)),
        interiorConcreteMat
      );
      concreteSurf.position.y = h / 2;
      concreteSurf.receiveShadow = true;
      wg.add(concreteSurf);

      // Dark stone base plinth
      const plinth = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(w, 0.36, 0.12)),
        darkStoneMat
      );
      plinth.position.set(0, 0.18, 0.05);
      wg.add(plinth);

      // Architectural vertical concrete ribs & recessed warm light slots
      for (const px of [-4.8, -2.0, 2.0, 4.8]) {
        if (Math.abs(px) > w * 0.45) continue;
        const rib = new THREE.Mesh(
          trackGeo(new THREE.BoxGeometry(0.24, h - 0.2, 0.14)),
          darkStoneMat
        );
        rib.position.set(px, h / 2, 0.06);
        rib.castShadow = true;
        rib.receiveShadow = true;
        wg.add(rib);

        const warmSlot = new THREE.Mesh(
          trackGeo(new THREE.BoxGeometry(0.022, h - 0.9, 0.03)),
          softArchitecturalGlowMat
        );
        warmSlot.position.set(px + 0.135, h / 2, 0.08);
        wg.add(warmSlot);
      }

      interiorGroup.add(wg);
    };

    buildShowroomWall(0, -6.82, 0, 13.7, 6.24);
    buildShowroomWall(-6.8, -0.8, Math.PI / 2, 12.1, 6.24);
    buildShowroomWall(6.8, -0.8, -Math.PI / 2, 12.1, 6.24);

    // Back Showroom Focal Wall Niche + Architectural CRESCENT Crest (Visible Through Entrance)
    const backWallInstall = buildArchitecturalLogoInstallation(0.84, true);
    backWallInstall.position.set(-1.35, 1.95, -6.68);
    interiorGroup.add(backWallInstall);

    // ============================================================================
    // 5. BLACK MINIMALIST CHECKOUT COUNTER (GROUND LEVEL LEFT, x = -3.75, z = -1.85)
    // ============================================================================
    const checkoutGroup = new THREE.Group();
    checkoutGroup.position.set(-3.75, 0, -1.85);
    checkoutGroup.rotation.y = Math.PI / 14;

    const deskPlinth = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(2.55, 0.1, 0.72)),
      blackSteelMat
    );
    deskPlinth.position.y = 0.05;
    checkoutGroup.add(deskPlinth);

    const deskUnderglow = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(2.58, 0.025, 0.74)),
      warmLedStripMat
    );
    deskUnderglow.position.y = 0.11;
    checkoutGroup.add(deskUnderglow);

    const deskBody = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(2.75, 0.92, 0.86)),
      darkStoneMat
    );
    deskBody.position.y = 0.57;
    deskBody.castShadow = true;
    deskBody.receiveShadow = true;
    checkoutGroup.add(deskBody);

    // Minimalist bronze hairline counter reveal + subtle matte-black POS screen
    const counterTrim = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(2.76, 0.022, 0.87)),
      warmBronzeAccentMat
    );
    counterTrim.position.y = 1.035;
    checkoutGroup.add(counterTrim);

    const posStand = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.1, 0.16, 0.08)),
      blackSteelMat
    );
    posStand.position.set(0.75, 1.12, -0.05);
    checkoutGroup.add(posStand);

    const posScreen = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.32, 0.21, 0.025)),
      blackSteelMat
    );
    posScreen.position.set(0.75, 1.24, -0.03);
    posScreen.rotation.x = -0.35;
    checkoutGroup.add(posScreen);

    // Front apron subtle script plaque
    const deskPlaqueMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: scriptLogoTex,
        transparent: true,
        alphaTest: 0.12,
        roughness: 0.25,
        metalness: 0.9,
        emissive: 0xffe0b2,
        emissiveMap: scriptLogoTex,
        emissiveIntensity: 0.65,
      })
    );
    const deskPlaque = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(0.95, 0.38)),
      deskPlaqueMat
    );
    deskPlaque.position.set(0, 0.58, 0.436);
    checkoutGroup.add(deskPlaque);
    interiorGroup.add(checkoutGroup);

    // ============================================================================
    // 6. BEAUTIFUL ARCHITECTURAL STAIRCASE + UPPER LEVEL MEZZANINE (y = 3.28m)
    // ============================================================================
    const stairGroup = new THREE.Group();
    interiorGroup.add(stairGroup);

    const stepCount = 13;
    const stairStartZ = 0.35;
    const stairEndZ = -3.45;
    const stairTopY = 3.28;
    const stairCenterX = 4.75;
    const stairWidth = 1.85;

    // Angled blackened steel spine beam underneath floating stone steps
    const stairRun = Math.abs(stairEndZ - stairStartZ);
    const spineLen = Math.hypot(stairRun, stairTopY);
    const spineAngle = Math.atan2(stairTopY, stairRun);
    const stairSpine = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.24, 0.28, spineLen)),
      blackSteelMat
    );
    stairSpine.position.set(stairCenterX, stairTopY * 0.46, (stairStartZ + stairEndZ) * 0.5);
    stairSpine.rotation.x = spineAngle;
    stairSpine.castShadow = true;
    stairGroup.add(stairSpine);

    for (let i = 0; i < stepCount; i++) {
      const frac = (i + 1) / stepCount;
      const sy = frac * stairTopY;
      const sz = THREE.MathUtils.lerp(stairStartZ, stairEndZ, i / (stepCount - 1));

      const tread = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(stairWidth, 0.08, 0.34)),
        darkStoneMat
      );
      tread.position.set(stairCenterX, sy - 0.04, sz);
      tread.castShadow = true;
      tread.receiveShadow = true;
      stairGroup.add(tread);

      // Warm recessed LED strip beneath each cantilevered tread
      const treadGlow = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(stairWidth - 0.14, 0.015, 0.025)),
        warmLedStripMat
      );
      treadGlow.position.set(stairCenterX, sy - 0.082, sz + 0.13);
      stairGroup.add(treadGlow);
    }

    // Minimalist Frameless Glass & Black Steel Stair Balustrade (left/atrium side of stair)
    const guardTiltGroup = new THREE.Group();
    guardTiltGroup.position.set(
      stairCenterX - stairWidth / 2 - 0.02,
      stairTopY * 0.5 + 0.52,
      (stairStartZ + stairEndZ) * 0.5
    );
    guardTiltGroup.rotation.x = spineAngle;
    const stairRailGlass = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.02, 1.02, spineLen)),
      vitrineGlassMat
    );
    stairRailGlass.renderOrder = 5;
    guardTiltGroup.add(stairRailGlass);

    const stairHandrail = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.05, 0.045, spineLen + 0.2)),
      blackSteelMat
    );
    stairHandrail.position.y = 0.52;
    guardTiltGroup.add(stairHandrail);
    stairGroup.add(guardTiltGroup);

    // Level 2 Mezzanine Gallery Deck (y = 3.28m, spanning back half z = -6.8 to -3.35)
    const mezzGroup = new THREE.Group();
    mezzGroup.position.set(0, 3.28, -5.08);

    const mezzDeck = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(13.6, 0.24, 3.45)),
      darkStoneMat
    );
    mezzDeck.position.y = -0.12;
    mezzDeck.castShadow = true;
    mezzDeck.receiveShadow = true;
    mezzGroup.add(mezzDeck);

    // Warm recessed linear soffit cove light along the underside front lip of the mezzanine
    const mezzEdgeBeam = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(13.6, 0.26, 0.14)),
      blackSteelMat
    );
    mezzEdgeBeam.position.set(0, -0.12, 1.72);
    mezzGroup.add(mezzEdgeBeam);

    const mezzEdgeGlow = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(13.4, 0.028, 0.04)),
      warmLedStripMat
    );
    mezzEdgeGlow.position.set(0, -0.255, 1.7);
    mezzGroup.add(mezzEdgeGlow);

    // Upper Mezzanine Frameless Glass Guardrail + Black Steel Top Rail (leaving stair landing open on right!)
    const mezzGlassSpanW = 10.6;
    const mezzGlassRail = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(mezzGlassSpanW, 1.05)),
      vitrineGlassMat
    );
    mezzGlassRail.position.set(-1.45, 0.53, 1.72);
    mezzGlassRail.renderOrder = 5;
    mezzGroup.add(mezzGlassRail);

    const mezzTopCap = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(mezzGlassSpanW + 0.1, 0.045, 0.06)),
      blackSteelMat
    );
    mezzTopCap.position.set(-1.45, 1.06, 1.72);
    mezzGroup.add(mezzTopCap);

    // Upper Level 2 Focal Illuminated Architectural Sign on Mezzanine Back Wall
    const upperWallSign = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(2.6, 0.95)),
      facadeScriptGlowMat
    );
    upperWallSign.position.set(0, 1.55, -1.66);
    mezzGroup.add(upperWallSign);

    interiorGroup.add(mezzGroup);

    // ============================================================================
    // 7. GLASS DISPLAY CABINETS (VITRINES) & CUSTOM CLOTHING RAILS
    // ============================================================================
    const buildGlassVitrine = (x: number, z: number, w = 1.05, d = 0.72, h = 1.82) => {
      const vg = new THREE.Group();
      vg.position.set(x, 0, z);

      const baseH = 0.76;
      const basePedestal = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(w, baseH, d)),
        darkStoneMat
      );
      basePedestal.position.y = baseH / 2;
      basePedestal.castShadow = true;
      basePedestal.receiveShadow = true;
      vg.add(basePedestal);

      // Warm underglow + top vitrine downlight
      const underGlow = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(w + 0.02, 0.02, d + 0.02)),
        warmLedStripMat
      );
      underGlow.position.y = 0.05;
      vg.add(underGlow);

      const caseH = h - baseH;
      const topFrame = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(w + 0.02, 0.05, d + 0.02)),
        blackSteelMat
      );
      topFrame.position.y = h;
      vg.add(topFrame);

      const internalLed = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(w - 0.12, 0.018, d - 0.12)),
        warmLedStripMat
      );
      internalLed.position.y = h - 0.032;
      vg.add(internalLed);

      // Slim black steel vertical corner mullions for vitrine glass cube
      for (const cx of [-w / 2, w / 2]) {
        for (const cz of [-d / 2, d / 2]) {
          const post = new THREE.Mesh(
            trackGeo(new THREE.BoxGeometry(0.025, caseH, 0.025)),
            blackSteelMat
          );
          post.position.set(cx, baseH + caseH / 2, cz);
          vg.add(post);
        }
      }

      const glassCube = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(w - 0.01, caseH - 0.04, d - 0.01)),
        vitrineGlassMat
      );
      glassCube.position.y = baseH + caseH / 2;
      glassCube.renderOrder = 4;
      vg.add(glassCube);

      interiorGroup.add(vg);
    };

    // Twin Foreground Glass Display Cabinets Framing the Closed Entrance Glass Aisle
    buildGlassVitrine(-1.75, 2.75, 0.98, 0.68, 1.84);
    buildGlassVitrine(1.75, 2.75, 0.98, 0.68, 1.84);

    // Center Low Concrete & Glass Display Table
    const centerTable = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(2.2, 0.56, 1.05)),
      darkStoneMat
    );
    centerTable.position.set(0, 0.28, 0.45);
    centerTable.castShadow = true;
    centerTable.receiveShadow = true;
    interiorGroup.add(centerTable);

    const centerTableTrim = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(2.22, 0.02, 1.06)),
      warmBronzeAccentMat
    );
    centerTableTrim.position.set(0, 0.565, 0.45);
    interiorGroup.add(centerTableTrim);

    // Custom Architectural Clothing Rails (Ground Level + Upper Mezzanine)
    const zoneBayTargets: THREE.Object3D[] = [];
    const zoneBayMap = new Map<THREE.Object3D, { zone: BoutiqueZone; label: string }>();

    const buildCustomClothingRail = (
      x: number,
      yBase: number,
      z: number,
      rotY: number,
      spanW: number,
      targetZone: BoutiqueZone,
      bayTitle: string
    ) => {
      const rg = new THREE.Group();
      rg.position.set(x, yBase, z);
      rg.rotation.y = rotY;

      const plinth = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(spanW + 0.35, 0.11, 0.72)),
        darkStoneMat
      );
      plinth.position.y = 0.055;
      plinth.receiveShadow = true;
      rg.add(plinth);

      for (const side of [-spanW / 2, spanW / 2]) {
        const post = new THREE.Mesh(
          trackGeo(new THREE.BoxGeometry(0.036, 2.28, 0.036)),
          blackSteelMat
        );
        post.position.set(side, 1.24, 0);
        rg.add(post);
      }

      const hangBar = new THREE.Mesh(
        trackGeo(new THREE.CylinderGeometry(0.02, 0.02, spanW + 0.04, 14)),
        warmBronzeAccentMat
      );
      hangBar.rotation.z = Math.PI / 2;
      hangBar.position.set(0, 2.28, 0);
      rg.add(hangBar);

      // Subtle integrated warm architectural top light rail
      const lightHood = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(spanW + 0.16, 0.04, 0.1)),
        blackSteelMat
      );
      lightHood.position.set(0, 2.42, 0.04);
      rg.add(lightHood);

      const strip = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(spanW, 0.016, 0.03)),
        warmLedStripMat
      );
      strip.position.set(0, 2.395, 0.04);
      rg.add(strip);

      const hitMat = trackMat(
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
      );
      const hitZone = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(spanW + 0.3, 2.4, 0.85)),
        hitMat
      );
      hitZone.position.set(0, 1.25, 0);
      hitZone.layers.enable(2);
      rg.add(hitZone);
      zoneBayTargets.push(hitZone);
      zoneBayMap.set(hitZone, { zone: targetZone, label: bayTitle });

      interiorGroup.add(rg);
    };

    // Ground Level Custom Clothing Rails (Clearly visible straight through the front glass!)
    buildCustomClothingRail(-3.35, 0, 2.35, 0.24, 2.3, 'showroom', 'Front West Rail');
    buildCustomClothingRail(3.35, 0, 2.35, -0.24, 2.3, 'showroom', 'Front East Rail');
    buildCustomClothingRail(-5.55, 0, 0.45, Math.PI / 2, 3.2, 'checkoutStair', 'West Concrete Wall Rail');
    buildCustomClothingRail(1.55, 0, -1.65, -0.18, 2.55, 'checkoutStair', 'Center Atrium Rail');
    buildCustomClothingRail(-1.35, 0, -5.8, 0, 3.2, 'showroom', 'North Focal Wall Rail');

    // Upper Level 2 Mezzanine Clothing Rails (Visible from street looking up through 5.8m glass!)
    buildCustomClothingRail(-3.8, 3.28, -4.75, 0.12, 2.8, 'upperMezzanine', 'Upper Mezzanine West');
    buildCustomClothingRail(0.1, 3.28, -4.95, 0, 2.8, 'upperMezzanine', 'Upper Mezzanine Center');

    // ============================================================================
    // 8. CINEMATIC ARCHITECTURAL LIGHTING RIG (<= 2 SHADOW CASTERS + WARM SPOTS)
    // ============================================================================
    const hemiLight = new THREE.HemisphereLight(
      0x8fa4c8,
      0x1a1512,
      quality.useEnvPmrem ? 0.55 : 0.85
    );
    scene.add(hemiLight);

    // Street moonlight / architectural ambient directional key casting facade depth shadows
    const streetKeyLight = new THREE.DirectionalLight(0xc9d6ea, 1.45);
    streetKeyLight.position.set(9.5, 16.5, 21.0);
    streetKeyLight.target.position.set(0, 4.5, 2.0);
    streetKeyLight.castShadow = quality.shadowsEnabled;
    streetKeyLight.shadow.mapSize.set(quality.keyShadowSize, quality.keyShadowSize);
    streetKeyLight.shadow.camera.near = 2;
    streetKeyLight.shadow.camera.far = 48;
    streetKeyLight.shadow.camera.left = -14;
    streetKeyLight.shadow.camera.right = 14;
    streetKeyLight.shadow.camera.top = 14;
    streetKeyLight.shadow.camera.bottom = -8;
    streetKeyLight.shadow.bias = -0.0004;
    streetKeyLight.shadow.normalBias = 0.025;
    scene.add(streetKeyLight);
    scene.add(streetKeyLight.target);

    // Warm architectural wash illuminating the CRESCENT facade logo installation
    const signSpot = new THREE.SpotLight(0xffe0b2, 28, 12, Math.PI / 3.4, 0.65, 1.35);
    signSpot.position.set(0, 10.1, 9.2);
    signSpot.target.position.set(0, 7.95, 6.1);
    scene.add(signSpot);
    scene.add(signSpot.target);

    // Hero Interior Showroom Warm Architectural Spotlights (casts crisp garment shadows)
    const showroomHeroSpot = new THREE.SpotLight(0xffd7a3, 44, 18, Math.PI / 2.2, 0.58, 1.25);
    showroomHeroSpot.position.set(0, 5.8, 3.6);
    showroomHeroSpot.target.position.set(0, 1.4, -1.6);
    showroomHeroSpot.castShadow = quality.shadowsEnabled;
    showroomHeroSpot.shadow.mapSize.set(quality.spotShadowSize, quality.spotShadowSize);
    showroomHeroSpot.shadow.bias = -0.0004;
    scene.add(showroomHeroSpot);
    scene.add(showroomHeroSpot.target);

    // Front Window Garment & Vitrine Warm Spot Fill
    const frontLeftSpot = new THREE.PointLight(0xffd9a8, 18, 11, 1.4);
    frontLeftSpot.position.set(-2.7, 4.5, 2.6);
    scene.add(frontLeftSpot);

    const frontRightSpot = new THREE.PointLight(0xffd9a8, 18, 11, 1.4);
    frontRightSpot.position.set(2.7, 4.5, 2.6);
    scene.add(frontRightSpot);

    // Staircase & Upper Mezzanine Warm Golden Fill
    const stairMezzLight = new THREE.PointLight(0xffcf94, 22, 13, 1.35);
    stairMezzLight.position.set(1.2, 5.45, -3.5);
    scene.add(stairMezzLight);

    const checkoutLight = new THREE.PointLight(0xffd6a0, 15, 9, 1.45);
    checkoutLight.position.set(-3.5, 3.3, -1.5);
    scene.add(checkoutLight);

    const inspectSpot = new THREE.SpotLight(0xfff5e6, 0, 8, Math.PI / 4, 0.5, 1.4);
    scene.add(inspectSpot);
    scene.add(inspectSpot.target);

    const hemiBoost = quality.useEnvPmrem ? 0 : 0.32;
    const applyLighting = (preset: LightingPreset) => {
      if (preset === 'twilight') {
        scene.background = new THREE.Color(0x06070a);
        (scene.fog as THREE.FogExp2).color.setHex(0x06070a);
        hemiLight.intensity = 0.55 + hemiBoost;
        streetKeyLight.intensity = 1.45;
        signSpot.intensity = 28;
        showroomHeroSpot.intensity = 44;
        frontLeftSpot.intensity = 18;
        frontRightSpot.intensity = 18;
        stairMezzLight.intensity = 22;
        checkoutLight.intensity = 15;
        renderer.toneMappingExposure = 1.18;
      } else if (preset === 'gallery') {
        scene.background = new THREE.Color(0x0b0d12);
        (scene.fog as THREE.FogExp2).color.setHex(0x0b0d12);
        hemiLight.intensity = 0.88 + hemiBoost;
        streetKeyLight.intensity = 2.0;
        signSpot.intensity = 34;
        showroomHeroSpot.intensity = 52;
        frontLeftSpot.intensity = 22;
        frontRightSpot.intensity = 22;
        stairMezzLight.intensity = 26;
        checkoutLight.intensity = 18;
        renderer.toneMappingExposure = 1.28;
      } else {
        scene.background = new THREE.Color(0x030305);
        (scene.fog as THREE.FogExp2).color.setHex(0x030305);
        hemiLight.intensity = 0.28 + hemiBoost * 0.6;
        streetKeyLight.intensity = 0.85;
        signSpot.intensity = 32;
        showroomHeroSpot.intensity = 48;
        frontLeftSpot.intensity = 16;
        frontRightSpot.intensity = 16;
        stairMezzLight.intensity = 20;
        checkoutLight.intensity = 14;
        renderer.toneMappingExposure = 1.06;
      }
      triggerRender();
    };
    applyLightingFnRef.current = applyLighting;

    // ============================================================================
    // 9. ACTUAL UPLOADED CRESCENT GARMENTS PLACEMENT (SHARED GEOMETRY + MATERIALS)
    // ============================================================================
    const productsGroup = new THREE.Group();
    scene.add(productsGroup);
    const clickableProducts: THREE.Mesh[] = [];
    const slotMap = new Map<THREE.Mesh, ProductDisplaySlot>();
    const allSlots: ProductDisplaySlot[] = [];
    const productDisposables: Array<{ dispose: () => void }> = [];

    // Shared hanger & placard geometries (instanced once across all 14 garment slots)
    const sharedHookGeo = trackGeo(new THREE.CylinderGeometry(0.01, 0.01, 0.14, 10));
    const sharedCollarRingGeo = trackGeo(new THREE.TorusGeometry(0.032, 0.008, 8, 16));
    const sharedArmGeo = trackGeo(new THREE.CylinderGeometry(0.015, 0.012, 0.31, 10));
    const sharedPlacardStandGeo = trackGeo(new THREE.BoxGeometry(0.46, 0.15, 0.02));
    const sharedPlacardFaceGeo = trackGeo(new THREE.PlaneGeometry(0.44, 0.14));

    let hoveredSlot: ProductDisplaySlot | null = null;
    let inspectingSlot: ProductDisplaySlot | null = null;
    let inspectElapsed = 0;
    let inspectOpened = false;

    const resetInspectState = () => {
      inspectingSlot = null;
      inspectElapsed = 0;
      inspectOpened = false;
      inspectSpot.intensity = 0;
      setInspectingProductName(null);
      for (const s of allSlots) {
        s.group.position.copy(s.basePos);
        s.group.rotation.y = s.baseRotY;
        s.group.scale.set(1, 1, 1);
      }
    };
    resetInspectFnRef.current = resetInspectState;

    let rebuildGen = 0;

    const addBoutiqueHangerToGroup = (targetGroup: THREE.Group, garmentHeight: number) => {
      const hangerTopY = garmentHeight / 2 + 0.03;
      const hook = new THREE.Mesh(sharedHookGeo, warmBronzeAccentMat);
      hook.position.set(0, hangerTopY + 0.07, 0);
      targetGroup.add(hook);

      const collarRing = new THREE.Mesh(sharedCollarRingGeo, warmBronzeAccentMat);
      collarRing.position.set(0, hangerTopY + 0.01, 0);
      targetGroup.add(collarRing);

      for (const dir of [-1, 1]) {
        const arm = new THREE.Mesh(sharedArmGeo, velvetHangerMat);
        arm.position.set(dir * 0.13, hangerTopY - 0.032, 0);
        arm.rotation.z = dir * -0.32;
        targetGroup.add(arm);
      }
    };

    const addSlotPlacardToGroup = (
      targetGroup: THREE.Group,
      garmentHeight: number,
      faceMat: THREE.MeshStandardMaterial
    ) => {
      const stand = new THREE.Mesh(sharedPlacardStandGeo, blackSteelMat);
      stand.position.set(0, -garmentHeight / 2 - 0.36, 0.2);
      stand.rotation.x = -0.38;
      targetGroup.add(stand);

      const face = new THREE.Mesh(sharedPlacardFaceGeo, faceMat);
      face.position.set(0, -garmentHeight / 2 - 0.354, 0.214);
      face.rotation.x = -0.38;
      targetGroup.add(face);
    };

    const rebuildProducts = (items: Product[]) => {
      const gen = ++rebuildGen;
      resetInspectState();
      hoveredSlot = null;
      clickableProducts.length = 0;
      slotMap.clear();
      allSlots.length = 0;
      while (productsGroup.children.length > 0) {
        productsGroup.remove(productsGroup.children[0]);
      }
      while (productDisposables.length > 0) {
        productDisposables.pop()?.dispose();
      }

      if (items.length === 0) {
        triggerRender();
        return;
      }

      // 14 Curated Flagship Showroom Display Slots across Ground Rails, Vitrines & Mezzanine
      const slots: Array<{
        pos: [number, number, number];
        rotY: number;
        normal: [number, number, number];
        scale: [number, number];
        inVitrine?: boolean;
      }> = [
        { pos: [-1.75, 1.24, 2.75], rotY: 0, normal: [0, 0, 1], scale: [0.64, 0.78], inVitrine: true },
        { pos: [1.75, 1.24, 2.75], rotY: 0, normal: [0, 0, 1], scale: [0.64, 0.78], inVitrine: true },
        { pos: [-2.85, 1.56, 2.48], rotY: 0.24, normal: [0.24, 0, 0.97], scale: [0.82, 1.02] },
        { pos: [-3.85, 1.56, 2.24], rotY: 0.24, normal: [0.24, 0, 0.97], scale: [0.82, 1.02] },
        { pos: [2.85, 1.56, 2.48], rotY: -0.24, normal: [-0.24, 0, 0.97], scale: [0.82, 1.02] },
        { pos: [3.85, 1.56, 2.24], rotY: -0.24, normal: [-0.24, 0, 0.97], scale: [0.82, 1.02] },
        { pos: [1.0, 1.56, -1.75], rotY: -0.18, normal: [-0.18, 0, 0.98], scale: [0.84, 1.04] },
        { pos: [2.05, 1.56, -1.56], rotY: -0.18, normal: [-0.18, 0, 0.98], scale: [0.84, 1.04] },
        { pos: [-5.48, 1.56, 0.95], rotY: Math.PI / 2, normal: [1, 0, 0], scale: [0.82, 1.02] },
        { pos: [-5.48, 1.56, -0.15], rotY: Math.PI / 2, normal: [1, 0, 0], scale: [0.82, 1.02] },
        { pos: [-0.65, 1.56, -5.72], rotY: 0, normal: [0, 0, 1], scale: [0.84, 1.04] },
        { pos: [-2.05, 1.56, -5.72], rotY: 0, normal: [0, 0, 1], scale: [0.84, 1.04] },
        { pos: [-3.8, 4.84, -4.7], rotY: 0.12, normal: [0.12, 0, 0.99], scale: [0.84, 1.04] },
        { pos: [0.1, 4.84, -4.9], rotY: 0, normal: [0, 0, 1], scale: [0.84, 1.04] },
      ];

      const uniqueUrls = new Map<string, Promise<Garment3DTextures>>();
      const getGarmentTex = (url: string) => {
        if (!uniqueUrls.has(url)) {
          uniqueUrls.set(
            url,
            createGarment3DTextures(url, {
              maxAnisotropy: effectiveAniso,
              maxDim: quality.garmentTexMaxDim,
              normalMaxDim: quality.garmentNormalMaxDim,
            })
          );
        }
        return uniqueUrls.get(url)!;
      };

      const placardMatCache = new Map<string, THREE.MeshStandardMaterial>();
      const getPlacardMat = (prod: Product) => {
        const key = `${prod.id}|${prod.price}|${prod.sold_out ? 1 : 0}`;
        const existing = placardMatCache.get(key);
        if (existing) return existing;
        const placardTex = createProductCardCanvasTexture(
          prod.name,
          formatMoney(prod.price, prod.currency),
          prod.sold_out
        );
        productDisposables.push(placardTex);
        const faceMat = new THREE.MeshStandardMaterial({
          map: placardTex,
          roughness: 0.35,
          metalness: 0.18,
        });
        productDisposables.push(faceMat);
        placardMatCache.set(key, faceMat);
        return faceMat;
      };

      const garmentMaterialCache = new Map<string, { frontMat: THREE.Material; backMat: THREE.Material }>();
      const garmentGeoCache = new Map<string, { frontGeo: THREE.BufferGeometry; backGeo: THREE.BufferGeometry }>();

      const getGarmentMaterials = (
        key: string,
        frontData: Garment3DTextures,
        backData: Garment3DTextures | null
      ) => {
        const existing = garmentMaterialCache.get(key);
        if (existing) return existing;
        const backSource = backData ?? frontData;
        const createSideMat = (tex: Garment3DTextures, tinted: boolean) => {
          const mat = quality.usePhysicalGarmentMat
            ? new THREE.MeshPhysicalMaterial({
                map: tex.map,
                normalMap: tex.normalMap,
                normalScale: new THREE.Vector2(1.25, 1.25),
                roughnessMap: tex.roughnessMap,
                color: tinted ? 0xc2c5ce : 0xffffff,
                roughness: 0.86,
                metalness: 0.02,
                sheen: 0.72,
                sheenRoughness: 0.65,
                sheenColor: new THREE.Color(0xe2e5ec),
                transparent: true,
                alphaTest: 0.16,
                side: THREE.FrontSide,
              })
            : new THREE.MeshStandardMaterial({
                map: tex.map,
                normalMap: tex.normalMap,
                normalScale: new THREE.Vector2(1.1, 1.1),
                roughnessMap: tex.roughnessMap,
                color: tinted ? 0xc2c5ce : 0xffffff,
                roughness: 0.88,
                metalness: 0.04,
                transparent: true,
                alphaTest: 0.16,
                side: THREE.FrontSide,
              });
          productDisposables.push(mat);
          return mat;
        };
        const created = {
          frontMat: createSideMat(frontData, false),
          backMat: createSideMat(backSource, !backData),
        };
        garmentMaterialCache.set(key, created);
        return created;
      };

      slots.forEach((cfg, idx) => {
        const prod = items[idx % items.length];
        const basePos = new THREE.Vector3(...cfg.pos);
        const garmentGroup = new THREE.Group();
        garmentGroup.position.copy(basePos);
        garmentGroup.rotation.y = cfg.rotY;
        productsGroup.add(garmentGroup);

        const slotObj: ProductDisplaySlot = {
          group: garmentGroup,
          product: prod,
          basePos,
          baseRotY: cfg.rotY,
          normal: new THREE.Vector3(...cfg.normal),
          hoverAmt: 0,
        };
        allSlots.push(slotObj);

        const mountFallbackCard = () => {
          const cardMat = getPlacardMat(prod);
          const geo = new THREE.BoxGeometry(cfg.scale[0] * 0.85, cfg.scale[1] * 0.9, 0.04);
          productDisposables.push(geo);

          const mesh = new THREE.Mesh(geo, cardMat);
          mesh.layers.enable(1);
          garmentGroup.add(mesh);
          addBoutiqueHangerToGroup(garmentGroup, cfg.scale[1]);
          if (!cfg.inVitrine) addSlotPlacardToGroup(garmentGroup, cfg.scale[1], cardMat);
          clickableProducts.push(mesh);
          slotMap.set(mesh, slotObj);
        };

        const srcFront = prod.front_image_url || prod.back_image_url;
        if (!srcFront) {
          mountFallbackCard();
          return;
        }

        const backUrl = prod.back_image_url && prod.back_image_url !== srcFront ? prod.back_image_url : '';
        const frontPromise = getGarmentTex(srcFront);
        const backPromise = backUrl ? getGarmentTex(backUrl) : Promise.resolve(null);

        Promise.all([frontPromise, backPromise])
          .then(([frontData, backData]) => {
            if (disposed || gen !== rebuildGen) {
              return;
            }

            if (!productDisposables.includes(frontData.map)) {
              productDisposables.push(frontData.map, frontData.normalMap, frontData.roughnessMap);
            }
            if (backData && !productDisposables.includes(backData.map)) {
              productDisposables.push(backData.map, backData.normalMap, backData.roughnessMap);
            }

            const gHeight = cfg.scale[1];
            const gWidth = THREE.MathUtils.clamp(gHeight * frontData.aspectRatio, 0.56, 1.08);
            const matKey = `${srcFront}|${backUrl}`;
            const { frontMat, backMat } = getGarmentMaterials(matKey, frontData, backData);

            const geoKey = `${matKey}|${gWidth.toFixed(3)}|${gHeight.toFixed(3)}`;
            let geos = garmentGeoCache.get(geoKey);
            if (!geos) {
              const frontGeo = buildVolumetricGarmentShell(
                gWidth,
                gHeight,
                frontData,
                1,
                0.085,
                false,
                quality.clothSegX,
                quality.clothSegY
              );
              const backGeo = buildVolumetricGarmentShell(
                gWidth,
                gHeight,
                backData ?? frontData,
                1,
                0.082,
                !backData,
                quality.clothSegX,
                quality.clothSegY
              );
              productDisposables.push(frontGeo, backGeo);
              geos = { frontGeo, backGeo };
              garmentGeoCache.set(geoKey, geos);
            }

            const frontMesh = new THREE.Mesh(geos.frontGeo, frontMat);
            frontMesh.castShadow = quality.shadowsEnabled;
            frontMesh.layers.enable(1);
            garmentGroup.add(frontMesh);
            clickableProducts.push(frontMesh);
            slotMap.set(frontMesh, slotObj);

            const backMesh = new THREE.Mesh(geos.backGeo, backMat);
            backMesh.rotation.y = Math.PI;
            backMesh.castShadow = quality.shadowsEnabled;
            backMesh.layers.enable(1);
            garmentGroup.add(backMesh);
            clickableProducts.push(backMesh);
            slotMap.set(backMesh, slotObj);

            addBoutiqueHangerToGroup(garmentGroup, gHeight);
            if (!cfg.inVitrine) {
              addSlotPlacardToGroup(garmentGroup, gHeight, getPlacardMat(prod));
            }

            triggerRender();
          })
          .catch(() => {
            if (!disposed && gen === rebuildGen) {
              mountFallbackCard();
              triggerRender();
            }
          });
      });

      triggerRender();
    };
    rebuildProductsFnRef.current = rebuildProducts;

    // ============================================================================
    // 10. ANIMATION & ON-DEMAND RENDER LOOP (WITH VISIBILITY PAUSING & CONTEXT RECOVERY)
    // ============================================================================
    let rafId = 0;
    let timerId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let disposed = false;
    let contextLost = false;
    let contextRecoveryTimer = 0;
    let isContainerVisible = true;
    let isTabHidden = typeof document !== 'undefined' ? document.hidden : false;

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      gl.flush();
      if (!sync) {
        timerId = window.setTimeout(cb, 80);
        return;
      }
      const poll = () => {
        if (disposed || contextLost) return;
        const state = gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          timerId = window.setTimeout(poll, 5);
        } else {
          gl.deleteSync(sync);
          timerId = window.setTimeout(cb, 80);
        }
      };
      timerId = window.setTimeout(poll, 5);
    };

    const clock = new THREE.Clock();
    const forwardVec = new THREE.Vector3();
    const rightVec = new THREE.Vector3();

    // Automated Outside-to-Inside Architectural Intro Spline Curves
    const introPosCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(...initialFraming.streetPos), // 0.0: Full 3-story brutalist facade
      new THREE.Vector3(0, 2.35, 13.4),               // 0.25: Approaching sidewalk + illuminated CRESCENT sign
      new THREE.Vector3(0, 1.98, 7.6),                // 0.50: In front of floor-to-ceiling closed glass double doors
      new THREE.Vector3(0, 1.88, 4.1),                // 0.72: Stepping cleanly through the parting glass entrance
      new THREE.Vector3(0, 2.02, 1.15),               // 1.0: Inside double-height concrete & dark stone showroom
    ]);
    const introLookCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(...initialFraming.streetTarget), // 0.0: Framed at full 3-story facade + glowing sign
      new THREE.Vector3(0, 3.65, 1.2),                   // 0.28: Panning smoothly toward entrance portal & showroom
      new THREE.Vector3(0, 2.35, -2.2),                  // 0.58: Sightline deep through glass into showroom
      new THREE.Vector3(0, 2.25, -4.8),                  // 1.0: Inside atrium revealing stairs, mezzanine, checkout & rails
    ]);
    const _introPos = new THREE.Vector3();
    const _introLook = new THREE.Vector3();
    const introStartMs = performance.now();
    const introDurationSec = prefersReducedMotion ? 1.2 : 7.6;
    let introFinishedFired = false;
    let introDoneTimeoutId = 0;

    const requestRender = () => {
      if (disposed || contextLost) return;
      if (isTabHidden || !isContainerVisible) {
        renderDirty = true;
        return;
      }
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      rafId = requestAnimationFrame(() => {
        if (disposed || contextLost) {
          renderBusy = false;
          return;
        }
        renderDirty = false;
        const delta = Math.min(clock.getDelta(), 0.1);

        if (introModeRef.current) {
          const elapsed = (performance.now() - introStartMs) / 1000;
          const rawT = Math.min(1, elapsed / introDurationSec);
          const eased = rawT < 0.5 ? 2 * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 2) / 2;

          introPosCurve.getPoint(eased, _introPos);
          introLookCurve.getPoint(eased, _introLook);
          camPos.copy(_introPos);
          const ang = computeYawPitchFromTarget(_introPos, _introLook);
          camYaw = ang.yaw;
          camPitch = ang.pitch;
          targetYaw = camYaw;
          targetPitch = camPitch;

          const doorT = THREE.MathUtils.clamp((rawT - 0.30) / 0.24, 0, 1);
          const doorEase = doorT * doorT * (3 - 2 * doorT);
          const swingAngle = doorEase * (Math.PI * 0.46);
          for (const dp of doorPivots) {
            dp.pivot.rotation.y = dp.side === -1 ? swingAngle : -swingAngle;
          }
          centerDoorSeal.visible = doorEase < 0.04;

          if (rawT < 1) {
            renderDirty = true;
          } else if (!introFinishedFired) {
            introFinishedFired = true;
            setIntroFading(true);
            introDoneTimeoutId = window.setTimeout(() => {
              if (!disposed) onIntroCompleteRef.current?.();
            }, 620);
          }
        } else {
          if (!transitionGoalRef.current) {
            if (prefersReducedMotion || isSoftwareGl) {
              camYaw = targetYaw;
              camPitch = targetPitch;
            } else {
              camYaw = THREE.MathUtils.damp(camYaw, targetYaw, 10, delta);
              camPitch = THREE.MathUtils.damp(camPitch, targetPitch, 10, delta);
              if (
                Math.abs(camYaw - targetYaw) > 0.001 ||
                Math.abs(camPitch - targetPitch) > 0.001
              ) {
                renderDirty = true;
              }
            }
          }

          const activeMoves = activeMovesRef.current;
          if (activeMoves.size > 0 && !inspectingSlot) {
            transitionGoalRef.current = null;
            const speed = isSoftwareGl ? 0.55 : 4.0 * delta;
            forwardVec.set(-Math.sin(camYaw), 0, -Math.cos(camYaw)).normalize();
            rightVec.set(Math.cos(camYaw), 0, -Math.sin(camYaw)).normalize();

            if (activeMoves.has('forward')) camPos.addScaledVector(forwardVec, speed);
            if (activeMoves.has('back')) camPos.addScaledVector(forwardVec, -speed);
            if (activeMoves.has('right')) camPos.addScaledVector(rightVec, speed);
            if (activeMoves.has('left')) camPos.addScaledVector(rightVec, -speed);
            clampBoutiquePosition(camPos);
            if (!isSoftwareGl) renderDirty = true;
          }

          if (inspectingSlot) {
            inspectElapsed += delta;
            const t = Math.min(1, inspectElapsed / 0.48);
            const ease = 1 - Math.pow(1 - t, 3);

            inspectingSlot.group.position
              .copy(inspectingSlot.basePos)
              .addScaledVector(inspectingSlot.normal, 0.35 * ease);
            inspectingSlot.group.rotation.y =
              inspectingSlot.baseRotY + Math.sin(ease * Math.PI * 0.75) * 0.35;
            const s = 1 + 0.1 * ease;
            inspectingSlot.group.scale.set(s, s, s);

            inspectSpot.position
              .copy(inspectingSlot.basePos)
              .addScaledVector(inspectingSlot.normal, 2.0)
              .add(_camVec.set(0, 1.4, 0));
            inspectSpot.target.position.copy(inspectingSlot.group.position);
            inspectSpot.intensity = 24 * ease;

            renderDirty = true;

            if ((t >= 1 || prefersReducedMotion || isSoftwareGl) && !inspectOpened) {
              inspectOpened = true;
              const chosen = inspectingSlot.product;
              setInspectingProductName(null);
              transitionGoalRef.current = null;
              onSelectRef.current(chosen);
            }
          } else {
            for (const slot of allSlots) {
              const goal = slot === hoveredSlot ? 1 : 0;
              if (Math.abs(slot.hoverAmt - goal) > 0.01) {
                slot.hoverAmt = THREE.MathUtils.damp(slot.hoverAmt, goal, 9, delta);
                slot.group.position
                  .copy(slot.basePos)
                  .addScaledVector(slot.normal, 0.08 * slot.hoverAmt);
                slot.group.rotation.y = slot.baseRotY + 0.06 * slot.hoverAmt;
                const s = 1 + 0.035 * slot.hoverAmt;
                slot.group.scale.set(s, s, s);
                renderDirty = true;
              }
            }
          }

          const goal = transitionGoalRef.current;
          if (goal) {
            if (prefersReducedMotion || isSoftwareGl) {
              camPos.copy(goal.pos);
              camYaw = goal.yaw;
              camPitch = goal.pitch;
              targetYaw = camYaw;
              targetPitch = camPitch;
              transitionGoalRef.current = null;
            } else {
              camPos.x = THREE.MathUtils.damp(camPos.x, goal.pos.x, 5.2, delta);
              camPos.y = THREE.MathUtils.damp(camPos.y, goal.pos.y, 5.2, delta);
              camPos.z = THREE.MathUtils.damp(camPos.z, goal.pos.z, 5.2, delta);

              const shortestYaw = clampAngleShortest(camYaw, goal.yaw);
              camYaw = THREE.MathUtils.damp(camYaw, shortestYaw, 5.5, delta);
              camPitch = THREE.MathUtils.damp(camPitch, goal.pitch, 5.5, delta);
              targetYaw = camYaw;
              targetPitch = camPitch;

              if (
                camPos.distanceTo(goal.pos) < 0.02 &&
                Math.abs(shortestYaw - camYaw) < 0.01 &&
                Math.abs(goal.pitch - camPitch) < 0.01
              ) {
                camPos.copy(goal.pos);
                camYaw = shortestYaw;
                camPitch = goal.pitch;
                targetYaw = camYaw;
                targetPitch = camPitch;
                transitionGoalRef.current = null;
              } else {
                renderDirty = true;
              }
            }
          }
        }

        camera.position.copy(camPos);
        camera.rotation.set(camPitch, camYaw, 0);
        renderer.render(scene, camera);

        const done = () => {
          renderBusy = false;
          if (renderDirty && !disposed && !contextLost) requestRender();
        };
        if (isSoftwareGl) afterDraw(done);
        else done();
      });
    };
    requestRenderFnRef.current = requestRender;

    // ============================================================================
    // 11. INPUT HANDLERS, RESIZE OBSERVER & LIFECYCLE
    // ============================================================================
    const productRay = new THREE.Raycaster();
    productRay.layers.set(1);
    const zoneRay = new THREE.Raycaster();
    zoneRay.layers.set(2);
    const pointer = new THREE.Vector2();

    let isDragging = false;
    let activePointerId: number | null = null;
    let lastPointerType = 'mouse';
    let draggedDistance = 0;
    const prevPointer = { x: 0, y: 0 };
    let lastHoverCheck = 0;

    const updatePointer = (clientX: number, clientY: number): boolean => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      return true;
    };

    const onPointerDown = (e: PointerEvent) => {
      if (introModeRef.current) return;
      if (activePointerId !== null && activePointerId !== e.pointerId) return;
      isDragging = true;
      activePointerId = e.pointerId;
      lastPointerType = e.pointerType || 'mouse';
      draggedDistance = 0;
      prevPointer.x = e.clientX;
      prevPointer.y = e.clientY;
      renderer.domElement.style.cursor = 'grabbing';
    };

    const onPointerMove = (e: PointerEvent) => {
      if (introModeRef.current) return;
      if (isDragging) {
        if (activePointerId !== null && e.pointerId !== activePointerId) return;
        const dx = e.clientX - prevPointer.x;
        const dy = e.clientY - prevPointer.y;
        draggedDistance += Math.hypot(dx, dy);
        prevPointer.x = e.clientX;
        prevPointer.y = e.clientY;

        const moveThreshold = lastPointerType === 'touch' ? 5 : 3;
        if (draggedDistance > moveThreshold) {
          transitionGoalRef.current = null;
          targetYaw += dx * 0.0042;
          targetPitch = THREE.MathUtils.clamp(targetPitch + dy * 0.0032, -0.45, 0.45);
          requestRender();
        }
        return;
      }

      if (e.pointerType === 'touch' || isTabHidden || !isContainerVisible) return;

      const now = Date.now();
      if (now - lastHoverCheck < quality.hoverThrottleMs) return;
      lastHoverCheck = now;
      if (!updatePointer(e.clientX, e.clientY)) return;

      if (clickableProducts.length > 0 && !inspectingSlot) {
        productRay.setFromCamera(pointer, camera);
        const prodHits = productRay.intersectObjects(clickableProducts, false);
        if (prodHits.length > 0) {
          const hitSlot = slotMap.get(prodHits[0].object as THREE.Mesh) || null;
          if (hitSlot !== hoveredSlot) {
            hoveredSlot = hitSlot;
            requestRender();
          }
          setHoveredLabel(hitSlot ? `Inspect CRESCENT Piece: ${hitSlot.product.name}` : null);
          renderer.domElement.style.cursor = 'pointer';
          return;
        }
      }

      if (hoveredSlot) {
        hoveredSlot = null;
        requestRender();
      }

      zoneRay.setFromCamera(pointer, camera);
      const zoneHits = zoneRay.intersectObjects(zoneBayTargets, false);
      if (zoneHits.length > 0) {
        const meta = zoneBayMap.get(zoneHits[0].object);
        if (meta && meta.zone !== zoneTargetRef.current) {
          setHoveredLabel(`View ${meta.label}`);
          renderer.domElement.style.cursor = 'pointer';
          return;
        }
      }

      setHoveredLabel(null);
      renderer.domElement.style.cursor = 'grab';
    };

    const onPointerUp = (e?: PointerEvent) => {
      if (e && activePointerId !== null && e.pointerId !== activePointerId) return;
      isDragging = false;
      activePointerId = null;
      renderer.domElement.style.cursor = introModeRef.current ? 'default' : 'grab';
    };

    const onWheel = (e: WheelEvent) => {
      if (introModeRef.current || decorOnlyRef.current) return;
      e.preventDefault();
      transitionGoalRef.current = null;
      resetInspectState();
      _camVec.set(-Math.sin(camYaw), 0, -Math.cos(camYaw)).normalize();
      const step = THREE.MathUtils.clamp(-e.deltaY * 0.005, -0.9, 0.9);
      camPos.addScaledVector(_camVec, step);
      clampBoutiquePosition(camPos);
      requestRender();
    };

    const onClick = (e: MouseEvent) => {
      if (introModeRef.current) return;
      const tapThreshold = lastPointerType === 'touch' ? 14 : 7;
      if (draggedDistance > tapThreshold) return;
      if (!updatePointer(e.clientX, e.clientY)) return;

      if (clickableProducts.length > 0) {
        productRay.setFromCamera(pointer, camera);
        const prodHits = productRay.intersectObjects(clickableProducts, false);
        if (prodHits.length > 0) {
          const hitSlot = slotMap.get(prodHits[0].object as THREE.Mesh);
          if (hitSlot) {
            if (prefersReducedMotion || isSoftwareGl) {
              onSelectRef.current(hitSlot.product);
              return;
            }
            resetInspectState();
            inspectingSlot = hitSlot;
            inspectElapsed = 0;
            inspectOpened = false;
            setInspectingProductName(hitSlot.product.name);
            requestRender();
            return;
          }
        }
      }

      zoneRay.setFromCamera(pointer, camera);
      const zoneHits = zoneRay.intersectObjects(zoneBayTargets, false);
      if (zoneHits.length > 0) {
        const meta = zoneBayMap.get(zoneHits[0].object);
        if (meta) {
          navigateToZone(meta.zone);
        }
      }
    };

    const keyToMove = (key: string): MoveDirection | null => {
      switch (key.toLowerCase()) {
        case 'w':
        case 'arrowup':
          return 'forward';
        case 's':
        case 'arrowdown':
          return 'back';
        case 'a':
        case 'arrowleft':
          return 'left';
        case 'd':
        case 'arrowright':
          return 'right';
        default:
          return null;
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (introModeRef.current) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const move = keyToMove(e.key);
      if (move) {
        e.preventDefault();
        transitionGoalRef.current = null;
        resetInspectState();
        activeMovesRef.current.add(move);
        requestRender();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const move = keyToMove(e.key);
      if (move) activeMovesRef.current.delete(move);
    };

    renderer.domElement.style.cursor = introModeRef.current ? 'default' : 'grab';
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    renderer.domElement.addEventListener('wheel', onWheel, { passive: false });
    renderer.domElement.addEventListener('click', onClick);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      contextLost = true;
      renderBusy = false;
      window.clearTimeout(contextRecoveryTimer);
      contextRecoveryTimer = window.setTimeout(() => {
        if (!disposed && contextLost) {
          if (introModeRef.current) {
            onIntroCompleteRef.current?.();
          } else {
            setWebglUnavailable(true);
          }
        }
      }, 3500);
    };
    const onContextRestored = () => {
      contextLost = false;
      window.clearTimeout(contextRecoveryTimer);
      setWebglUnavailable(false);
      applySizeUpdate();
      requestRender();
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    const applySizeUpdate = () => {
      if (disposed || contextLost) return;
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      if (w < 2 || h < 2) return;
      const nextAspect = w / h;
      const framing = computeBoutiqueStreetFraming(nextAspect);
      camera.fov = framing.fov;
      camera.aspect = nextAspect;
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, quality.dprCap));
      renderer.setSize(w, h, false);
      requestRender();
    };

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            applySizeUpdate();
          })
        : null;
    resizeObserver?.observe(container);
    window.addEventListener('resize', applySizeUpdate, { passive: true });
    syncModeFnRef.current = () => {
      if (disposed || contextLost) return;
      renderer.domElement.style.cursor = introModeRef.current ? 'default' : 'grab';
      applySizeUpdate();
      requestRender();
    };

    const intersectionObserver =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            (entries) => {
              const entry = entries[0];
              if (!entry) return;
              isContainerVisible = entry.isIntersecting;
              if (
                isContainerVisible &&
                !isTabHidden &&
                (renderDirty || introModeRef.current || activeMovesRef.current.size > 0 || transitionGoalRef.current)
              ) {
                clock.getDelta();
                requestRender();
              }
            },
            { threshold: 0.02 }
          )
        : null;
    intersectionObserver?.observe(container);

    const onVisibilityChange = () => {
      isTabHidden = document.hidden;
      if (!isTabHidden && isContainerVisible && (renderDirty || introModeRef.current)) {
        clock.getDelta();
        requestRender();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    if (quality.tier === 'high') {
      renderer.compile(scene, camera);
    }
    rebuildProducts(productsRef.current);
    applyLighting(lightingRef.current);
    requestRender();

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      clearTimeout(timerId);
      clearTimeout(introDoneTimeoutId);
      clearTimeout(contextRecoveryTimer);
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('resize', applySizeUpdate);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('wheel', onWheel);
      renderer.domElement.removeEventListener('click', onClick);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      for (const d of productDisposables) d.dispose();
      for (const d of disposables) d.dispose();
      renderer.renderLists.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  if (webglUnavailable) {
    if (introMode) {
      return null;
    }
    return (
      <div className="relative flex h-[48vh] min-h-[340px] w-full flex-col items-center justify-center border-b border-white/10 bg-[#06070a] px-6 text-center">
        <p className="text-xs tracking-[0.2em] uppercase text-neutral-400">
          CRESCENT · Casablanca Flagship
        </p>
        <h2 className="mt-3 font-display text-3xl text-white">Deconstructed Street Armor</h2>
        <p className="mt-2 max-w-md text-xs text-neutral-400">
          Explore the official CRESCENT collection below.
        </p>
        <button
          type="button"
          onClick={onScrollToShop || onSwitchToGrid}
          className="mt-6 min-h-[44px] border border-[#B85C62]/75 bg-[#873D43] px-6 py-2.5 text-xs font-semibold tracking-[0.18em] uppercase text-white transition-colors hover:bg-[#B85C62]"
        >
          Shop Collection
        </button>
      </div>
    );
  }

  return (
    <section
      className={
        introMode
          ? `fixed inset-0 z-50 h-screen w-screen overflow-hidden bg-[#06070a] transition-opacity duration-500 ${
              introFading ? 'opacity-0 pointer-events-none' : 'opacity-100'
            }`
          : `relative w-full overflow-hidden border-b border-white/10 bg-[#06070a] ${
              decorOnly
                ? 'h-[62vh] sm:h-[72vh] min-h-[420px] sm:min-h-[540px]'
                : 'h-[78vh] sm:h-[82vh] min-h-[520px] sm:min-h-[580px]'
            }`
      }
    >
      {/* Dedicated WebGL Canvas Mount */}
      <div
        ref={mountRef}
        className={`h-full w-full ${introMode ? '' : decorOnly ? 'touch-pan-y' : 'touch-none'}`}
        aria-label="CRESCENT Three-Story Brutalist Flagship Store 3D Architectural Visualization"
      />

      {introMode && (
        <>
          <div className="pointer-events-none absolute inset-x-0 bottom-6 z-20 flex justify-center px-4">
            <span className="border border-white/15 bg-black/80 px-3.5 py-1.5 font-mono text-[10px] tracking-[0.22em] uppercase text-neutral-300">
              CRESCENT · Casablanca Flagship
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setIntroFading(true);
              window.setTimeout(() => {
                onIntroCompleteRef.current?.();
              }, 220);
            }}
            className="absolute right-4 top-4 sm:right-6 sm:top-6 z-30 min-h-[40px] border border-white/25 bg-black/85 px-4 py-2 text-[11px] font-medium tracking-[0.18em] uppercase text-white transition-colors hover:bg-white hover:text-black"
          >
            Skip Intro
          </button>
        </>
      )}

      {/* Interactive Controls Rendered ONLY when NOT in Pure Intro Mode */}
      {!introMode && (
        <>

      {/* Top-Left Architectural Spec Badge (Zero backdrop-blur over WebGL) */}
      <div className="pointer-events-none absolute left-3 top-3 z-10 max-w-[calc(100vw-1.5rem)] sm:left-8 sm:top-6 sm:max-w-sm">
        <div className="border border-white/15 bg-black/85 px-3 py-2 sm:px-4 sm:py-2.5">
          <p className="text-[10px] tracking-[0.22em] uppercase text-neutral-400">
            CRESCENT · Flagship House
          </p>
          <p className="mt-0.5 font-display text-base sm:text-lg tracking-wide text-white truncate">
            {inspectingProductName ? inspectingProductName : CAMERA_STATIONS[zone].label}
          </p>
          <p className="mt-0.5 text-[10px] sm:text-[11px] text-neutral-400 truncate">
            {inspectingProductName
              ? 'Focusing garment...'
              : hoveredLabel
                ? hoveredLabel
                : CAMERA_STATIONS[zone].subtitle}
          </p>
        </div>
      </div>

      {/* Free Walk Pad */}
      {!dockCollapsed && (
        <div
          className="absolute bottom-[134px] right-3 z-20 flex flex-col items-center gap-1 border border-white/20 bg-black/88 p-1.5 sm:p-2 sm:bottom-6 sm:right-6 select-none touch-none"
          aria-label="Camera walk controls"
        >
          <button
            type="button"
            onPointerDown={() => handleMoveStart('forward')}
            onPointerUp={() => handleMoveEnd('forward')}
            onPointerLeave={() => handleMoveEnd('forward')}
            onPointerCancel={() => handleMoveEnd('forward')}
            aria-label="Move closer"
            title="Move Closer (W / Up Arrow)"
            className="flex h-10 w-10 sm:h-9 sm:w-9 items-center justify-center border border-white/15 text-neutral-200 hover:bg-white hover:text-black active:bg-white active:text-black touch-none"
          >
            <ArrowUp className="h-4 w-4" />
          </button>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onPointerDown={() => handleMoveStart('left')}
              onPointerUp={() => handleMoveEnd('left')}
              onPointerLeave={() => handleMoveEnd('left')}
              onPointerCancel={() => handleMoveEnd('left')}
              aria-label="Step left"
              title="Step Left (A / Left Arrow)"
              className="flex h-10 w-10 sm:h-9 sm:w-9 items-center justify-center border border-white/15 text-neutral-200 hover:bg-white hover:text-black active:bg-white active:text-black touch-none"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onPointerDown={() => handleMoveStart('back')}
              onPointerUp={() => handleMoveEnd('back')}
              onPointerLeave={() => handleMoveEnd('back')}
              onPointerCancel={() => handleMoveEnd('back')}
              aria-label="Step back"
              title="Step Back (S / Down Arrow)"
              className="flex h-10 w-10 sm:h-9 sm:w-9 items-center justify-center border border-white/15 text-neutral-200 hover:bg-white hover:text-black active:bg-white active:text-black touch-none"
            >
              <ArrowDown className="h-4 w-4" />
            </button>
            <button
              type="button"
              onPointerDown={() => handleMoveStart('right')}
              onPointerUp={() => handleMoveEnd('right')}
              onPointerLeave={() => handleMoveEnd('right')}
              onPointerCancel={() => handleMoveEnd('right')}
              aria-label="Step right"
              title="Step Right (D / Right Arrow)"
              className="flex h-10 w-10 sm:h-9 sm:w-9 items-center justify-center border border-white/15 text-neutral-200 hover:bg-white hover:text-black active:bg-white active:text-black touch-none"
            >
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
          <span className="pt-0.5 text-[9px] tracking-[0.18em] uppercase text-neutral-500">
            Walk · Drag Look
          </span>
        </div>
      )}

      {/* Collapsible Unified Bottom Control Dock */}
      <div className="pointer-events-none absolute inset-x-0 bottom-3 sm:bottom-5 z-20 flex flex-col items-center px-2 sm:px-3">
        <button
          type="button"
          onClick={() => setDockCollapsed((v) => !v)}
          className="pointer-events-auto mb-1.5 inline-flex items-center gap-1.5 border border-white/20 bg-black/90 px-3 py-1 text-[10px] tracking-[0.18em] uppercase text-neutral-300 hover:text-white"
        >
          {dockCollapsed ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          <span>{dockCollapsed ? 'Show Controls' : 'Hide Controls'}</span>
        </button>

        {!dockCollapsed && (
          <div className="pointer-events-auto flex w-full max-w-[96vw] sm:w-auto flex-col sm:flex-row items-stretch sm:items-center justify-center gap-1.5 sm:gap-2 border border-white/20 bg-black/90 p-1.5 sm:p-2">
            {/* Architectural Camera Stations */}
            <div className="flex flex-nowrap items-center gap-1 overflow-x-auto pb-0.5 sm:pb-0 sm:border-r sm:border-white/15 sm:pr-2">
              {ZONE_ORDER.map((z) => (
                <button
                  key={z}
                  type="button"
                  onClick={() => navigateToZone(z)}
                  className={`min-h-[36px] px-2.5 sm:px-3 text-[10px] sm:text-[11px] tracking-[0.14em] uppercase transition-colors whitespace-nowrap shrink-0 ${
                    zone === z
                      ? 'border border-[#CE777C]/60 bg-[#873D43] text-white font-semibold'
                      : 'text-neutral-300 hover:text-[#D99A9D]'
                  }`}
                >
                  {CAMERA_STATIONS[z].label}
                </button>
              ))}
            </div>

            {/* Atmosphere + Scroll to Shop CTA */}
            <div className="flex items-center justify-between sm:justify-start gap-1.5 sm:gap-2">
              <div className="flex items-center gap-1 sm:border-r sm:border-white/15 sm:pr-2">
                {(
                  [
                    { id: 'twilight', label: 'Twilight' },
                    { id: 'gallery', label: 'Gallery' },
                    { id: 'noir', label: 'Noir' },
                  ] as const
                ).map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    onClick={() => handleLightingChange(l.id)}
                    className={`min-h-[34px] sm:min-h-[36px] px-2 sm:px-2.5 text-[10px] sm:text-[11px] tracking-[0.12em] sm:tracking-[0.14em] uppercase transition-colors whitespace-nowrap shrink-0 ${
                      lighting === l.id
                        ? 'border border-[#B85C62] bg-[#57282D]/70 text-[#D99A9D]'
                        : 'text-neutral-400 hover:text-[#D99A9D]'
                    }`}
                  >
                    {l.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={decorOnly && onScrollToShop ? onScrollToShop : onSwitchToGrid}
                className="inline-flex min-h-[34px] sm:min-h-[36px] items-center gap-1.5 border border-[#B85C62]/75 bg-[#873D43] px-3 sm:px-4 text-[10px] sm:text-[11px] font-semibold tracking-[0.12em] sm:tracking-[0.14em] uppercase text-white transition-colors hover:bg-[#B85C62] whitespace-nowrap shrink-0"
              >
                {decorOnly ? <ArrowDown className="h-3.5 w-3.5" /> : <Grid className="h-3.5 w-3.5" />}
                <span>{decorOnly ? 'Shop Below' : 'Catalog Grid'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
        </>
      )}
    </section>
  );
};
