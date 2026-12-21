import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BRIEFING_DURATION_SEC,
  BriefingViewport,
  type BriefingViewportHandle,
} from './components/BriefingViewport';
import { ControlDock } from './components/ControlDock';
import { DataDrawer } from './components/DataDrawer';
import { loadBakedSengendaiBundle } from './geo/bakedDataset';
import { polylineLength } from './geo/crs';
import {
  applyPlateauTerrainOverlay,
  createFallbackElevationGrid,
  fetchGsiElevationGrid,
} from './geo/gsiTiles';
import { parseUploadedGeoFiles } from './geo/plateauParser';
import { buildDefaultSengendaiDataset } from './scene/defaultTownData';
import type {
  AlignmentSettings,
  BriefingPhaseId,
  CameraMode,
  CityDataset,
  DatasetParseSummary,
  ElevationGrid,
  ProjectedLabel,
} from './types/geo';

const DEFAULT_ALIGNMENT: AlignmentSettings = {
  offsetX: 0,
  offsetZ: 0,
  offsetY: 0,
  rotationDeg: 0,
  heightScale: 1.0,
  terrainExaggeration: 2.2,
  useGsiElevation: true,
  basemapMode: 'dark',
  showWireframeEdges: true,
  showLabels: true,
};

export default function App() {
  const viewportRef = useRef<BriefingViewportHandle | null>(null);

  const fallbackDataset = useMemo(() => buildDefaultSengendaiDataset(), []);
  const bundledBundleRef = useRef<{ dataset: CityDataset; elevationGrid: ElevationGrid } | null>(
    null,
  );

  const [dataset, setDataset] = useState<CityDataset | null>(null);
  const [elevationGrid, setElevationGrid] = useState<ElevationGrid | null>(null);
  const [elevationLoading, setElevationLoading] = useState(false);

  const [alignment, setAlignment] = useState<AlignmentSettings>(DEFAULT_ALIGNMENT);
  const [isPlaying, setIsPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [cameraMode, setCameraMode] = useState<CameraMode>('auto');
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [dataDrawerOpen, setDataDrawerOpen] = useState(false);
  const [isRecording, setIsRecording] = useState(false);

  const [progress, setProgress] = useState(0.01);
  const [scrubValue, setScrubValue] = useState(0.01);
  const [scrubVersion, setScrubVersion] = useState(0);
  const [phase, setPhase] = useState<BriefingPhaseId>('terrain');
  const [phaseLabel, setPhaseLabel] = useState('地形スキャン');
  const [cutName, setCutName] = useState('01 広域地形ロック');
  const [projectedLabels, setProjectedLabels] = useState<ProjectedLabel[]>([]);

  const [isParsing, setIsParsing] = useState(false);
  const [lastSummary, setLastSummary] = useState<DatasetParseSummary | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);

  // Load real pre-baked PLATEAU + GSI DEM5A bundle straight on boot (zero login needed)
  useEffect(() => {
    let cancelled = false;
    loadBakedSengendaiBundle()
      .then((bundle) => {
        if (cancelled) return;
        bundledBundleRef.current = bundle;
        setDataset(bundle.dataset);
        setElevationGrid(bundle.elevationGrid);
      })
      .catch(() => {
        if (cancelled) return;
        setDataset(fallbackDataset);
        setElevationGrid(createFallbackElevationGrid(fallbackDataset.bounds));
      });
    return () => {
      cancelled = true;
    };
  }, [fallbackDataset]);

  const routeDistanceM = useMemo(
    () => (dataset ? polylineLength(dataset.routePoints) : 1240),
    [dataset],
  );

  const loadGsiElevation = useCallback(async (ds: CityDataset) => {
    setElevationLoading(true);
    try {
      const gsiGrid = await fetchGsiElevationGrid(ds.origin, ds.bounds, 15);
      setElevationGrid(applyPlateauTerrainOverlay(gsiGrid, ds.terrainPoints));
    } finally {
      setElevationLoading(false);
    }
  }, []);

  // Keyboard shortcuts: Space (play/pause), H (toggle HUD dock), R (restart)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.code === 'Space') {
        e.preventDefault();
        setIsPlaying((prev) => !prev);
      } else if (e.key === 'h' || e.key === 'H') {
        setDockCollapsed((prev) => !prev);
      } else if (e.key === 'r' || e.key === 'R') {
        setScrubValue(0);
        setScrubVersion((v) => v + 1);
        setProgress(0);
        setCameraMode('auto');
        setIsPlaying(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleProgressTick = useCallback(
    (p: number, nextPhase: BriefingPhaseId, nextPhaseLabel: string, nextCutName: string) => {
      setProgress(p);
      setPhase(nextPhase);
      setPhaseLabel(nextPhaseLabel);
      setCutName(nextCutName);
    },
    [],
  );

  const handleScrub = useCallback((val: number) => {
    setProgress(val);
    setScrubValue(val);
    setScrubVersion((v) => v + 1);
  }, []);

  const handleRestart = useCallback(() => {
    handleScrub(0);
    setCameraMode('auto');
    setIsPlaying(true);
  }, [handleScrub]);

  const handleAlignmentChange = useCallback((patch: Partial<AlignmentSettings>) => {
    setAlignment((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleResetAlignment = useCallback(() => {
    setAlignment(DEFAULT_ALIGNMENT);
  }, []);

  const handleFilesUpload = useCallback(
    async (files: FileList | File[]) => {
      setIsParsing(true);
      setParseError(null);
      try {
        const base = bundledBundleRef.current?.dataset ?? fallbackDataset;
        const { dataset: parsed, summary } = await parseUploadedGeoFiles(files, base);
        setDataset(parsed);
        setLastSummary(summary);
        setElevationGrid(
          applyPlateauTerrainOverlay(
            createFallbackElevationGrid(parsed.bounds),
            parsed.terrainPoints,
          ),
        );
        void loadGsiElevation(parsed);
        if (parsed.customMapImageUrl) {
          setAlignment((prev) => ({ ...prev, basemapMode: 'custom' }));
        }
        handleScrub(0);
        setCameraMode('auto');
        setIsPlaying(true);
      } catch (err) {
        setParseError(
          err instanceof Error ? `読込失敗: ${err.message}` : 'ファイルの解析に失敗しました',
        );
      } finally {
        setIsParsing(false);
      }
    },
    [fallbackDataset, handleScrub, loadGsiElevation],
  );

  const handleResetDefaultDataset = useCallback(() => {
    const bundle = bundledBundleRef.current;
    if (bundle) {
      setDataset(bundle.dataset);
      setElevationGrid(bundle.elevationGrid);
    } else {
      setDataset(fallbackDataset);
      setElevationGrid(createFallbackElevationGrid(fallbackDataset.bounds));
    }
    setLastSummary(null);
    setParseError(null);
    handleScrub(0);
    setCameraMode('auto');
    setIsPlaying(true);
  }, [fallbackDataset, handleScrub]);

  const handleToggleRecord = useCallback(() => {
    const started = viewportRef.current?.toggleRecording() ?? false;
    if (started) {
      setIsPlaying(true);
      setCameraMode('auto');
    }
  }, []);

  if (!dataset || !elevationGrid) {
    return (
      <div className="relative w-full h-full flex items-center justify-center bg-[#060a11] text-slate-200">
        <div className="text-center space-y-2">
          <div className="font-display text-lg tracking-wide text-slate-100">
            せんげん台駅 → 越谷北高等学校
          </div>
          <p className="text-xs font-mono-tech text-cyan-300/90">
            PLATEAU 都市モデル・基盤地図情報 DEM5A を読込中…
          </p>
        </div>
      </div>
    );
  }

  const elevationSourceShort =
    elevationGrid.source === 'plateau-dem'
      ? 'PLATEAU DEM + 国土地理院'
      : elevationGrid.source === 'gsi-dem5a'
      ? '基盤地図情報 DEM5A'
      : elevationGrid.source === 'gsi-dem10b'
      ? '国土地理院 DEM10B'
      : '越谷平野補完標高';

  return (
    <div className="relative w-full h-full overflow-hidden bg-[#060a11]">
      {/* Isolated Full-Screen WebGL 3D Viewport */}
      <BriefingViewport
        ref={viewportRef}
        dataset={dataset}
        elevationGrid={elevationGrid}
        alignment={alignment}
        isPlaying={isPlaying}
        speed={speed}
        cameraMode={cameraMode}
        scrubValue={scrubValue}
        scrubVersion={scrubVersion}
        onProgressTick={handleProgressTick}
        onLabelsProjected={setProjectedLabels}
        onCameraModeChange={setCameraMode}
        onRecordingStateChange={setIsRecording}
      />

      {/* Minimal Top-Left Briefing Title (clean unboxed metadata) */}
      <header className="fixed top-5 left-6 z-10 pointer-events-none max-w-[min(620px,80vw)]">
        <h1 className="font-display text-xl sm:text-2xl font-semibold tracking-tight text-slate-50 leading-tight drop-shadow">
          せんげん台駅 → 越谷北高等学校
        </h1>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] sm:text-xs text-slate-300/90 font-mono-tech">
          <span>約 {(routeDistanceM / 1000).toFixed(2)} km</span>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <span>{elevationSourceShort}</span>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <span>建物 {dataset.buildings.length.toLocaleString()} 棟</span>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <span>道路 {dataset.roads.length.toLocaleString()}</span>
        </p>
      </header>

      {/* Quiet Top-Right Live Phase / Camera Cut Readout */}
      <div className="fixed top-5 right-6 z-10 pointer-events-none text-right hidden sm:block">
        <p className="font-mono-tech text-xs font-medium text-cyan-300 tracking-wide">
          {phaseLabel}
        </p>
        <p className="mt-0.5 text-[11px] text-slate-400">{cutName}</p>
        {isRecording && (
          <p className="mt-1 text-[11px] font-medium text-rose-300">WebM録画中</p>
        )}
      </div>

      {/* Projected 3D-to-2D Landmark Waypoint Callouts */}
      <div className="fixed inset-0 z-10 pointer-events-none overflow-hidden">
        {projectedLabels.map((lbl) => {
          if (!lbl.visible) return null;
          const borderCol =
            lbl.accent === 'amber'
              ? 'border-amber-400/75 text-amber-200'
              : lbl.accent === 'cyan'
              ? 'border-cyan-400/75 text-cyan-200'
              : 'border-slate-500/70 text-slate-200';
          return (
            <div
              key={lbl.id}
              style={{
                transform: `translate(${lbl.x}px, ${lbl.y}px) translate(-50%, -100%)`,
              }}
              className="absolute top-0 left-0 will-change-transform"
            >
              <div
                className={`px-2.5 py-1 bg-[#080f1b]/88 border ${borderCol} rounded text-left shadow-lg whitespace-nowrap`}
              >
                <div className="text-[11px] font-semibold leading-tight">{lbl.label}</div>
                <div className="font-mono-tech text-[10px] text-slate-400 leading-tight mt-0.5">
                  {lbl.sublabel}
                  {lbl.elevationM !== undefined ? ` · ${lbl.elevationM.toFixed(1)}m` : ''}
                </div>
              </div>
              <div
                className={`w-px h-3 mx-auto ${
                  lbl.accent === 'amber'
                    ? 'bg-amber-400/70'
                    : lbl.accent === 'cyan'
                    ? 'bg-cyan-400/70'
                    : 'bg-slate-500/60'
                }`}
              />
            </div>
          );
        })}
      </div>

      {/* Slide-Over Data Settings / Coordinate Alignment Drawer */}
      <DataDrawer
        open={dataDrawerOpen}
        onClose={() => setDataDrawerOpen(false)}
        dataset={dataset}
        elevationGrid={elevationGrid}
        elevationLoading={elevationLoading}
        alignment={alignment}
        onAlignmentChange={handleAlignmentChange}
        onResetAlignment={handleResetAlignment}
        onFilesUpload={handleFilesUpload}
        onResetDefaultDataset={handleResetDefaultDataset}
        onRefetchElevation={() => void loadGsiElevation(dataset)}
        lastSummary={lastSummary}
        parseError={parseError}
        isParsing={isParsing}
      />

      {/* Unified Collapsible Bottom Control Dock */}
      <ControlDock
        collapsed={dockCollapsed}
        onToggleCollapse={() => setDockCollapsed((c) => !c)}
        isPlaying={isPlaying}
        onTogglePlay={() => setIsPlaying((p) => !p)}
        onRestart={handleRestart}
        progress={progress}
        durationSec={BRIEFING_DURATION_SEC}
        onScrub={handleScrub}
        speed={speed}
        onSpeedChange={setSpeed}
        phase={phase}
        cameraMode={cameraMode}
        onCameraModeChange={setCameraMode}
        onOpenDataDrawer={() => setDataDrawerOpen((o) => !o)}
        dataDrawerOpen={dataDrawerOpen}
        onSnapshot={() => viewportRef.current?.captureSnapshot()}
        isRecording={isRecording}
        onToggleRecord={handleToggleRecord}
      />
    </div>
  );
}
