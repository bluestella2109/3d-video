import {
  Camera,
  ChevronDown,
  ChevronUp,
  CircleDot,
  Database,
  Pause,
  Play,
  RotateCcw,
  Square,
} from 'lucide-react';
import type { BriefingPhaseId, CameraMode } from '../types/geo';

interface ControlDockProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  isPlaying: boolean;
  onTogglePlay: () => void;
  onRestart: () => void;
  progress: number;
  durationSec: number;
  onScrub: (val: number) => void;
  speed: number;
  onSpeedChange: (speed: number) => void;
  phase: BriefingPhaseId;
  cameraMode: CameraMode;
  onCameraModeChange: (mode: CameraMode) => void;
  onOpenDataDrawer: () => void;
  dataDrawerOpen: boolean;
  onSnapshot: () => void;
  isRecording: boolean;
  onToggleRecord: () => void;
}

const PHASE_MARKERS: Array<{ id: BriefingPhaseId; label: string; pct: number }> = [
  { id: 'terrain', label: '地形', pct: 0 },
  { id: 'rail', label: '線路', pct: 8 },
  { id: 'road', label: '道路', pct: 24 },
  { id: 'building', label: '建物', pct: 42 },
  { id: 'route', label: '経路', pct: 72 },
];

const CAMERA_MODES: Array<{ id: CameraMode; label: string }> = [
  { id: 'auto', label: 'シネマ演出' },
  { id: 'overview', label: '俯瞰' },
  { id: 'station', label: 'せんげん台駅' },
  { id: 'school', label: '越谷北高校' },
  { id: 'free', label: '自由視点' },
];

function formatTime(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = Math.floor(s % 60);
  const tenths = Math.floor((s % 1) * 10);
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}.${tenths}`;
}

export function ControlDock({
  collapsed,
  onToggleCollapse,
  isPlaying,
  onTogglePlay,
  onRestart,
  progress,
  durationSec,
  onScrub,
  speed,
  onSpeedChange,
  phase,
  cameraMode,
  onCameraModeChange,
  onOpenDataDrawer,
  dataDrawerOpen,
  onSnapshot,
  isRecording,
  onToggleRecord,
}: ControlDockProps) {
  const currentSec = progress * durationSec;

  return (
    <div
      className={`fixed bottom-4 left-1/2 -translate-x-1/2 z-20 w-[min(960px,95vw)] transition-transform duration-300 ease-out ${
        collapsed ? 'translate-y-[calc(100%-34px)]' : 'translate-y-0'
      }`}
    >
      {/* Top toggle handle */}
      <div className="flex justify-center">
        <button
          type="button"
          onClick={onToggleCollapse}
          className="inline-flex items-center gap-1.5 px-3 py-1 text-[11px] font-medium tracking-wide text-slate-300 bg-[#0b1220]/90 hover:bg-[#111b2e] border border-b-0 border-slate-700/70 rounded-t-md transition-colors whitespace-nowrap shrink-0"
        >
          {collapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          <span>{collapsed ? '操作パネルを表示 (H)' : 'パネルを隠す (H)'}</span>
        </button>
      </div>

      {/* Unified bottom control dock (solid rgba surface without backdrop-blur over WebGL) */}
      <div className="bg-[#09101d]/92 border border-slate-700/75 rounded-lg px-4 py-3 shadow-2xl">
        {/* Row 1: Scrubber timeline with sequential scan markers */}
        <div className="flex items-center gap-3 mb-2.5">
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onRestart}
              title="最初から再生"
              className="p-1.5 text-slate-300 hover:text-cyan-300 hover:bg-slate-800/80 rounded transition-colors"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onTogglePlay}
              title={isPlaying ? '一時停止' : '再生'}
              className="inline-flex items-center justify-center w-8 h-8 rounded bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-300 border border-cyan-500/40 transition-colors"
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
            </button>
          </div>

          <div className="flex-1 min-w-0">
            <div className="relative pt-1 pb-3">
              <input
                type="range"
                min={0}
                max={1}
                step={0.001}
                value={progress}
                onChange={(e) => onScrub(parseFloat(e.target.value))}
                aria-label="ブリーフィング再生位置"
                className="briefing-slider w-full block"
              />
              {/* Phase marker labels aligned precisely below timeline ticks */}
              <div className="absolute left-0 right-0 bottom-0 h-3 pointer-events-none">
                {PHASE_MARKERS.map((m) => (
                  <span
                    key={m.id}
                    style={{ left: `${m.pct}%` }}
                    className={`absolute -translate-x-0.5 text-[10px] leading-none whitespace-nowrap transition-colors ${
                      phase === m.id ? 'text-cyan-300 font-semibold' : 'text-slate-400'
                    }`}
                  >
                    {m.label}
                  </span>
                ))}
              </div>
            </div>
          </div>

          <div className="font-mono-tech text-xs text-slate-300 whitespace-nowrap shrink-0 flex items-center gap-1.5">
            <span className="text-cyan-300">{formatTime(currentSec)}</span>
            <span className="text-slate-600">/</span>
            <span className="text-slate-400">{formatTime(durationSec)}</span>
          </div>
        </div>

        {/* Row 2: Camera presets + Speed + Data Drawer + Export actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/90">
          <div className="flex items-center gap-1 overflow-x-auto max-w-full">
            {CAMERA_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => onCameraModeChange(m.id)}
                className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  cameraMode === m.id
                    ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/45'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60 border border-transparent'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="flex items-center gap-0.5 border border-slate-800 rounded p-0.5">
              {[0.5, 1, 1.5, 2].map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => onSpeedChange(s)}
                  className={`px-1.5 py-0.5 font-mono-tech text-[11px] rounded transition-colors whitespace-nowrap shrink-0 ${
                    speed === s ? 'bg-slate-700 text-cyan-200' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {s}x
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={onOpenDataDrawer}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
                dataDrawerOpen
                  ? 'bg-amber-500/20 text-amber-200 border-amber-500/50'
                  : 'text-slate-200 hover:bg-slate-800 border-slate-700'
              }`}
            >
              <Database className="w-3.5 h-3.5" />
              <span>データ / 座標整合</span>
            </button>

            <button
              type="button"
              onClick={onSnapshot}
              title="PNG静止画保存"
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-300 hover:text-slate-100 hover:bg-slate-800 border border-slate-700/80 rounded transition-colors whitespace-nowrap shrink-0"
            >
              <Camera className="w-3.5 h-3.5" />
              <span>静止画</span>
            </button>

            <button
              type="button"
              onClick={onToggleRecord}
              title="WebM動画として書き出し"
              className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
                isRecording
                  ? 'bg-rose-500/25 text-rose-200 border-rose-500/60'
                  : 'text-amber-200 hover:bg-amber-500/15 border-amber-500/40'
              }`}
            >
              {isRecording ? <Square className="w-3 h-3" /> : <CircleDot className="w-3.5 h-3.5" />}
              <span>{isRecording ? '録画停止' : '動画保存'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
