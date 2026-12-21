import * as THREE from 'three';
import type { CameraMode, Point2D } from '../types/geo';

export interface CameraShot {
  position: THREE.Vector3;
  target: THREE.Vector3;
  fov: number;
  cutName: string;
}

const _camPos = new THREE.Vector3();
const _camTarget = new THREE.Vector3();

/**
 * Computes choreographed 6-cut SF briefing camera shots synchronized to timeline progress (0..1),
 * dynamically anchored to the actual Station, Midpoint, and School coordinates.
 */
export class BriefingCameraDirector {
  private station: THREE.Vector3;
  private mid: THREE.Vector3;
  private school: THREE.Vector3;
  private posCurve: THREE.CatmullRomCurve3;
  private targetCurve: THREE.CatmullRomCurve3;

  constructor(station: Point2D, mid: Point2D, school: Point2D) {
    this.station = new THREE.Vector3(station.x, 8, station.z);
    this.mid = new THREE.Vector3(mid.x, 8, mid.z);
    this.school = new THREE.Vector3(school.x, 8, school.z);
    this.posCurve = new THREE.CatmullRomCurve3([], false, 'catmullrom', 0.45);
    this.targetCurve = new THREE.CatmullRomCurve3([], false, 'catmullrom', 0.45);
    this.rebuildCurves();
  }

  public updateAnchors(station: Point2D, mid: Point2D, school: Point2D): void {
    this.station.set(station.x, 8, station.z);
    this.mid.set(mid.x, 8, mid.z);
    this.school.set(school.x, 8, school.z);
    this.rebuildCurves();
  }

  private rebuildCurves(): void {
    const s = this.station;
    const m = this.mid;
    const g = this.school;
    const span = Math.max(400, s.distanceTo(g));

    // Choreographed 6-beat cinematic path:
    // 0.00 -> Orbital NW drop over full Koshigaya plain
    // 0.16 -> Low sweeping chase alongside Tobu Skytree Line into Sengendai Station
    // 0.34 -> Crane rise over East Exit rotary pivoting East down the approach road
    // 0.54 -> Dynamic rooftop-level arc past Route 4 as buildings scan upward around camera
    // 0.74 -> Decelerating orbit push-in on Koshigaya Kita HS campus
    // 0.90 -> Wide tactical master panorama connecting both landmarks
    // 1.00 -> Settled elevated hero angle
    this.posCurve = new THREE.CatmullRomCurve3(
      [
        new THREE.Vector3(s.x - span * 0.42, 420, s.z - span * 0.55),
        new THREE.Vector3(s.x - 125, 118, s.z + 210),
        new THREE.Vector3(s.x + 115, 76, s.z + 150),
        new THREE.Vector3(m.x - 130, 128, m.z + 270),
        new THREE.Vector3(m.x + 190, 96, m.z - 220),
        new THREE.Vector3(g.x - 155, 88, g.z + 215),
        new THREE.Vector3(g.x + 210, 165, g.z + 240),
        new THREE.Vector3(m.x + 40, 410, m.z + span * 0.62),
        new THREE.Vector3(m.x - span * 0.18, 370, m.z + span * 0.58),
      ],
      false,
      'catmullrom',
      0.5,
    );

    this.targetCurve = new THREE.CatmullRomCurve3(
      [
        new THREE.Vector3(m.x - 90, 0, m.z),
        new THREE.Vector3(s.x, 12, s.z - 15),
        new THREE.Vector3(s.x + 110, 10, s.z - 12),
        new THREE.Vector3(m.x, 10, m.z - 10),
        new THREE.Vector3(m.x + 160, 12, m.z - 18),
        new THREE.Vector3(g.x - 15, 14, g.z + 8),
        new THREE.Vector3(g.x, 12, g.z),
        new THREE.Vector3(m.x + 20, 8, m.z),
        new THREE.Vector3(m.x + 10, 8, m.z),
      ],
      false,
      'catmullrom',
      0.5,
    );
  }

  public sampleAuto(progress: number, timeSec: number): CameraShot {
    const t = THREE.MathUtils.clamp(progress, 0, 1);
    // Subtle smooth S-curve pacing
    this.posCurve.getPointAt(t, _camPos);
    this.targetCurve.getPointAt(t, _camTarget);

    // Subtle organic hover/drift at the end panorama so frame stays alive
    const hover = THREE.MathUtils.smoothstep(t, 0.85, 1.0);
    _camPos.x += Math.sin(timeSec * 0.28) * 18 * hover;
    _camPos.y += Math.cos(timeSec * 0.22) * 8 * hover;

    // Subtle FOV breathing: tighter on landmarks, wider during high-speed corridor sweep
    let fov = 44;
    if (t < 0.16) fov = THREE.MathUtils.lerp(42, 48, t / 0.16);
    else if (t < 0.56) fov = THREE.MathUtils.lerp(48, 51, Math.sin(((t - 0.16) / 0.4) * Math.PI));
    else if (t < 0.82) fov = THREE.MathUtils.lerp(48, 41, (t - 0.56) / 0.26);
    else fov = THREE.MathUtils.lerp(41, 45, (t - 0.82) / 0.18);

    let cutName = '01 広域地形ロック';
    if (t >= 0.12 && t < 0.28) cutName = '02 鉄道軌道チェイス';
    else if (t >= 0.28 && t < 0.48) cutName = '03 東口ロータリー・道路網展開';
    else if (t >= 0.48 && t < 0.72) cutName = '04 街区スキャン・建築構築';
    else if (t >= 0.72 && t < 0.86) cutName = '05 越谷北高校 到達フォーカス';
    else if (t >= 0.86) cutName = '06 全域ブリーフィング俯瞰';

    return {
      position: _camPos.clone(),
      target: _camTarget.clone(),
      fov,
      cutName,
    };
  }

  public getPresetShot(mode: Exclude<CameraMode, 'auto' | 'free'>): CameraShot {
    const s = this.station;
    const m = this.mid;
    const g = this.school;
    const span = Math.max(450, s.distanceTo(g));

    if (mode === 'station') {
      return {
        position: new THREE.Vector3(s.x - 145, 110, s.z + 185),
        target: new THREE.Vector3(s.x + 12, 10, s.z + 4),
        fov: 44,
        cutName: '視点: せんげん台駅',
      };
    }
    if (mode === 'school') {
      return {
        position: new THREE.Vector3(g.x - 175, 102, g.z + 205),
        target: new THREE.Vector3(g.x + 8, 12, g.z - 2),
        fov: 43,
        cutName: '視点: 越谷北高等学校',
      };
    }
    return {
      position: new THREE.Vector3(m.x - span * 0.08, 470, m.z + span * 0.68),
      target: new THREE.Vector3(m.x, 8, m.z - 10),
      fov: 45,
      cutName: '視点: 全域俯瞰',
    };
  }
}
