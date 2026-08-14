"use client";

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import type {
  Mesh,
  PerspectiveCamera,
  Scene,
  Texture,
  Vector3,
  WebGLRenderer,
} from "three";
import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import {
  battleUnitResolution,
  followFrontOffset,
  frontHasReachedVictoryImpact,
  formationXAtFront,
  HELICOPTER_INITIAL_FIRE_DELAY,
  helicopterFireDelay,
  victoryFrontOffsetAtCamp,
  victoryFrontOffsetBeyondMap,
} from "./battlefieldMotion";
import {
  resolveTreeCandidateCount,
  resolvePreviousTreeTargetCount,
  resolveTreeTargetCount,
  selectOppositeCornerExpandedTreeIndices,
  TREE_CLUSTER_LAYOUT,
  TREE_LAYOUT_SEEDS,
  type TreeCampSide,
} from "./treeLayout";
import { selectRetainedRockIndices } from "./terrainLayout";
import {
  STEALTH_FIGHTER_AIRFRAME,
  STEALTH_FIGHTER_ENGINE_OFFSETS,
  STEALTH_FIGHTER_FIN_CANT_RADIANS,
  STEALTH_FIGHTER_FIN_PROFILE,
  STEALTH_FIGHTER_SPINE,
  STEALTH_FIGHTER_TAILPLANE,
  type FighterPlanformPoint,
} from "./fighterDesign";

export type BattlefieldSceneHandle = {
  resetView: () => void;
  rotateStep: () => void;
};

type BattlefieldWinner = "bull" | "bear" | null;

type BattlefieldSceneProps = {
  assetName: string;
  assetSymbol: string;
  frontOffset: number;
  battleWinner?: BattlefieldWinner;
  battleOutcomeVersion?: number;
  onNukeImpact?: (outcomeVersion: number) => void;
};

type SceneRuntime = {
  camera: PerspectiveCamera;
  controls: OrbitControls;
  defaultPosition: Vector3;
  defaultTarget: Vector3;
  renderer: WebGLRenderer;
  scene: Scene;
  textures: Texture[];
};

const MAP_WIDTH = 45;
const ORIGINAL_MAP_DEPTH = 16.25;
const MAP_DEPTH = ORIGINAL_MAP_DEPTH * 1.275 * 1.15 * 1.125;
const MAP_Z_SCALE = MAP_DEPTH / ORIGINAL_MAP_DEPTH;
const SLAB_BOTTOM = -1.9;
const scaleMapZ = (z: number) => z * MAP_Z_SCALE;
const FRONT_X = -5.3;

function battleFrontX(z: number, offset = 0) {
  const normalizedZ = z / MAP_Z_SCALE;
  return FRONT_X + offset + Math.sin(normalizedZ * 0.45) * 0.32 + Math.sin(normalizedZ * 1.08) * 0.055;
}

const PONDS = [
  { x: -14.85, z: scaleMapZ(4.65), radiusX: 2.8, radiusZ: 1.5, rotation: -0.16 },
  { x: 13.85, z: scaleMapZ(-4.4), radiusX: 2.68, radiusZ: 1.43, rotation: 0.18 },
] as const;

const CAMPS = {
  bear: { x: -18.15, z: scaleMapZ(-5.85), rotation: 0 },
  bull: { x: 18.15, z: scaleMapZ(5.85), rotation: Math.PI },
} as const;
const CAMP_HALF_WIDTH = 3.75;
const VICTORY_MAP_CLEARANCE = 0.9;
const VICTORY_FRONT_SWEEP_DURATION = 3.2;

function smoothstep(edge0: number, edge1: number, value: number) {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function hill(x: number, z: number, centerX: number, centerZ: number, radius: number, height: number) {
  const distanceSquared = (x - centerX) ** 2 + (z - centerZ) ** 2;
  return Math.exp(-distanceSquared / (radius * radius)) * height;
}

function baseTerrainHeight(x: number, z: number) {
  const normalizedZ = z / MAP_Z_SCALE;
  const rolling =
    Math.sin(x * 0.39 + normalizedZ * 0.12) * 0.16 +
    Math.sin(normalizedZ * 0.82 - x * 0.08) * 0.2 +
    Math.cos(x * 0.19 + normalizedZ * 0.67) * 0.1 +
    Math.sin((x + normalizedZ) * 1.15) * 0.035;

  return (
    rolling +
    hill(x, z, -14.2, scaleMapZ(-3.2), 5.9, 0.5) +
    hill(x, z, -5.2, scaleMapZ(4.1), 4.2, 0.28) +
    hill(x, z, 4.1, scaleMapZ(-3.2), 6.3, 0.44) +
    hill(x, z, 14.1, scaleMapZ(3.1), 5.1, 0.4) -
    hill(x, z, 9.4, scaleMapZ(-4.1), 3.2, 0.23) +
    hill(x, z, -19.1, scaleMapZ(1.55), 3.45, 0.48) +
    hill(x, z, -11.4, scaleMapZ(-6.3), 4.1, 0.4) +
    hill(x, z, -8.9, scaleMapZ(6.45), 3.25, 0.31) +
    hill(x, z, 19.15, scaleMapZ(-1.8), 3.65, 0.46) +
    hill(x, z, 8.7, scaleMapZ(6.55), 4.25, 0.39) +
    hill(x, z, 8.1, scaleMapZ(-6.45), 3.5, 0.33)
  );
}

function pondDistance(x: number, z: number, pond: (typeof PONDS)[number]) {
  const cos = Math.cos(-pond.rotation);
  const sin = Math.sin(-pond.rotation);
  const offsetX = x - pond.x;
  const offsetZ = z - pond.z;
  const localX = offsetX * cos - offsetZ * sin;
  const localZ = offsetX * sin + offsetZ * cos;
  return Math.sqrt((localX / pond.radiusX) ** 2 + (localZ / pond.radiusZ) ** 2);
}

function terrainHeight(x: number, z: number) {
  let height = baseTerrainHeight(x, z);
  PONDS.forEach((pond) => {
    const distance = pondDistance(x, z, pond);
    if (distance < 1.22) {
      height -= (1 - smoothstep(0.68, 1.22, distance)) * 0.5;
    }
    if (distance < 1.12) {
      const waterLevel = baseTerrainHeight(pond.x, pond.z) - 0.235;
      const floorDepth = 0.025 + (1 - smoothstep(0.18, 1.12, distance)) * 0.115;
      height = Math.min(height, waterLevel - floorDepth);
    }
  });
  return height;
}

function mainRoadZ(x: number) {
  return 0.16 + Math.sin((x + 5) * 0.18) * 0.42 + Math.sin(x * 0.54) * 0.1;
}

function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function defaultCameraDistance(aspect: number) {
  if (aspect < 0.65) return 68;
  if (aspect < 1) return 57;
  if (aspect < 1.35) return 50;
  return 46.5;
}

const BattlefieldScene = forwardRef<BattlefieldSceneHandle, BattlefieldSceneProps>(function BattlefieldScene(
  {
    assetName,
    assetSymbol,
    frontOffset,
    battleWinner = null,
    battleOutcomeVersion = 0,
    onNukeImpact,
  },
  ref,
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const runtimeRef = useRef<SceneRuntime | null>(null);
  const hasInteractedRef = useRef(false);
  const frontOffsetRef = useRef(frontOffset);
  const battleWinnerRef = useRef<BattlefieldWinner>(battleWinner);
  const battleOutcomeVersionRef = useRef(battleOutcomeVersion);
  const onNukeImpactRef = useRef(onNukeImpact);
  const [sceneState, setSceneState] = useState<"loading" | "ready" | "error">("loading");
  const [orbiting, setOrbiting] = useState(false);

  useEffect(() => {
    frontOffsetRef.current = frontOffset;
  }, [frontOffset]);

  useEffect(() => {
    battleWinnerRef.current = battleWinner;
  }, [battleWinner]);

  useEffect(() => {
    battleOutcomeVersionRef.current = battleOutcomeVersion;
  }, [battleOutcomeVersion]);

  useEffect(() => {
    onNukeImpactRef.current = onNukeImpact;
  }, [onNukeImpact]);

  useImperativeHandle(ref, () => ({
    resetView() {
      const runtime = runtimeRef.current;
      if (!runtime) return;
      runtime.camera.position.copy(runtime.defaultPosition);
      runtime.controls.target.copy(runtime.defaultTarget);
      runtime.camera.lookAt(runtime.defaultTarget);
      runtime.controls.update();
      hasInteractedRef.current = false;
    },
    rotateStep() {
      const runtime = runtimeRef.current;
      if (!runtime) return;
      const offset = runtime.camera.position.clone().sub(runtime.controls.target);
      offset.applyAxisAngle(runtime.camera.up, Math.PI / 7);
      runtime.camera.position.copy(runtime.controls.target).add(offset);
      runtime.camera.lookAt(runtime.controls.target);
      runtime.controls.update();
      hasInteractedRef.current = true;
    },
  }));

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;

    let disposed = false;
    let resizeObserver: ResizeObserver | null = null;

    const startScene = async () => {
      try {
        const THREE = await import("three");
        const { OrbitControls } = await import("three/examples/jsm/controls/OrbitControls.js");
        if (disposed) return;

        const scene = new THREE.Scene();
        const generatedTextures: Texture[] = [];
        scene.background = new THREE.Color(0x1d281a);
        scene.fog = new THREE.FogExp2(0x1d281a, 0.008);

        const camera = new THREE.PerspectiveCamera(33, 1, 0.1, 120);
        const defaultTarget = new THREE.Vector3(0, -0.2, 0);
        const defaultPosition = new THREE.Vector3();

        const renderer = new THREE.WebGLRenderer({
          canvas,
          antialias: true,
          alpha: false,
          powerPreference: "high-performance",
        });
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.03;
        renderer.shadowMap.enabled = false;

        const controls = new OrbitControls(camera, canvas);
        controls.enableDamping = true;
        controls.dampingFactor = 0.075;
        controls.enablePan = true;
        controls.panSpeed = 1.35;
        controls.screenSpacePanning = false;
        controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
        controls.mouseButtons.MIDDLE = THREE.MOUSE.DOLLY;
        controls.mouseButtons.RIGHT = THREE.MOUSE.PAN;
        controls.touches.ONE = THREE.TOUCH.ROTATE;
        controls.touches.TWO = THREE.TOUCH.DOLLY_PAN;
        controls.rotateSpeed = 1.55;
        controls.zoomSpeed = 1.15;
        controls.minDistance = 25;
        controls.maxDistance = 80;
        controls.minPolarAngle = THREE.MathUtils.degToRad(32);
        controls.maxPolarAngle = THREE.MathUtils.degToRad(77);
        controls.target.copy(defaultTarget);

        const clampCameraPan = () => {
          const clampedX = THREE.MathUtils.clamp(
            controls.target.x,
            -MAP_WIDTH * 0.42,
            MAP_WIDTH * 0.42,
          );
          const clampedY = THREE.MathUtils.clamp(controls.target.y, -0.75, 2.6);
          const clampedZ = THREE.MathUtils.clamp(
            controls.target.z,
            -MAP_DEPTH * 0.42,
            MAP_DEPTH * 0.42,
          );
          const correctionX = clampedX - controls.target.x;
          const correctionY = clampedY - controls.target.y;
          const correctionZ = clampedZ - controls.target.z;
          if (Math.abs(correctionX) + Math.abs(correctionY) + Math.abs(correctionZ) < 0.0001) return;
          controls.target.set(clampedX, clampedY, clampedZ);
          camera.position.x += correctionX;
          camera.position.y += correctionY;
          camera.position.z += correctionZ;
        };

        const ambient = new THREE.HemisphereLight(0xb8c8a5, 0x111a10, 2.1);
        scene.add(ambient);

        const keyLight = new THREE.DirectionalLight(0xeeeeda, 2.25);
        keyLight.position.set(0, 24, 1.5);
        keyLight.castShadow = false;
        scene.add(keyLight);

        const fillLight = new THREE.AmbientLight(0x60745c, 0.52);
        scene.add(fillLight);

        const topGeometry = new THREE.PlaneGeometry(MAP_WIDTH, MAP_DEPTH, 270, 158);
        topGeometry.rotateX(-Math.PI / 2);
        const positions = topGeometry.getAttribute("position") as InstanceType<typeof THREE.BufferAttribute>;
        const terrainFrontOffset = { value: frontOffsetRef.current };
        const terrainBearColor = { value: new THREE.Color(0xb87956) };
        const terrainBullColor = { value: new THREE.Color(0x78c35a) };
        const terrainBearFrontColor = { value: new THREE.Color(0xc2815a) };
        const terrainBullFrontColor = { value: new THREE.Color(0x81ca61) };
        const battleFrontGreenColor = { value: new THREE.Color(0x3f5828) };
        const battleFrontWhiteColor = { value: new THREE.Color(0xf1f2e8) };
        const terrainSandDryColor = { value: new THREE.Color(0xa59a6b) };
        const terrainSandWetColor = { value: new THREE.Color(0x746c4b) };

        for (let index = 0; index < positions.count; index += 1) {
          const x = positions.getX(index);
          const z = positions.getZ(index);
          const y = terrainHeight(x, z);
          positions.setY(index, y);
        }

        positions.needsUpdate = true;
        topGeometry.computeVertexNormals();

        const topMaterial = new THREE.MeshStandardMaterial({
          roughness: 0.96,
          metalness: 0,
          flatShading: false,
        });
        topMaterial.onBeforeCompile = (shader) => {
          shader.uniforms.uTerrainFrontOffset = terrainFrontOffset;
          shader.uniforms.uTerrainBearColor = terrainBearColor;
          shader.uniforms.uTerrainBullColor = terrainBullColor;
          shader.uniforms.uTerrainBearFrontColor = terrainBearFrontColor;
          shader.uniforms.uTerrainBullFrontColor = terrainBullFrontColor;
          shader.uniforms.uBattleFrontGreenColor = battleFrontGreenColor;
          shader.uniforms.uBattleFrontWhiteColor = battleFrontWhiteColor;
          shader.uniforms.uTerrainSandDryColor = terrainSandDryColor;
          shader.uniforms.uTerrainSandWetColor = terrainSandWetColor;
          shader.vertexShader = shader.vertexShader
            .replace(
              "#include <common>",
              "#include <common>\nvarying vec3 vTerrainPosition;",
            )
            .replace(
              "#include <begin_vertex>",
              "#include <begin_vertex>\nvTerrainPosition = position;",
            );
          shader.fragmentShader = shader.fragmentShader
            .replace(
              "#include <common>",
              `#include <common>
uniform float uTerrainFrontOffset;
uniform vec3 uTerrainBearColor;
uniform vec3 uTerrainBullColor;
uniform vec3 uTerrainBearFrontColor;
uniform vec3 uTerrainBullFrontColor;
uniform vec3 uBattleFrontGreenColor;
uniform vec3 uBattleFrontWhiteColor;
uniform vec3 uTerrainSandDryColor;
uniform vec3 uTerrainSandWetColor;
varying vec3 vTerrainPosition;

float terrainFrontX(float z) {
  float normalizedZ = z / ${MAP_Z_SCALE.toFixed(4)};
  return ${FRONT_X.toFixed(4)} + uTerrainFrontOffset + sin(normalizedZ * 0.45) * 0.32 + sin(normalizedZ * 1.08) * 0.055;
}

float terrainPondDistance(
  vec2 position,
  vec2 center,
  vec2 radii,
  float rotation
) {
  float pondCos = cos(-rotation);
  float pondSin = sin(-rotation);
  vec2 pondOffset = position - center;
  vec2 pondLocal = vec2(
    pondOffset.x * pondCos - pondOffset.y * pondSin,
    pondOffset.x * pondSin + pondOffset.y * pondCos
  );
  return length(pondLocal / radii);
}`,
            )
            .replace(
              "#include <color_fragment>",
              `#include <color_fragment>
float terrainSignedFrontDistance = vTerrainPosition.x - terrainFrontX(vTerrainPosition.z);
float terrainTerritoryMix = smoothstep(-0.03, 0.03, terrainSignedFrontDistance);
float terrainFrontZoneStrength = 1.0 - smoothstep(0.18, 1.4, abs(terrainSignedFrontDistance));
vec3 terrainColor = mix(uTerrainBearColor, uTerrainBullColor, terrainTerritoryMix);
vec3 terrainFrontColor = terrainSignedFrontDistance < 0.0
  ? uTerrainBearFrontColor
  : uTerrainBullFrontColor;
terrainColor = mix(terrainColor, terrainFrontColor, terrainFrontZoneStrength * 0.26);
float terrainVariation =
  sin(vTerrainPosition.x * 1.51) * cos(vTerrainPosition.z * 1.37) * 0.003 +
  sin(vTerrainPosition.x * 0.61) * cos(vTerrainPosition.z * 0.79) * 0.002 +
  vTerrainPosition.y * 0.0035;
terrainVariation = clamp(terrainVariation, -0.008, 0.008);
diffuseColor.rgb *= terrainColor * (1.0 + terrainVariation);
float terrainPondDistanceA = terrainPondDistance(
  vTerrainPosition.xz,
  vec2(${PONDS[0].x.toFixed(4)}, ${PONDS[0].z.toFixed(4)}),
  vec2(${PONDS[0].radiusX.toFixed(4)}, ${PONDS[0].radiusZ.toFixed(4)}),
  ${PONDS[0].rotation.toFixed(4)}
);
float terrainPondDistanceB = terrainPondDistance(
  vTerrainPosition.xz,
  vec2(${PONDS[1].x.toFixed(4)}, ${PONDS[1].z.toFixed(4)}),
  vec2(${PONDS[1].radiusX.toFixed(4)}, ${PONDS[1].radiusZ.toFixed(4)}),
  ${PONDS[1].rotation.toFixed(4)}
);
float terrainShoreDistance = min(terrainPondDistanceA, terrainPondDistanceB);
float terrainShoreInnerMask = smoothstep(0.67, 0.78, terrainShoreDistance);
float terrainShoreOuterMask = 1.0 - smoothstep(1.12, 1.28, terrainShoreDistance);
float terrainShoreMask = terrainShoreInnerMask * terrainShoreOuterMask;
float terrainWetSand = 1.0 - smoothstep(0.78, 1.00, terrainShoreDistance);
float terrainSandGrain =
  0.97 +
  sin(vTerrainPosition.x * 7.7 + vTerrainPosition.z * 4.9) * 0.025 +
  cos(vTerrainPosition.x * 12.1 - vTerrainPosition.z * 8.3) * 0.015;
vec3 terrainSandColor = mix(
  uTerrainSandDryColor,
  uTerrainSandWetColor,
  terrainWetSand
) * terrainSandGrain;
diffuseColor.rgb = mix(diffuseColor.rgb, terrainSandColor, terrainShoreMask * 0.98);
float terrainFrontSlope =
  (
    cos((vTerrainPosition.z / ${MAP_Z_SCALE.toFixed(4)}) * 0.45) * 0.144 +
    cos((vTerrainPosition.z / ${MAP_Z_SCALE.toFixed(4)}) * 1.08) * 0.0594
  ) / ${MAP_Z_SCALE.toFixed(4)};
float terrainFrontDistance =
  abs(terrainSignedFrontDistance) / sqrt(1.0 + terrainFrontSlope * terrainFrontSlope);
float terrainFrontAntialias = max(fwidth(terrainFrontDistance) * 1.1, 0.0015);
float terrainGreenLine = 1.0 - smoothstep(
  0.155 - terrainFrontAntialias,
  0.155 + terrainFrontAntialias,
  terrainFrontDistance
);
float terrainWhiteLine = 1.0 - smoothstep(
  0.035 - terrainFrontAntialias,
  0.035 + terrainFrontAntialias,
  terrainFrontDistance
);
diffuseColor.rgb = mix(diffuseColor.rgb, uBattleFrontGreenColor, terrainGreenLine);
diffuseColor.rgb = mix(diffuseColor.rgb, uBattleFrontWhiteColor, terrainWhiteLine);`,
            );
        };
        topMaterial.customProgramCacheKey = () => "iotx-terrain-front-painted-v3";

        const applyBattleFrontOverlay = (
          material: InstanceType<typeof THREE.MeshStandardMaterial>,
        ) => {
          material.onBeforeCompile = (shader) => {
            shader.uniforms.uSurfaceFrontOffset = terrainFrontOffset;
            shader.uniforms.uSurfaceFrontGreenColor = battleFrontGreenColor;
            shader.uniforms.uSurfaceFrontWhiteColor = battleFrontWhiteColor;
            shader.vertexShader = shader.vertexShader
              .replace(
                "#include <common>",
                "#include <common>\nvarying vec3 vFrontSurfacePosition;",
              )
              .replace(
                "#include <begin_vertex>",
                `#include <begin_vertex>
vec4 frontSurfacePosition = vec4(position, 1.0);
#ifdef USE_INSTANCING
  frontSurfacePosition = instanceMatrix * frontSurfacePosition;
#endif
vFrontSurfacePosition = (modelMatrix * frontSurfacePosition).xyz;`,
              );
            shader.fragmentShader = shader.fragmentShader
              .replace(
                "#include <common>",
                `#include <common>
uniform float uSurfaceFrontOffset;
uniform vec3 uSurfaceFrontGreenColor;
uniform vec3 uSurfaceFrontWhiteColor;
varying vec3 vFrontSurfacePosition;

float surfaceFrontX(float z) {
  float normalizedZ = z / ${MAP_Z_SCALE.toFixed(4)};
  return ${FRONT_X.toFixed(4)} + uSurfaceFrontOffset + sin(normalizedZ * 0.45) * 0.32 + sin(normalizedZ * 1.08) * 0.055;
}`,
              )
              .replace(
                "#include <color_fragment>",
                `#include <color_fragment>
float surfaceSignedFrontDistance =
  vFrontSurfacePosition.x - surfaceFrontX(vFrontSurfacePosition.z);
float surfaceFrontSlope =
  (
    cos((vFrontSurfacePosition.z / ${MAP_Z_SCALE.toFixed(4)}) * 0.45) * 0.144 +
    cos((vFrontSurfacePosition.z / ${MAP_Z_SCALE.toFixed(4)}) * 1.08) * 0.0594
  ) / ${MAP_Z_SCALE.toFixed(4)};
float surfaceFrontDistance =
  abs(surfaceSignedFrontDistance) / sqrt(1.0 + surfaceFrontSlope * surfaceFrontSlope);
float surfaceFrontAntialias = max(fwidth(surfaceFrontDistance) * 1.1, 0.0015);
float surfaceGreenLine = 1.0 - smoothstep(
  0.155 - surfaceFrontAntialias,
  0.155 + surfaceFrontAntialias,
  surfaceFrontDistance
);
float surfaceWhiteLine = 1.0 - smoothstep(
  0.035 - surfaceFrontAntialias,
  0.035 + surfaceFrontAntialias,
  surfaceFrontDistance
);
diffuseColor.rgb = mix(diffuseColor.rgb, uSurfaceFrontGreenColor, surfaceGreenLine);
diffuseColor.rgb = mix(diffuseColor.rgb, uSurfaceFrontWhiteColor, surfaceWhiteLine);`,
              );
          };
          material.customProgramCacheKey = () => "iotx-painted-front-surface-v1";
        };

        const detailCanvas = document.createElement("canvas");
        detailCanvas.width = 1440;
        detailCanvas.height = 860;
        const detailContext = detailCanvas.getContext("2d", { alpha: false });
        if (detailContext) {
          const createNoiseGrid = (columns: number, rows: number, seed: number) => {
            const noiseRandom = seededRandom(seed);
            const values = new Float32Array(columns * rows);
            for (let index = 0; index < values.length; index += 1) {
              values[index] = noiseRandom();
            }
            return { columns, rows, values };
          };
          const sampleNoise = (
            grid: ReturnType<typeof createNoiseGrid>,
            u: number,
            v: number,
          ) => {
            const wrappedU = ((u % 1) + 1) % 1;
            const wrappedV = ((v % 1) + 1) % 1;
            const gridX = wrappedU * grid.columns;
            const gridY = wrappedV * grid.rows;
            const x0 = Math.floor(gridX) % grid.columns;
            const y0 = Math.floor(gridY) % grid.rows;
            const x1 = (x0 + 1) % grid.columns;
            const y1 = (y0 + 1) % grid.rows;
            const fractionX = gridX - Math.floor(gridX);
            const fractionY = gridY - Math.floor(gridY);
            const blendX = fractionX * fractionX * (3 - 2 * fractionX);
            const blendY = fractionY * fractionY * (3 - 2 * fractionY);
            const topLeft = grid.values[y0 * grid.columns + x0];
            const topRight = grid.values[y0 * grid.columns + x1];
            const bottomLeft = grid.values[y1 * grid.columns + x0];
            const bottomRight = grid.values[y1 * grid.columns + x1];
            const top = topLeft + (topRight - topLeft) * blendX;
            const bottom = bottomLeft + (bottomRight - bottomLeft) * blendX;
            return top + (bottom - top) * blendY;
          };

          const broadNoise = createNoiseGrid(11, 7, 0x72a19d);
          const patchNoise = createNoiseGrid(36, 23, 0x31c4e7);
          const tuftNoise = createNoiseGrid(108, 65, 0xa85f21);
          const grainNoise = createNoiseGrid(288, 172, 0x4d39b2);
          const image = detailContext.createImageData(detailCanvas.width, detailCanvas.height);
          for (let y = 0; y < detailCanvas.height; y += 1) {
            for (let x = 0; x < detailCanvas.width; x += 1) {
              const pixelIndex = (y * detailCanvas.width + x) * 4;
              const u = x / detailCanvas.width;
              const v = y / detailCanvas.height;
              const broad = sampleNoise(broadNoise, u, v);
              const warpX = (sampleNoise(broadNoise, u + 0.37, v + 0.19) - 0.5) * 0.045;
              const warpY = (sampleNoise(broadNoise, u + 0.11, v + 0.61) - 0.5) * 0.065;
              const patches = sampleNoise(patchNoise, u + warpX, v + warpY);
              const tufts = sampleNoise(
                tuftNoise,
                u + warpX * 0.45,
                v + warpY * 0.45,
              );
              const grain = sampleNoise(grainNoise, u, v);
              const organicVariation =
                (broad - 0.5) * 0.5 +
                (patches - 0.5) * 0.31 +
                (tufts - 0.5) * 0.14 +
                (grain - 0.5) * 0.05;
              const sparseFleck = grain > 0.82 ? -(grain - 0.82) * 5 : 0;
              const tone = Math.round(
                Math.min(238, Math.max(206, 222 + organicVariation * 28 + sparseFleck)),
              );
              image.data[pixelIndex] = tone;
              image.data[pixelIndex + 1] = Math.min(255, tone + 2);
              image.data[pixelIndex + 2] = Math.max(0, tone - 1);
              image.data[pixelIndex + 3] = 255;
            }
          }
          detailContext.putImageData(image, 0, 0);
          const detailTexture = new THREE.CanvasTexture(detailCanvas);
          detailTexture.colorSpace = THREE.SRGBColorSpace;
          detailTexture.wrapS = THREE.ClampToEdgeWrapping;
          detailTexture.wrapT = THREE.ClampToEdgeWrapping;
          detailTexture.repeat.set(1, 1);
          detailTexture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
          detailTexture.minFilter = THREE.LinearMipmapLinearFilter;
          detailTexture.magFilter = THREE.LinearFilter;
          topMaterial.map = detailTexture;
          topMaterial.needsUpdate = true;
          generatedTextures.push(detailTexture);
        }
        const terrain = new THREE.Mesh(topGeometry, topMaterial);
        terrain.receiveShadow = true;
        terrain.castShadow = false;
        scene.add(terrain);

        const createRibbon = (
          path: Array<[number, number]>,
          width: number,
          color: number,
          heightOffset: number,
          roughness = 0.92,
        ) => {
          const ribbonPositions: number[] = [];
          const ribbonIndices: number[] = [];

          path.forEach(([x, z], index) => {
            const previous = path[Math.max(index - 1, 0)];
            const next = path[Math.min(index + 1, path.length - 1)];
            const tangentX = next[0] - previous[0];
            const tangentZ = next[1] - previous[1];
            const tangentLength = Math.hypot(tangentX, tangentZ) || 1;
            const sideX = -tangentZ / tangentLength;
            const sideZ = tangentX / tangentLength;
            const halfWidth = width / 2;
            const leftX = x + sideX * halfWidth;
            const leftZ = z + sideZ * halfWidth;
            const rightX = x - sideX * halfWidth;
            const rightZ = z - sideZ * halfWidth;
            ribbonPositions.push(
              leftX,
              terrainHeight(leftX, leftZ) + heightOffset,
              leftZ,
              rightX,
              terrainHeight(rightX, rightZ) + heightOffset,
              rightZ,
            );
          });

          for (let index = 0; index < path.length - 1; index += 1) {
            const leftA = index * 2;
            const rightA = leftA + 1;
            const leftB = leftA + 2;
            const rightB = leftA + 3;
            ribbonIndices.push(leftA, rightA, leftB, rightA, rightB, leftB);
          }

          const geometry = new THREE.BufferGeometry();
          geometry.setAttribute("position", new THREE.Float32BufferAttribute(ribbonPositions, 3));
          geometry.setIndex(ribbonIndices);
          geometry.computeVertexNormals();
          const material = new THREE.MeshStandardMaterial({
            color,
            roughness,
            metalness: 0,
            side: THREE.DoubleSide,
          });
          applyBattleFrontOverlay(material);
          const ribbon = new THREE.Mesh(geometry, material);
          ribbon.receiveShadow = true;
          ribbon.castShadow = false;
          scene.add(ribbon);
          return ribbon;
        };

        const mainRoadSegments = 180;
        const mainRoad = Array.from({ length: mainRoadSegments + 1 }, (_, index) => {
          const x = -MAP_WIDTH / 2 + (index / mainRoadSegments) * MAP_WIDTH;
          return [x, mainRoadZ(x)] as [number, number];
        });
        createRibbon(mainRoad, 1.28, 0x8f8a72, 0.028);
        createRibbon(mainRoad, 0.94, 0x353a30, 0.05, 0.8);

        const dashGeometry = new THREE.BoxGeometry(0.62, 0.025, 0.045);
        const dashMaterial = new THREE.MeshStandardMaterial({
          color: 0xc8c7aa,
          roughness: 0.72,
        });
        applyBattleFrontOverlay(dashMaterial);
        const dashIndices = Array.from(
          { length: Math.ceil(mainRoad.length / 6) },
          (_, index) => 5 + index * 6,
        )
          .filter((index) => index < mainRoad.length - 1);
        const dashMesh = new THREE.InstancedMesh(dashGeometry, dashMaterial, dashIndices.length);
        const roadDummy = new THREE.Object3D();
        dashIndices.forEach((pathIndex, instanceIndex) => {
          const [x, z] = mainRoad[pathIndex];
          const [nextX, nextZ] = mainRoad[Math.min(pathIndex + 1, mainRoad.length - 1)];
          roadDummy.position.set(x, terrainHeight(x, z) + 0.09, z);
          roadDummy.rotation.set(0, -Math.atan2(nextZ - z, nextX - x), 0);
          roadDummy.scale.set(1, 1, 1);
          roadDummy.updateMatrix();
          dashMesh.setMatrixAt(instanceIndex, roadDummy.matrix);
        });
        dashMesh.instanceMatrix.needsUpdate = true;
        dashMesh.receiveShadow = true;
        scene.add(dashMesh);

        let renderedFrontOffset = frontOffsetRef.current;
        let processedBattleOutcomeVersion = 0;
        let victoryFrontSweep: {
          startedAt: number;
          startOffset: number;
          targetOffset: number;
        } | null = null;
        let pendingNuke: {
          losingSide: BattleSide;
          winningSide: BattleSide;
          impactOffset: number;
          outcomeVersion: number;
        } | null = null;
        const FRONT_MIN_VISIBLE_MARGIN = 0.22;
        const MAX_FRONT_OFFSET_SPEED = 5.4;

        const waterMeshes: Mesh[] = [];
        PONDS.forEach((pond, pondIndex) => {
          const segments = 160;
          const waterPositions: number[] = [0, 0, 0];
          const waterColors: number[] = [];
          const waterIndices: number[] = [];
          const shorePositions: number[] = [];
          const shoreColors: number[] = [];
          const shoreIndices: number[] = [];
          const waterRingScales = [0.22, 0.44, 0.66, 0.86];
          const shoreRingScales = [0.8, 0.84, 0.89, 0.96, 1.04, 1.12];
          const waterLevel = baseTerrainHeight(pond.x, pond.z) - 0.235;
          const drySandColor = new THREE.Color(0xa59a6b);
          const wetSandColor = new THREE.Color(0x746c4b);
          const deepWaterColor = new THREE.Color(pondIndex === 0 ? 0x062f4b : 0x052b45);
          const midWaterColor = new THREE.Color(pondIndex === 0 ? 0x17677d : 0x155d75);
          const shallowWaterColor = new THREE.Color(pondIndex === 0 ? 0x4a9aa4 : 0x408c99);
          waterColors.push(deepWaterColor.r, deepWaterColor.g, deepWaterColor.b);

          for (let index = 0; index <= segments; index += 1) {
            const angle = (index / segments) * Math.PI * 2;
            const irregularity = 1 + Math.sin(angle * 3 + pondIndex) * 0.055 + Math.cos(angle * 5 - pondIndex) * 0.035;
            const cos = Math.cos(angle);
            const sin = Math.sin(angle);
            const rotateCos = Math.cos(pond.rotation);
            const rotateSin = Math.sin(pond.rotation);

            const makePoint = (scale: number) => {
              const localX = cos * pond.radiusX * scale * irregularity;
              const localZ = sin * pond.radiusZ * scale * irregularity;
              return [
                pond.x + localX * rotateCos - localZ * rotateSin,
                pond.z + localX * rotateSin + localZ * rotateCos,
              ] as const;
            };

            waterRingScales.forEach((scale) => {
              const waterPoint = makePoint(scale);
              waterPositions.push(waterPoint[0] - pond.x, 0, waterPoint[1] - pond.z);
              const radialMix = smoothstep(0.2, 0.86, scale);
              const shorelineVariation =
                Math.sin(angle * 3 + pondIndex * 0.8) * 0.045 * smoothstep(0.48, 0.86, scale);
              const colorMix = THREE.MathUtils.clamp(radialMix + shorelineVariation, 0, 1);
              const waterColor = colorMix < 0.58
                ? deepWaterColor.clone().lerp(midWaterColor, colorMix / 0.58)
                : midWaterColor.clone().lerp(shallowWaterColor, (colorMix - 0.58) / 0.42);
              waterColors.push(waterColor.r, waterColor.g, waterColor.b);
            });

            shoreRingScales.forEach((scale) => {
              const shorePoint = makePoint(scale);
              const shoreProgress = smoothstep(0.8, 1.12, scale);
              const shorelineRise = smoothstep(0.8, 0.92, scale);
              const terrainY = terrainHeight(shorePoint[0], shorePoint[1]);
              const surfaceLift = 0.032 * (1 - shoreProgress) + 0.006;
              const waterTransitionY = waterLevel - 0.018 + shorelineRise * 0.03;
              shorePositions.push(
                shorePoint[0],
                Math.max(terrainY + surfaceLift, waterTransitionY),
                shorePoint[1],
              );
              const wetness = 1 - smoothstep(0.82, 1.01, scale);
              const colorVariation =
                0.97 + Math.sin(angle * 11 + pondIndex * 0.7) * 0.025 + Math.cos(angle * 7 - pondIndex) * 0.015;
              const shoreColor = drySandColor
                .clone()
                .lerp(wetSandColor, wetness * 0.82)
                .multiplyScalar(colorVariation);
              shoreColors.push(shoreColor.r, shoreColor.g, shoreColor.b);
            });
          }

          for (let index = 0; index < segments; index += 1) {
            const waterRingCount = waterRingScales.length;
            const waterStart = 1 + index * waterRingCount;
            const waterNextStart = 1 + (index + 1) * waterRingCount;
            waterIndices.push(0, waterStart, waterNextStart);
            for (let ringIndex = 0; ringIndex < waterRingCount - 1; ringIndex += 1) {
              const innerA = waterStart + ringIndex;
              const outerA = innerA + 1;
              const innerB = waterNextStart + ringIndex;
              const outerB = innerB + 1;
              waterIndices.push(innerA, outerA, innerB, outerA, outerB, innerB);
            }
            for (let ringIndex = 0; ringIndex < shoreRingScales.length - 1; ringIndex += 1) {
              const innerA = index * shoreRingScales.length + ringIndex;
              const outerA = innerA + 1;
              const innerB = (index + 1) * shoreRingScales.length + ringIndex;
              const outerB = innerB + 1;
              shoreIndices.push(innerA, outerA, innerB, outerA, outerB, innerB);
            }
          }

          const shoreGeometry = new THREE.BufferGeometry();
          shoreGeometry.setAttribute("position", new THREE.Float32BufferAttribute(shorePositions, 3));
          shoreGeometry.setAttribute("color", new THREE.Float32BufferAttribute(shoreColors, 3));
          shoreGeometry.setIndex(shoreIndices);
          shoreGeometry.computeVertexNormals();
          const shoreMaterial = new THREE.MeshStandardMaterial({
            color: 0xffffff,
            vertexColors: true,
            roughness: 0.98,
            side: THREE.DoubleSide,
            polygonOffset: true,
            polygonOffsetFactor: -0.45,
            polygonOffsetUnits: -1,
          });
          const shore = new THREE.Mesh(shoreGeometry, shoreMaterial);
          shore.receiveShadow = true;
          shore.renderOrder = 1;
          scene.add(shore);

          const waterGeometry = new THREE.BufferGeometry();
          waterGeometry.setAttribute("position", new THREE.Float32BufferAttribute(waterPositions, 3));
          waterGeometry.setAttribute("color", new THREE.Float32BufferAttribute(waterColors, 3));
          waterGeometry.setIndex(waterIndices);
          waterGeometry.computeVertexNormals();
          const lakebedGeometry = waterGeometry.clone();
          const lakebedMaterial = new THREE.MeshStandardMaterial({
            color: pondIndex === 1 ? 0x4f513d : 0x5a4f3d,
            roughness: 1,
            metalness: 0,
            side: THREE.DoubleSide,
          });
          const lakebed = new THREE.Mesh(lakebedGeometry, lakebedMaterial);
          lakebed.position.set(pond.x, waterLevel - 0.018, pond.z);
          lakebed.receiveShadow = false;
          scene.add(lakebed);

          const waterMaterial = new THREE.MeshStandardMaterial({
            color: 0xffffff,
            vertexColors: true,
            emissive: 0x0d2528,
            emissiveIntensity: 0.32,
            roughness: 0.24,
            metalness: 0.08,
            transparent: true,
            opacity: 0.93,
            depthWrite: false,
            side: THREE.DoubleSide,
          });
          const water = new THREE.Mesh(waterGeometry, waterMaterial);
          water.position.set(pond.x, waterLevel, pond.z);
          water.renderOrder = 3;
          water.receiveShadow = false;
          water.userData.baseY = waterLevel;
          water.userData.phase = pondIndex * 1.7;
          waterMeshes.push(water);
          scene.add(water);
        });

        const clearOfCampAndApproach = (x: number, z: number, padding = 0) =>
          Object.values(CAMPS).every((camp) => {
            const offsetX = x - camp.x;
            const offsetZ = z - camp.z;
            const rotationCos = Math.cos(camp.rotation);
            const rotationSin = Math.sin(camp.rotation);
            const localX = offsetX * rotationCos - offsetZ * rotationSin;
            const localZ = offsetX * rotationSin + offsetZ * rotationCos;
            const outsideCamp = offsetX ** 2 + offsetZ ** 2 > (4.45 + padding) ** 2;
            const outsideApproach = !(
              localX > 1.35 - padding &&
              Math.abs(localZ) < 1.55 + padding
            );
            return outsideCamp && outsideApproach;
          });

        const treeNoise = (x: number, z: number, seed = 0) => {
          const value = Math.sin(x * 12.9898 + z * 78.233 + seed * 37.719) * 43758.5453123;
          return value - Math.floor(value);
        };
        const treeSides: readonly TreeCampSide[] = ["bear", "bull"];
        const treeClusters = TREE_CLUSTER_LAYOUT.map((cluster) => ({
          ...cluster,
          z: scaleMapZ(cluster.z),
        }));
        const treeClustersBySide = {
          bear: treeClusters.filter((cluster) => cluster.side === "bear"),
          bull: treeClusters.filter((cluster) => cluster.side === "bull"),
        };
        const clusterRandomBySide = {
          bear: seededRandom(TREE_LAYOUT_SEEDS.cluster.bear),
          bull: seededRandom(TREE_LAYOUT_SEEDS.cluster.bull),
        };
        const treePoints: Array<{ x: number; z: number; scale: number; rotation: number; colorShift: number }> = [];

        const canPlaceTree = (
          x: number,
          z: number,
          minDistance: number,
          frontPadding: number,
          roadPadding: number,
          pondPadding: number,
          campPadding = 0,
        ) => {
          const insideMap = Math.abs(x) < MAP_WIDTH / 2 - 0.55 && Math.abs(z) < MAP_DEPTH / 2 - 0.5;
          if (!insideMap) return false;
          if (Math.abs(x - battleFrontX(z)) <= frontPadding) return false;
          if (Math.abs(z - mainRoadZ(x)) <= roadPadding) return false;
          if (!PONDS.every((pond) => pondDistance(x, z, pond) > pondPadding)) return false;
          if (!clearOfCampAndApproach(x, z, campPadding)) return false;
          return treePoints.every((tree) => (tree.x - x) ** 2 + (tree.z - z) ** 2 > minDistance ** 2);
        };

        const pushTree = (
          x: number,
          z: number,
          scale: number,
          rotation: number,
          colorShift: number,
        ) => {
          treePoints.push({ x, z, scale, rotation, colorShift });
        };

        const tryAddClusterTree = (
          cluster: (typeof treeClusters)[number],
          rng: () => number,
          densityBias = 1,
        ) => {
          const noiseOffset = TREE_LAYOUT_SEEDS.noise[cluster.side];
          const angle = rng() * Math.PI * 2;
          const radial = Math.pow(rng(), cluster.spread);
          const lobe = 0.72 + treeNoise(cluster.x + Math.cos(angle) * 3.1, cluster.z + Math.sin(angle) * 3.1, noiseOffset + 1) * 0.48;
          const twist = (treeNoise(cluster.x + angle * 2.3, cluster.z - angle * 1.7, noiseOffset + 2) - 0.5) * 0.65;
          const edgeSoftness = 0.78 + rng() * 0.34;
          const x = cluster.x
            + Math.cos(angle + twist) * cluster.radiusX * radial * lobe * edgeSoftness
            + (rng() - 0.5) * 0.42 * radial;
          const z = cluster.z
            + Math.sin(angle) * cluster.radiusZ * radial * (0.78 + treeNoise(cluster.x - angle, cluster.z + angle, noiseOffset + 3) * 0.34)
            + (rng() - 0.5) * 0.36 * radial;
          const edgeFactor = 1 - radial;
          const localDensity = densityBias * (0.62 + edgeFactor * 0.58 + treeNoise(x, z, noiseOffset + 4) * 0.22);
          if (rng() > Math.min(1, localDensity)) return false;
          const minDistance = 0.19 + (1 - edgeFactor) * 0.1 + treeNoise(x, z, noiseOffset + 5) * 0.1;
          if (!canPlaceTree(x, z, minDistance, 1.25, 0.9, 1.14, 0.04)) return false;
          const sizeNoise = treeNoise(x, z, noiseOffset + 6);
          pushTree(
            x,
            z,
            0.5 + edgeFactor * 0.22 + sizeNoise * 0.34,
            rng() * Math.PI * 2,
            rng(),
          );
          return true;
        };

        treeSides.forEach((side) => {
          const sideRandom = clusterRandomBySide[side];
          treeClustersBySide[side].forEach((cluster) => {
            let added = 0;
            let attempts = 0;
            const maxAttempts = cluster.count * 10;
            while (added < cluster.count && attempts < maxAttempts) {
              attempts += 1;
              if (tryAddClusterTree(cluster, sideRandom)) {
                added += 1;
              }
            }
          });
        });

        const scatteredTreeRandom = seededRandom(TREE_LAYOUT_SEEDS.scattered);
        let scatteredAdded = 0;
        let scatteredAttempts = 0;
        const scatteredTarget = 110;
        while (scatteredAdded < scatteredTarget && scatteredAttempts < 3200) {
          scatteredAttempts += 1;
          const x = -MAP_WIDTH / 2 + 1 + scatteredTreeRandom() * (MAP_WIDTH - 2);
          const z = -MAP_DEPTH / 2 + 0.9 + scatteredTreeRandom() * (MAP_DEPTH - 1.8);
          const edgeBias = Math.max(
            Math.abs(x) / (MAP_WIDTH / 2),
            Math.abs(z) / (MAP_DEPTH / 2),
          );
          const density = edgeBias * 0.52 + treeNoise(x, z, 7) * 0.7;
          if (density < 0.52) continue;
          const minDistance = 0.4 + scatteredTreeRandom() * 0.16;
          if (!canPlaceTree(x, z, minDistance, 2.6, 1.08, 1.22, 0.18)) continue;
          pushTree(
            x,
            z,
            0.46 + scatteredTreeRandom() * 0.32,
            scatteredTreeRandom() * Math.PI * 2,
            scatteredTreeRandom(),
          );
          scatteredAdded += 1;
        }

        const baseTreeCount = treePoints.length;
        const candidateTreeCount = resolveTreeCandidateCount(baseTreeCount);
        const extraTreeRandomBySide = {
          bear: seededRandom(TREE_LAYOUT_SEEDS.extra.bear),
          bull: seededRandom(TREE_LAYOUT_SEEDS.extra.bull),
        };
        let extraTreeAttempts = 0;
        const maxExtraTreeAttempts = Math.max(6000, baseTreeCount * 150);

        while (treePoints.length < candidateTreeCount && extraTreeAttempts < maxExtraTreeAttempts) {
          extraTreeAttempts += 1;
          const side = treeSides[(extraTreeAttempts - 1) % treeSides.length];
          const sideRandom = extraTreeRandomBySide[side];
          const sideClusters = treeClustersBySide[side];
          const cluster = sideClusters[Math.floor(sideRandom() * sideClusters.length)];
          const densityBias = 0.88
            + treeNoise(cluster.x, cluster.z, TREE_LAYOUT_SEEDS.noise[side] + (extraTreeAttempts % 11)) * 0.34;
          tryAddClusterTree(cluster, sideRandom, densityBias);
        }

        const retainedTreeIndices = selectOppositeCornerExpandedTreeIndices(
          treePoints,
          resolvePreviousTreeTargetCount(treePoints.length),
          resolveTreeTargetCount(treePoints.length),
          MAP_WIDTH,
          MAP_DEPTH,
        );
        const retainedTreePoints = retainedTreeIndices.map((index) => treePoints[index]);
        treePoints.splice(0, treePoints.length, ...retainedTreePoints);

        const trunkGeometry = new THREE.CylinderGeometry(0.065, 0.09, 0.5, 5);
        trunkGeometry.translate(0, 0.25, 0);
        const lowerFoliageGeometry = new THREE.ConeGeometry(0.36, 0.92, 6);
        lowerFoliageGeometry.translate(0, 0.75, 0);
        const upperFoliageGeometry = new THREE.ConeGeometry(0.27, 0.76, 6);
        upperFoliageGeometry.translate(0, 1.18, 0);
        const trunkMaterial = new THREE.MeshStandardMaterial({ color: 0x3d3020, roughness: 1 });
        const foliageMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.94 });
        const upperFoliageMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 });
        const trunks = new THREE.InstancedMesh(trunkGeometry, trunkMaterial, treePoints.length);
        const lowerFoliage = new THREE.InstancedMesh(lowerFoliageGeometry, foliageMaterial, treePoints.length);
        const upperFoliage = new THREE.InstancedMesh(upperFoliageGeometry, upperFoliageMaterial, treePoints.length);
        const treeShadowGeometry = new THREE.CircleGeometry(0.28, 12);
        treeShadowGeometry.rotateX(-Math.PI / 2);
        const treeShadowMaterial = new THREE.MeshBasicMaterial({
          color: 0x07120a,
          transparent: true,
          opacity: 0.11,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        });
        const treeShadows = new THREE.InstancedMesh(
          treeShadowGeometry,
          treeShadowMaterial,
          treePoints.length,
        );
        const treeDummy = new THREE.Object3D();

        treePoints.forEach((tree, index) => {
          treeDummy.position.set(tree.x, terrainHeight(tree.x, tree.z) + 0.015, tree.z);
          treeDummy.rotation.set(0, tree.rotation, 0);
          treeDummy.scale.setScalar(tree.scale);
          treeDummy.updateMatrix();
          trunks.setMatrixAt(index, treeDummy.matrix);
          lowerFoliage.setMatrixAt(index, treeDummy.matrix);
          upperFoliage.setMatrixAt(index, treeDummy.matrix);

          treeDummy.position.set(tree.x, terrainHeight(tree.x, tree.z) + 0.024, tree.z);
          treeDummy.rotation.set(0, 0, 0);
          treeDummy.scale.set(tree.scale * 0.82, 1, tree.scale * 0.82);
          treeDummy.updateMatrix();
          treeShadows.setMatrixAt(index, treeDummy.matrix);

          const baseColor = new THREE.Color(tree.x < battleFrontX(tree.z) ? 0x294227 : 0x17452b);
          baseColor.offsetHSL((tree.colorShift - 0.5) * 0.025, (tree.colorShift - 0.5) * 0.08, (tree.colorShift - 0.5) * 0.08);
          lowerFoliage.setColorAt(index, baseColor);
          upperFoliage.setColorAt(index, baseColor.clone().offsetHSL(0.005, 0.04, 0.045));
        });

        [trunks, lowerFoliage, upperFoliage].forEach((mesh) => {
          mesh.instanceMatrix.needsUpdate = true;
          mesh.receiveShadow = false;
          scene.add(mesh);
        });
        treeShadows.instanceMatrix.needsUpdate = true;
        treeShadows.renderOrder = 2;
        scene.add(treeShadows);
        trunks.castShadow = false;
        lowerFoliage.castShadow = false;
        upperFoliage.castShadow = false;
        if (lowerFoliage.instanceColor) lowerFoliage.instanceColor.needsUpdate = true;
        if (upperFoliage.instanceColor) upperFoliage.instanceColor.needsUpdate = true;

        const rockRandom = seededRandom(0x6a1d4c);
        const rockClusters = [
          { x: -19.1, z: scaleMapZ(1.55), radius: 3.0, count: 24 },
          { x: -11.4, z: scaleMapZ(-6.3), radius: 3.45, count: 22 },
          { x: -8.9, z: scaleMapZ(6.45), radius: 2.8, count: 18 },
          { x: 19.15, z: scaleMapZ(-1.8), radius: 3.05, count: 24 },
          { x: 8.7, z: scaleMapZ(6.55), radius: 3.55, count: 22 },
          { x: 8.1, z: scaleMapZ(-6.45), radius: 3.0, count: 20 },
        ];
        const rockPoints: Array<{
          x: number;
          z: number;
          scaleX: number;
          scaleY: number;
          scaleZ: number;
          rotationX: number;
          rotationY: number;
          rotationZ: number;
          colorShift: number;
        }> = [];

        rockClusters.forEach((cluster) => {
          for (let index = 0; index < cluster.count; index += 1) {
            const angle = rockRandom() * Math.PI * 2;
            const radius = Math.sqrt(rockRandom()) * cluster.radius;
            const x = cluster.x + Math.cos(angle) * radius;
            const z = cluster.z + Math.sin(angle) * radius * 0.72;
            const insideMap = Math.abs(x) < MAP_WIDTH / 2 - 0.55 && Math.abs(z) < MAP_DEPTH / 2 - 0.5;
            const clearOfFront = Math.abs(x - battleFrontX(z)) > 1.45;
            const clearOfRoad = Math.abs(z - mainRoadZ(x)) > 0.85;
            const clearOfPonds = PONDS.every((pond) => pondDistance(x, z, pond) > 1.24);
            const clearOfCamps = clearOfCampAndApproach(x, z);
            const clearOfTrees = treePoints.every(
              (tree) => (tree.x - x) ** 2 + (tree.z - z) ** 2 > 0.28,
            );
            if (!insideMap || !clearOfFront || !clearOfRoad || !clearOfPonds || !clearOfCamps || !clearOfTrees) continue;
            const scale = 0.72 + rockRandom() * 1.15;
            rockPoints.push({
              x,
              z,
              scaleX: scale * (0.74 + rockRandom() * 0.38),
              scaleY: scale * (0.43 + rockRandom() * 0.32),
              scaleZ: scale * (0.68 + rockRandom() * 0.42),
              rotationX: (rockRandom() - 0.5) * 0.28,
              rotationY: rockRandom() * Math.PI * 2,
              rotationZ: (rockRandom() - 0.5) * 0.24,
              colorShift: rockRandom(),
            });
          }
        });

        const scatteredRockRandom = seededRandom(0x4cb731);
        for (let baseX = -MAP_WIDTH / 2 + 1.1; baseX < MAP_WIDTH / 2 - 1.1; baseX += 2.25) {
          for (let baseZ = -MAP_DEPTH / 2 + 1.05; baseZ < MAP_DEPTH / 2 - 1.05; baseZ += 2.1) {
            if (scatteredRockRandom() > 0.48) continue;
            const x = baseX + (scatteredRockRandom() - 0.5) * 1.32;
            const z = baseZ + (scatteredRockRandom() - 0.5) * 1.18;
            const insideMap = Math.abs(x) < MAP_WIDTH / 2 - 0.65 && Math.abs(z) < MAP_DEPTH / 2 - 0.6;
            const clearOfFront = Math.abs(x - battleFrontX(z)) > 2.55;
            const clearOfRoad = Math.abs(z - mainRoadZ(x)) > 0.92;
            const clearOfPonds = PONDS.every((pond) => pondDistance(x, z, pond) > 1.28);
            const clearOfCamps = clearOfCampAndApproach(x, z, 0.12);
            const clearOfTrees = treePoints.every(
              (tree) => (tree.x - x) ** 2 + (tree.z - z) ** 2 > 0.31,
            );
            const clearOfRocks = rockPoints.every(
              (rock) => (rock.x - x) ** 2 + (rock.z - z) ** 2 > 0.38,
            );
            if (
              !insideMap || !clearOfFront || !clearOfRoad || !clearOfPonds ||
              !clearOfCamps || !clearOfTrees || !clearOfRocks
            ) continue;
            const scale = 0.48 + scatteredRockRandom() * 0.82;
            rockPoints.push({
              x,
              z,
              scaleX: scale * (0.76 + scatteredRockRandom() * 0.34),
              scaleY: scale * (0.46 + scatteredRockRandom() * 0.3),
              scaleZ: scale * (0.7 + scatteredRockRandom() * 0.38),
              rotationX: (scatteredRockRandom() - 0.5) * 0.3,
              rotationY: scatteredRockRandom() * Math.PI * 2,
              rotationZ: (scatteredRockRandom() - 0.5) * 0.25,
              colorShift: scatteredRockRandom(),
            });
          }
        }

        const retainedRockIndices = selectRetainedRockIndices(rockPoints.length);
        const retainedRockPoints = retainedRockIndices.map((index) => rockPoints[index]);
        rockPoints.splice(0, rockPoints.length, ...retainedRockPoints);

        const rockGeometry = new THREE.DodecahedronGeometry(0.34, 0);
        const rockMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
        const rocks = new THREE.InstancedMesh(rockGeometry, rockMaterial, rockPoints.length);
        const rockDummy = new THREE.Object3D();
        rockPoints.forEach((rock, index) => {
          rockDummy.position.set(
            rock.x,
            terrainHeight(rock.x, rock.z) + rock.scaleY * 0.31,
            rock.z,
          );
          rockDummy.rotation.set(rock.rotationX, rock.rotationY, rock.rotationZ);
          rockDummy.scale.set(rock.scaleX, rock.scaleY, rock.scaleZ);
          rockDummy.updateMatrix();
          rocks.setMatrixAt(index, rockDummy.matrix);
          const rockColor = new THREE.Color(rock.x < battleFrontX(rock.z) ? 0x655d49 : 0x485848);
          rockColor.offsetHSL(
            (rock.colorShift - 0.5) * 0.035,
            (rock.colorShift - 0.5) * 0.08,
            (rock.colorShift - 0.5) * 0.14,
          );
          rocks.setColorAt(index, rockColor);
        });
        rocks.instanceMatrix.needsUpdate = true;
        if (rocks.instanceColor) rocks.instanceColor.needsUpdate = true;
        rocks.castShadow = false;
        rocks.receiveShadow = false;
        scene.add(rocks);

        type BattleSide = "bull" | "bear";
        type CombatantKind = "tank" | "soldier" | "launcher";
        type ProjectileKind = "bullet" | "shell" | "missile" | "bomb";
        type ExplosionKind = "bullet" | "tank" | "missile" | "aircraft" | "nuke";
        type VehicleObstacle = {
          x: number;
          z: number;
          radius: number;
        };
        type Combatant = {
          side: BattleSide;
          kind: CombatantKind;
          group: InstanceType<typeof THREE.Group>;
          materials: Array<InstanceType<typeof THREE.MeshStandardMaterial>>;
          originalColors: Array<InstanceType<typeof THREE.Color>>;
          home: InstanceType<typeof THREE.Vector3>;
          camp: InstanceType<typeof THREE.Vector3>;
          deploying: boolean;
          deployStartedAt: number;
          deployDuration: number;
          pathBend: number;
          deployRoute: Array<InstanceType<typeof THREE.Vector3>>;
          deployRouteLength: number;
          territoryDepth: number;
          formationFrontOffset: number;
          phase: number;
          nextFireAt: number;
          alive: boolean;
          deathAt: number;
          respawnAt: number;
          recoil: number;
          turret: InstanceType<typeof THREE.Group> | null;
          turretBaseX: number;
          walkParts: Array<InstanceType<typeof THREE.Mesh>>;
          skull: InstanceType<typeof THREE.Sprite> | null;
        };
        type ProjectileState = {
          group: InstanceType<typeof THREE.Group>;
          core: InstanceType<typeof THREE.Mesh>;
          trail: InstanceType<typeof THREE.Mesh>;
          coreMaterial: InstanceType<typeof THREE.MeshBasicMaterial>;
          trailMaterial: InstanceType<typeof THREE.MeshBasicMaterial>;
          active: boolean;
          kind: ProjectileKind;
          side: BattleSide;
          startedAt: number;
          duration: number;
          arc: number;
          start: InstanceType<typeof THREE.Vector3>;
          end: InstanceType<typeof THREE.Vector3>;
          target: Combatant | null;
          lethality: number;
        };
        type ExplosionState = {
          group: InstanceType<typeof THREE.Group>;
          core: InstanceType<typeof THREE.Mesh>;
          ring: InstanceType<typeof THREE.Mesh>;
          mushroomStem: InstanceType<typeof THREE.Mesh>;
          mushroomCap: InstanceType<typeof THREE.Mesh>;
          fireballs: Array<InstanceType<typeof THREE.Mesh>>;
          smoke: Array<InstanceType<typeof THREE.Mesh>>;
          coreMaterial: InstanceType<typeof THREE.MeshBasicMaterial>;
          ringMaterial: InstanceType<typeof THREE.MeshBasicMaterial>;
          mushroomStemMaterial: InstanceType<typeof THREE.MeshStandardMaterial>;
          mushroomCapMaterial: InstanceType<typeof THREE.MeshStandardMaterial>;
          fireballMaterials: Array<InstanceType<typeof THREE.MeshBasicMaterial>>;
          smokeMaterials: Array<InstanceType<typeof THREE.MeshStandardMaterial>>;
          active: boolean;
          kind: ExplosionKind;
          startedAt: number;
          duration: number;
          power: number;
        };
        type CampMaterialSnapshot = {
          material: InstanceType<typeof THREE.MeshStandardMaterial>;
          color: InstanceType<typeof THREE.Color>;
          emissive: InstanceType<typeof THREE.Color>;
          emissiveIntensity: number;
          roughness: number;
          metalness: number;
        };
        type CampVisualState = {
          materials: CampMaterialSnapshot[];
          scorch: InstanceType<typeof THREE.Mesh>;
          scorchMaterial: InstanceType<typeof THREE.MeshBasicMaterial>;
          scorchedAt: number | null;
        };

        const battleRandom = seededRandom(0xb47e1d);
        const combatants: Combatant[] = [];
        const projectilePool: ProjectileState[] = [];
        const explosionPool: ExplosionState[] = [];
        const campVisuals: Partial<Record<BattleSide, CampVisualState>> = {};
        let battleCombatActive = true;
        let defeatedSide: BattleSide | null = null;
        const vehicleObstacles: VehicleObstacle[] = [
          ...treePoints.map((tree) => ({
            x: tree.x,
            z: tree.z,
            radius: 0.18 + tree.scale * 0.12,
          })),
          ...rockPoints.map((rock) => ({
            x: rock.x,
            z: rock.z,
            radius: 0.34 * Math.max(rock.scaleX, rock.scaleZ) + 0.04,
          })),
        ];
        const bullUnitColor = 0x36794a;
        const bullUnitDark = 0x183f2a;
        const bearUnitColor = 0x8b433b;
        const bearUnitDark = 0x4b2422;

        const createUnitMaterial = (color: number, roughness = 0.78, metalness = 0.08) =>
          new THREE.MeshStandardMaterial({ color, roughness, metalness });

        const addUnitPart = (
          parent: InstanceType<typeof THREE.Group>,
          geometry: InstanceType<typeof THREE.BufferGeometry>,
          material: InstanceType<typeof THREE.MeshStandardMaterial>,
          position: [number, number, number],
          rotation: [number, number, number] = [0, 0, 0],
        ) => {
          const mesh = new THREE.Mesh(
            geometry as ConstructorParameters<typeof THREE.Mesh>[0],
            material,
          );
          mesh.position.set(...position);
          mesh.rotation.set(...rotation);
          mesh.castShadow = false;
          mesh.receiveShadow = false;
          parent.add(mesh);
          return mesh;
        };

        const tentProfile = new THREE.Shape();
        tentProfile.moveTo(-0.59, 0);
        tentProfile.lineTo(0.59, 0);
        tentProfile.lineTo(0, 0.82);
        tentProfile.closePath();
        const tentGeometry = new THREE.ExtrudeGeometry(tentProfile, {
          depth: 1.72,
          steps: 1,
          bevelEnabled: false,
          curveSegments: 1,
        });
        tentGeometry.rotateY(Math.PI / 2);
        tentGeometry.translate(-0.86, 0, 0);
        tentGeometry.computeVertexNormals();
        const campSandbagGeometry = new THREE.BoxGeometry(0.34, 0.14, 0.23);
        const campCrateGeometry = new THREE.BoxGeometry(0.42, 0.42, 0.42);
        const campBarrelGeometry = new THREE.CylinderGeometry(0.16, 0.16, 0.44, 8);
        const campPoleGeometry = new THREE.CylinderGeometry(0.025, 0.035, 2.05, 7);
        const campFlagPoleGeometry = new THREE.CylinderGeometry(0.03, 0.045, 2.56, 8);
        const campFlagFinialGeometry = new THREE.SphereGeometry(0.072, 8, 6);
        const campFlagGeometry = new THREE.PlaneGeometry(1.34, 0.64, 6, 2);
        const campFlagPositions = campFlagGeometry.getAttribute("position") as InstanceType<typeof THREE.BufferAttribute>;
        for (let index = 0; index < campFlagPositions.count; index += 1) {
          const normalizedX = THREE.MathUtils.clamp(
            (campFlagPositions.getX(index) + 0.67) / 1.34,
            0,
            1,
          );
          campFlagPositions.setZ(
            index,
            Math.sin(normalizedX * Math.PI * 2.25) * 0.052 * normalizedX,
          );
        }
        campFlagPositions.needsUpdate = true;
        campFlagGeometry.computeVertexNormals();
        const campLampGeometry = new THREE.SphereGeometry(0.07, 7, 5);
        const campTentRidgeGeometry = new THREE.BoxGeometry(1.76, 0.028, 0.04);
        const campTentFlapGeometry = new THREE.PlaneGeometry(0.42, 0.5);
        const campTentSkirtGeometry = new THREE.BoxGeometry(1.78, 0.1, 1.22);
        const campTowerPostGeometry = new THREE.CylinderGeometry(0.04, 0.055, 1.46, 7);
        const campTowerPlatformGeometry = new THREE.BoxGeometry(0.95, 0.1, 0.95);
        const campTowerRoofGeometry = new THREE.ConeGeometry(0.72, 0.34, 4);
        const campFencePostGeometry = new THREE.CylinderGeometry(0.03, 0.038, 1.18, 7);
        const campFenceTopRailGeometry = new THREE.CylinderGeometry(0.012, 0.012, 1.05, 6);
        const campFenceBraceGeometry = new THREE.CylinderGeometry(0.01, 0.01, 0.34, 5);
        const campFenceMeshGeometry = new THREE.PlaneGeometry(1.05, 0.78);
        const campBarbedWireGeometry = new THREE.CylinderGeometry(0.006, 0.006, 1.05, 5);
        const campBarbedSpikeGeometry = new THREE.CylinderGeometry(0.0026, 0.0026, 0.1, 4);
        const campLadderRungGeometry = new THREE.BoxGeometry(0.42, 0.025, 0.025);
        const campTableGeometry = new THREE.BoxGeometry(0.72, 0.08, 0.42);
        const campTableLegGeometry = new THREE.BoxGeometry(0.055, 0.46, 0.055);
        const campRadioGeometry = new THREE.BoxGeometry(0.27, 0.22, 0.21);
        const campRadioAntennaGeometry = new THREE.CylinderGeometry(0.008, 0.012, 0.68, 5);

        const createMilitaryCamp = (side: BattleSide) => {
          const camp = CAMPS[side];
          const root = new THREE.Group();
          root.position.set(camp.x, 0, camp.z);
          root.rotation.y = camp.rotation;
          scene.add(root);
          const rotationCos = Math.cos(camp.rotation);
          const rotationSin = Math.sin(camp.rotation);
          const worldPoint = (localX: number, localZ: number) => ({
            x: camp.x + localX * rotationCos + localZ * rotationSin,
            z: camp.z - localX * rotationSin + localZ * rotationCos,
          });
          const groundY = (localX: number, localZ: number, lift = 0) => {
            const world = worldPoint(localX, localZ);
            return terrainHeight(world.x, world.z) + lift;
          };

          const createCampTexture = (kind: "fabric" | "fabricDark" | "ground") => {
            const textureCanvas = document.createElement("canvas");
            textureCanvas.width = 256;
            textureCanvas.height = 256;
            const textureContext = textureCanvas.getContext("2d", { alpha: false });
            const textureRandom = seededRandom(
              (side === "bull" ? 0x48a36d : 0xb64f43) +
                (kind === "fabric" ? 19 : kind === "fabricDark" ? 43 : 71),
            );
            if (textureContext) {
              const baseColor =
                kind === "ground"
                  ? side === "bull" ? "#55543b" : "#66503d"
                  : kind === "fabricDark"
                    ? side === "bull" ? "#30432e" : "#4a302c"
                    : side === "bull" ? "#607254" : "#765b4a";
              textureContext.fillStyle = baseColor;
              textureContext.fillRect(0, 0, 256, 256);

              if (kind === "ground") {
                for (let index = 0; index < 1800; index += 1) {
                  const tone = Math.floor(45 + textureRandom() * 52);
                  textureContext.fillStyle = `rgba(${tone}, ${Math.floor(tone * 0.92)}, ${Math.floor(tone * 0.66)}, ${0.08 + textureRandom() * 0.16})`;
                  const size = 0.6 + textureRandom() * 2.2;
                  textureContext.fillRect(textureRandom() * 256, textureRandom() * 256, size, size);
                }
                textureContext.strokeStyle = "rgba(25, 27, 20, 0.22)";
                textureContext.lineWidth = 5;
                [68, 184].forEach((trackX) => {
                  textureContext.beginPath();
                  textureContext.moveTo(trackX, -10);
                  textureContext.bezierCurveTo(trackX - 12, 72, trackX + 15, 176, trackX - 4, 266);
                  textureContext.stroke();
                });
              } else {
                const darkPatch = side === "bull" ? "rgba(32, 60, 39, 0.32)" : "rgba(75, 39, 34, 0.3)";
                const lightPatch = side === "bull" ? "rgba(130, 142, 102, 0.22)" : "rgba(146, 112, 79, 0.22)";
                for (let index = 0; index < 34; index += 1) {
                  textureContext.fillStyle = index % 2 === 0 ? darkPatch : lightPatch;
                  textureContext.beginPath();
                  textureContext.ellipse(
                    textureRandom() * 256,
                    textureRandom() * 256,
                    8 + textureRandom() * 24,
                    5 + textureRandom() * 15,
                    textureRandom() * Math.PI,
                    0,
                    Math.PI * 2,
                  );
                  textureContext.fill();
                }
                textureContext.lineWidth = 1;
                for (let line = 0; line <= 256; line += 4) {
                  textureContext.strokeStyle = "rgba(245, 239, 211, 0.055)";
                  textureContext.beginPath();
                  textureContext.moveTo(line, 0);
                  textureContext.lineTo(line, 256);
                  textureContext.stroke();
                  textureContext.strokeStyle = "rgba(15, 19, 14, 0.06)";
                  textureContext.beginPath();
                  textureContext.moveTo(0, line + 1);
                  textureContext.lineTo(256, line + 1);
                  textureContext.stroke();
                }
                textureContext.strokeStyle = "rgba(224, 209, 174, 0.42)";
                textureContext.lineWidth = 3;
                textureContext.setLineDash([9, 6]);
                [7, 128, 249].forEach((seamY) => {
                  textureContext.beginPath();
                  textureContext.moveTo(0, seamY);
                  textureContext.lineTo(256, seamY);
                  textureContext.stroke();
                });
                textureContext.setLineDash([]);
              }
            }
            const texture = new THREE.CanvasTexture(textureCanvas);
            texture.colorSpace = THREE.SRGBColorSpace;
            texture.wrapS = THREE.RepeatWrapping;
            texture.wrapT = THREE.RepeatWrapping;
            texture.repeat.set(kind === "ground" ? 2.2 : 2.15, kind === "ground" ? 1.6 : 1.45);
            texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
            texture.minFilter = THREE.LinearMipmapLinearFilter;
            generatedTextures.push(texture);
            return texture;
          };

          const createCampScorchTexture = () => {
            const scorchCanvas = document.createElement("canvas");
            scorchCanvas.width = 512;
            scorchCanvas.height = 384;
            const scorchContext = scorchCanvas.getContext("2d", { alpha: true });
            const scorchRandom = seededRandom(side === "bull" ? 0x51c0a7 : 0xb34a2d);
            if (scorchContext) {
              scorchContext.clearRect(0, 0, scorchCanvas.width, scorchCanvas.height);
              const soot = scorchContext.createRadialGradient(256, 192, 24, 256, 192, 250);
              soot.addColorStop(0, "rgba(0, 0, 0, 0.96)");
              soot.addColorStop(0.42, "rgba(5, 5, 4, 0.86)");
              soot.addColorStop(0.72, "rgba(12, 10, 7, 0.5)");
              soot.addColorStop(1, "rgba(10, 8, 6, 0)");
              scorchContext.fillStyle = soot;
              scorchContext.fillRect(0, 0, scorchCanvas.width, scorchCanvas.height);
              for (let index = 0; index < 120; index += 1) {
                const angle = scorchRandom() * Math.PI * 2;
                const radius = Math.pow(scorchRandom(), 0.7) * 225;
                const x = 256 + Math.cos(angle) * radius;
                const y = 192 + Math.sin(angle) * radius * 0.7;
                const size = 4 + scorchRandom() * 25;
                scorchContext.fillStyle = `rgba(0, 0, 0, ${0.08 + scorchRandom() * 0.24})`;
                scorchContext.beginPath();
                scorchContext.ellipse(x, y, size, size * (0.35 + scorchRandom() * 0.6), angle, 0, Math.PI * 2);
                scorchContext.fill();
              }
            }
            const scorchTexture = new THREE.CanvasTexture(scorchCanvas);
            scorchTexture.colorSpace = THREE.SRGBColorSpace;
            scorchTexture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
            scorchTexture.minFilter = THREE.LinearMipmapLinearFilter;
            generatedTextures.push(scorchTexture);
            return scorchTexture;
          };

          const createCampFlagTexture = () => {
            const flagCanvas = document.createElement("canvas");
            flagCanvas.width = 512;
            flagCanvas.height = 256;
            const flagContext = flagCanvas.getContext("2d", { alpha: false });
            if (flagContext) {
              const accent = side === "bull" ? "#7ed997" : "#ed6f7a";
              const accentSoft = side === "bull" ? "#b8f372" : "#ffb0b8";
              const deep = side === "bull" ? "#163426" : "#4d2026";
              const mid = side === "bull" ? "#2a6140" : "#8f3f47";
              const emoji = side === "bull" ? "🐂" : "🐻";
              const label = side === "bull" ? "BULLS" : "BEARS";

              const drawRoundedRect = (
                x: number,
                y: number,
                width: number,
                height: number,
                radius: number,
              ) => {
                flagContext.beginPath();
                flagContext.moveTo(x + radius, y);
                flagContext.lineTo(x + width - radius, y);
                flagContext.quadraticCurveTo(x + width, y, x + width, y + radius);
                flagContext.lineTo(x + width, y + height - radius);
                flagContext.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
                flagContext.lineTo(x + radius, y + height);
                flagContext.quadraticCurveTo(x, y + height, x, y + height - radius);
                flagContext.lineTo(x, y + radius);
                flagContext.quadraticCurveTo(x, y, x + radius, y);
                flagContext.closePath();
              };

              const background = flagContext.createLinearGradient(0, 0, 512, 256);
              background.addColorStop(0, deep);
              background.addColorStop(0.56, mid);
              background.addColorStop(1, deep);
              flagContext.fillStyle = background;
              flagContext.fillRect(0, 0, 512, 256);

              flagContext.globalAlpha = 0.16;
              flagContext.fillStyle = accent;
              for (let stripe = -280; stripe < 720; stripe += 86) {
                flagContext.beginPath();
                flagContext.moveTo(stripe, 256);
                flagContext.lineTo(stripe + 126, 0);
                flagContext.lineTo(stripe + 170, 0);
                flagContext.lineTo(stripe + 44, 256);
                flagContext.closePath();
                flagContext.fill();
              }
              flagContext.globalAlpha = 1;

              flagContext.fillStyle = "rgba(9, 13, 10, 0.2)";
              drawRoundedRect(26, 32, 160, 192, 28);
              flagContext.fill();

              flagContext.fillStyle = "rgba(255, 255, 255, 0.08)";
              drawRoundedRect(202, 32, 284, 192, 24);
              flagContext.fill();

              const badgeGradient = flagContext.createRadialGradient(105, 128, 24, 105, 128, 76);
              badgeGradient.addColorStop(0, accentSoft);
              badgeGradient.addColorStop(1, accent);
              flagContext.fillStyle = badgeGradient;
              flagContext.beginPath();
              flagContext.arc(105, 128, 58, 0, Math.PI * 2);
              flagContext.fill();
              flagContext.strokeStyle = "rgba(255,255,255,0.26)";
              flagContext.lineWidth = 5;
              flagContext.stroke();

              flagContext.textAlign = "center";
              flagContext.textBaseline = "middle";
              flagContext.font = '700 56px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", Arial, sans-serif';
              flagContext.fillText(emoji, 105, 132);

              flagContext.fillStyle = "#f3f2e8";
              flagContext.font = "900 70px Arial, sans-serif";
              flagContext.fillText(label, 344, 106);

              flagContext.fillStyle = accentSoft;
              flagContext.font = "800 34px Arial, sans-serif";
              flagContext.fillText(emoji, 250, 167);

              flagContext.fillStyle = accent;
              flagContext.font = "800 26px Arial, sans-serif";
              flagContext.fillText(`${assetSymbol} DIVISION`, 362, 167);

              flagContext.strokeStyle = accent;
              flagContext.lineWidth = 9;
              flagContext.strokeRect(6, 6, 500, 244);
              flagContext.lineWidth = 2;
              flagContext.strokeStyle = "rgba(255,255,255,0.12)";
              flagContext.strokeRect(15, 15, 482, 226);
            }
            const flagTexture = new THREE.CanvasTexture(flagCanvas);
            flagTexture.colorSpace = THREE.SRGBColorSpace;
            flagTexture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
            flagTexture.minFilter = THREE.LinearMipmapLinearFilter;
            generatedTextures.push(flagTexture);
            return flagTexture;
          };


          const createFenceMeshTexture = () => {
            const fenceCanvas = document.createElement("canvas");
            fenceCanvas.width = 256;
            fenceCanvas.height = 256;
            const fenceContext = fenceCanvas.getContext("2d", { alpha: true });
            const fenceRandom = seededRandom(side === "bull" ? 0x91cb42 : 0xe15a31);
            if (fenceContext) {
              fenceContext.clearRect(0, 0, 256, 256);
              const gradient = fenceContext.createLinearGradient(0, 0, 0, 256);
              gradient.addColorStop(0, "rgba(210, 219, 223, 0.95)");
              gradient.addColorStop(0.5, "rgba(128, 143, 150, 0.86)");
              gradient.addColorStop(1, "rgba(195, 204, 208, 0.9)");
              fenceContext.strokeStyle = gradient;
              fenceContext.lineWidth = 2.2;
              const step = 28;
              for (let x = -256; x <= 256; x += step) {
                fenceContext.beginPath();
                fenceContext.moveTo(x, 256);
                fenceContext.lineTo(x + 256, 0);
                fenceContext.stroke();
                fenceContext.beginPath();
                fenceContext.moveTo(x, 0);
                fenceContext.lineTo(x + 256, 256);
                fenceContext.stroke();
              }
              fenceContext.strokeStyle = "rgba(70, 80, 84, 0.26)";
              fenceContext.lineWidth = 0.8;
              for (let x = -256; x <= 256; x += step) {
                fenceContext.beginPath();
                fenceContext.moveTo(x + 5, 256);
                fenceContext.lineTo(x + 261, 0);
                fenceContext.stroke();
                fenceContext.beginPath();
                fenceContext.moveTo(x + 5, 0);
                fenceContext.lineTo(x + 261, 256);
                fenceContext.stroke();
              }
              fenceContext.fillStyle = "rgba(255, 255, 255, 0.16)";
              for (let index = 0; index < 44; index += 1) {
                const size = 0.8 + fenceRandom() * 2;
                fenceContext.beginPath();
                fenceContext.arc(fenceRandom() * 256, fenceRandom() * 256, size, 0, Math.PI * 2);
                fenceContext.fill();
              }
            }
            const fenceTexture = new THREE.CanvasTexture(fenceCanvas);
            fenceTexture.colorSpace = THREE.SRGBColorSpace;
            fenceTexture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
            fenceTexture.minFilter = THREE.LinearMipmapLinearFilter;
            generatedTextures.push(fenceTexture);
            return fenceTexture;
          };

          const padGeometry = new THREE.PlaneGeometry(6.4, 4.5, 22, 16);
          padGeometry.rotateX(-Math.PI / 2);
          const padPositions = padGeometry.getAttribute("position") as InstanceType<typeof THREE.BufferAttribute>;
          for (let index = 0; index < padPositions.count; index += 1) {
            const localX = padPositions.getX(index);
            const localZ = padPositions.getZ(index);
            padPositions.setY(index, groundY(localX, localZ, 0.022));
          }
          padPositions.needsUpdate = true;
          padGeometry.computeVertexNormals();
          const padMaterial = new THREE.MeshStandardMaterial({
            color: 0xffffff,
            map: createCampTexture("ground"),
            roughness: 1,
            metalness: 0,
            polygonOffset: true,
            polygonOffsetFactor: -0.45,
            polygonOffsetUnits: -1,
          });
          const pad = new THREE.Mesh(padGeometry, padMaterial);
          pad.receiveShadow = false;
          root.add(pad);

          const scorchGeometry = new THREE.PlaneGeometry(7.5, 5.8, 24, 18);
          scorchGeometry.rotateX(-Math.PI / 2);
          const scorchPositions = scorchGeometry.getAttribute("position") as InstanceType<typeof THREE.BufferAttribute>;
          for (let index = 0; index < scorchPositions.count; index += 1) {
            const localX = scorchPositions.getX(index);
            const localZ = scorchPositions.getZ(index);
            scorchPositions.setY(index, groundY(localX, localZ, 0.055));
          }
          scorchPositions.needsUpdate = true;
          scorchGeometry.computeVertexNormals();
          const scorchMaterial = new THREE.MeshBasicMaterial({
            color: 0x050504,
            map: createCampScorchTexture(),
            transparent: true,
            opacity: 0,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -2,
            side: THREE.DoubleSide,
          });
          const scorch = new THREE.Mesh(scorchGeometry, scorchMaterial);
          scorch.visible = false;
          scorch.renderOrder = 3;
          root.add(scorch);

          const canvasMaterial = createUnitMaterial(0xffffff, 1, 0);
          canvasMaterial.map = createCampTexture("fabric");
          const canvasDarkMaterial = createUnitMaterial(0xffffff, 1, 0);
          canvasDarkMaterial.map = createCampTexture("fabricDark");
          const sandbagMaterial = createUnitMaterial(0x8b805d, 1, 0);
          const woodMaterial = createUnitMaterial(0x5d4328, 0.98, 0);
          const metalMaterial = createUnitMaterial(0x26302b, 0.76, 0.24);
          const ropeMaterial = createUnitMaterial(0x9d906a, 1, 0);
          const towerRoofMaterial = createUnitMaterial(side === "bull" ? 0x263e2b : 0x59302c, 0.96, 0.01);
          const radioScreenMaterial = new THREE.MeshStandardMaterial({
            color: 0x7ebf78,
            emissive: 0x3a8b51,
            emissiveIntensity: 0.72,
            roughness: 0.45,
          });
          const flagMaterial = new THREE.MeshStandardMaterial({
            color: 0xffffff,
            map: createCampFlagTexture(),
            roughness: 0.72,
            metalness: 0.01,
            side: THREE.FrontSide,
          });
          const flagAccentMaterial = createUnitMaterial(
            side === "bull" ? 0x7ed997 : 0xed6f7a,
            0.68,
            0.08,
          );
          const lampMaterial = new THREE.MeshStandardMaterial({
            color: 0xffd28a,
            emissive: 0xff8a3a,
            emissiveIntensity: 1.7,
            roughness: 0.35,
          });
          const fenceMeshMaterial = new THREE.MeshStandardMaterial({
            color: 0xd8e0e4,
            map: createFenceMeshTexture(),
            transparent: true,
            alphaTest: 0.18,
            side: THREE.DoubleSide,
            roughness: 0.78,
            metalness: 0.34,
          });

          const addCampPart = (
            geometry: InstanceType<typeof THREE.BufferGeometry>,
            material: InstanceType<typeof THREE.MeshStandardMaterial>,
            localX: number,
            localZ: number,
            lift = 0,
            rotation: [number, number, number] = [0, 0, 0],
          ) => {
            const mesh = addUnitPart(root, geometry, material, [localX, groundY(localX, localZ, lift), localZ], rotation);
            return mesh;
          };

          const addCampSandbag = (
            localX: number,
            localZ: number,
            yaw = 0,
          ) => {
            addCampPart(
              campSandbagGeometry,
              sandbagMaterial,
              localX,
              localZ,
              0.09,
              [0, yaw, 0],
            );
            const world = worldPoint(localX, localZ);
            vehicleObstacles.push({ x: world.x, z: world.z, radius: 0.38 });
          };

          const addBarbedWireStrand = (
            centerX: number,
            centerZ: number,
            lift: number,
            length: number,
            yaw: number,
          ) => {
            addCampPart(
              campBarbedWireGeometry,
              metalMaterial,
              centerX,
              centerZ,
              lift,
              [0, yaw, Math.PI / 2],
            ).scale.y = length / 1.05;
            const segments = Math.max(3, Math.round(length / 0.22));
            for (let index = 0; index < segments; index += 1) {
              const t = segments === 1 ? 0.5 : index / (segments - 1);
              const spikeX = centerX + Math.cos(yaw) * (t - 0.5) * length;
              const spikeZ = centerZ - Math.sin(yaw) * (t - 0.5) * length;
              [-0.55, 0.55].forEach((direction) => {
                addCampPart(
                  campBarbedSpikeGeometry,
                  metalMaterial,
                  spikeX,
                  spikeZ,
                  lift,
                  [0, yaw + direction, Math.PI / 2],
                );
              });
            }
          };

          const addFenceSegment = (
            startX: number,
            startZ: number,
            endX: number,
            endZ: number,
          ) => {
            const dx = endX - startX;
            const dz = endZ - startZ;
            const length = Math.hypot(dx, dz);
            const yaw = Math.atan2(-dz, dx);
            const centerX = (startX + endX) / 2;
            const centerZ = (startZ + endZ) / 2;
            addCampPart(campFencePostGeometry, metalMaterial, startX, startZ, 0.59);
            addCampPart(campFencePostGeometry, metalMaterial, endX, endZ, 0.59);
            const meshPanel = addCampPart(
              campFenceMeshGeometry,
              fenceMeshMaterial,
              centerX,
              centerZ,
              0.58,
              [0, yaw, 0],
            );
            meshPanel.scale.x = length / 1.05;
            addCampPart(
              campFenceTopRailGeometry,
              metalMaterial,
              centerX,
              centerZ,
              0.98,
              [0, yaw, Math.PI / 2],
            ).scale.y = length / 1.05;
            const braceOffset = length * 0.42;
            [-1, 1].forEach((direction) => {
              const baseX = centerX + Math.cos(yaw) * braceOffset * direction;
              const baseZ = centerZ - Math.sin(yaw) * braceOffset * direction;
              addCampPart(
                campFenceBraceGeometry,
                metalMaterial,
                baseX,
                baseZ,
                1.14,
                [0, yaw - Math.PI * 0.16, Math.PI / 2],
              );
            });
            const armLift = 1.23;
            const armReach = 0.1;
            [[startX, startZ], [endX, endZ]].forEach(([postX, postZ]) => {
              addCampPart(
                campFenceBraceGeometry,
                metalMaterial,
                postX + Math.sin(yaw) * armReach,
                postZ + Math.cos(yaw) * armReach,
                armLift,
                [0, yaw + Math.PI / 2, Math.PI / 2 - 0.48],
              );
            });
            [-0.06, 0, 0.06].forEach((offset) => {
              addBarbedWireStrand(
                centerX + Math.sin(yaw) * 0.12 + Math.sin(yaw + Math.PI / 2) * offset,
                centerZ + Math.cos(yaw) * 0.12 + Math.cos(yaw + Math.PI / 2) * offset,
                1.3 + Math.abs(offset) * 0.3,
                length,
                yaw,
              );
            });
          };

          const tentPlacements = [
            { x: -0.92, z: -0.95, yaw: 0.04, dark: false, scale: 1 },
            { x: -0.95, z: 0.48, yaw: -0.04, dark: false, scale: 0.96 },
            { x: 0.92, z: 1.14, yaw: 0.03, dark: true, scale: 0.93 },
            { x: 0.82, z: -1.22, yaw: -0.03, dark: true, scale: 0.88 },
          ];
          tentPlacements.forEach(({ x, z, yaw, dark, scale }) => {
            const tent = addCampPart(
              tentGeometry,
              dark ? canvasDarkMaterial : canvasMaterial,
              x,
              z,
              0.035,
              [0, yaw, 0],
            );
            tent.scale.set(scale, scale * 1.03, scale);
            const skirt = addCampPart(
              campTentSkirtGeometry,
              dark ? canvasMaterial : canvasDarkMaterial,
              x,
              z,
              0.045,
              [0, yaw, 0],
            );
            skirt.scale.set(scale, 1, scale);
            const ridge = addCampPart(
              campTentRidgeGeometry,
              ropeMaterial,
              x,
              z,
              0.875 * scale,
              [0, yaw, 0],
            );
            ridge.scale.x = scale;
            const flapX = x + Math.cos(yaw) * 0.868 * scale;
            const flapZ = z - Math.sin(yaw) * 0.868 * scale;
            const flap = addCampPart(
              campTentFlapGeometry,
              dark ? canvasMaterial : canvasDarkMaterial,
              flapX,
              flapZ,
              0.29 * scale,
              [0, yaw + Math.PI / 2, 0],
            );
            flap.scale.setScalar(scale);
          });

          for (let index = 0; index < 14; index += 1) {
            if (index >= 5 && index <= 8) continue;
            const localZ = -1.78 + (index / 13) * 3.56;
            addCampSandbag(
              2.76 + Math.sin(index * 1.7) * 0.035,
              localZ,
              index % 2 === 0 ? 0.05 : -0.05,
            );
          }
          [-2.02, 2.02].forEach((localZ) => {
            for (let index = 0; index < 6; index += 1) {
              addCampSandbag(
                0.84 + index * 0.38,
                localZ,
                Math.PI / 2,
              );
            }
          });

          [
            [-2.35, -1.6, 0],
            [-1.94, -1.6, 0.18],
            [-2.18, -1.18, -0.08],
            [1.78, 1.57, 0.12],
            [2.18, 1.55, -0.04],
          ].forEach(([x, z, yaw]) => {
            addCampPart(campCrateGeometry, woodMaterial, x, z, 0.23, [0, yaw, 0]);
          });
          [-2.45, -2.02, -1.59].forEach((x, index) => {
            addCampPart(campBarrelGeometry, metalMaterial, x, -0.55 + index * 0.04, 0.23);
          });

          const towerX = -2.38;
          const towerZ = 1.35;
          [-0.34, 0.34].forEach((offsetX) => {
            [-0.34, 0.34].forEach((offsetZ) => {
              addCampPart(
                campTowerPostGeometry,
                metalMaterial,
                towerX + offsetX,
                towerZ + offsetZ,
                0.73,
              );
            });
          });
          addCampPart(campTowerPlatformGeometry, woodMaterial, towerX, towerZ, 1.48);
          addCampPart(
            campTowerRoofGeometry,
            towerRoofMaterial,
            towerX,
            towerZ,
            1.83,
            [0, Math.PI / 4, 0],
          );
          for (let rung = 0; rung < 6; rung += 1) {
            addCampPart(
              campLadderRungGeometry,
              metalMaterial,
              towerX + 0.48,
              towerZ - 0.34,
              0.25 + rung * 0.2,
            );
          }
          addCampPart(campLampGeometry, lampMaterial, towerX, towerZ, 1.67);

          const backFenceZ = [-1.78, -0.89, 0, 0.89, 1.78];
          backFenceZ.forEach((localZ, index) => {
            if (index < backFenceZ.length - 1) {
              addFenceSegment(-3.02, localZ, -3.02, backFenceZ[index + 1]);
            }
          });
          [-2.02, 2.02].forEach((localZ) => {
            const sideFenceX = [-2.52, -1.52, -0.52, 0.48];
            sideFenceX.forEach((localX, index) => {
              if (index < sideFenceX.length - 1) {
                addFenceSegment(localX, localZ, sideFenceX[index + 1], localZ);
              }
            });
          });

          const tableX = 0.42;
          const tableZ = 0.05;
          addCampPart(campTableGeometry, woodMaterial, tableX, tableZ, 0.52);
          [-0.28, 0.28].forEach((offsetX) => {
            [-0.14, 0.14].forEach((offsetZ) => {
              addCampPart(
                campTableLegGeometry,
                metalMaterial,
                tableX + offsetX,
                tableZ + offsetZ,
                0.25,
              );
            });
          });
          addCampPart(campRadioGeometry, metalMaterial, tableX, tableZ, 0.68);
          addCampPart(
            new THREE.PlaneGeometry(0.14, 0.08),
            radioScreenMaterial,
            tableX,
            tableZ - 0.108,
            0.72,
          );
          addCampPart(campRadioAntennaGeometry, metalMaterial, tableX - 0.1, tableZ, 1.08);

          const mastX = 1.3;
          const mastZ = -0.78;
          addCampPart(campFlagPoleGeometry, metalMaterial, mastX, mastZ, 1.28);
          addCampPart(campFlagFinialGeometry, flagAccentMaterial, mastX, mastZ, 2.59);
          addCampPart(
            campFlagGeometry,
            flagMaterial,
            mastX + 0.69,
            mastZ + 0.012,
            2.08,
          );
          addCampPart(
            campFlagGeometry,
            flagMaterial,
            mastX + 0.69,
            mastZ - 0.012,
            2.08,
            [0, Math.PI, 0],
          );
          const mastWorld = worldPoint(mastX, mastZ);
          vehicleObstacles.push({ x: mastWorld.x, z: mastWorld.z, radius: 0.18 });
          [-0.46, 0.46].forEach((localZ) => {
            addCampPart(campPoleGeometry, metalMaterial, 2.62, localZ, 1.02);
            addCampPart(campLampGeometry, lampMaterial, 2.62, localZ, 2.08);
          });

          const campMaterials = [
            padMaterial,
            canvasMaterial,
            canvasDarkMaterial,
            sandbagMaterial,
            woodMaterial,
            metalMaterial,
            ropeMaterial,
            towerRoofMaterial,
            radioScreenMaterial,
            flagMaterial,
            flagAccentMaterial,
            lampMaterial,
            fenceMeshMaterial,
          ];
          campVisuals[side] = {
            materials: campMaterials.map((material) => ({
              material,
              color: material.color.clone(),
              emissive: material.emissive.clone(),
              emissiveIntensity: material.emissiveIntensity,
              roughness: material.roughness,
              metalness: material.metalness,
            })),
            scorch,
            scorchMaterial,
            scorchedAt: null,
          };
        };

        createMilitaryCamp("bear");
        createMilitaryCamp("bull");

        const skullCanvas = document.createElement("canvas");
        skullCanvas.width = 96;
        skullCanvas.height = 96;
        const skullContext = skullCanvas.getContext("2d");
        if (skullContext) {
          skullContext.clearRect(0, 0, 96, 96);
          skullContext.strokeStyle = "rgba(247, 243, 220, 0.96)";
          skullContext.lineWidth = 9;
          skullContext.lineCap = "round";
          skullContext.beginPath();
          skullContext.moveTo(22, 72);
          skullContext.lineTo(75, 33);
          skullContext.moveTo(21, 33);
          skullContext.lineTo(75, 72);
          skullContext.stroke();
          skullContext.fillStyle = "#f7f3dc";
          skullContext.beginPath();
          skullContext.ellipse(48, 42, 27, 26, 0, 0, Math.PI * 2);
          skullContext.fill();
          skullContext.fillRect(33, 55, 30, 20);
          skullContext.fillStyle = "#20251f";
          skullContext.beginPath();
          skullContext.ellipse(38, 42, 7, 8, -0.22, 0, Math.PI * 2);
          skullContext.ellipse(58, 42, 7, 8, 0.22, 0, Math.PI * 2);
          skullContext.fill();
          skullContext.beginPath();
          skullContext.moveTo(48, 49);
          skullContext.lineTo(43, 58);
          skullContext.lineTo(53, 58);
          skullContext.closePath();
          skullContext.fill();
          skullContext.fillRect(38, 66, 4, 8);
          skullContext.fillRect(46, 66, 4, 8);
          skullContext.fillRect(54, 66, 4, 8);
        }
        const skullTexture = new THREE.CanvasTexture(skullCanvas);
        skullTexture.colorSpace = THREE.SRGBColorSpace;
        skullTexture.minFilter = THREE.LinearFilter;
        generatedTextures.push(skullTexture);

        const tankTrackGeometry = new THREE.BoxGeometry(1.34, 0.2, 0.18);
        const tankBodyGeometry = new THREE.BoxGeometry(1.2, 0.28, 0.62);
        const tankNoseGeometry = new THREE.BoxGeometry(0.38, 0.22, 0.55);
        const turretGeometry = new THREE.CylinderGeometry(0.26, 0.33, 0.2, 8);
        const tankBarrelGeometry = new THREE.CylinderGeometry(0.04, 0.055, 0.86, 7);
        const tankDomeGeometry = new THREE.SphereGeometry(0.15, 8, 6);
        const launcherTubeGeometry = new THREE.CylinderGeometry(0.055, 0.065, 0.85, 7);
        const launcherCabGeometry = new THREE.BoxGeometry(0.4, 0.38, 0.58);
        const soldierTorsoGeometry = new THREE.CylinderGeometry(0.105, 0.145, 0.36, 7);
        const soldierHeadGeometry = new THREE.SphereGeometry(0.105, 8, 6);
        const soldierHelmetGeometry = new THREE.SphereGeometry(0.126, 8, 5, 0, Math.PI * 2, 0, Math.PI * 0.59);
        const soldierLimbGeometry = new THREE.CylinderGeometry(0.035, 0.045, 0.3, 6);
        const soldierArmsGeometry = new THREE.BoxGeometry(0.18, 0.055, 0.3);
        const soldierRifleGeometry = new THREE.BoxGeometry(0.46, 0.04, 0.045);
        const soldierBackpackGeometry = new THREE.BoxGeometry(0.14, 0.23, 0.2);

        const createTankVisual = (side: BattleSide, launcher: boolean) => {
          const teamColor = side === "bull" ? bullUnitColor : bearUnitColor;
          const darkColor = side === "bull" ? bullUnitDark : bearUnitDark;
          const teamMaterial = createUnitMaterial(teamColor, 0.72, 0.12);
          const darkMaterial = createUnitMaterial(darkColor, 0.88, 0.06);
          const trackMaterial = createUnitMaterial(0x111713, 0.96, 0.02);
          const steelMaterial = createUnitMaterial(0x29322d, 0.66, 0.28);
          const accentMaterial = createUnitMaterial(side === "bull" ? 0x7bc86e : 0xe17766, 0.58, 0.12);
          const materials = [teamMaterial, darkMaterial, trackMaterial, steelMaterial, accentMaterial];
          const group = new THREE.Group();

          addUnitPart(group, tankTrackGeometry, trackMaterial, [-0.04, 0.12, -0.35]);
          addUnitPart(group, tankTrackGeometry, trackMaterial, [-0.04, 0.12, 0.35]);
          addUnitPart(group, tankBodyGeometry, darkMaterial, [-0.03, 0.31, 0]);
          addUnitPart(group, tankNoseGeometry, teamMaterial, [0.64, 0.33, 0]);
          addUnitPart(group, new THREE.BoxGeometry(0.16, 0.08, 0.66), accentMaterial, [-0.2, 0.47, 0]);

          const turret = new THREE.Group();
          turret.position.set(launcher ? -0.2 : 0.06, launcher ? 0.54 : 0.52, 0);
          group.add(turret);
          let barrel: InstanceType<typeof THREE.Mesh> | null = null;

          if (launcher) {
            addUnitPart(group, launcherCabGeometry, teamMaterial, [0.43, 0.51, 0]);
            addUnitPart(turret, new THREE.BoxGeometry(0.72, 0.12, 0.58), steelMaterial, [0, 0.03, 0], [0, 0, -0.2]);
            [-0.2, 0, 0.2].forEach((z) => {
              addUnitPart(
                turret,
                launcherTubeGeometry,
                darkMaterial,
                [0.12, 0.18, z],
                [0, 0, -Math.PI / 2 + 0.32],
              );
            });
          } else {
            addUnitPart(turret, turretGeometry, teamMaterial, [0, 0.06, 0]);
            addUnitPart(turret, tankDomeGeometry, accentMaterial, [-0.04, 0.2, 0]);
            barrel = addUnitPart(
              turret,
              tankBarrelGeometry,
              steelMaterial,
              [0.55, 0.1, 0],
              [0, 0, -Math.PI / 2],
            );
          }

          group.scale.setScalar(0.78);
          return { group, materials, turret, barrel };
        };

        const createSoldierVisual = (side: BattleSide) => {
          const teamColor = side === "bull" ? bullUnitColor : bearUnitColor;
          const darkColor = side === "bull" ? bullUnitDark : bearUnitDark;
          const uniformMaterial = createUnitMaterial(teamColor, 0.94, 0);
          const equipmentMaterial = createUnitMaterial(darkColor, 0.91, 0.02);
          const skinMaterial = createUnitMaterial(0xb98a66, 0.95, 0);
          const rifleMaterial = createUnitMaterial(0x161b18, 0.78, 0.18);
          const helmetMaterial = createUnitMaterial(side === "bull" ? 0x244e30 : 0x65302d, 0.82, 0.06);
          const materials = [uniformMaterial, equipmentMaterial, skinMaterial, rifleMaterial, helmetMaterial];
          const group = new THREE.Group();
          addUnitPart(group, soldierTorsoGeometry, uniformMaterial, [0, 0.49, 0]);
          addUnitPart(group, soldierBackpackGeometry, equipmentMaterial, [-0.11, 0.5, 0]);
          addUnitPart(group, soldierHeadGeometry, skinMaterial, [0.015, 0.77, 0]);
          addUnitPart(group, soldierHelmetGeometry, helmetMaterial, [0.015, 0.817, 0]);
          const leftLeg = addUnitPart(group, soldierLimbGeometry, equipmentMaterial, [0, 0.2, -0.065]);
          const rightLeg = addUnitPart(group, soldierLimbGeometry, equipmentMaterial, [0, 0.2, 0.065]);
          addUnitPart(group, soldierArmsGeometry, uniformMaterial, [0.05, 0.54, 0], [0.08, 0, -0.13]);
          addUnitPart(group, soldierRifleGeometry, rifleMaterial, [0.21, 0.52, -0.14], [0, -0.045, 0.03]);
          group.scale.setScalar(0.87);
          return { group, materials, walkParts: [leftLeg, rightLeg] };
        };

        const campLocalToWorld = (side: BattleSide, localX: number, localZ: number) => {
          const camp = CAMPS[side];
          const rotationCos = Math.cos(camp.rotation);
          const rotationSin = Math.sin(camp.rotation);
          const x = camp.x + localX * rotationCos + localZ * rotationSin;
          const z = camp.z - localX * rotationSin + localZ * rotationCos;
          return new THREE.Vector3(x, terrainHeight(x, z) + 0.025, z);
        };

        const NAV_CELL = 0.34;
        const NAV_MIN_X = -MAP_WIDTH / 2 + 0.68;
        const NAV_MAX_X = MAP_WIDTH / 2 - 0.68;
        const NAV_MIN_Z = -MAP_DEPTH / 2 + 0.68;
        const NAV_MAX_Z = MAP_DEPTH / 2 - 0.68;
        const NAV_COLUMNS = Math.floor((NAV_MAX_X - NAV_MIN_X) / NAV_CELL) + 1;
        const NAV_ROWS = Math.floor((NAV_MAX_Z - NAV_MIN_Z) / NAV_CELL) + 1;
        const NAV_COUNT = NAV_COLUMNS * NAV_ROWS;
        const navBlocked = new Uint8Array(NAV_COUNT);
        const navIndex = (column: number, row: number) => row * NAV_COLUMNS + column;
        const navCoordinates = (index: number) => ({
          column: index % NAV_COLUMNS,
          row: Math.floor(index / NAV_COLUMNS),
        });
        const navWorldPoint = (column: number, row: number) => ({
          x: NAV_MIN_X + column * NAV_CELL,
          z: NAV_MIN_Z + row * NAV_CELL,
        });
        const navCellForPoint = (point: InstanceType<typeof THREE.Vector3>) => ({
          column: THREE.MathUtils.clamp(
            Math.round((point.x - NAV_MIN_X) / NAV_CELL),
            0,
            NAV_COLUMNS - 1,
          ),
          row: THREE.MathUtils.clamp(
            Math.round((point.z - NAV_MIN_Z) / NAV_CELL),
            0,
            NAV_ROWS - 1,
          ),
        });

        const pondIsClear = (x: number, z: number, clearance: number) =>
          PONDS.every((pond) => {
            const normalizedClearance = clearance / Math.min(pond.radiusX, pond.radiusZ);
            return pondDistance(x, z, pond) > 0.95 + normalizedClearance;
          });

        const obstaclePointIsClear = (x: number, z: number, clearance: number) =>
          pondIsClear(x, z, clearance) &&
          vehicleObstacles.every(
            (obstacle) =>
              (obstacle.x - x) ** 2 + (obstacle.z - z) ** 2 >=
              (obstacle.radius + clearance) ** 2,
          );

        const NAV_CLEARANCE = 0.31;
        for (let row = 0; row < NAV_ROWS; row += 1) {
          for (let column = 0; column < NAV_COLUMNS; column += 1) {
            const { x, z } = navWorldPoint(column, row);
            navBlocked[navIndex(column, row)] = obstaclePointIsClear(x, z, NAV_CLEARANCE)
              ? 0
              : 1;
          }
        }

        const pointIsInSideTerritory = (side: BattleSide, x: number, z: number) => {
          const margin = 0.42;
          const frontX = battleFrontX(z, renderedFrontOffset);
          return side === "bull" ? x >= frontX + margin : x <= frontX - margin;
        };

        const vehicleSegmentIsClear = (
          side: BattleSide,
          start: InstanceType<typeof THREE.Vector3>,
          end: InstanceType<typeof THREE.Vector3>,
        ) => {
          const distance = Math.hypot(end.x - start.x, end.z - start.z);
          const steps = Math.max(1, Math.ceil(distance / 0.12));
          for (let step = 1; step < steps; step += 1) {
            const progress = step / steps;
            const x = THREE.MathUtils.lerp(start.x, end.x, progress);
            const z = THREE.MathUtils.lerp(start.z, end.z, progress);
            if (
              !pointIsInSideTerritory(side, x, z) ||
              !obstaclePointIsClear(x, z, NAV_CLEARANCE)
            ) return false;
          }
          return true;
        };

        const nearestOpenNavCell = (
          side: BattleSide,
          point: InstanceType<typeof THREE.Vector3>,
        ) => {
          const origin = navCellForPoint(point);
          const originWorld = navWorldPoint(origin.column, origin.row);
          const originIndex = navIndex(origin.column, origin.row);
          if (
            !navBlocked[originIndex] &&
            pointIsInSideTerritory(side, originWorld.x, originWorld.z)
          ) return origin;
          for (let radius = 1; radius <= 8; radius += 1) {
            let best: { column: number; row: number; distance: number } | null = null;
            for (let rowOffset = -radius; rowOffset <= radius; rowOffset += 1) {
              for (let columnOffset = -radius; columnOffset <= radius; columnOffset += 1) {
                if (Math.max(Math.abs(columnOffset), Math.abs(rowOffset)) !== radius) continue;
                const column = origin.column + columnOffset;
                const row = origin.row + rowOffset;
                if (column < 0 || column >= NAV_COLUMNS || row < 0 || row >= NAV_ROWS) continue;
                if (navBlocked[navIndex(column, row)]) continue;
                const world = navWorldPoint(column, row);
                if (!pointIsInSideTerritory(side, world.x, world.z)) continue;
                const distance = (world.x - point.x) ** 2 + (world.z - point.z) ** 2;
                if (!best || distance < best.distance) best = { column, row, distance };
              }
            }
            if (best) return { column: best.column, row: best.row };
          }
          return origin;
        };

        const findVehicleGridRoute = (
          side: BattleSide,
          start: InstanceType<typeof THREE.Vector3>,
          goal: InstanceType<typeof THREE.Vector3>,
        ) => {
          const startCell = nearestOpenNavCell(side, start);
          const goalCell = nearestOpenNavCell(side, goal);
          const startIndex = navIndex(startCell.column, startCell.row);
          const goalIndex = navIndex(goalCell.column, goalCell.row);
          const scores = new Float64Array(NAV_COUNT);
          const costs = new Float64Array(NAV_COUNT);
          const previous = new Int32Array(NAV_COUNT);
          const closed = new Uint8Array(NAV_COUNT);
          scores.fill(Number.POSITIVE_INFINITY);
          costs.fill(Number.POSITIVE_INFINITY);
          previous.fill(-1);
          const heap: Array<{ index: number; score: number }> = [];
          const heapPush = (entry: { index: number; score: number }) => {
            heap.push(entry);
            let position = heap.length - 1;
            while (position > 0) {
              const parent = Math.floor((position - 1) / 2);
              if (heap[parent].score <= entry.score) break;
              heap[position] = heap[parent];
              position = parent;
            }
            heap[position] = entry;
          };
          const heapPop = () => {
            const first = heap[0];
            const last = heap.pop();
            if (!last || heap.length === 0) return first;
            let position = 0;
            while (true) {
              const left = position * 2 + 1;
              const right = left + 1;
              if (left >= heap.length) break;
              const child = right < heap.length && heap[right].score < heap[left].score ? right : left;
              if (heap[child].score >= last.score) break;
              heap[position] = heap[child];
              position = child;
            }
            heap[position] = last;
            return first;
          };

          costs[startIndex] = 0;
          scores[startIndex] = Math.hypot(
            goalCell.column - startCell.column,
            goalCell.row - startCell.row,
          );
          heapPush({ index: startIndex, score: scores[startIndex] });
          const neighborOffsets = [
            [-1, 0], [1, 0], [0, -1], [0, 1],
            [-1, -1], [-1, 1], [1, -1], [1, 1],
          ] as const;

          while (heap.length > 0) {
            const current = heapPop();
            if (!current || closed[current.index]) continue;
            if (current.index === goalIndex) break;
            closed[current.index] = 1;
            const { column, row } = navCoordinates(current.index);
            neighborOffsets.forEach(([columnOffset, rowOffset]) => {
              const nextColumn = column + columnOffset;
              const nextRow = row + rowOffset;
              if (
                nextColumn < 0 || nextColumn >= NAV_COLUMNS ||
                nextRow < 0 || nextRow >= NAV_ROWS
              ) return;
              const nextIndex = navIndex(nextColumn, nextRow);
              const nextWorld = navWorldPoint(nextColumn, nextRow);
              if (!pointIsInSideTerritory(side, nextWorld.x, nextWorld.z)) return;
              if (
                nextIndex !== goalIndex &&
                nextIndex !== startIndex &&
                navBlocked[nextIndex]
              ) return;
              if (columnOffset !== 0 && rowOffset !== 0) {
                const horizontal = navIndex(nextColumn, row);
                const vertical = navIndex(column, nextRow);
                if (navBlocked[horizontal] || navBlocked[vertical]) return;
              }
              const stepCost = columnOffset === 0 || rowOffset === 0 ? 1 : Math.SQRT2;
              const nextCost = costs[current.index] + stepCost;
              if (nextCost >= costs[nextIndex]) return;
              previous[nextIndex] = current.index;
              costs[nextIndex] = nextCost;
              const heuristic = Math.hypot(
                goalCell.column - nextColumn,
                goalCell.row - nextRow,
              );
              scores[nextIndex] = nextCost + heuristic;
              heapPush({ index: nextIndex, score: scores[nextIndex] });
            });
          }

          if (goalIndex !== startIndex && previous[goalIndex] === -1) return [];
          const indices: number[] = [];
          let cursor = goalIndex;
          indices.push(cursor);
          while (cursor !== startIndex && previous[cursor] !== -1) {
            cursor = previous[cursor];
            indices.push(cursor);
          }
          indices.reverse();
          return indices.map((index) => {
            const { column, row } = navCoordinates(index);
            const { x, z } = navWorldPoint(column, row);
            return new THREE.Vector3(x, terrainHeight(x, z) + 0.025, z);
          });
        };

        const simplifyVehicleRoute = (
          side: BattleSide,
          route: Array<InstanceType<typeof THREE.Vector3>>,
        ) => {
          if (route.length <= 2) return route;
          const simplified = [route[0]];
          let anchor = 0;
          while (anchor < route.length - 1) {
            let next = route.length - 1;
            while (
              next > anchor + 1 &&
              !vehicleSegmentIsClear(side, route[anchor], route[next])
            ) {
              next -= 1;
            }
            simplified.push(route[next]);
            anchor = next;
          }
          return simplified;
        };

        const createVehicleRoute = (
          side: BattleSide,
          start: InstanceType<typeof THREE.Vector3>,
          home: InstanceType<typeof THREE.Vector3>,
        ) => {
          // The central camp lane is intentionally kept manual. Running A* from inside the
          // camp can select a cell behind the perimeter and make a unit race around the camp.
          const gate = campLocalToWorld(side, 3.62, 0);
          const toFront = findVehicleGridRoute(side, gate, home);
          if (!toFront.length) return [start.clone(), gate.clone()];
          const outsideRoute = simplifyVehicleRoute(side, [gate.clone(), ...toFront.slice(1)]);
          return [start.clone(), ...outsideRoute];
        };

        const routeLength = (route: Array<InstanceType<typeof THREE.Vector3>>) =>
          route.slice(1).reduce(
            (total, point, index) => total + point.distanceTo(route[index]),
            0,
          );

        const SOLDIER_MARCH_SPEED = 1.35;
        const TANK_DEPLOY_SPEED = 1.72;
        const LAUNCHER_DEPLOY_SPEED = 1.52;
        const soldierMarchDuration = (distance: number, pathBend: number) =>
          THREE.MathUtils.clamp(
            (distance + Math.abs(pathBend) * 0.16) / SOLDIER_MARCH_SPEED,
            6,
            20,
          );
        const vehicleMarchDuration = (kind: CombatantKind, distance: number) =>
          THREE.MathUtils.clamp(
            distance / (kind === "launcher" ? LAUNCHER_DEPLOY_SPEED : TANK_DEPLOY_SPEED),
            7.5,
            20,
          );

        const pointAlongRoute = (
          route: Array<InstanceType<typeof THREE.Vector3>>,
          totalLength: number,
          progress: number,
        ) => {
          if (route.length < 2 || totalLength <= 0) return route[0].clone();
          let remaining = THREE.MathUtils.clamp(progress, 0, 1) * totalLength;
          for (let index = 1; index < route.length; index += 1) {
            const start = route[index - 1];
            const end = route[index];
            const segmentLength = start.distanceTo(end);
            if (remaining <= segmentLength || index === route.length - 1) {
              const segmentProgress = segmentLength > 0 ? remaining / segmentLength : 0;
              const point = start.clone().lerp(end, THREE.MathUtils.clamp(segmentProgress, 0, 1));
              point.y = terrainHeight(point.x, point.z) + 0.025;
              return point;
            }
            remaining -= segmentLength;
          }
          return route.at(-1)?.clone() ?? route[0].clone();
        };

        const positionIsClear = (x: number, z: number, vehicle = false) =>
          Math.abs(x) < MAP_WIDTH / 2 - 1 &&
          Math.abs(z) < MAP_DEPTH / 2 - 0.85 &&
          Math.abs(z - mainRoadZ(x)) > 0.85 &&
          PONDS.every((pond) => pondDistance(x, z, pond) > 1.38) &&
          Object.values(CAMPS).every(
            (camp) => (camp.x - x) ** 2 + (camp.z - z) ** 2 > 7.2,
          ) &&
          treePoints.every((tree) => (tree.x - x) ** 2 + (tree.z - z) ** 2 > 0.42) &&
          rockPoints.every((rock) => (rock.x - x) ** 2 + (rock.z - z) ** 2 > 0.5) &&
          (!vehicle || vehicleObstacles.every(
            (obstacle) =>
              (obstacle.x - x) ** 2 + (obstacle.z - z) ** 2 > (obstacle.radius + 0.1) ** 2,
          ));

        const findUnitPosition = (
          side: BattleSide,
          depth: number,
          requestedZ: number,
          vehicle = false,
        ) => {
          const direction = side === "bull" ? 1 : -1;
          let z = THREE.MathUtils.clamp(requestedZ, -MAP_DEPTH / 2 + 1, MAP_DEPTH / 2 - 1);
          for (let attempt = 0; attempt < 48; attempt += 1) {
            const x = battleFrontX(z) + direction * depth;
            if (positionIsClear(x, z, vehicle)) {
              return new THREE.Vector3(x, terrainHeight(x, z) + 0.025, z);
            }
            const offsetStep = (Math.floor(attempt / 2) + 1) * 0.48;
            z = THREE.MathUtils.clamp(
              requestedZ + (attempt % 2 === 0 ? offsetStep : -offsetStep),
              -MAP_DEPTH / 2 + 1,
              MAP_DEPTH / 2 - 1,
            );
          }
          const fallbackX = battleFrontX(z) + direction * depth;
          return new THREE.Vector3(fallbackX, terrainHeight(fallbackX, z) + 0.025, z);
        };

        const registerCombatant = (
          side: BattleSide,
          kind: CombatantKind,
          home: InstanceType<typeof THREE.Vector3>,
          phase: number,
        ) => {
          const tankLike = kind !== "soldier";
          const visual = tankLike
            ? createTankVisual(side, kind === "launcher")
            : createSoldierVisual(side);
          const group = visual.group;
          const campConfig = CAMPS[side];
          const exitDirection = side === "bear" ? 1 : -1;
          const campLane = ((Math.floor(phase * 3.7) % 5) - 2) * 0.12;
          const campDepth = 0.42 + (Math.floor(phase * 1.9) % 5) * 0.17;
          const campPosition = tankLike
            ? campLocalToWorld(side, 1.95, campLane * 0.28)
            : new THREE.Vector3(
                campConfig.x + exitDirection * campDepth,
                0,
                campConfig.z + campLane,
              );
          campPosition.y = terrainHeight(campPosition.x, campPosition.z) + 0.025;
          const deployRoute = createVehicleRoute(side, campPosition, home);
          const deployRouteLength = routeLength(deployRoute);
          const pathBend = (battleRandom() - 0.5) * 3.6;
          const deployDuration =
            kind === "soldier"
              ? soldierMarchDuration(deployRouteLength, pathBend)
              : vehicleMarchDuration(kind, deployRouteLength) + battleRandom() * 0.7;
          const territoryDepth = Math.abs(home.x - battleFrontX(home.z));
          const initialFormationHome = home.clone();
          initialFormationHome.x = formationXAtFront(
            battleFrontX(home.z, renderedFrontOffset),
            side,
            territoryDepth,
          );
          initialFormationHome.y = terrainHeight(initialFormationHome.x, initialFormationHome.z) + 0.025;
          const initialDeployProgress = battleRandom() * 1.35;
          const deploying = initialDeployProgress < 1;
          group.position.copy(deploying ? campPosition : initialFormationHome);
          group.rotation.y = side === "bear" ? 0 : Math.PI;
          scene.add(group);

          let skull: InstanceType<typeof THREE.Sprite> | null = null;
          if (kind === "soldier") {
            const skullMaterial = new THREE.SpriteMaterial({
              map: skullTexture,
              transparent: true,
              opacity: 0,
              depthWrite: false,
              depthTest: false,
            });
            skull = new THREE.Sprite(skullMaterial);
            skull.scale.set(0.5, 0.5, 1);
            skull.visible = false;
            skull.renderOrder = 20;
            scene.add(skull);
          }

          const materials = visual.materials;
          const combatant: Combatant = {
            side,
            kind,
            group,
            materials,
            originalColors: materials.map((material) => material.color.clone()),
            home: home.clone(),
            camp: campPosition,
            deploying,
            deployStartedAt: -initialDeployProgress * deployDuration,
            deployDuration,
            pathBend,
            deployRoute,
            deployRouteLength,
            territoryDepth,
            formationFrontOffset: renderedFrontOffset,
            phase,
            nextFireAt: deploying
              ? Number.POSITIVE_INFINITY
              : 1.2 + battleRandom() * (kind === "soldier" ? 3 : 4.5),
            alive: true,
            deathAt: -100,
            respawnAt: Number.POSITIVE_INFINITY,
            recoil: 0,
            turret: "turret" in visual ? visual.turret : null,
            turretBaseX: "turret" in visual ? visual.turret.position.x : 0,
            walkParts: "walkParts" in visual ? visual.walkParts : [],
            skull,
          };
          combatants.push(combatant);
        };

        (["bear", "bull"] as BattleSide[]).forEach((side, sideIndex) => {
          const tankZ = [-8.45, -6.1, -3.55, -1.35, 1.4, 3.65, 6.15, 8.5];
          tankZ.forEach((z, index) => {
            const depth = 3.65 + (index % 3) * 1.12;
            registerCombatant(side, "tank", findUnitPosition(side, depth, z, true), sideIndex * 80 + index * 1.7);
          });
          [-9.15, 9.15].forEach((z, index) => {
            registerCombatant(side, "launcher", findUnitPosition(side, 7.55 + index * 0.55, z, true), 30 + sideIndex * 80 + index);
          });
          const soldierCount = side === "bull" ? Math.round(27 * 1.3) : 27;
          for (let index = 0; index < soldierCount; index += 1) {
            const lane = index % 9;
            const rank = Math.floor(index / 9);
            const z = -8.75 + (lane / 8) * 17.5 + (battleRandom() - 0.5) * 0.32;
            const depth = 2.18 + rank * 0.92 + (lane % 2) * 0.22 + battleRandom() * 0.2;
            registerCombatant(side, "soldier", findUnitPosition(side, depth, z), 90 + sideIndex * 80 + index * 0.67);
          }
        });

        const projectileCoreGeometry = new THREE.SphereGeometry(0.09, 7, 5);
        const projectileTrailGeometry = new THREE.SphereGeometry(0.08, 6, 4);
        for (let index = 0; index < 72; index += 1) {
          const group = new THREE.Group();
          const coreMaterial = new THREE.MeshBasicMaterial({
            color: 0xffd46a,
            transparent: true,
            opacity: 1,
            depthWrite: false,
          });
          const trailMaterial = new THREE.MeshBasicMaterial({
            color: 0xff8a3b,
            transparent: true,
            opacity: 0.48,
            depthWrite: false,
          });
          const core = new THREE.Mesh(projectileCoreGeometry, coreMaterial);
          const trail = new THREE.Mesh(projectileTrailGeometry, trailMaterial);
          trail.position.z = 0.2;
          group.add(core, trail);
          group.visible = false;
          group.renderOrder = 8;
          scene.add(group);
          projectilePool.push({
            group,
            core,
            trail,
            coreMaterial,
            trailMaterial,
            active: false,
            kind: "bullet",
            side: "bull",
            startedAt: 0,
            duration: 1,
            arc: 0,
            start: new THREE.Vector3(),
            end: new THREE.Vector3(),
            target: null,
            lethality: 0,
          });
        }

        const explosionCoreGeometry = new THREE.IcosahedronGeometry(0.32, 1);
        const explosionRingGeometry = new THREE.TorusGeometry(0.3, 0.045, 6, 20);
        explosionRingGeometry.rotateX(Math.PI / 2);
        const explosionFireballGeometry = new THREE.IcosahedronGeometry(0.17, 1);
        const explosionSmokeGeometry = new THREE.IcosahedronGeometry(0.19, 1);
        const mushroomStemGeometry = new THREE.CylinderGeometry(0.25, 0.38, 1, 12, 2, true);
        const mushroomCapGeometry = new THREE.SphereGeometry(0.72, 18, 10);
        for (let index = 0; index < 42; index += 1) {
          const group = new THREE.Group();
          const coreMaterial = new THREE.MeshBasicMaterial({
            color: 0xffb14a,
            transparent: true,
            opacity: 0,
            depthWrite: false,
          });
          const ringMaterial = new THREE.MeshBasicMaterial({
            color: 0xff6a24,
            transparent: true,
            opacity: 0,
            depthWrite: false,
            side: THREE.DoubleSide,
          });
          const core = new THREE.Mesh(explosionCoreGeometry, coreMaterial);
          const ring = new THREE.Mesh(explosionRingGeometry, ringMaterial);
          ring.position.y = 0.025;
          const mushroomStemMaterial = new THREE.MeshStandardMaterial({
            color: 0x38352f,
            emissive: 0x261309,
            emissiveIntensity: 0.3,
            roughness: 1,
            transparent: true,
            opacity: 0,
            depthWrite: false,
            side: THREE.DoubleSide,
          });
          const mushroomCapMaterial = new THREE.MeshStandardMaterial({
            color: 0x302e2a,
            emissive: 0x321708,
            emissiveIntensity: 0.32,
            roughness: 1,
            transparent: true,
            opacity: 0,
            depthWrite: false,
          });
          const mushroomStem = new THREE.Mesh(mushroomStemGeometry, mushroomStemMaterial);
          const mushroomCap = new THREE.Mesh(mushroomCapGeometry, mushroomCapMaterial);
          mushroomStem.visible = false;
          mushroomCap.visible = false;
          group.add(core, ring, mushroomStem, mushroomCap);
          const fireballs: Array<InstanceType<typeof THREE.Mesh>> = [];
          const fireballMaterials: Array<InstanceType<typeof THREE.MeshBasicMaterial>> = [];
          for (let fireballIndex = 0; fireballIndex < 5; fireballIndex += 1) {
            const fireballMaterial = new THREE.MeshBasicMaterial({
              color: fireballIndex % 2 === 0 ? 0xffcf5c : 0xff6a27,
              transparent: true,
              opacity: 0,
              depthWrite: false,
            });
            const fireball = new THREE.Mesh(explosionFireballGeometry, fireballMaterial);
            fireballs.push(fireball);
            fireballMaterials.push(fireballMaterial);
            group.add(fireball);
          }
          const smoke: Array<InstanceType<typeof THREE.Mesh>> = [];
          const smokeMaterials: Array<InstanceType<typeof THREE.MeshStandardMaterial>> = [];
          for (let smokeIndex = 0; smokeIndex < 12; smokeIndex += 1) {
            const smokeMaterial = new THREE.MeshStandardMaterial({
              color: 0x252822,
              roughness: 1,
              transparent: true,
              opacity: 0,
              depthWrite: false,
            });
            const smokeMesh = new THREE.Mesh(explosionSmokeGeometry, smokeMaterial);
            smokeMesh.position.set(0, 0.15, 0);
            smoke.push(smokeMesh);
            smokeMaterials.push(smokeMaterial);
            group.add(smokeMesh);
          }
          group.visible = false;
          group.renderOrder = 7;
          scene.add(group);
          explosionPool.push({
            group,
            core,
            ring,
            mushroomStem,
            mushroomCap,
            fireballs,
            smoke,
            coreMaterial,
            ringMaterial,
            mushroomStemMaterial,
            mushroomCapMaterial,
            fireballMaterials,
            smokeMaterials,
            active: false,
            kind: "tank",
            startedAt: 0,
            duration: 1,
            power: 1,
          });
        }

        const battleFlashLight = new THREE.PointLight(0xff8738, 0, 8, 2.1);
        scene.add(battleFlashLight);
        let latestFlashAt = -100;
        let latestFlashPower = 0;

        const explosionStyle: Record<ExplosionKind, { power: number; duration: number; core: number; ring: number; smoke: number }> = {
          bullet: { power: 0.22, duration: 0.4, core: 0xffe59a, ring: 0xffa348, smoke: 0x46463f },
          tank: { power: 0.82, duration: 1.28, core: 0xffc04d, ring: 0xff6828, smoke: 0x2c2b26 },
          missile: { power: 1.15, duration: 1.62, core: 0xffd36a, ring: 0xff5925, smoke: 0x25241f },
          aircraft: { power: 1.72, duration: 2.05, core: 0xffe07b, ring: 0xff451d, smoke: 0x201f1c },
          nuke: { power: 5.2, duration: 7.4, core: 0xfff3bc, ring: 0xff7430, smoke: 0x292721 },
        };

        const spawnExplosion = (
          position: InstanceType<typeof THREE.Vector3>,
          kind: ExplosionKind,
          elapsed: number,
        ) => {
          const explosion = explosionPool.find((candidate) => !candidate.active) ?? explosionPool[0];
          const style = explosionStyle[kind];
          explosion.active = true;
          explosion.kind = kind;
          explosion.startedAt = elapsed;
          explosion.duration = style.duration;
          explosion.power = style.power;
          explosion.group.position.copy(position);
          explosion.group.visible = true;
          explosion.coreMaterial.color.setHex(style.core);
          explosion.ringMaterial.color.setHex(style.ring);
          explosion.mushroomStem.visible = kind === "nuke";
          explosion.mushroomCap.visible = kind === "nuke";
          explosion.mushroomStemMaterial.color.setHex(style.smoke);
          explosion.mushroomCapMaterial.color.setHex(style.smoke);
          explosion.mushroomStemMaterial.opacity = 0;
          explosion.mushroomCapMaterial.opacity = 0;
          explosion.fireballMaterials.forEach((material, index) => {
            material.color.setHex(index % 2 === 0 ? style.core : style.ring);
          });
          explosion.smokeMaterials.forEach((material) => material.color.setHex(style.smoke));
          latestFlashAt = elapsed;
          latestFlashPower = style.power;
          battleFlashLight.position.copy(position).add(new THREE.Vector3(0, 0.45, 0));
          battleFlashLight.color.setHex(style.core);
        };

        const killCombatant = (combatant: Combatant, elapsed: number) => {
          if (!combatant.alive) return;
          combatant.alive = false;
          combatant.deploying = false;
          combatant.group.visible = true;
          combatant.deathAt = elapsed;
          combatant.respawnAt =
            elapsed +
            (combatant.kind === "soldier"
              ? 1.9 + battleRandom() * 1.3
              : combatant.kind === "tank"
                ? 3 + battleRandom() * 1.6
                : 3.4 + battleRandom() * 1.8);
          combatant.recoil = 0;
          if (combatant.kind !== "soldier") {
            combatant.materials.forEach((material) => {
              material.color.setHex(0x070907);
              material.roughness = 1;
              material.metalness = 0;
            });
          }
          if (combatant.skull) {
            combatant.skull.visible = true;
            const skullMaterial = combatant.skull.material as InstanceType<typeof THREE.SpriteMaterial>;
            skullMaterial.opacity = 1;
          }
        };

        const damageArea = (
          position: InstanceType<typeof THREE.Vector3>,
          radius: number,
          attackingSide: BattleSide,
          maxKills: number,
          elapsed: number,
        ) => {
          const candidates = combatants
            .filter((combatant) => combatant.alive && combatant.side !== attackingSide)
            .map((combatant) => ({
              combatant,
              distance: Math.hypot(
                combatant.group.position.x - position.x,
                combatant.group.position.z - position.z,
              ),
            }))
            .filter(({ distance }) => distance < radius)
            .sort((left, right) => left.distance - right.distance);
          let killed = 0;
          candidates.forEach(({ combatant, distance }, index) => {
            if (killed >= maxKills) return;
            const chance = Math.max(0.18, 0.94 - distance / radius);
            if ((index === 0 && radius > 1.2) || battleRandom() < chance) {
              killCombatant(combatant, elapsed);
              killed += 1;
            }
          });
        };

        const charredCampColor = new THREE.Color(0x070706);
        const extinguishedEmissive = new THREE.Color(0x000000);

        const scorchCamp = (side: BattleSide, elapsed: number) => {
          const campVisual = campVisuals[side];
          if (!campVisual || campVisual.scorchedAt !== null) return;
          campVisual.scorchedAt = elapsed;
          campVisual.scorch.visible = true;
        };

        const updateScorchedCamps = (elapsed: number) => {
          Object.values(campVisuals).forEach((campVisual) => {
            if (!campVisual || campVisual.scorchedAt === null) return;
            const scorchProgress = smoothstep(
              0,
              1,
              THREE.MathUtils.clamp((elapsed - campVisual.scorchedAt - 0.18) / 2.5, 0, 1),
            );
            const materialDarkness = scorchProgress * 0.92;
            campVisual.scorchMaterial.opacity = scorchProgress * 0.9;
            campVisual.materials.forEach((snapshot) => {
              snapshot.material.color.lerpColors(snapshot.color, charredCampColor, materialDarkness);
              snapshot.material.emissive.lerpColors(snapshot.emissive, extinguishedEmissive, scorchProgress);
              snapshot.material.emissiveIntensity = THREE.MathUtils.lerp(
                snapshot.emissiveIntensity,
                0,
                scorchProgress,
              );
              snapshot.material.roughness = THREE.MathUtils.lerp(snapshot.roughness, 1, scorchProgress);
              snapshot.material.metalness = THREE.MathUtils.lerp(
                snapshot.metalness,
                Math.min(snapshot.metalness, 0.04),
                scorchProgress,
              );
            });
          });
        };

        const triggerCampNuke = (
          losingSide: BattleSide,
          winningSide: BattleSide,
          elapsed: number,
        ) => {
          const camp = CAMPS[losingSide];
          scorchCamp(losingSide, elapsed);
          const blastCenter = new THREE.Vector3(
            camp.x + (losingSide === "bear" ? 0.9 : -0.9),
            terrainHeight(camp.x, camp.z) + 0.22,
            camp.z,
          );
          spawnExplosion(blastCenter, "nuke", elapsed);
          [
            [0.7, -0.9],
            [-0.8, 0.8],
            [1.05, 0.2],
            [-1.1, -0.25],
          ].forEach(([offsetX, offsetZ], index) => {
            const secondary = new THREE.Vector3(
              blastCenter.x + offsetX,
              blastCenter.y + 0.08,
              blastCenter.z + offsetZ,
            );
            spawnExplosion(secondary, index % 2 === 0 ? "missile" : "tank", elapsed - 0.03 * index);
          });
          damageArea(blastCenter, 7.6, winningSide, 999, elapsed);
        };

        const spawnProjectile = (
          kind: ProjectileKind,
          side: BattleSide,
          start: InstanceType<typeof THREE.Vector3>,
          end: InstanceType<typeof THREE.Vector3>,
          target: Combatant | null,
          lethality: number,
          elapsed: number,
        ) => {
          if (!battleCombatActive) return;
          const projectile = projectilePool.find((candidate) => !candidate.active);
          if (!projectile) return;
          const distance = start.distanceTo(end);
          projectile.active = true;
          projectile.kind = kind;
          projectile.side = side;
          projectile.startedAt = elapsed;
          projectile.start.copy(start);
          projectile.end.copy(end);
          projectile.target = target;
          projectile.lethality = lethality;
          projectile.group.position.copy(start);
          projectile.group.visible = true;

          if (kind === "bullet") {
            projectile.duration = THREE.MathUtils.clamp(distance / 20, 0.25, 0.68);
            projectile.arc = 0.08;
            projectile.core.scale.setScalar(0.34);
            projectile.trail.scale.set(0.2, 0.2, 1.65);
            projectile.coreMaterial.color.setHex(side === "bull" ? 0xb7ff8c : 0xffa189);
            projectile.trailMaterial.color.setHex(0xffd477);
            projectile.trailMaterial.opacity = 0.48;
          } else if (kind === "shell") {
            projectile.duration = THREE.MathUtils.clamp(distance / 11.5, 0.58, 1.35);
            projectile.arc = 0.55 + distance * 0.025;
            projectile.core.scale.setScalar(0.72);
            projectile.trail.scale.set(0.34, 0.34, 2.1);
            projectile.coreMaterial.color.setHex(0xffc54f);
            projectile.trailMaterial.color.setHex(0xff6b2d);
            projectile.trailMaterial.opacity = 0.62;
          } else if (kind === "missile") {
            projectile.duration = THREE.MathUtils.clamp(distance / 8.2, 0.85, 1.85);
            projectile.arc = 1.75 + distance * 0.035;
            projectile.core.scale.set(0.62, 0.62, 1.8);
            projectile.trail.scale.set(0.46, 0.46, 3.25);
            projectile.coreMaterial.color.setHex(0xfff1b0);
            projectile.trailMaterial.color.setHex(0xff7435);
            projectile.trailMaterial.opacity = 0.72;
          } else {
            projectile.duration = THREE.MathUtils.clamp(distance / 7.8, 1.05, 1.75);
            projectile.arc = 0.38;
            projectile.core.scale.set(0.7, 0.7, 1.42);
            projectile.trail.scale.set(0.22, 0.22, 0.7);
            projectile.coreMaterial.color.setHex(0x242924);
            projectile.trailMaterial.color.setHex(0xff8d3b);
            projectile.trailMaterial.opacity = 0.38;
          }
          projectile.group.lookAt(end);
        };

        const findTarget = (attacker: Combatant) => {
          let candidates = combatants.filter(
            (combatant) =>
              combatant.alive &&
              !combatant.deploying &&
              combatant.side !== attacker.side,
          );
          if (attacker.kind === "launcher") {
            const armored = candidates.filter((combatant) => combatant.kind !== "soldier");
            if (armored.length > 0 && battleRandom() < 0.72) candidates = armored;
          } else if (attacker.kind === "soldier") {
            const infantry = candidates.filter((combatant) => combatant.kind === "soldier");
            if (infantry.length > 0 && battleRandom() < 0.78) candidates = infantry;
          }
          candidates.sort(
            (left, right) =>
              left.group.position.distanceToSquared(attacker.group.position) -
              right.group.position.distanceToSquared(attacker.group.position),
          );
          const selectionSize = Math.min(5, candidates.length);
          return selectionSize > 0 ? candidates[Math.floor(battleRandom() * selectionSize)] : null;
        };

        const fireCombatant = (combatant: Combatant, elapsed: number) => {
          if (!battleCombatActive) return;
          const target = findTarget(combatant);
          if (!target) {
            combatant.nextFireAt = elapsed + 1.5;
            return;
          }
          const kind: ProjectileKind =
            combatant.kind === "soldier" ? "bullet" : combatant.kind === "launcher" ? "missile" : "shell";
          const start = combatant.group.position.clone();
          start.y += combatant.kind === "soldier" ? 0.48 : combatant.kind === "launcher" ? 0.67 : 0.55;
          const facingDirection = combatant.side === "bear" ? 1 : -1;
          start.x += facingDirection * (combatant.kind === "soldier" ? 0.25 : 0.62);
          const end = target.group.position.clone();
          end.y += target.kind === "soldier" ? 0.36 : 0.34;
          const lethality =
            kind === "bullet"
              ? target.kind === "soldier" ? 0.2 : 0.025
              : kind === "shell"
                ? target.kind === "soldier" ? 0.62 : 0.3
                : target.kind === "soldier" ? 0.8 : 0.58;
          spawnProjectile(kind, combatant.side, start, end, target, lethality, elapsed);
          combatant.recoil = 1;
          combatant.nextFireAt =
            elapsed +
            (combatant.kind === "soldier"
              ? 2.2 + battleRandom() * 3.2
              : combatant.kind === "tank"
                ? 4.2 + battleRandom() * 3.8
                : 7.2 + battleRandom() * 5.2);
        };

        let nextTerritoryStrikeAt = 2.4;
        let territoryStrikeIndex = 0;
        const updateTerritoryStrikes = (elapsed: number) => {
          if (!battleCombatActive) return;
          if (elapsed < nextTerritoryStrikeAt) return;
          const attackingSide: BattleSide = territoryStrikeIndex % 2 === 0 ? "bear" : "bull";
          const enemySide: BattleSide = attackingSide === "bear" ? "bull" : "bear";
          const potentialTargets = combatants.filter(
            (combatant) => combatant.alive && combatant.side === enemySide,
          );
          const target =
            potentialTargets.length > 0 && battleRandom() < 0.58
              ? potentialTargets[Math.floor(battleRandom() * potentialTargets.length)]
              : null;
          const targetZ = target
            ? target.group.position.z
            : (battleRandom() - 0.5) * (MAP_DEPTH - 2.6);
          const enemyDirection = attackingSide === "bear" ? 1 : -1;
          const targetX = target
            ? target.group.position.x
            : THREE.MathUtils.clamp(
                battleFrontX(targetZ, renderedFrontOffset) + enemyDirection * (2.8 + battleRandom() * 8.4),
                -MAP_WIDTH / 2 + 1,
                MAP_WIDTH / 2 - 1,
              );
          const targetPoint = new THREE.Vector3(
            targetX,
            terrainHeight(targetX, targetZ) + 0.06,
            targetZ,
          );
          const camp = CAMPS[attackingSide];
          const launchDirection = attackingSide === "bear" ? 1 : -1;
          const launchX = camp.x + launchDirection * 2.05;
          const launchZ = camp.z + (battleRandom() - 0.5) * 2.1;
          const launchPoint = new THREE.Vector3(
            launchX,
            terrainHeight(launchX, launchZ) + 0.82,
            launchZ,
          );
          const projectileKind: ProjectileKind = territoryStrikeIndex % 4 === 0 ? "missile" : "shell";
          spawnProjectile(
            projectileKind,
            attackingSide,
            launchPoint,
            targetPoint,
            target,
            projectileKind === "missile" ? 0.68 : 0.34,
            elapsed,
          );
          territoryStrikeIndex += 1;
          nextTerritoryStrikeAt = elapsed + 0.95 + battleRandom() * 1.4;
        };

        const createFighterPlanformGeometry = (
          outline: readonly FighterPlanformPoint[],
          thickness: number,
        ) => {
          const shape = new THREE.Shape();
          outline.forEach(([x, z], index) => {
            if (index === 0) shape.moveTo(x, z);
            else shape.lineTo(x, z);
          });
          shape.closePath();
          const geometry = new THREE.ExtrudeGeometry(shape, {
            depth: thickness,
            bevelEnabled: false,
          });
          geometry.translate(0, 0, -thickness / 2);
          geometry.rotateX(Math.PI / 2);
          return geometry;
        };
        const createFighterFinGeometry = (outline: readonly FighterPlanformPoint[]) => {
          const shape = new THREE.Shape();
          outline.forEach(([x, y], index) => {
            if (index === 0) shape.moveTo(x, y);
            else shape.lineTo(x, y);
          });
          shape.closePath();
          const geometry = new THREE.ExtrudeGeometry(shape, {
            depth: 0.065,
            bevelEnabled: false,
          });
          geometry.translate(0, 0, -0.0325);
          return geometry;
        };

        const fighterGroup = new THREE.Group();
        const fighterTeamMaterial = createUnitMaterial(bullUnitColor, 0.48, 0.32);
        const fighterDarkMaterial = createUnitMaterial(0x111917, 0.54, 0.4);
        const fighterCanopyMaterial = new THREE.MeshStandardMaterial({
          color: 0x10191d,
          emissive: 0x081216,
          emissiveIntensity: 0.35,
          roughness: 0.16,
          metalness: 0.62,
        });

        addUnitPart(
          fighterGroup,
          createFighterPlanformGeometry(STEALTH_FIGHTER_AIRFRAME, 0.1),
          fighterTeamMaterial,
          [0, 0, 0],
        );
        addUnitPart(
          fighterGroup,
          createFighterPlanformGeometry(STEALTH_FIGHTER_SPINE, 0.22),
          fighterTeamMaterial,
          [0, 0.1, 0],
        );

        const fighterNoseGeometry = new THREE.ConeGeometry(0.19, 0.74, 4);
        fighterNoseGeometry.rotateZ(-Math.PI / 2);
        addUnitPart(
          fighterGroup,
          fighterNoseGeometry,
          fighterTeamMaterial,
          [1.43, 0.08, 0],
        );

        const fighterCanopy = addUnitPart(
          fighterGroup,
          new THREE.DodecahedronGeometry(0.28, 0),
          fighterCanopyMaterial,
          [0.55, 0.27, 0],
          [0, 0, -0.06],
        );
        fighterCanopy.scale.set(1.58, 0.48, 0.78);

        [-1, 1].forEach((side) => {
          addUnitPart(
            fighterGroup,
            new THREE.BoxGeometry(0.68, 0.15, 0.13),
            fighterDarkMaterial,
            [0.02, 0.06, side * 0.31],
            [0, side * 0.1, 0],
          );
        });

        const starboardTailplane = createFighterPlanformGeometry(STEALTH_FIGHTER_TAILPLANE, 0.055);
        const portTailplane = createFighterPlanformGeometry(
          STEALTH_FIGHTER_TAILPLANE.map(([x, z]) => [x, -z] as const),
          0.055,
        );
        addUnitPart(fighterGroup, starboardTailplane, fighterTeamMaterial, [0, 0.045, 0]);
        addUnitPart(fighterGroup, portTailplane, fighterTeamMaterial, [0, 0.045, 0]);

        [-1, 1].forEach((side) => {
          addUnitPart(
            fighterGroup,
            createFighterFinGeometry(STEALTH_FIGHTER_FIN_PROFILE),
            fighterTeamMaterial,
            [0, 0.08, side * 0.32],
            [side * STEALTH_FIGHTER_FIN_CANT_RADIANS, 0, 0],
          );
        });

        const fighterEngineGeometry = new THREE.CylinderGeometry(0.105, 0.135, 0.56, 8);
        fighterEngineGeometry.rotateZ(Math.PI / 2);
        STEALTH_FIGHTER_ENGINE_OFFSETS.forEach((engineZ) => {
          addUnitPart(
            fighterGroup,
            fighterEngineGeometry,
            fighterDarkMaterial,
            [-1.36, 0.04, engineZ],
          );
        });

        const fighterExhaustMaterial = new THREE.MeshBasicMaterial({
          color: 0xff9a46,
          transparent: true,
          opacity: 0.82,
          depthWrite: false,
        });
        const fighterExhaust = new THREE.Group();
        fighterExhaust.position.set(-1.67, 0.04, 0);
        STEALTH_FIGHTER_ENGINE_OFFSETS.forEach((engineZ) => {
          const plume = new THREE.Mesh(
            new THREE.SphereGeometry(0.11, 7, 5),
            fighterExhaustMaterial,
          );
          plume.position.set(0, 0, engineZ);
          fighterExhaust.add(plume);
        });
        fighterGroup.add(fighterExhaust);
        fighterGroup.scale.setScalar(0.9);
        fighterGroup.visible = false;
        scene.add(fighterGroup);

        const fighterState = {
          active: false,
          side: "bear" as BattleSide,
          startedAt: 0,
          duration: 5.3,
          nextPassAt: 5.5,
          passIndex: 0,
          z: 0,
          droppedFront: false,
          droppedEnemy: false,
          start: new THREE.Vector3(),
          end: new THREE.Vector3(),
        };

        const startFighterPass = (elapsed: number) => {
          fighterState.active = true;
          fighterState.side = fighterState.passIndex % 2 === 0 ? "bear" : "bull";
          fighterState.startedAt = elapsed;
          fighterState.duration = 5 + battleRandom() * 0.8;
          fighterState.z = (battleRandom() - 0.5) * (MAP_DEPTH - 4.4);
          fighterState.droppedFront = false;
          fighterState.droppedEnemy = false;
          const fromLeft = fighterState.side === "bear";
          fighterState.start.set(fromLeft ? -MAP_WIDTH / 2 - 7 : MAP_WIDTH / 2 + 7, 6.7, fighterState.z);
          fighterState.end.set(fromLeft ? MAP_WIDTH / 2 + 7 : -MAP_WIDTH / 2 - 7, 6.15, fighterState.z * 0.72);
          fighterGroup.position.copy(fighterState.start);
          fighterGroup.rotation.set(0, fromLeft ? 0 : Math.PI, 0);
          fighterTeamMaterial.color.setHex(fighterState.side === "bull" ? bullUnitColor : bearUnitColor);
          fighterGroup.visible = true;
          fighterState.passIndex += 1;
        };

        const chooseAirTarget = (frontTarget: boolean) => {
          const enemies = combatants.filter(
            (combatant) => combatant.alive && combatant.side !== fighterState.side,
          );
          enemies.sort((left, right) => {
            if (frontTarget) {
              const leftDistance = Math.abs(left.group.position.x - battleFrontX(left.group.position.z, renderedFrontOffset));
              const rightDistance = Math.abs(right.group.position.x - battleFrontX(right.group.position.z, renderedFrontOffset));
              return leftDistance - rightDistance;
            }
            const leftArmor = left.kind === "soldier" ? 1 : 0;
            const rightArmor = right.kind === "soldier" ? 1 : 0;
            return leftArmor - rightArmor;
          });
          const selectionSize = Math.min(frontTarget ? 5 : 4, enemies.length);
          return selectionSize > 0 ? enemies[Math.floor(battleRandom() * selectionSize)] : null;
        };

        const dropFighterBomb = (frontTarget: boolean, elapsed: number) => {
          const target = chooseAirTarget(frontTarget);
          const targetZ = target
            ? target.group.position.z
            : fighterState.z + (battleRandom() - 0.5) * 2.6;
          const enemyDirection = fighterState.side === "bull" ? -1 : 1;
          const targetX = target
            ? target.group.position.x
            : battleFrontX(targetZ, renderedFrontOffset) + (frontTarget ? 0 : enemyDirection * 5.2);
          const end = new THREE.Vector3(targetX, terrainHeight(targetX, targetZ) + 0.05, targetZ);
          spawnProjectile(
            "bomb",
            fighterState.side,
            fighterGroup.position.clone(),
            end,
            target,
            0.92,
            elapsed,
          );
        };

        const helicopterGroup = new THREE.Group();
        const helicopterGreenMaterial = createUnitMaterial(0x2d713f, 0.7, 0.12);
        const helicopterAccentMaterial = createUnitMaterial(0x4f8c4d, 0.68, 0.1);
        const helicopterDarkMaterial = createUnitMaterial(0x163a25, 0.76, 0.2);
        const helicopterMetalMaterial = createUnitMaterial(0x223c2c, 0.58, 0.38);
        const helicopterWheelMaterial = createUnitMaterial(0x08110d, 0.94, 0.04);
        const helicopterGlassMaterial = new THREE.MeshStandardMaterial({
          color: 0x315c5c,
          emissive: 0x0c2423,
          emissiveIntensity: 0.26,
          roughness: 0.24,
          metalness: 0.28,
        });

        addUnitPart(
          helicopterGroup,
          new THREE.BoxGeometry(1.18, 0.56, 0.72),
          helicopterGreenMaterial,
          [-0.08, 0.02, 0],
        );
        const helicopterNose = addUnitPart(
          helicopterGroup,
          new THREE.DodecahedronGeometry(0.43, 0),
          helicopterGreenMaterial,
          [0.66, -0.09, 0],
          [0, 0, -0.08],
        );
        helicopterNose.scale.set(1.18, 0.7, 0.86);
        addUnitPart(
          helicopterGroup,
          new THREE.BoxGeometry(0.72, 0.38, 0.6),
          helicopterGlassMaterial,
          [0.42, 0.27, 0],
          [0, 0, -0.12],
        );
        addUnitPart(
          helicopterGroup,
          new THREE.BoxGeometry(0.76, 0.36, 0.62),
          helicopterAccentMaterial,
          [-0.28, 0.34, 0],
        );
        [-0.385, 0.385].forEach((localZ) => {
          addUnitPart(
            helicopterGroup,
            new THREE.BoxGeometry(0.84, 0.28, 0.055),
            helicopterDarkMaterial,
            [-0.02, -0.13, localZ],
            [0, 0, -0.04],
          );
        });
        addUnitPart(
          helicopterGroup,
          new THREE.BoxGeometry(0.82, 0.07, 1.5),
          helicopterAccentMaterial,
          [0.02, -0.08, 0],
          [0, 0, -0.03],
        );

        const helicopterTailGeometry = new THREE.CylinderGeometry(0.042, 0.175, 2.06, 8);
        helicopterTailGeometry.rotateZ(Math.PI / 2);
        addUnitPart(
          helicopterGroup,
          helicopterTailGeometry,
          helicopterGreenMaterial,
          [-1.34, 0.28, 0],
          [0, 0, -0.045],
        );
        const helicopterTailRoot = addUnitPart(
          helicopterGroup,
          new THREE.DodecahedronGeometry(0.23, 0),
          helicopterGreenMaterial,
          [-0.48, 0.27, 0],
        );
        helicopterTailRoot.scale.set(1.35, 0.72, 0.86);

        const helicopterTailFinProfile = new THREE.Shape();
        helicopterTailFinProfile.moveTo(-0.3, -0.15);
        helicopterTailFinProfile.lineTo(0.18, -0.14);
        helicopterTailFinProfile.lineTo(0.04, 0.48);
        helicopterTailFinProfile.lineTo(-0.16, 0.64);
        helicopterTailFinProfile.closePath();
        const helicopterTailFinGeometry = new THREE.ExtrudeGeometry(helicopterTailFinProfile, {
          depth: 0.08,
          bevelEnabled: false,
        });
        helicopterTailFinGeometry.translate(0, 0, -0.04);
        addUnitPart(
          helicopterGroup,
          helicopterTailFinGeometry,
          helicopterAccentMaterial,
          [-2.12, 0.34, 0],
        );
        addUnitPart(
          helicopterGroup,
          new THREE.BoxGeometry(0.48, 0.04, 0.82),
          helicopterGreenMaterial,
          [-1.98, 0.36, 0],
          [0, -0.08, 0],
        );
        addUnitPart(
          helicopterGroup,
          new THREE.CylinderGeometry(0.04, 0.052, 0.48, 7),
          helicopterMetalMaterial,
          [-0.12, 0.76, 0],
        );

        const helicopterMainRotor = new THREE.Group();
        helicopterMainRotor.position.set(-0.12, 1.01, 0);
        helicopterGroup.add(helicopterMainRotor);
        addUnitPart(
          helicopterMainRotor,
          new THREE.BoxGeometry(3.8, 0.028, 0.09),
          helicopterDarkMaterial,
          [0, 0, 0],
        );
        addUnitPart(
          helicopterMainRotor,
          new THREE.BoxGeometry(0.09, 0.028, 3.8),
          helicopterDarkMaterial,
          [0, 0, 0],
        );

        const helicopterTailRotor = new THREE.Group();
        helicopterTailRotor.position.set(-2.2, 0.54, -0.15);
        helicopterGroup.add(helicopterTailRotor);
        const helicopterTailRotorGuard = new THREE.TorusGeometry(0.39, 0.014, 5, 28);
        addUnitPart(
          helicopterTailRotor,
          helicopterTailRotorGuard,
          helicopterMetalMaterial,
          [0, 0, 0],
        );
        const helicopterTailRotorHubGeometry = new THREE.CylinderGeometry(0.085, 0.085, 0.16, 10);
        helicopterTailRotorHubGeometry.rotateX(Math.PI / 2);
        addUnitPart(
          helicopterTailRotor,
          helicopterTailRotorHubGeometry,
          helicopterMetalMaterial,
          [0, 0, 0],
        );
        const helicopterTailRotorBladeGeometry = new THREE.BoxGeometry(0.075, 0.34, 0.028);
        [0, (Math.PI * 2) / 3, (Math.PI * 4) / 3].forEach((angle) => {
          addUnitPart(
            helicopterTailRotor,
            helicopterTailRotorBladeGeometry,
            helicopterDarkMaterial,
            [-Math.sin(angle) * 0.18, Math.cos(angle) * 0.18, 0],
            [0, 0, angle],
          );
        });
        const helicopterRearLightMaterial = new THREE.MeshStandardMaterial({
          color: 0xff6f6b,
          emissive: 0x8e1717,
          emissiveIntensity: 1.1,
          roughness: 0.35,
        });
        addUnitPart(
          helicopterGroup,
          new THREE.SphereGeometry(0.045, 8, 6),
          helicopterRearLightMaterial,
          [-2.43, 0.42, 0],
        );

        const helicopterWheelGeometry = new THREE.CylinderGeometry(0.13, 0.13, 0.09, 9);
        helicopterWheelGeometry.rotateX(Math.PI / 2);
        [-0.45, 0.45].forEach((localZ) => {
          addUnitPart(
            helicopterGroup,
            new THREE.CylinderGeometry(0.025, 0.035, 0.45, 6),
            helicopterMetalMaterial,
            [-0.18, -0.31, localZ],
          );
          addUnitPart(
            helicopterGroup,
            helicopterWheelGeometry,
            helicopterWheelMaterial,
            [-0.18, -0.55, localZ],
          );
        });
        addUnitPart(
          helicopterGroup,
          new THREE.CylinderGeometry(0.018, 0.026, 0.3, 6),
          helicopterMetalMaterial,
          [-1.82, -0.02, 0],
          [0, 0, -0.18],
        );
        addUnitPart(
          helicopterGroup,
          helicopterWheelGeometry,
          helicopterWheelMaterial,
          [-1.86, -0.18, 0],
        );

        const helicopterRocketPodGeometry = new THREE.CylinderGeometry(0.15, 0.15, 0.6, 10);
        helicopterRocketPodGeometry.rotateZ(-Math.PI / 2);
        const helicopterRocketFaceGeometry = new THREE.CircleGeometry(0.132, 10);
        helicopterRocketFaceGeometry.rotateY(Math.PI / 2);
        [-0.63, 0.63].forEach((localZ) => {
          addUnitPart(
            helicopterGroup,
            helicopterRocketPodGeometry,
            helicopterDarkMaterial,
            [0.08, -0.25, localZ],
          );
          addUnitPart(
            helicopterGroup,
            helicopterRocketFaceGeometry,
            helicopterWheelMaterial,
            [0.39, -0.25, localZ],
          );
          addUnitPart(
            helicopterGroup,
            new THREE.BoxGeometry(0.5, 0.07, 0.12),
            helicopterMetalMaterial,
            [-0.03, -0.08, localZ * 0.66],
          );
        });

        const helicopterCannonGeometry = new THREE.CylinderGeometry(0.028, 0.042, 0.92, 7);
        helicopterCannonGeometry.rotateZ(-Math.PI / 2);
        addUnitPart(
          helicopterGroup,
          new THREE.SphereGeometry(0.12, 8, 6),
          helicopterDarkMaterial,
          [0.94, -0.31, 0],
        );
        addUnitPart(
          helicopterGroup,
          helicopterCannonGeometry,
          helicopterMetalMaterial,
          [1.37, -0.34, 0],
          [0, 0, -0.04],
        );
        helicopterGroup.scale.setScalar(0.82);
        helicopterGroup.position.set(10.5, 5, 0);
        scene.add(helicopterGroup);

        const helicopterState = {
          nextFireAt: HELICOPTER_INITIAL_FIRE_DELAY,
          rocketSide: 1,
        };

        const endBattleCombat = (
          losingSide: BattleSide,
          winningSide: BattleSide,
          elapsed: number,
        ) => {
          if (!battleCombatActive) return;
          battleCombatActive = false;
          defeatedSide = losingSide;
          nextTerritoryStrikeAt = Number.POSITIVE_INFINITY;

          projectilePool.forEach((projectile) => {
            projectile.active = false;
            projectile.target = null;
            projectile.group.visible = false;
          });

          combatants.forEach((combatant) => {
            const resolution = battleUnitResolution(combatant.side, winningSide);
            combatant.nextFireAt = Number.POSITIVE_INFINITY;
            combatant.respawnAt = Number.POSITIVE_INFINITY;
            if (resolution.visible) return;
            combatant.alive = false;
            combatant.deploying = false;
            combatant.deathAt = elapsed;
            combatant.group.visible = false;
            combatant.recoil = 0;
            if (combatant.skull) combatant.skull.visible = false;
          });

          fighterState.active = false;
          fighterState.nextPassAt = Number.POSITIVE_INFINITY;
          fighterGroup.visible = false;
          helicopterState.nextFireAt = Number.POSITIVE_INFINITY;
          helicopterGroup.visible = battleUnitResolution("bull", winningSide).visible;
        };

        const reviveCombatant = (combatant: Combatant, elapsed: number) => {
          if (!battleCombatActive || combatant.side === defeatedSide) return;
          combatant.alive = true;
          combatant.deathAt = -100;
          combatant.respawnAt = Number.POSITIVE_INFINITY;
          combatant.deploying = true;
          combatant.deployStartedAt = elapsed + 0.08 + battleRandom() * 0.42;
          combatant.pathBend = (battleRandom() - 0.5) * 3.6;
          combatant.deployDuration =
            combatant.kind === "soldier"
              ? soldierMarchDuration(combatant.deployRouteLength, combatant.pathBend)
              : vehicleMarchDuration(combatant.kind, combatant.deployRouteLength) + battleRandom() * 0.7;
          combatant.group.position.copy(combatant.camp);
          combatant.group.visible = false;
          combatant.group.rotation.set(0, combatant.side === "bear" ? 0 : Math.PI, 0);
          combatant.materials.forEach((material, index) => {
            material.color.copy(combatant.originalColors[index]);
            material.roughness = combatant.kind === "soldier" ? 0.9 : 0.75;
            material.metalness = combatant.kind === "soldier" ? 0.02 : 0.1;
          });
          combatant.nextFireAt = Number.POSITIVE_INFINITY;
          if (combatant.skull) combatant.skull.visible = false;
        };

        const frontSafetyForCombatant = (
          combatant: Combatant,
          z: number,
        ) => {
          const frontX = battleFrontX(z, renderedFrontOffset);
          const safeMargin = combatant.kind === "soldier"
            ? THREE.MathUtils.clamp(combatant.territoryDepth * 0.34, 0.46, 1.28)
            : THREE.MathUtils.clamp(combatant.territoryDepth * 0.24, 0.68, 1.48);
          const hardMargin = Math.min(safeMargin, FRONT_MIN_VISIBLE_MARGIN);
          return {
            frontX,
            safeX: combatant.side === "bull" ? frontX + safeMargin : frontX - safeMargin,
            hardX: combatant.side === "bull" ? frontX + hardMargin : frontX - hardMargin,
          };
        };

        const keepCombatantInTerritory = (
          combatant: Combatant,
          position: InstanceType<typeof THREE.Vector3>,
        ) => {
          const safety = frontSafetyForCombatant(combatant, position.z);
          position.x = combatant.side === "bull"
            ? Math.max(position.x, safety.safeX)
            : Math.min(position.x, safety.safeX);
          position.y = terrainHeight(position.x, position.z) + 0.025;
          return position;
        };

        const correctRenderedCombatantTerritory = (
          combatant: Combatant,
          delta: number,
        ) => {
          if (!combatant.group.visible) return;
          const position = combatant.group.position;
          const safety = frontSafetyForCombatant(combatant, position.z);
          const isWrongSide = combatant.side === "bull"
            ? position.x < safety.hardX
            : position.x > safety.hardX;
          if (!isWrongSide) return;
          const response = 1 - Math.exp(-delta * 28);
          const softX = THREE.MathUtils.lerp(position.x, safety.safeX, response);
          position.x = combatant.side === "bull"
            ? Math.max(softX, safety.hardX)
            : Math.min(softX, safety.hardX);
          position.y = terrainHeight(position.x, position.z) + 0.025;
        };

        const formationPosition = (
          combatant: Combatant,
          z = combatant.home.z,
          advance = 0,
        ) => {
          const x = formationXAtFront(
            battleFrontX(z, combatant.formationFrontOffset),
            combatant.side,
            combatant.territoryDepth,
            advance,
          );
          return new THREE.Vector3(x, terrainHeight(x, z) + 0.025, z);
        };

        const placeCombatantSafely = (
          combatant: Combatant,
          position: InstanceType<typeof THREE.Vector3>,
        ) => {
          const clearance = combatant.kind === "soldier"
            ? 0.16
            : combatant.kind === "launcher"
              ? 0.36
              : 0.32;
          const fallbackXDirection = combatant.side === "bull" ? 1 : -1;
          keepCombatantInTerritory(combatant, position);

          for (let pass = 0; pass < 4; pass += 1) {
            PONDS.forEach((pond) => {
              const cos = Math.cos(-pond.rotation);
              const sin = Math.sin(-pond.rotation);
              const offsetX = position.x - pond.x;
              const offsetZ = position.z - pond.z;
              let localX = offsetX * cos - offsetZ * sin;
              let localZ = offsetX * sin + offsetZ * cos;
              const targetDistance = 0.95 + clearance / Math.min(pond.radiusX, pond.radiusZ);
              const normalizedDistance = Math.sqrt(
                (localX / pond.radiusX) ** 2 + (localZ / pond.radiusZ) ** 2,
              );
              if (normalizedDistance >= targetDistance) return;
              if (normalizedDistance < 0.0001) {
                localX = fallbackXDirection * pond.radiusX;
                localZ = 0;
              }
              const currentDistance = Math.max(
                0.0001,
                Math.sqrt((localX / pond.radiusX) ** 2 + (localZ / pond.radiusZ) ** 2),
              );
              const scale = targetDistance / currentDistance;
              localX *= scale;
              localZ *= scale;
              const rotateCos = Math.cos(pond.rotation);
              const rotateSin = Math.sin(pond.rotation);
              position.x = pond.x + localX * rotateCos - localZ * rotateSin;
              position.z = pond.z + localX * rotateSin + localZ * rotateCos;
            });

            vehicleObstacles.forEach((obstacle) => {
              const targetDistance = obstacle.radius + clearance;
              let dx = position.x - obstacle.x;
              let dz = position.z - obstacle.z;
              let distance = Math.hypot(dx, dz);
              if (distance >= targetDistance) return;
              if (distance < 0.0001) {
                dx = fallbackXDirection;
                dz = 0;
                distance = 1;
              }
              const push = targetDistance / distance;
              position.x = obstacle.x + dx * push;
              position.z = obstacle.z + dz * push;
            });

            position.x = THREE.MathUtils.clamp(
              position.x,
              -MAP_WIDTH / 2 + 0.72,
              MAP_WIDTH / 2 - 0.72,
            );
            position.z = THREE.MathUtils.clamp(
              position.z,
              -MAP_DEPTH / 2 + 0.72,
              MAP_DEPTH / 2 - 0.72,
            );
            keepCombatantInTerritory(combatant, position);
          }
          position.y = terrainHeight(position.x, position.z) + 0.025;
          return position;
        };

        const trackedVehicleRoutePosition = (
          combatant: Combatant,
          progress: number,
        ) => {
          // Keep deployment on the exact collision-checked route. The moving front is
          // applied once the unit reaches formation; shifting the route itself can move
          // a tank sideways into water, rocks, or trees.
          const position = pointAlongRoute(
            combatant.deployRoute,
            combatant.deployRouteLength,
            progress,
          );
          position.y = terrainHeight(position.x, position.z) + 0.025;
          return position;
        };

        const soldierDeploymentPosition = (
          combatant: Combatant,
          progress: number,
        ) => pointAlongRoute(
          combatant.deployRoute,
          combatant.deployRouteLength,
          smoothstep(0, 1, THREE.MathUtils.clamp(progress, 0, 1)),
        );

        const updateCombatants = (elapsed: number, delta: number) => {
          combatants.forEach((combatant) => {
            if (combatant.side === defeatedSide) {
              combatant.group.visible = false;
              if (combatant.skull) combatant.skull.visible = false;
              return;
            }
            const formationFollowRate =
              combatant.kind === "soldier" ? 2.4 : combatant.kind === "tank" ? 1.7 : 1.3;
            combatant.formationFrontOffset = followFrontOffset(
              combatant.formationFrontOffset,
              renderedFrontOffset,
              delta,
              formationFollowRate,
            );

            if (!combatant.alive) {
              keepCombatantInTerritory(combatant, combatant.group.position);
              const deathAge = elapsed - combatant.deathAt;
              if (combatant.kind === "soldier") {
                const fall = smoothstep(0, 0.48, deathAge);
                combatant.group.rotation.z = (combatant.side === "bear" ? -1 : 1) * fall * 1.42;
                if (combatant.skull) {
                  const skullMaterial = combatant.skull.material as InstanceType<typeof THREE.SpriteMaterial>;
                  combatant.skull.visible = deathAge < 1;
                  skullMaterial.opacity = Math.max(0, 1 - Math.max(0, deathAge - 0.55) / 0.45);
                  combatant.skull.position.set(
                    combatant.group.position.x,
                    combatant.group.position.y + 0.9 + deathAge * 0.18,
                    combatant.group.position.z,
                  );
                }
              } else {
                combatant.group.rotation.z = Math.sin(deathAge * 1.7 + combatant.phase) * 0.035;
              }
              if (elapsed >= combatant.respawnAt) reviveCombatant(combatant, elapsed);
              return;
            }

            if (combatant.deploying) {
              if (elapsed < combatant.deployStartedAt) {
                combatant.group.visible = false;
                return;
              }
              combatant.group.visible = true;
              const deploymentProgress = THREE.MathUtils.clamp(
                (elapsed - combatant.deployStartedAt) / combatant.deployDuration,
                0,
                1,
              );
              const easedProgress = smoothstep(0, 1, deploymentProgress);
              const tankLike = combatant.kind !== "soldier";
              const currentPosition = placeCombatantSafely(
                combatant,
                tankLike
                  ? trackedVehicleRoutePosition(combatant, easedProgress)
                  : soldierDeploymentPosition(combatant, deploymentProgress),
              );
              combatant.group.position.copy(currentPosition);
              correctRenderedCombatantTerritory(combatant, delta);
              const nextDeploymentProgress = Math.min(1, deploymentProgress + 0.012);
              const nextEasedProgress = smoothstep(0, 1, nextDeploymentProgress);
              const nextPosition = placeCombatantSafely(
                combatant,
                tankLike
                  ? trackedVehicleRoutePosition(combatant, nextEasedProgress)
                  : soldierDeploymentPosition(combatant, nextDeploymentProgress),
              );
              const pathDirectionX = nextPosition.x - currentPosition.x;
              const pathDirectionZ = nextPosition.z - currentPosition.z;
              combatant.group.rotation.set(
                0,
                Math.atan2(-pathDirectionZ, pathDirectionX),
                0,
              );
              if (combatant.walkParts.length === 2) {
                const stride = Math.sin(elapsed * 7.2 + combatant.phase) * 0.42;
                combatant.walkParts[0].rotation.z = stride;
                combatant.walkParts[1].rotation.z = -stride;
              }
              if (combatant.turret) {
                combatant.turret.rotation.y = 0;
                combatant.turret.position.x = combatant.turretBaseX;
              }
              if (deploymentProgress >= 1) {
                combatant.deploying = false;
                combatant.group.position.copy(
                  placeCombatantSafely(combatant, formationPosition(combatant)),
                );
                combatant.group.rotation.set(0, combatant.side === "bear" ? 0 : Math.PI, 0);
                combatant.nextFireAt = elapsed + 0.8 + battleRandom() * 3.2;
              }
              return;
            }

            const movementAmount =
              combatant.kind === "soldier"
                ? Math.sin(elapsed * 0.78 + combatant.phase) * 0.16
                : Math.sin(elapsed * 0.23 + combatant.phase) * 0.07;
            const currentZ =
              combatant.home.z +
              Math.sin(elapsed * 0.31 + combatant.phase) *
                (combatant.kind === "soldier" ? 0.06 : 0.025);
            const currentPosition = placeCombatantSafely(
              combatant,
              formationPosition(combatant, currentZ, movementAmount),
            );
            combatant.group.position.copy(currentPosition);
            correctRenderedCombatantTerritory(combatant, delta);
            combatant.group.rotation.z = 0;
            if (combatant.walkParts.length === 2) {
              const stride = Math.sin(elapsed * 4.2 + combatant.phase) * 0.34;
              combatant.walkParts[0].rotation.z = stride;
              combatant.walkParts[1].rotation.z = -stride;
            }
            if (combatant.turret) {
              combatant.turret.rotation.y = Math.sin(elapsed * 0.38 + combatant.phase) * 0.09;
              combatant.turret.position.x = combatant.turretBaseX - combatant.recoil * 0.065;
            }
            combatant.recoil *= Math.exp(-delta * 9);
            if (battleCombatActive && elapsed >= combatant.nextFireAt) {
              fireCombatant(combatant, elapsed);
            }
          });
        };

        const updateProjectiles = (elapsed: number) => {
          projectilePool.forEach((projectile) => {
            if (!projectile.active) return;
            const progress = THREE.MathUtils.clamp(
              (elapsed - projectile.startedAt) / projectile.duration,
              0,
              1,
            );
            projectile.group.position.lerpVectors(projectile.start, projectile.end, progress);
            projectile.group.position.y += Math.sin(progress * Math.PI) * projectile.arc;
            projectile.group.lookAt(projectile.end);
            projectile.trailMaterial.opacity *= 0.985;
            if (progress < 1) return;

            projectile.active = false;
            projectile.group.visible = false;
            const explosionKind: ExplosionKind =
              projectile.kind === "bullet"
                ? "bullet"
                : projectile.kind === "shell"
                  ? "tank"
                  : projectile.kind === "missile"
                    ? "missile"
                    : "aircraft";
            spawnExplosion(projectile.end, explosionKind, elapsed);
            if (projectile.target?.alive && battleRandom() < projectile.lethality) {
              killCombatant(projectile.target, elapsed);
            }
            if (projectile.kind === "missile") {
              damageArea(projectile.end, 1.25, projectile.side, 2, elapsed);
            } else if (projectile.kind === "bomb") {
              damageArea(projectile.end, 2.45, projectile.side, 4, elapsed);
            } else if (projectile.kind === "shell") {
              damageArea(projectile.end, 0.72, projectile.side, 1, elapsed);
            }
          });
        };

        const updateExplosions = (elapsed: number) => {
          explosionPool.forEach((explosion) => {
            if (!explosion.active) return;
            const progress = (elapsed - explosion.startedAt) / explosion.duration;
            if (progress >= 1) {
              explosion.active = false;
              explosion.group.visible = false;
              return;
            }
            if (explosion.kind === "nuke") {
              const flashProgress = Math.min(1, progress * 1.8);
              const fireballPulse = Math.sin(flashProgress * Math.PI);
              const cloudFadeIn = Math.min(1, progress * 6);
              const cloudFadeOut = progress < 0.78 ? 1 : Math.max(0, (1 - progress) / 0.22);
              const cloudOpacity = cloudFadeIn * cloudFadeOut;
              const columnHeight = explosion.power * (0.55 + progress * 1.9);
              const cloudHeight = explosion.power * (0.9 + progress * 1.62);
              explosion.mushroomStem.position.y = columnHeight * 0.5;
              explosion.mushroomStem.scale.set(
                explosion.power * (0.45 + progress * 0.12),
                columnHeight,
                explosion.power * (0.45 + progress * 0.12),
              );
              explosion.mushroomStemMaterial.opacity = cloudOpacity * 0.58;
              explosion.mushroomCap.position.y = cloudHeight;
              explosion.mushroomCap.scale.set(
                explosion.power * (0.58 + progress * 0.56),
                explosion.power * (0.24 + progress * 0.28),
                explosion.power * (0.58 + progress * 0.56),
              );
              explosion.mushroomCapMaterial.opacity = cloudOpacity * 0.62;
              const coreScale = explosion.power * (0.45 + fireballPulse * 0.9 + progress * 0.24);
              explosion.core.scale.setScalar(coreScale);
              explosion.core.position.y = explosion.power * (0.18 + progress * 1.22);
              explosion.coreMaterial.opacity = Math.max(0, 0.96 - progress * 1.05);
              const ringScale = explosion.power * (0.55 + progress * 5.6);
              explosion.ring.scale.setScalar(ringScale);
              explosion.ringMaterial.opacity = Math.max(0, 0.68 - progress * 0.72);
              explosion.fireballs.forEach((fireball, fireballIndex) => {
                const angle = (fireballIndex / explosion.fireballs.length) * Math.PI * 2 + explosion.startedAt * 0.45;
                const capRise = explosion.power * (0.82 + progress * (1.45 + fireballIndex * 0.15));
                const capSpread = explosion.power * (0.18 + progress * (0.95 + fireballIndex * 0.18));
                fireball.position.set(
                  Math.cos(angle) * capSpread,
                  capRise,
                  Math.sin(angle) * capSpread,
                );
                fireball.scale.setScalar(explosion.power * (0.38 + fireballPulse * (0.44 - fireballIndex * 0.04)));
                explosion.fireballMaterials[fireballIndex].opacity = Math.max(0, 0.9 - progress * 0.85);
              });
              explosion.smoke.forEach((smoke, smokeIndex) => {
                const columnMember = smokeIndex < 4;
                const capIndex = smokeIndex - 4;
                const capCount = explosion.smoke.length - 4;
                const angle = columnMember
                  ? explosion.startedAt * 0.4 + smokeIndex * 1.7
                  : (capIndex / capCount) * Math.PI * 2 + explosion.startedAt * 0.4;
                const spread = columnMember
                  ? explosion.power * (0.04 + progress * (0.08 + smokeIndex * 0.025))
                  : explosion.power * (0.18 + progress * (0.58 + (capIndex % 2) * 0.15));
                const y = columnMember
                  ? explosion.power * (0.24 + progress * (0.42 + smokeIndex * 0.34))
                  : cloudHeight + Math.sin(angle * 2) * explosion.power * 0.09;
                smoke.position.set(
                  Math.cos(angle) * spread,
                  y,
                  Math.sin(angle) * spread,
                );
                smoke.scale.setScalar(
                  columnMember
                    ? explosion.power * (0.22 + progress * (0.28 + smokeIndex * 0.07))
                    : explosion.power * (0.35 + progress * (0.5 + (capIndex % 3) * 0.09)),
                );
                explosion.smokeMaterials[smokeIndex].opacity = cloudOpacity * (columnMember ? 0.55 : 0.68);
              });
            } else {
              explosion.mushroomStemMaterial.opacity = 0;
              explosion.mushroomCapMaterial.opacity = 0;
              const flashProgress = Math.min(1, progress * 3.1);
              const coreScale = explosion.power * (0.3 + Math.sin(flashProgress * Math.PI) * 1.15);
              explosion.core.scale.setScalar(coreScale);
              explosion.core.position.y = explosion.power * (0.12 + progress * 0.32);
              explosion.coreMaterial.opacity = Math.max(0, 1 - progress * 2.25);
              const ringScale = explosion.power * (0.35 + progress * 2.55);
              explosion.ring.scale.setScalar(ringScale);
              explosion.ringMaterial.opacity = Math.max(0, (1 - progress) * 0.72);
              explosion.fireballs.forEach((fireball, fireballIndex) => {
                const angle =
                  (fireballIndex / explosion.fireballs.length) * Math.PI * 2 +
                  explosion.startedAt * 0.73;
                const burst = Math.sin(Math.min(1, progress * 1.9) * Math.PI);
                const spread = explosion.power * (0.1 + progress * (0.48 + fireballIndex * 0.07));
                fireball.position.set(
                  Math.cos(angle) * spread,
                  explosion.power * (0.16 + progress * (0.42 + fireballIndex * 0.08)),
                  Math.sin(angle) * spread,
                );
                fireball.scale.setScalar(
                  explosion.power * (0.2 + burst * (0.72 - fireballIndex * 0.08)),
                );
                explosion.fireballMaterials[fireballIndex].opacity = Math.max(
                  0,
                  (1 - progress * 1.75) * 0.88,
                );
              });
              explosion.smoke.forEach((smoke, smokeIndex) => {
                const angle = (smokeIndex / explosion.smoke.length) * Math.PI * 2 + explosion.startedAt;
                const spread = explosion.power * progress * (0.28 + smokeIndex * 0.035);
                smoke.position.set(
                  Math.cos(angle) * spread,
                  explosion.power * (0.2 + progress * (0.72 + smokeIndex * 0.08)),
                  Math.sin(angle) * spread,
                );
                smoke.scale.setScalar(explosion.power * (0.2 + progress * (0.78 + smokeIndex * 0.05)));
                explosion.smokeMaterials[smokeIndex].opacity = Math.max(0, Math.sin(progress * Math.PI) * 0.58);
              });
            }
          });
          const lightAge = elapsed - latestFlashAt;
          const decayDuration = latestFlashPower > 4 ? 1.2 : 0.34;
          battleFlashLight.intensity = lightAge < decayDuration ? latestFlashPower * 4.2 * (1 - lightAge / decayDuration) : 0;
        };

        const updateFighter = (elapsed: number) => {
          if (!battleCombatActive) return;
          if (!fighterState.active) {
            if (elapsed >= fighterState.nextPassAt) startFighterPass(elapsed);
            return;
          }
          const progress = THREE.MathUtils.clamp(
            (elapsed - fighterState.startedAt) / fighterState.duration,
            0,
            1,
          );
          fighterGroup.position.lerpVectors(fighterState.start, fighterState.end, progress);
          fighterGroup.position.y += Math.sin(progress * Math.PI) * 0.42;
          fighterGroup.rotation.z = Math.sin(progress * Math.PI) * (fighterState.side === "bear" ? -0.09 : 0.09);
          const exhaustPulse = 0.86 + Math.sin(elapsed * 18) * 0.16;
          fighterExhaust.scale.set(1.75 * exhaustPulse, 0.7, 0.7);
          fighterExhaustMaterial.opacity = 0.72 + Math.sin(elapsed * 21) * 0.13;
          if (!fighterState.droppedFront && progress >= 0.39) {
            fighterState.droppedFront = true;
            dropFighterBomb(true, elapsed);
          }
          if (!fighterState.droppedEnemy && progress >= 0.59) {
            fighterState.droppedEnemy = true;
            dropFighterBomb(false, elapsed);
          }
          if (progress >= 1) {
            fighterState.active = false;
            fighterGroup.visible = false;
            fighterState.nextPassAt = elapsed + 14 + battleRandom() * 9;
          }
        };

        const updateHelicopter = (elapsed: number, delta: number) => {
          if (!helicopterGroup.visible) return;
          const patrolAngle = elapsed * 0.2;
          const patrolZ = Math.sin(patrolAngle) * (MAP_DEPTH / 2 - 3.45);
          const greenTerritoryLimit = battleFrontX(patrolZ, renderedFrontOffset) + 4.4;
          const patrolX = THREE.MathUtils.clamp(
            Math.max(10.4 + Math.cos(patrolAngle * 1.35) * 3.15, greenTerritoryLimit),
            greenTerritoryLimit,
            MAP_WIDTH / 2 - 2.35,
          );
          const patrolY =
            terrainHeight(patrolX, patrolZ) + 4.55 + Math.sin(elapsed * 0.74) * 0.16;

          const futureAngle = patrolAngle + 0.018;
          const futureZ = Math.sin(futureAngle) * (MAP_DEPTH / 2 - 3.45);
          const futureGreenLimit = battleFrontX(futureZ, renderedFrontOffset) + 4.4;
          const futureX = THREE.MathUtils.clamp(
            Math.max(10.4 + Math.cos(futureAngle * 1.35) * 3.15, futureGreenLimit),
            futureGreenLimit,
            MAP_WIDTH / 2 - 2.35,
          );
          helicopterGroup.position.set(patrolX, patrolY, patrolZ);
          helicopterGroup.rotation.y = Math.atan2(-(futureZ - patrolZ), futureX - patrolX);
          helicopterGroup.rotation.z = Math.sin(elapsed * 0.4) * 0.045;
          helicopterMainRotor.rotation.y =
            (helicopterMainRotor.rotation.y + delta * 29) % (Math.PI * 2);
          helicopterTailRotor.rotation.z =
            (helicopterTailRotor.rotation.z + delta * 37) % (Math.PI * 2);

          if (!battleCombatActive) return;
          if (elapsed < helicopterState.nextFireAt) return;
          const targets = combatants
            .filter(
              (combatant) =>
                combatant.alive &&
                !combatant.deploying &&
                combatant.side === "bear",
            )
            .sort(
              (left, right) =>
                left.group.position.distanceToSquared(helicopterGroup.position) -
                right.group.position.distanceToSquared(helicopterGroup.position),
            );
          const selectionSize = Math.min(6, targets.length);
          const target =
            selectionSize > 0
              ? targets[Math.floor(battleRandom() * selectionSize)]
              : null;
          if (target) {
            const rocketOffset = new THREE.Vector3(
              0.16,
              -0.14,
              helicopterState.rocketSide * 0.52,
            );
            rocketOffset.applyQuaternion(helicopterGroup.quaternion);
            const launchPoint = helicopterGroup.position.clone().add(rocketOffset);
            const targetPoint = target.group.position.clone();
            targetPoint.y += target.kind === "soldier" ? 0.3 : 0.24;
            spawnProjectile(
              "missile",
              "bull",
              launchPoint,
              targetPoint,
              target,
              0.76,
              elapsed,
            );
            helicopterState.rocketSide *= -1;
          }
          helicopterState.nextFireAt = elapsed + helicopterFireDelay(battleRandom());
        };

        const wallColorUpdaters: Array<(offset: number) => void> = [];
        const createWall = (edge: Array<[number, number]>) => {
          const wallPositions: number[] = [];
          const wallColors = new Float32Array(edge.length * 6);
          const wallIndices: number[] = [];

          edge.forEach(([x, z]) => {
            const topY = terrainHeight(x, z) - 0.015;
            wallPositions.push(x, topY, z, x, SLAB_BOTTOM, z);
          });

          for (let index = 0; index < edge.length - 1; index += 1) {
            const topA = index * 2;
            const bottomA = topA + 1;
            const topB = topA + 2;
            const bottomB = topA + 3;
            wallIndices.push(topA, bottomA, topB, bottomA, bottomB, topB);
          }

          const geometry = new THREE.BufferGeometry();
          const wallColorAttribute = new THREE.BufferAttribute(wallColors, 3);
          const wallBearColor = new THREE.Color(0x737873);
          const wallBullColor = new THREE.Color(0x626762);
          const wallBottomColor = new THREE.Color(0x343836);
          const wallWorkingColor = new THREE.Color();
          const updateWallColors = (offset: number) => {
            edge.forEach(([x, z], index) => {
              const signedFrontDistance = x - battleFrontX(z, offset);
              const territoryMix = smoothstep(-0.035, 0.035, signedFrontDistance);
              wallWorkingColor.copy(wallBearColor).lerp(wallBullColor, territoryMix);
              wallColorAttribute.setXYZ(
                index * 2,
                wallWorkingColor.r,
                wallWorkingColor.g,
                wallWorkingColor.b,
              );
              wallColorAttribute.setXYZ(
                index * 2 + 1,
                wallBottomColor.r,
                wallBottomColor.g,
                wallBottomColor.b,
              );
            });
            wallColorAttribute.needsUpdate = true;
          };
          geometry.setAttribute("position", new THREE.Float32BufferAttribute(wallPositions, 3));
          geometry.setAttribute("color", wallColorAttribute);
          geometry.setIndex(wallIndices);
          geometry.computeVertexNormals();
          updateWallColors(frontOffsetRef.current);
          wallColorUpdaters.push(updateWallColors);
          const material = new THREE.MeshStandardMaterial({
            vertexColors: true,
            roughness: 1,
            metalness: 0,
            side: THREE.DoubleSide,
          });
          const wall = new THREE.Mesh(geometry, material);
          wall.castShadow = false;
          wall.receiveShadow = true;
          scene.add(wall);
        };

        const horizontalSegments = 270;
        const depthSegments = 109;
        createWall(Array.from({ length: horizontalSegments + 1 }, (_, index) => [
          -MAP_WIDTH / 2 + (index / horizontalSegments) * MAP_WIDTH,
          MAP_DEPTH / 2,
        ]));
        createWall(Array.from({ length: horizontalSegments + 1 }, (_, index) => [
          MAP_WIDTH / 2 - (index / horizontalSegments) * MAP_WIDTH,
          -MAP_DEPTH / 2,
        ]));
        createWall(Array.from({ length: depthSegments + 1 }, (_, index) => [
          -MAP_WIDTH / 2,
          -MAP_DEPTH / 2 + (index / depthSegments) * MAP_DEPTH,
        ]));
        createWall(Array.from({ length: depthSegments + 1 }, (_, index) => [
          MAP_WIDTH / 2,
          MAP_DEPTH / 2 - (index / depthSegments) * MAP_DEPTH,
        ]));

        const bottomGeometry = new THREE.PlaneGeometry(MAP_WIDTH, MAP_DEPTH);
        bottomGeometry.rotateX(Math.PI / 2);
        const bottomMaterial = new THREE.MeshStandardMaterial({
          color: 0x292d2b,
          roughness: 1,
          side: THREE.DoubleSide,
        });
        const bottom = new THREE.Mesh(bottomGeometry, bottomMaterial);
        bottom.position.y = SLAB_BOTTOM;
        scene.add(bottom);

        const setDefaultCamera = (aspect: number, applyPosition: boolean) => {
          const distance = defaultCameraDistance(aspect);
          defaultPosition.set(0, distance * 0.565, distance * 0.825);
          if (applyPosition) {
            camera.position.copy(defaultPosition);
            camera.lookAt(defaultTarget);
            controls.target.copy(defaultTarget);
            controls.update();
          }
        };

        const resize = () => {
          const width = Math.max(host.clientWidth, 1);
          const height = Math.max(host.clientHeight, 1);
          const aspect = width / height;
          camera.aspect = aspect;
          camera.updateProjectionMatrix();
          const pixelRatioCap = width < 720 ? 1.55 : width < 1100 ? 1.8 : 2;
          renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, pixelRatioCap));
          renderer.setSize(width, height, false);
          setDefaultCamera(aspect, !hasInteractedRef.current);
        };

        runtimeRef.current = {
          camera,
          controls,
          defaultPosition,
          defaultTarget,
          renderer,
          scene,
          textures: generatedTextures,
        };

        controls.addEventListener("start", () => {
          hasInteractedRef.current = true;
          setOrbiting(true);
        });
        controls.addEventListener("end", () => setOrbiting(false));

        resizeObserver = new ResizeObserver(resize);
        resizeObserver.observe(host);
        resize();

        const sceneClock = new THREE.Clock();
        renderer.setAnimationLoop(() => {
          const delta = Math.min(sceneClock.getDelta(), 0.05);
          const elapsed = sceneClock.elapsedTime;
          if (
            battleWinnerRef.current &&
            battleOutcomeVersionRef.current > processedBattleOutcomeVersion
          ) {
            const winner = battleWinnerRef.current;
            const losingSide: BattleSide = winner === "bull" ? "bear" : "bull";
            const losingCamp = CAMPS[losingSide];
            victoryFrontSweep = {
              startedAt: elapsed,
              startOffset: renderedFrontOffset,
              targetOffset: victoryFrontOffsetBeyondMap(
                winner,
                FRONT_X,
                MAP_WIDTH / 2,
                VICTORY_MAP_CLEARANCE,
              ),
            };
            pendingNuke = {
              losingSide,
              winningSide: winner,
              impactOffset: victoryFrontOffsetAtCamp(
                winner,
                battleFrontX(losingCamp.z),
                losingCamp.x,
                CAMP_HALF_WIDTH,
              ),
              outcomeVersion: battleOutcomeVersionRef.current,
            };
            processedBattleOutcomeVersion = battleOutcomeVersionRef.current;
          }
          const strategicFrontOffset = victoryFrontSweep?.targetOffset ?? frontOffsetRef.current;
          const waveAmplitude = battleWinnerRef.current
            ? 0
            : Math.min(0.22, Math.abs(strategicFrontOffset) * 0.075);
          const frontWave = (
            Math.sin(elapsed * 0.82) * 0.7 +
            Math.sin(elapsed * 1.67 + 0.8) * 0.3
          ) * waveAmplitude;
          const wavedFrontOffset = strategicFrontOffset + frontWave;
          const targetFrontOffset = strategicFrontOffset < 0
            ? Math.min(-Number.EPSILON, wavedFrontOffset)
            : strategicFrontOffset > 0
              ? Math.max(Number.EPSILON, wavedFrontOffset)
              : 0;
          let nextFrontOffset: number;
          if (victoryFrontSweep) {
            const victoryProgress = THREE.MathUtils.clamp(
              (elapsed - victoryFrontSweep.startedAt) / VICTORY_FRONT_SWEEP_DURATION,
              0,
              1,
            );
            nextFrontOffset = THREE.MathUtils.lerp(
              victoryFrontSweep.startOffset,
              victoryFrontSweep.targetOffset,
              smoothstep(0, 1, victoryProgress),
            );
          } else {
            const frontBlend = 1 - Math.exp(-delta * 12.5);
            const proposedFrontStep = (targetFrontOffset - renderedFrontOffset) * frontBlend;
            const maxFrontStep = Math.max(0.045, MAX_FRONT_OFFSET_SPEED * delta);
            nextFrontOffset = renderedFrontOffset + THREE.MathUtils.clamp(
              proposedFrontStep,
              -maxFrontStep,
              maxFrontStep,
            );
          }
          if (Math.abs(nextFrontOffset - renderedFrontOffset) > 0.0002) {
            renderedFrontOffset = nextFrontOffset;
            terrainFrontOffset.value = renderedFrontOffset;
            wallColorUpdaters.forEach((updateWallColors) => updateWallColors(renderedFrontOffset));
          }
          if (
            pendingNuke &&
            frontHasReachedVictoryImpact(
              pendingNuke.winningSide,
              renderedFrontOffset,
              pendingNuke.impactOffset,
            )
          ) {
            const impact = pendingNuke;
            pendingNuke = null;
            triggerCampNuke(impact.losingSide, impact.winningSide, elapsed);
            endBattleCombat(impact.losingSide, impact.winningSide, elapsed);
            onNukeImpactRef.current?.(impact.outcomeVersion);
          }
          waterMeshes.forEach((water) => {
            const baseY = water.userData.baseY as number;
            const phase = water.userData.phase as number;
            water.position.y = baseY + Math.sin(elapsed * 0.72 + phase) * 0.006;
          });
          updateCombatants(elapsed, delta);
          updateTerritoryStrikes(elapsed);
          updateProjectiles(elapsed);
          updateExplosions(elapsed);
          updateScorchedCamps(elapsed);
          updateFighter(elapsed);
          updateHelicopter(elapsed, delta);
          controls.update();
          clampCameraPan();
          renderer.render(scene, camera);
        });
        setSceneState("ready");
      } catch (error) {
        console.error("Unable to initialize the battlefield scene", error);
        if (!disposed) {
          setSceneState("error");
        }
      }
    };

    void startScene();

    return () => {
      disposed = true;
      resizeObserver?.disconnect();
      const runtime = runtimeRef.current;
      if (!runtime) return;
      runtime.renderer.setAnimationLoop(null);
      runtime.controls.dispose();
      runtime.scene.traverse((object) => {
        if (!("geometry" in object) || !("material" in object)) return;
        const mesh = object as unknown as {
          geometry?: { dispose?: () => void };
          material?: { dispose?: () => void } | Array<{ dispose?: () => void }>;
        };
        mesh.geometry?.dispose?.();
        if (Array.isArray(mesh.material)) mesh.material.forEach((material) => material.dispose?.());
        else mesh.material?.dispose?.();
      });
      runtime.textures.forEach((texture) => texture.dispose());
      runtime.renderer.dispose();
      runtimeRef.current = null;
    };
  }, [assetSymbol]);

  return (
    <div ref={hostRef} className={`battlefield-3d ${orbiting ? "is-orbiting" : ""}`}>
      <canvas
        ref={canvasRef}
        className="battlefield-3d-canvas"
        aria-label={`Three-dimensional ${assetName} battlefield terrain`}
        onDoubleClick={() => {
          const runtime = runtimeRef.current;
          if (!runtime) return;
          runtime.camera.position.copy(runtime.defaultPosition);
          runtime.controls.target.copy(runtime.defaultTarget);
          runtime.camera.lookAt(runtime.defaultTarget);
          runtime.controls.update();
          hasInteractedRef.current = false;
        }}
      />
      {sceneState !== "ready" && (
        <div className={`battlefield-3d-status ${sceneState}`} role="status">
          {sceneState === "loading" ? "GENERATING TERRAIN" : "3D TERRAIN UNAVAILABLE"}
        </div>
      )}
      <div className="battlefield-3d-edge" aria-hidden="true" />
    </div>
  );
});

export default BattlefieldScene;
