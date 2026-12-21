import React, { useRef, useState } from 'react';
import { RefreshCw, RotateCcw, Upload, X } from 'lucide-react';
import type {
  AlignmentSettings,
  BasemapMode,
  CityDataset,
  DatasetParseSummary,
  ElevationGrid,
} from '../types/geo';

interface DataDrawerProps {
  open: boolean;
  onClose: () => void;
  dataset: CityDataset;
  elevationGrid: ElevationGrid;
  elevationLoading: boolean;
  alignment: AlignmentSettings;
  onAlignmentChange: (next: Partial<AlignmentSettings>) => void;
  onResetAlignment: () => void;
  onFilesUpload: (files: FileList | File[]) => Promise<void>;
  onResetDefaultDataset: () => void;
  onRefetchElevation: () => void;
  lastSummary: DatasetParseSummary | null;
  parseError: string | null;
  isParsing: boolean;
}

const BASEMAP_OPTIONS: Array<{ id: BasemapMode; label: string }> = [
  { id: 'dark', label: 'ダーク地形' },
  { id: 'pale', label: '淡色地図(反転)' },
  { id: 'photo', label: '航空写真' },
];

export function DataDrawer({
  open,
  onClose,
  dataset,
  elevationGrid,
  elevationLoading,
  alignment,
  onAlignmentChange,
  onResetAlignment,
  onFilesUpload,
  onResetDefaultDataset,
  onRefetchElevation,
  lastSummary,
  parseError,
  isParsing,
}: DataDrawerProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);

  if (!open) return null;

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void onFilesUpload(e.dataTransfer.files);
    }
  };

  return (
    <aside className="fixed top-4 right-4 bottom-24 z-30 w-[min(368px,92vw)] bg-[#09101d]/96 border border-slate-700/80 rounded-lg shadow-2xl flex flex-col overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-slate-100">データ設定 / 座標整合</h2>
          <p className="text-[11px] text-slate-400 mt-0.5 truncate max-w-[270px]">
            {dataset.sourceLabel}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="閉じる"
          className="p-1.5 text-slate-400 hover:text-slate-100 hover:bg-slate-800 rounded transition-colors shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Scrollable content */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-5 text-xs">
        {/* 1. Active Bundled Dataset Summary & Optional Local Override */}
        <section>
          <div className="flex items-center justify-between mb-2">
            <h3 className="font-semibold text-slate-200">01. PLATEAU 都市データ</h3>
            {!dataset.isDefault && (
              <button
                type="button"
                onClick={onResetDefaultDataset}
                className="text-[11px] text-amber-300 hover:text-amber-200 underline underline-offset-2"
              >
                組込データに戻す
              </button>
            )}
          </div>

          <div className="mb-3 px-3 py-2.5 bg-slate-900/75 border border-slate-800 rounded space-y-1 text-[11px]">
            <div className="flex justify-between">
              <span className="text-slate-400">座標参照系</span>
              <span className="font-mono-tech text-cyan-300">
                {dataset.detectedCrs ?? 'EPSG:6697 (JGD2011)'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">実測建物</span>
              <span className="font-mono-tech text-slate-100">
                {dataset.buildings.length.toLocaleString()} 棟
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">道路・線路</span>
              <span className="font-mono-tech text-slate-100">
                道路 {dataset.roads.length.toLocaleString()} · 鉄道 {dataset.railways.length}
              </span>
            </div>
            {dataset.waterBodies.length > 0 && (
              <div className="flex justify-between">
                <span className="text-slate-400">土地利用水部</span>
                <span className="font-mono-tech text-slate-100">
                  {dataset.waterBodies.length} ポリゴン
                </span>
              </div>
            )}
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            onClick={() => inputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') inputRef.current?.click();
            }}
            className={`cursor-pointer border border-dashed rounded-md px-3 py-2.5 text-center transition-colors ${
              dragging
                ? 'border-cyan-400 bg-cyan-500/10 text-cyan-200'
                : 'border-slate-700 hover:border-cyan-500/60 bg-slate-900/40 text-slate-300'
            }`}
          >
            <Upload className="w-4 h-4 mx-auto mb-1 text-cyan-400" />
            <p className="font-medium text-[11px]">
              {isParsing ? 'データを解析中…' : '追加GML / GeoJSONを差し替え読込'}
            </p>
            <p className="text-[10px] text-slate-400 mt-0.5">
              .gml / .xml / .zip / .geojson / .json / .gpx / .kml
            </p>
            <input
              ref={inputRef}
              type="file"
              multiple
              accept=".gml,.xml,.zip,.geojson,.json,.gpx,.kml"
              className="hidden"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  void onFilesUpload(e.target.files);
                  e.target.value = '';
                }
              }}
            />
          </div>

          {parseError && (
            <p className="mt-2 text-[11px] text-rose-300 bg-rose-950/50 border border-rose-800/60 rounded px-2.5 py-1.5">
              {parseError}
            </p>
          )}

          {lastSummary && (
            <div className="mt-2.5 text-[11px] text-slate-300 space-y-1 border-t border-slate-800/80 pt-2">
              <div className="flex justify-between">
                <span className="text-slate-400">検出座標系</span>
                <span className="font-mono-tech text-cyan-300">{lastSummary.detectedCrs}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">読込数</span>
                <span className="font-mono-tech">
                  建物 {lastSummary.buildings} · 道路 {lastSummary.roads} · 鉄道{' '}
                  {lastSummary.railways}
                </span>
              </div>
              {lastSummary.warnings.length > 0 && (
                <p className="text-amber-300 text-[10px] pt-1">{lastSummary.warnings[0]}</p>
              )}
            </div>
          )}
        </section>

        {/* 2. GSI Elevation & Basemap Tiles */}
        <section className="pt-4 border-t border-slate-800">
          <div className="flex items-center justify-between mb-2">
            <h3 className="font-semibold text-slate-200">02. 国土地理院 標高・地図タイル</h3>
            <button
              type="button"
              onClick={onRefetchElevation}
              disabled={elevationLoading}
              className="inline-flex items-center gap-1 text-[11px] text-cyan-300 hover:text-cyan-200 disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${elevationLoading ? 'animate-spin' : ''}`} />
              <span>再取得</span>
            </button>
          </div>

          <div className="text-[11px] text-slate-300 space-y-1.5 mb-3">
            <div className="flex justify-between">
              <span className="text-slate-400">標高ソース</span>
              <span className="font-mono-tech text-cyan-200">
                {elevationGrid.source === 'plateau-dem'
                  ? 'PLATEAU DEM + 国土地理院'
                  : elevationGrid.source === 'gsi-dem5a'
                  ? `基盤地図情報 DEM5A (5mメッシュ)`
                  : elevationGrid.source === 'gsi-dem10b'
                  ? `GSI DEM10B (Z${elevationGrid.zoom})`
                  : '越谷平野補完'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">標高レンジ</span>
              <span className="font-mono-tech">
                {elevationGrid.minElevation.toFixed(2)}m – {elevationGrid.maxElevation.toFixed(2)}m
              </span>
            </div>
          </div>

          <div className="mb-3">
            <span className="block text-[11px] text-slate-400 mb-1.5">ベース地図タイル</span>
            <div
              className={`grid gap-1 ${
                dataset.customMapImageUrl ? 'grid-cols-2' : 'grid-cols-3'
              }`}
            >
              {BASEMAP_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onAlignmentChange({ basemapMode: opt.id })}
                  className={`px-2 py-1.5 text-[11px] rounded border transition-colors whitespace-nowrap ${
                    alignment.basemapMode === opt.id
                      ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/50'
                      : 'text-slate-400 hover:text-slate-200 border-slate-800 bg-slate-900/40'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
              {dataset.customMapImageUrl && (
                <button
                  type="button"
                  onClick={() => onAlignmentChange({ basemapMode: 'custom' })}
                  className={`px-2 py-1.5 text-[11px] rounded border transition-colors whitespace-nowrap ${
                    alignment.basemapMode === 'custom'
                      ? 'bg-amber-500/20 text-amber-200 border-amber-500/50'
                      : 'text-slate-400 hover:text-slate-200 border-slate-800 bg-slate-900/40'
                  }`}
                >
                  読込地図画像
                </button>
              )}
            </div>
          </div>

          <label className="block mb-2">
            <div className="flex justify-between text-[11px] mb-1">
              <span className="text-slate-400">標高の強調倍率</span>
              <span className="font-mono-tech text-slate-200">
                {alignment.terrainExaggeration.toFixed(1)}x
              </span>
            </div>
            <input
              type="range"
              min={1}
              max={6}
              step={0.5}
              value={alignment.terrainExaggeration}
              onChange={(e) =>
                onAlignmentChange({ terrainExaggeration: parseFloat(e.target.value) })
              }
              className="briefing-slider w-full"
            />
          </label>

          <div className="flex items-center gap-4 pt-1 text-[11px] text-slate-300">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={alignment.useGsiElevation}
                onChange={(e) => onAlignmentChange({ useGsiElevation: e.target.checked })}
                className="accent-cyan-400"
              />
              <span>標高起伏を反映</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={alignment.showWireframeEdges}
                onChange={(e) => onAlignmentChange({ showWireframeEdges: e.target.checked })}
                className="accent-cyan-400"
              />
              <span>建物輪郭線</span>
            </label>
          </div>
        </section>

        {/* 3. Coordinate Alignment Fine-Tuning */}
        <section className="pt-4 border-t border-slate-800">
          <div className="flex items-center justify-between mb-2">
            <h3 className="font-semibold text-slate-200">03. 座標微調整（原点整合）</h3>
            <button
              type="button"
              onClick={onResetAlignment}
              className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
            >
              <RotateCcw className="w-3 h-3" />
              <span>リセット</span>
            </button>
          </div>

          <div className="space-y-3">
            <label className="block">
              <div className="flex justify-between text-[11px] mb-1">
                <span className="text-slate-400">東西オフセット (X)</span>
                <span className="font-mono-tech text-slate-200">{alignment.offsetX} m</span>
              </div>
              <input
                type="range"
                min={-120}
                max={120}
                step={1}
                value={alignment.offsetX}
                onChange={(e) => onAlignmentChange({ offsetX: parseFloat(e.target.value) })}
                className="briefing-slider w-full"
              />
            </label>

            <label className="block">
              <div className="flex justify-between text-[11px] mb-1">
                <span className="text-slate-400">南北オフセット (Z)</span>
                <span className="font-mono-tech text-slate-200">{alignment.offsetZ} m</span>
              </div>
              <input
                type="range"
                min={-120}
                max={120}
                step={1}
                value={alignment.offsetZ}
                onChange={(e) => onAlignmentChange({ offsetZ: parseFloat(e.target.value) })}
                className="briefing-slider w-full"
              />
            </label>

            <label className="block">
              <div className="flex justify-between text-[11px] mb-1">
                <span className="text-slate-400">高さオフセット (Y)</span>
                <span className="font-mono-tech text-slate-200">{alignment.offsetY} m</span>
              </div>
              <input
                type="range"
                min={-20}
                max={20}
                step={0.5}
                value={alignment.offsetY}
                onChange={(e) => onAlignmentChange({ offsetY: parseFloat(e.target.value) })}
                className="briefing-slider w-full"
              />
            </label>

            <label className="block">
              <div className="flex justify-between text-[11px] mb-1">
                <span className="text-slate-400">方位回転</span>
                <span className="font-mono-tech text-slate-200">
                  {alignment.rotationDeg.toFixed(1)}°
                </span>
              </div>
              <input
                type="range"
                min={-15}
                max={15}
                step={0.1}
                value={alignment.rotationDeg}
                onChange={(e) => onAlignmentChange({ rotationDeg: parseFloat(e.target.value) })}
                className="briefing-slider w-full"
              />
            </label>

            <label className="block">
              <div className="flex justify-between text-[11px] mb-1">
                <span className="text-slate-400">建物高さ倍率</span>
                <span className="font-mono-tech text-slate-200">
                  {alignment.heightScale.toFixed(2)}x
                </span>
              </div>
              <input
                type="range"
                min={0.6}
                max={2.0}
                step={0.05}
                value={alignment.heightScale}
                onChange={(e) => onAlignmentChange({ heightScale: parseFloat(e.target.value) })}
                className="briefing-slider w-full"
              />
            </label>

            <label className="inline-flex items-center gap-1.5 cursor-pointer text-[11px] text-slate-300 pt-1">
              <input
                type="checkbox"
                checked={alignment.showLabels}
                onChange={(e) => onAlignmentChange({ showLabels: e.target.checked })}
                className="accent-cyan-400"
              />
              <span>ランドマーク座標ラベル表示</span>
            </label>
          </div>
        </section>

        <p className="text-[10px] text-slate-500 pt-3 border-t border-slate-800/80 leading-relaxed">
          基準原点: {dataset.origin.lat.toFixed(5)}°N, {dataset.origin.lon.toFixed(5)}°E ·
          出典: 国土交通省 PLATEAU / 国土地理院 基盤地図情報 DEM5A
        </p>
      </div>
    </aside>
  );
}
