'use client';

import { PerformanceMonitor } from '@react-three/drei';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { smoothstep, story, type Tier } from '@/story/state';
import { beats, buildField, FIELD_RADIUS, INTRO_SECONDS } from '@/story/world';
import { palette } from '@/theme/brand';
import { Actors } from './Actors';
import { dimAt } from './dim';
import { CameraRig } from './CameraRig';
import { createFieldGeometry, createFieldMaterial, createFieldUniforms } from './fieldMaterial';

const Effects = lazy(() => import('./Effects'));

const ZENITH = new THREE.Color('#0D0E12');
const DUSK = new THREE.Color('#1C1731');
const FIRST_LIGHT = new THREE.Color('#1B2638');

const LIGHT_ZENITH = new THREE.Color('#FAFBFD');
const LIGHT_HORIZON = new THREE.Color('#E6EBF2');
const DARK_GROUND = new THREE.Color('#0B0C0E');
const LIGHT_GROUND = new THREE.Color('#EEF1F5');
const DARK_BASE = new THREE.Color('#1A1B21');
const LIGHT_BASE = new THREE.Color('#D2D9E3');
const DARK_MINE = new THREE.Color('#7C78FF');
const LIGHT_MINE = new THREE.Color('#7772E8');
const DARK_MINE_LINE = new THREE.Color('#A9A6FF');
const LIGHT_MINE_LINE = new THREE.Color('#5550C6');
const DARK_GREY = new THREE.Color('#7A7E8C');
const DARK_GREY_LINE = new THREE.Color('#9CA0AE');
const DARK_PARK = new THREE.Color(palette.greenSoft);
const DARK_BUILDING = new THREE.Color('#2A2D37');
const DARK_CLUB = new THREE.Color(palette.blue);
const DARK_CLUB_LINE = new THREE.Color(palette.blueText);
const LIGHT_GREY = new THREE.Color('#BEC6D2');
const LIGHT_GREY_LINE = new THREE.Color('#788598');
const LIGHT_PARK = new THREE.Color('#D7E9DC');
const LIGHT_BUILDING = new THREE.Color('#BFC9D6');
const LIGHT_CLUB = new THREE.Color('#4A91D8');
const LIGHT_CLUB_LINE = new THREE.Color('#175FA7');

function SkyDome({ horizon, zenith }: { horizon: THREE.Color; zenith: THREE.Color }) {
  const meshRef = useRef<THREE.Mesh>(null);
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: { uZenith: { value: zenith }, uHorizon: { value: horizon } },
        vertexShader: /* glsl */ `
          varying vec3 vDir;
          void main() {
            vDir = normalize(position);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }`,
        fragmentShader: /* glsl */ `
          uniform vec3 uZenith;
          uniform vec3 uHorizon;
          varying vec3 vDir;
          void main() {
            float t = clamp(vDir.y, 0.0, 1.0);
            gl_FragColor = vec4(mix(uHorizon, uZenith, pow(t, 0.5)), 1.0);
            #include <colorspace_fragment>
          }`
      }),
    [horizon, zenith]
  );
  useFrame(({ camera }) => {
    // keep the dome centred on the camera so it never clips
    meshRef.current?.position.copy(camera.position);
  });
  return (
    <mesh ref={meshRef} material={material} renderOrder={-1} frustumCulled={false}>
      <sphereGeometry args={[240, 32, 16]} />
    </mesh>
  );
}

function World({ compact, onReady }: { compact: boolean; onReady: () => void }) {
  const data = useMemo(() => buildField(compact ? FIELD_RADIUS.small : FIELD_RADIUS.large), [compact]);
  const uniforms = useMemo(() => createFieldUniforms(), []);
  const geometry = useMemo(() => createFieldGeometry(data), [data]);
  const material = useMemo(() => createFieldMaterial(uniforms), [uniforms]);
  const horizon = useMemo(() => DUSK.clone(), []);
  const zenith = useMemo(() => ZENITH.clone(), []);
  const groundColor = useMemo(() => new THREE.Color(palette.surfaceSunken), []);
  // The material keeps its own copy of the colour, so the light chapters' ground is written to it every frame.
  const groundMaterial = useRef<THREE.MeshBasicMaterial>(null);
  const { scene, camera } = useThree();
  const readyRef = useRef(false);
  const introDelay = useRef(0.45);
  // The intro's clock keeps running after the loop closes, so the hero's cells finish their spring and settle.
  const introClock = useRef(0);

  useEffect(() => {
    scene.fog = new THREE.Fog(horizon, 30, 95);
    return () => {
      scene.fog = null;
      geometry.dispose();
      material.dispose();
    };
  }, [scene, horizon, geometry, material]);

  useFrame((_, dt) => {
    const T = story.value;
    if (!story.motion || T > 0.92) introClock.current = Math.max(introClock.current, 4);
    else if (introDelay.current > 0) introDelay.current -= dt;
    else introClock.current = Math.min(4, introClock.current + dt / INTRO_SECONDS);
    story.intro = Math.min(1, introClock.current);

    uniforms.uT.value = T;
    uniforms.uIntro.value = introClock.current;
    const heroLight = 1 - smoothstep(0.84, 1.06, T);
    const loopDemoLight = smoothstep(2.03, 2.22, T) * (1 - smoothstep(2.82, 3.04, T));
    const editorialLight = smoothstep(3.94, 4.14, T) * (1 - smoothstep(9.98, 10.2, T));
    const faqLight = smoothstep(10.92, 11.14, T);
    const lightMode = Math.max(heroLight, loopDemoLight, editorialLight, faqLight);

    // Retheme the live 3D world for the light marketing chapters instead of hiding it under a white overlay.
    uniforms.uDim.value = dimAt(T) * (1 - lightMode * 0.76);
    uniforms.uBase.value.lerpColors(DARK_BASE, LIGHT_BASE, lightMode);
    uniforms.uMine.value.lerpColors(DARK_MINE, LIGHT_MINE, lightMode);
    uniforms.uMineLine.value.lerpColors(DARK_MINE_LINE, LIGHT_MINE_LINE, lightMode);
    uniforms.uGrey.value.lerpColors(DARK_GREY, LIGHT_GREY, lightMode);
    uniforms.uGreyLine.value.lerpColors(DARK_GREY_LINE, LIGHT_GREY_LINE, lightMode);
    uniforms.uPark.value.lerpColors(DARK_PARK, LIGHT_PARK, lightMode);
    uniforms.uBuilding.value.lerpColors(DARK_BUILDING, LIGHT_BUILDING, lightMode);
    uniforms.uClub.value.lerpColors(DARK_CLUB, LIGHT_CLUB, lightMode);
    uniforms.uClubLine.value.lerpColors(DARK_CLUB_LINE, LIGHT_CLUB_LINE, lightMode);
    groundColor.lerpColors(DARK_GROUND, LIGHT_GROUND, lightMode);
    groundMaterial.current?.color.copy(groundColor);

    const pulseX = (T - beats.final.pulse) * 9;
    uniforms.uPulse.value = Math.exp(-pulseX * pulseX);

    horizon.copy(DUSK).lerp(FIRST_LIGHT, smoothstep(0.6, 10.6, T)).lerp(LIGHT_HORIZON, lightMode);
    zenith.copy(ZENITH).lerp(LIGHT_ZENITH, lightMode);
    uniforms.uFog.value.copy(horizon);
    const h = camera.position.y;
    const near = 22 + h * 0.65;
    const far = 80 + h * 1.6;
    const fogNear = THREE.MathUtils.lerp(near, near + 15, lightMode);
    const fogFar = THREE.MathUtils.lerp(far, far + 45, lightMode);
    uniforms.uFogNear.value = fogNear;
    uniforms.uFogFar.value = fogFar;
    if (scene.fog instanceof THREE.Fog) {
      scene.fog.color.copy(horizon);
      scene.fog.near = fogNear;
      scene.fog.far = fogFar;
    }

    if (!readyRef.current) {
      readyRef.current = true;
      onReady();
    }
  });

  return (
    <>
      <SkyDome horizon={horizon} zenith={zenith} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.01, 0]}>
        <planeGeometry args={[600, 600]} />
        <meshBasicMaterial ref={groundMaterial} color={groundColor} />
      </mesh>
      <mesh geometry={geometry} material={material} frustumCulled={false} />
      <Actors />
      <CameraRig compact={compact} />
    </>
  );
}

export default function Scene({ tier, compact, onReady }: { tier: Exclude<Tier, 'none'>; compact: boolean; onReady: () => void }) {
  // A cap on the screen's pixel ratio, never above it: a plain monitor renders at 1.
  const [dpr, setDpr] = useState(tier === 'high' ? 1.75 : tier === 'mid' ? 1.4 : 1);
  const [effects, setEffects] = useState(tier === 'high');

  return (
    <Canvas
      flat
      dpr={[1, dpr]}
      gl={{ antialias: !effects && tier !== 'low', powerPreference: 'high-performance', alpha: false, stencil: false }}
      camera={{ fov: 42, near: 0.5, far: 400, position: [4, 7.5, 17] }}
      onCreated={({ gl }) => gl.setClearColor(palette.bg)}
    >
      <PerformanceMonitor
        onDecline={() => {
          if (effects) setEffects(false);
          else setDpr((d) => Math.max(1, Math.round((d - 0.25) * 100) / 100));
        }}
      />
      <World compact={compact || tier === 'low'} onReady={onReady} />
      {effects ? (
        <Suspense fallback={null}>
          <Effects />
        </Suspense>
      ) : null}
    </Canvas>
  );
}
