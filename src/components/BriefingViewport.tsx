import React, { useEffect, useImperativeHandle, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type {
  AlignmentSettings,
  BriefingPhaseId,
  CameraMode,
  CityDataset,
  ElevationGrid,
  ProjectedLabel,
} from '../types/geo';
import { polylineLength } from '../geo/crs';
import { fetchGsiBasemapCanvas } from '../geo/gsiTiles';
import { BriefingCameraDirector } from '../scene/cameraDirector';
import { type BuiltCityScene, buildCityScene } from '../scene/cityBuilder';
import { createScanUniforms } from '../scene/scanShader';

export const BRIEFING_DURATION_SEC = 26;

export interface BriefingViewportHandle {
  captureSnapshot: () => void;
  toggleRecording: () => boolean;
  setProgress: (progress: number) => void;
}

interface BriefingViewportProps {
  dataset: CityDataset;
  elevationGrid: ElevationGrid;
  alignment: AlignmentSettings;
  isPlaying: boolean;
  speed: number;
  cameraMode: CameraMode;
  scrubValue: number;
  scrubVersion: number;
  onProgressTick: (
    progress: number,
    phase: BriefingPhaseId,
    phaseLabel: string,
    cutName: string,
  ) => void;
  onLabelsProjected: (labels: ProjectedLabel[]) => void;
  onCameraModeChange: (mode: CameraMode) => void;
  onRecordingStateChange: (recording: boolean) => void;
}

const _projVec = new THREE.Vector3();
const _targetVec = new THREE.Vector3();

function computeScanPhases(progress: number): {
  terrain: number;
  rail: number;
  road: number;
  building: number;
  route: number;
  phase: BriefingPhaseId;
  phaseLabel: string;
} {
  const seg = (a: number, b: number) => THREE.MathUtils.clamp((progress - a) / (b - a), 0, 1);

  const terrain = seg(0.0, 0.24);
  const rail = seg(0.08, 0.30);
  const road = seg(0.24, 0.54);
  const building = seg(0.42, 0.84);
  const route = seg(0.72, 0.94);

  let phase: BriefingPhaseId = 'terrain';
  let phaseLabel = '地形スキャン';
  if (progress >= 0.72) {
    phase = 'route';
    phaseLabel = '経路ロック';
  } else if (progress >= 0.42) {
    phase = 'building';
    phaseLabel = '建物スキャン';
  } else if (progress >= 0.24) {
    phase = 'road';
    phaseLabel = '道路網スキャン';
  } else if (progress >= 0.08) {
    phase = 'rail';
    phaseLabel = '鉄道スキャン';
  }

  return { terrain, rail, road, building, route, phase, phaseLabel };
}

export const BriefingViewport = React.forwardRef<BriefingViewportHandle, BriefingViewportProps>(
  function BriefingViewport(
    {
      dataset,
      elevationGrid,
      alignment,
      isPlaying,
      speed,
      cameraMode,
      scrubValue,
      scrubVersion,
      onProgressTick,
      onLabelsProjected,
      onCameraModeChange,
      onRecordingStateChange,
    },
    ref,
  ) {
    const mountRef = useRef<HTMLDivElement | null>(null);

    // Store mutable React props in refs so canvas never re-initializes on UI changes
    const stateRef = useRef({
      isPlaying,
      speed,
      cameraMode,
      alignment,
      dataset,
      elevationGrid,
      onProgressTick,
      onLabelsProjected,
      onCameraModeChange,
      onRecordingStateChange,
    });
    stateRef.current = {
      isPlaying,
      speed,
      cameraMode,
      alignment,
      dataset,
      elevationGrid,
      onProgressTick,
      onLabelsProjected,
      onCameraModeChange,
      onRecordingStateChange,
    };

    const progressRef = useRef(0.02);
    const presetTransitionRef = useRef(false);
    const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
    const sceneRef = useRef<THREE.Scene | null>(null);
    const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
    const controlsRef = useRef<OrbitControls | null>(null);
    const uniformsRef = useRef(createScanUniforms());
    const cityRef = useRef<BuiltCityScene | null>(null);
    const directorRef = useRef<BriefingCameraDirector | null>(null);
    const basemapTexRef = useRef<THREE.Texture | null>(null);
    const recorderRef = useRef<MediaRecorder | null>(null);
    const recordedChunksRef = useRef<Blob[]>([]);

    // Expose imperatively triggered snapshot, recording, and seek actions
    useImperativeHandle(ref, () => ({
      captureSnapshot: () => {
        const renderer = rendererRef.current;
        const scene = sceneRef.current;
        const camera = cameraRef.current;
        if (!renderer || !scene || !camera) return;
        renderer.render(scene, camera);
        const dataUrl = renderer.domElement.toDataURL('image/png');
        const link = document.createElement('a');
        link.download = `sengendai-briefing-${Math.round(progressRef.current * 100)}pct.png`;
        link.href = dataUrl;
        link.click();
      },
      toggleRecording: () => {
        const renderer = rendererRef.current;
        if (!renderer) return false;
        if (recorderRef.current && recorderRef.current.state === 'recording') {
          recorderRef.current.stop();
          return false;
        }
        try {
          const stream = renderer.domElement.captureStream(30);
          const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
            ? 'video/webm;codecs=vp9'
            : 'video/webm';
          const recorder = new MediaRecorder(stream, {
            mimeType: mime,
            videoBitsPerSecond: 6_000_000,
          });
          recordedChunksRef.current = [];
          recorder.ondataavailable = (ev) => {
            if (ev.data.size > 0) recordedChunksRef.current.push(ev.data);
          };
          recorder.onstop = () => {
            const blob = new Blob(recordedChunksRef.current, { type: 'video/webm' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'sengendai-koshigayakita-briefing.webm';
            a.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 4000);
            stateRef.current.onRecordingStateChange(false);
          };
          // Restart playback cleanly from beginning for a complete briefing export
          progressRef.current = 0;
          recorder.start();
          recorderRef.current = recorder;
          stateRef.current.onRecordingStateChange(true);
          return true;
        } catch {
          stateRef.current.onRecordingStateChange(false);
          return false;
        }
      },
      setProgress: (p: number) => {
        progressRef.current = THREE.MathUtils.clamp(p, 0, 1);
      },
    }));

    // Handle explicit timeline scrub from UI slider
    useEffect(() => {
      if (scrubVersion > 0) {
        progressRef.current = THREE.MathUtils.clamp(scrubValue, 0, 1);
      }
    }, [scrubValue, scrubVersion]);

    // Trigger smooth preset camera transition whenever mode changes
    useEffect(() => {
      if (cameraMode === 'station' || cameraMode === 'school' || cameraMode === 'overview') {
        presetTransitionRef.current = true;
      } else {
        presetTransitionRef.current = false;
      }
    }, [cameraMode]);

    // Toggle building wireframe edge overlay uniform cleanly
    useEffect(() => {
      uniformsRef.current.uShowEdges.value = alignment.showWireframeEdges ? 1 : 0;
    }, [alignment.showWireframeEdges]);

    // Fetch GSI basemap texture or load custom uploaded map image
    useEffect(() => {
      let cancelled = false;
      const mode = alignment.basemapMode;
      const uniforms = uniformsRef.current;

      if (mode === 'dark') {
        uniforms.uHasBasemap.value = 0;
        if (basemapTexRef.current) {
          basemapTexRef.current.dispose();
          basemapTexRef.current = null;
          uniforms.uBasemap.value = null;
        }
        return;
      }

      if (mode === 'custom' && dataset.customMapImageUrl) {
        const loader = new THREE.TextureLoader();
        loader.load(dataset.customMapImageUrl, (tex) => {
          if (cancelled) {
            tex.dispose();
            return;
          }
          if (basemapTexRef.current) basemapTexRef.current.dispose();
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.anisotropy = rendererRef.current?.capabilities.getMaxAnisotropy() ?? 4;
          tex.needsUpdate = true;
          basemapTexRef.current = tex;
          uniforms.uBasemap.value = tex;
          uniforms.uHasBasemap.value = 1;
        });
        return () => {
          cancelled = true;
        };
      }

      fetchGsiBasemapCanvas(dataset.origin, elevationGrid, mode).then((canvas) => {
        if (cancelled || !canvas) return;
        if (basemapTexRef.current) basemapTexRef.current.dispose();
        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        const maxAniso = rendererRef.current?.capabilities.getMaxAnisotropy() ?? 4;
        tex.anisotropy = maxAniso;
        tex.needsUpdate = true;
        basemapTexRef.current = tex;
        uniforms.uBasemap.value = tex;
        uniforms.uHasBasemap.value = 1;
      });

      return () => {
        cancelled = true;
      };
    }, [alignment.basemapMode, dataset.origin, dataset.customMapImageUrl, elevationGrid]);

    // Rebuild 3D city geometry whenever dataset, elevation grid, or geometric alignment changes
    useEffect(() => {
      const scene = sceneRef.current;
      if (!scene) return;

      if (cityRef.current) {
        scene.remove(cityRef.current.root);
        cityRef.current.dispose();
      }

      const built = buildCityScene(dataset, elevationGrid, alignment, uniformsRef.current);
      scene.add(built.root);
      cityRef.current = built;

      const stationWp = dataset.waypoints[0] ?? { x: -560, z: 100 };
      const schoolWp = dataset.waypoints[dataset.waypoints.length - 1] ?? { x: 580, z: -90 };
      const midPt = { x: (stationWp.x + schoolWp.x) * 0.5, z: (stationWp.z + schoolWp.z) * 0.5 };
      if (directorRef.current) {
        directorRef.current.updateAnchors(stationWp, midPt, schoolWp);
      }
    }, [
      dataset,
      elevationGrid,
      alignment.offsetX,
      alignment.offsetY,
      alignment.offsetZ,
      alignment.rotationDeg,
      alignment.heightScale,
      alignment.terrainExaggeration,
      alignment.useGsiElevation,
    ]);

    // Initialize WebGL renderer, lighting rig, atmospheric horizon, and render loop once
    useEffect(() => {
      const container = mountRef.current;
      if (!container) return;

      const isSoftwareGl = (() => {
        const probe = document.createElement('canvas').getContext('webgl2');
        if (!probe) return true;
        const ext = probe.getExtension('WEBGL_debug_renderer_info');
        const param = ext ? ext.UNMASKED_RENDERER_WEBGL : probe.RENDERER;
        const gpu = String(probe.getParameter(param));
        probe.getExtension('WEBGL_lose_context')?.loseContext();
        return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
      })();

      const width = container.clientWidth || window.innerWidth;
      const height = container.clientHeight || window.innerHeight;

      const renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
        preserveDrawingBuffer: true,
      });
      renderer.setSize(width, height);
      renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.12;
      renderer.setClearColor(0x060a11, 1);
      container.appendChild(renderer.domElement);
      rendererRef.current = renderer;

      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x060a11);
      scene.fog = new THREE.FogExp2(0x060a11, 0.00058);
      sceneRef.current = scene;

      // Studio environment reflections for metallic rail gantries and architectural accents
      const pmrem = new THREE.PMREMGenerator(renderer);
      const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      scene.environment = envTex;
      pmrem.dispose();

      // Balanced 3-point warm/cool atmospheric lighting
      const hemi = new THREE.HemisphereLight(0x7dd3fc, 0x0f172a, 0.9);
      const key = new THREE.DirectionalLight(0xfef3c7, 1.35);
      key.position.set(520, 680, 420);
      const rim = new THREE.DirectionalLight(0x38bdf8, 0.72);
      rim.position.set(-560, 320, -480);
      scene.add(hemi, key, rim);

      // Subtle atmospheric compass ring & distant starfield for spatial orientation
      const ringPts: THREE.Vector3[] = [];
      for (let i = 0; i <= 96; i++) {
        const a = (i / 96) * Math.PI * 2;
        ringPts.push(new THREE.Vector3(Math.cos(a) * 1180, -3, Math.sin(a) * 1180));
      }
      const horizonRing = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(ringPts),
        new THREE.LineBasicMaterial({ color: 0x1e3a5f, transparent: true, opacity: 0.4 }),
      );
      scene.add(horizonRing);

      // Camera & OrbitControls
      const camera = new THREE.PerspectiveCamera(44, width / height, 2, 6500);
      camera.position.set(-880, 360, -460);
      cameraRef.current = camera;

      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = !isSoftwareGl;
      controls.dampingFactor = 0.06;
      controls.maxPolarAngle = Math.PI * 0.485;
      controls.minDistance = 80;
      controls.maxDistance = 2600;
      controlsRef.current = controls;

      // Cancel auto camera smoothly if user grabs canvas to inspect
      const onControlStart = () => {
        presetTransitionRef.current = false;
        if (stateRef.current.cameraMode !== 'free') {
          stateRef.current.onCameraModeChange('free');
        }
      };
      controls.addEventListener('start', onControlStart);

      // Build initial camera director & city scene immediately
      const ds = stateRef.current.dataset;
      const stationWp = ds.waypoints[0] ?? { x: -560, z: 100 };
      const schoolWp = ds.waypoints[ds.waypoints.length - 1] ?? { x: 580, z: -90 };
      const midPt = { x: (stationWp.x + schoolWp.x) * 0.5, z: (stationWp.z + schoolWp.z) * 0.5 };
      const director = new BriefingCameraDirector(stationWp, midPt, schoolWp);
      directorRef.current = director;

      const initialCity = buildCityScene(
        ds,
        stateRef.current.elevationGrid,
        stateRef.current.alignment,
        uniformsRef.current,
      );
      scene.add(initialCity.root);
      cityRef.current = initialCity;

      // Pre-warm shaders on hardware GPUs
      if (!isSoftwareGl) {
        renderer.compile(scene, camera);
      }

      // Context loss safety
      const onContextLost = (e: Event) => {
        e.preventDefault();
      };
      renderer.domElement.addEventListener('webglcontextlost', onContextLost);

      const onResize = () => {
        const w = container.clientWidth || window.innerWidth;
        const h = container.clientHeight || window.innerHeight;
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      };
      window.addEventListener('resize', onResize);

      let frameId = 0;
      let lastTime = performance.now();
      let elapsed = 0;
      let lastHudPush = 0;
      let disposed = false;

      function afterDraw(cb: () => void) {
        const gl = renderer.getContext() as WebGL2RenderingContext;
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const poll = () => {
          if (disposed) {
            if (sync) gl.deleteSync(sync);
            return;
          }
          const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
          if (state === gl.UNSIGNALED) {
            frameId = window.setTimeout(poll, 5);
          } else {
            if (sync) gl.deleteSync(sync);
            frameId = window.setTimeout(cb, 80);
          }
        };
        frameId = window.setTimeout(poll, 5);
      }

      const tick = () => {
        if (disposed) return;
        const now = performance.now();
        const dt = Math.min(0.08, (now - lastTime) / 1000);
        lastTime = now;
        elapsed += dt;

        const st = stateRef.current;

        // Advance timeline progress when playing
        if (st.isPlaying) {
          const next = progressRef.current + (dt * st.speed) / BRIEFING_DURATION_SEC;
          if (next >= 1) {
            // If actively recording video, stop recorder automatically on briefing end
            if (recorderRef.current && recorderRef.current.state === 'recording') {
              progressRef.current = 1;
              recorderRef.current.stop();
            } else {
              progressRef.current = 0; // loop smoothly for continuous briefing view
            }
          } else {
            progressRef.current = next;
          }
        }

        const p = progressRef.current;
        const phases = computeScanPhases(p);
        const u = uniformsRef.current;
        u.uTime.value = elapsed;
        u.uTerrainProgress.value = phases.terrain;
        u.uRailProgress.value = phases.rail;
        u.uRoadProgress.value = phases.road;
        u.uBuildingProgress.value = phases.building;
        u.uRouteProgress.value = phases.route;

        // Camera choreography & smooth damping
        let cutName = '自由カメラ操作';
        if (st.cameraMode === 'auto') {
          const shot = director.sampleAuto(p, elapsed);
          cutName = shot.cutName;
          const damp = 1 - Math.exp(-3.4 * dt);
          camera.position.lerp(shot.position, damp);
          controls.target.lerp(shot.target, damp);
          camera.fov = THREE.MathUtils.lerp(camera.fov, shot.fov, damp);
          camera.updateProjectionMatrix();
        } else if (
          presetTransitionRef.current &&
          (st.cameraMode === 'station' || st.cameraMode === 'school' || st.cameraMode === 'overview')
        ) {
          const shot = director.getPresetShot(st.cameraMode);
          cutName = shot.cutName;
          const damp = 1 - Math.exp(-4.5 * dt);
          camera.position.lerp(shot.position, damp);
          controls.target.lerp(shot.target, damp);
          camera.fov = THREE.MathUtils.lerp(camera.fov, shot.fov, damp);
          camera.updateProjectionMatrix();
          if (camera.position.distanceTo(shot.position) < 2.2) {
            presetTransitionRef.current = false;
          }
        } else if (st.cameraMode === 'station') {
          cutName = '視点: せんげん台駅';
        } else if (st.cameraMode === 'school') {
          cutName = '視点: 越谷北高等学校';
        } else if (st.cameraMode === 'overview') {
          cutName = '視点: 全域俯瞰';
        }

        controls.update();
        renderer.render(scene, camera);

        // Push throttled React HUD updates & projected 3D waypoint labels (~15-20Hz)
        if (now - lastHudPush > 55) {
          lastHudPush = now;
          st.onProgressTick(p, phases.phase, phases.phaseLabel, cutName);

          if (st.alignment.showLabels) {
            const w = container.clientWidth || window.innerWidth;
            const h = container.clientHeight || window.innerHeight;
            const labels: ProjectedLabel[] = st.dataset.waypoints.map((wp) => {
              const elevAbs = st.elevationGrid.sampleAbsolute(wp.x, wp.z);
              const elevRel = st.alignment.useGsiElevation
                ? st.elevationGrid.sample(wp.x, wp.z) * st.alignment.terrainExaggeration
                : 0;
              const topY = wp.accent === 'slate' ? 48 : 80;
              _targetVec.set(
                wp.x + st.alignment.offsetX,
                elevRel + topY + st.alignment.offsetY,
                wp.z + st.alignment.offsetZ,
              );
              _projVec.copy(_targetVec).project(camera);
              const visible =
                _projVec.z >= -1 &&
                _projVec.z <= 1 &&
                Math.abs(_projVec.x) <= 1.05 &&
                Math.abs(_projVec.y) <= 1.05;
              return {
                id: wp.id,
                label: wp.label,
                sublabel: wp.sublabel,
                x: (_projVec.x * 0.5 + 0.5) * w,
                y: (-_projVec.y * 0.5 + 0.5) * h,
                visible,
                accent: wp.accent,
                elevationM: Number.isFinite(elevAbs) ? elevAbs : undefined,
              };
            });
            st.onLabelsProjected(labels);
          } else {
            st.onLabelsProjected([]);
          }
        }

        if (isSoftwareGl) afterDraw(tick);
        else frameId = requestAnimationFrame(tick);
      };

      // Also expose distance helper cleanly for sanity (not logged)
      void polylineLength(ds.routePoints);

      tick();

      return () => {
        disposed = true;
        cancelAnimationFrame(frameId);
        window.clearTimeout(frameId);
        window.removeEventListener('resize', onResize);
        controls.removeEventListener('start', onControlStart);
        renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
        if (recorderRef.current && recorderRef.current.state === 'recording') {
          recorderRef.current.stop();
        }
        controls.dispose();
        if (cityRef.current) cityRef.current.dispose();
        if (basemapTexRef.current) basemapTexRef.current.dispose();
        envTex.dispose();
        renderer.dispose();
        if (renderer.domElement.parentNode === container) {
          container.removeChild(renderer.domElement);
        }
      };
    }, []);

    return <div ref={mountRef} className="absolute inset-0 w-full h-full" />;
  },
);
