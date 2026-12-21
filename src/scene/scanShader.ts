import * as THREE from 'three';

export interface ScanUniformSet {
  uTime: { value: number };
  uTerrainProgress: { value: number };
  uRailProgress: { value: number };
  uRoadProgress: { value: number };
  uBuildingProgress: { value: number };
  uRouteProgress: { value: number };
  uStationPos: { value: THREE.Vector3 };
  uSchoolPos: { value: THREE.Vector3 };
  uHasBasemap: { value: number };
  uBasemap: { value: THREE.Texture | null };
  uShowEdges: { value: number };
}

export function createScanUniforms(
  stationPos = new THREE.Vector3(-560, 0, 100),
  schoolPos = new THREE.Vector3(580, 0, -90),
): ScanUniformSet {
  return {
    uTime: { value: 0 },
    uTerrainProgress: { value: 0 },
    uRailProgress: { value: 0 },
    uRoadProgress: { value: 0 },
    uBuildingProgress: { value: 0 },
    uRouteProgress: { value: 0 },
    uStationPos: { value: stationPos.clone() },
    uSchoolPos: { value: schoolPos.clone() },
    uHasBasemap: { value: 0 },
    uBasemap: { value: null },
    uShowEdges: { value: 1 },
  };
}

/**
 * Topographic terrain shader that hugs the actual GSI elevation surface.
 * Sweeps outward from Sengendai Station with a bright cyan leading wavefront,
 * true elevation contour lines, metric coordinate grid, and optional GSI map drape.
 */
export function createTerrainScanMaterial(uniforms: ScanUniformSet): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: uniforms.uTime,
      uTerrainProgress: uniforms.uTerrainProgress,
      uStationPos: uniforms.uStationPos,
      uSchoolPos: uniforms.uSchoolPos,
      uHasBasemap: uniforms.uHasBasemap,
      uBasemap: uniforms.uBasemap,
    },
    transparent: false,
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec3 vNormal;
      varying vec2 vUv;
      varying float vElev;

      void main() {
        vUv = uv;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vElev = position.y;
        vNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uTerrainProgress;
      uniform vec3 uStationPos;
      uniform vec3 uSchoolPos;
      uniform float uHasBasemap;
      uniform sampler2D uBasemap;

      varying vec3 vWorldPos;
      varying vec3 vNormal;
      varying vec2 vUv;
      varying float vElev;

      float gridLine(vec2 coord, float spacing, float width) {
        vec2 g = abs(fract(coord / spacing - 0.5) - 0.5) / (spacing * 0.001 + 0.0001);
        vec2 f = abs(fract(coord / spacing - 0.5) - 0.5) * spacing;
        float d = min(f.x, f.y);
        return 1.0 - smoothstep(width * 0.3, width, d);
      }

      void main() {
        float distFromStation = distance(vWorldPos.xz, uStationPos.xz);
        float maxRadius = 1850.0;
        float waveRadius = uTerrainProgress * maxRadius;

        // Subtle slope shading so GSI elevation undulation reads clearly
        vec3 sunDir = normalize(vec3(0.45, 0.82, 0.35));
        float ndl = clamp(dot(normalize(vNormal), sunDir), 0.25, 1.0);

        // Deep obsidian slate base
        vec3 baseCol = vec3(0.032, 0.052, 0.088) * (0.72 + ndl * 0.42);
        baseCol += vec3(0.01, 0.025, 0.042) * clamp(vElev * 0.08, 0.0, 1.0);

        if (uHasBasemap > 0.5) {
          vec3 mapTex = texture2D(uBasemap, vUv).rgb;
          baseCol = mix(baseCol, mapTex * (0.78 + ndl * 0.32), 0.88);
        }

        // Topographic elevation contour lines hugging terrain relief
        float minorContour = abs(fract(vElev * 1.25 - 0.5) - 0.5);
        float majorContour = abs(fract(vElev * 0.25 - 0.5) - 0.5);
        float minorLine = 1.0 - smoothstep(0.018, 0.055, minorContour);
        float majorLine = 1.0 - smoothstep(0.012, 0.038, majorContour);

        vec3 contourCol = vec3(0.08, 0.48, 0.65);
        baseCol += contourCol * (minorLine * 0.13 + majorLine * 0.28);

        // Metric coordinate grid (20m minor, 100m major)
        float fineGrid = gridLine(vWorldPos.xz, 40.0, 0.55);
        float majorGrid = gridLine(vWorldPos.xz, 200.0, 1.15);
        baseCol += vec3(0.08, 0.28, 0.42) * fineGrid * 0.12;
        baseCol += vec3(0.14, 0.46, 0.66) * majorGrid * 0.24;

        // Edge vignette fading terrain seamlessly into obsidian horizon
        float radialFade = 1.0 - smoothstep(760.0, 1180.0, length(vWorldPos.xz * vec2(0.86, 1.18)));

        // Surface-hugging radial scan reveal wavefront
        float revealMask = 1.0 - smoothstep(waveRadius - 12.0, waveRadius + 4.0, distFromStation);
        float scanBand = exp(-pow((distFromStation - waveRadius) / 28.0, 2.0)) * step(0.005, uTerrainProgress) * (1.0 - smoothstep(0.95, 1.0, uTerrainProgress));
        float scanTrail = exp(-max(0.0, waveRadius - distFromStation) / 140.0) * step(distFromStation, waveRadius) * (1.0 - smoothstep(0.92, 1.0, uTerrainProgress));

        vec3 unscanned = vec3(0.018, 0.028, 0.048);
        vec3 col = mix(unscanned, baseCol, revealMask);
        col += vec3(0.13, 0.83, 0.93) * (scanBand * 0.95 + scanTrail * 0.16);

        // Subtle repeating radar echo ripple after terrain lock
        float echoDist = mod(uTime * 190.0, maxRadius);
        float echo = exp(-pow((distFromStation - echoDist) / 36.0, 2.0)) * 0.055 * smoothstep(0.6, 1.0, uTerrainProgress);
        col += vec3(0.15, 0.72, 0.88) * echo;

        // Subtle ground glow anchors under Station & School
        float stationGlow = exp(-pow(distance(vWorldPos.xz, uStationPos.xz) / 85.0, 2.0));
        float schoolGlow = exp(-pow(distance(vWorldPos.xz, uSchoolPos.xz) / 105.0, 2.0));
        col += vec3(0.09, 0.65, 0.82) * stationGlow * 0.18 * revealMask;
        col += vec3(0.95, 0.62, 0.11) * schoolGlow * 0.22 * revealMask;

        col = mix(vec3(0.024, 0.039, 0.067), col, radialFade);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/**
 * Surface-hugging parametric scan shader for Railway tracks and Road surfaces.
 * Uses vertex attribute `aProgress` (0..1 normalized geodesic distance from Sengendai Station)
 * so the laser wavefront physically chases along the real curves and intersections.
 */
export function createSurfaceLinearScanMaterial(
  uniforms: ScanUniformSet,
  options: {
    kind: 'rail' | 'road';
    progressUniform: { value: number };
    baseColor: THREE.ColorRepresentation;
    edgeColor: THREE.ColorRepresentation;
    scanColor: THREE.ColorRepresentation;
    opacity?: number;
  },
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: uniforms.uTime,
      uProgress: options.progressUniform,
      uBaseColor: { value: new THREE.Color(options.baseColor) },
      uEdgeColor: { value: new THREE.Color(options.edgeColor) },
      uScanColor: { value: new THREE.Color(options.scanColor) },
      uIsRail: { value: options.kind === 'rail' ? 1.0 : 0.0 },
      uOpacity: { value: options.opacity ?? 0.96 },
    },
    transparent: true,
    depthWrite: true,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute float aProgress;
      attribute float aAcross;

      varying float vProgress;
      varying float vAcross;
      varying vec3 vWorldPos;

      void main() {
        vProgress = aProgress;
        vAcross = aAcross;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uProgress;
      uniform vec3 uBaseColor;
      uniform vec3 uEdgeColor;
      uniform vec3 uScanColor;
      uniform float uIsRail;
      uniform float uOpacity;

      varying float vProgress;
      varying float vAcross;
      varying vec3 vWorldPos;

      void main() {
        float front = uProgress * 1.12;
        if (vProgress > front + 0.025) discard;

        float reveal = smoothstep(front + 0.025, front - 0.035, vProgress);
        float headPulse = exp(-pow((vProgress - front) / 0.028, 2.0)) * step(0.004, uProgress);
        float trailGlow = exp(-max(0.0, front - vProgress) / 0.14) * step(vProgress, front);

        vec3 col = uBaseColor;
        float alpha = uOpacity * reveal;

        if (uIsRail > 0.5) {
          // Twin steel rails + subtle sleeper ties + energized center trace
          float steelRail = smoothstep(0.45, 0.72, abs(vAcross));
          float sleeper = step(0.72, fract(vProgress * 220.0)) * 0.25;
          col = mix(uBaseColor, uEdgeColor, steelRail * 0.85 + sleeper);
          float pulse = exp(-pow(fract(vProgress * 3.0 - uTime * 0.42) - 0.5, 2.0) / 0.008);
          col += uScanColor * pulse * 0.35 * smoothstep(0.5, 1.0, uProgress);
        } else {
          // Road asphalt skin with bright curb edges + dashed center lane line
          float curb = smoothstep(0.78, 0.96, abs(vAcross));
          float centerDash = (1.0 - smoothstep(0.0, 0.08, abs(vAcross))) * step(0.48, fract(vProgress * 65.0));
          col = mix(uBaseColor, uEdgeColor, curb * 0.72 + centerDash * 0.38);
          // Subtle traveling telemetry pulse after road locks
          float flow = exp(-pow(fract(vProgress * 2.0 - uTime * 0.28) - 0.5, 2.0) / 0.012);
          col += uScanColor * flow * 0.18 * smoothstep(0.6, 1.0, uProgress);
        }

        // Bright laser scan pulse riding directly along the track/road surface
        col += uScanColor * (headPulse * 2.1 + trailGlow * 0.45);
        alpha = max(alpha, headPulse * 0.98);

        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * Surface-hugging architectural scan shader for PLATEAU extruded building solids.
 * Attributes:
 *   - aLocalHeight: 0.0 at ground footprint -> 1.0 at roof edge
 *   - aBuildStart:  0.0..0.72 staggered wave time derived from distance along route
 *   - aRole:        0=general, 1=commercial, 2=station, 3=school
 */
export function createBuildingScanMaterial(uniforms: ScanUniformSet): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: uniforms.uTime,
      uBuildingProgress: uniforms.uBuildingProgress,
    },
    transparent: true,
    depthWrite: true,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute float aLocalHeight;
      attribute float aBuildStart;
      attribute float aRole;

      varying float vLocalHeight;
      varying float vBuildStart;
      varying float vRole;
      varying vec3 vWorldPos;
      varying vec3 vNormal;

      void main() {
        vLocalHeight = aLocalHeight;
        vBuildStart = aBuildStart;
        vRole = aRole;

        vec3 transformed = position;
        vec4 wp = modelMatrix * vec4(transformed, 1.0);
        vWorldPos = wp.xyz;
        vNormal = normalize(mat3(modelMatrix) * normal);

        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uBuildingProgress;

      varying float vLocalHeight;
      varying float vBuildStart;
      varying float vRole;
      varying vec3 vWorldPos;
      varying vec3 vNormal;

      void main() {
        // Compute local per-building assembly progress (0 -> 1)
        float windowDur = 0.28;
        float localP = clamp((uBuildingProgress - vBuildStart) / windowDur, 0.0, 1.0);
        if (localP <= 0.001) discard;

        // Scan sweeps vertically up the exact facade surface and across the roof
        float scanFront = smoothstep(0.0, 0.85, localP) * 1.12;
        if (vLocalHeight > scanFront + 0.03) discard;

        // Determine architectural color palette per role
        vec3 solidCol = vec3(0.11, 0.16, 0.24);
        vec3 accentCol = vec3(0.13, 0.83, 0.93); // crisp cyan
        float isHero = 0.0;

        if (vRole > 2.5) {
          // Koshigaya Kita HS (amber-gold tactical highlight)
          solidCol = vec3(0.20, 0.17, 0.12);
          accentCol = vec3(0.96, 0.65, 0.14);
          isHero = 1.0;
        } else if (vRole > 1.5) {
          // Sengendai Station (bright ice-cyan highlight)
          solidCol = vec3(0.09, 0.20, 0.28);
          accentCol = vec3(0.22, 0.88, 0.98);
          isHero = 1.0;
        } else if (vRole > 0.5) {
          // Commercial / mid-rise along station front & Route 4
          solidCol = vec3(0.13, 0.19, 0.28);
          accentCol = vec3(0.32, 0.72, 0.94);
        }

        // Physical-feel directional + hemisphere shading on actual facade normals
        vec3 n = normalize(vNormal);
        vec3 keyDir = normalize(vec3(0.55, 0.75, 0.36));
        vec3 rimDir = normalize(vec3(-0.62, 0.45, -0.58));
        float keyDiff = clamp(dot(n, keyDir), 0.0, 1.0);
        float rimDiff = clamp(dot(n, rimDir), 0.0, 1.0);
        float roofBoost = smoothstep(0.6, 0.95, n.y);

        vec3 shaded = solidCol * (0.58 + keyDiff * 0.68 + roofBoost * 0.32);
        shaded += accentCol * rimDiff * (0.14 + isHero * 0.22);

        // Subtle architectural floor slab bands on vertical walls
        float isWall = 1.0 - smoothstep(0.45, 0.75, abs(n.y));
        float floorLine = (1.0 - smoothstep(0.03, 0.09, abs(fract(vWorldPos.y / 3.4 - 0.5) - 0.5))) * isWall;
        float facadeGrid = (1.0 - smoothstep(0.03, 0.08, abs(fract((vWorldPos.x + vWorldPos.z) / 5.5 - 0.5) - 0.5))) * isWall;
        shaded += accentCol * (floorLine * (0.12 + isHero * 0.24) + facadeGrid * 0.045);

        // Crisp rooftop perimeter brightness
        shaded += accentCol * roofBoost * (0.08 + isHero * 0.22);

        // Fresnel edge catch
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float fresnel = pow(1.0 - clamp(abs(dot(viewDir, n)), 0.0, 1.0), 3.0);
        shaded += accentCol * fresnel * (0.28 + isHero * 0.38);

        // Surface-hugging glowing scan ring wrapping around the facade & roof
        float distToFront = abs(vLocalHeight - scanFront);
        float activeFade = 1.0 - smoothstep(0.84, 1.0, localP);
        float scanBand = exp(-pow(distToFront / 0.075, 2.0)) * activeFade;
        float holoGrid = step(0.82, fract(vLocalHeight * 14.0)) * exp(-max(0.0, scanFront - vLocalHeight) / 0.35) * activeFade;
        float baseRing = (1.0 - smoothstep(0.0, 0.08, vLocalHeight)) * smoothstep(0.0, 0.15, localP) * (0.35 + activeFade * 0.75);

        vec3 col = shaded + accentCol * (scanBand * 2.25 + holoGrid * 0.55 + baseRing * 0.65);

        // Subtle periodic horizontal verification pulse across hero landmarks after locked
        if (isHero > 0.5 && localP >= 0.99) {
          float pulsePos = fract(uTime * 0.18 + vRole * 0.3);
          float heroSweep = exp(-pow((vLocalHeight - pulsePos) / 0.06, 2.0));
          col += accentCol * heroSweep * 0.42;
        }

        // Alpha transitions smoothly from crisp hologram band to architectural solid
        float alpha = mix(0.32, isHero > 0.5 ? 0.95 : 0.88, smoothstep(0.08, 0.72, scanFront - vLocalHeight));
        alpha = max(alpha, scanBand * 0.98);
        alpha = clamp(alpha, 0.0, 1.0);

        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * Matching surface-hugging wireframe skeleton material for PLATEAU building edges.
 * Lights up just slightly ahead of the solid scan wavefront for a true CAD/SF construction look.
 */
export function createBuildingEdgeScanMaterial(uniforms: ScanUniformSet): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uBuildingProgress: uniforms.uBuildingProgress,
      uShowEdges: uniforms.uShowEdges,
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute float aLocalHeight;
      attribute float aBuildStart;
      attribute float aRole;

      varying float vLocalHeight;
      varying float vBuildStart;
      varying float vRole;

      void main() {
        vLocalHeight = aLocalHeight;
        vBuildStart = aBuildStart;
        vRole = aRole;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uBuildingProgress;
      uniform float uShowEdges;

      varying float vLocalHeight;
      varying float vBuildStart;
      varying float vRole;

      void main() {
        if (uShowEdges < 0.5) discard;
        float windowDur = 0.28;
        float localP = clamp((uBuildingProgress - vBuildStart) / windowDur, 0.0, 1.0);
        if (localP <= 0.001) discard;

        // Wireframe leads the solid surface scan by ~0.18
        float wireFront = smoothstep(0.0, 0.72, localP) * 1.25;
        if (vLocalHeight > wireFront + 0.04) discard;

        vec3 edgeCol = vec3(0.18, 0.78, 0.94);
        float baseAlpha = 0.24;
        if (vRole > 2.5) {
          edgeCol = vec3(0.98, 0.68, 0.16);
          baseAlpha = 0.62;
        } else if (vRole > 1.5) {
          edgeCol = vec3(0.28, 0.92, 1.0);
          baseAlpha = 0.60;
        } else if (vRole > 0.5) {
          edgeCol = vec3(0.32, 0.74, 0.96);
          baseAlpha = 0.34;
        }

        float leadGlow = exp(-pow((vLocalHeight - wireFront) / 0.11, 2.0)) * (1.0 - smoothstep(0.85, 1.0, localP));
        float alpha = baseAlpha + leadGlow * 0.75;

        gl_FragColor = vec4(edgeCol, clamp(alpha, 0.0, 0.95));
      }
    `,
  });
}

/**
 * Primary route energy ribbon from Sengendai Station East Exit to Koshigaya Kita HS.
 * Animates directional chevron pulses flowing along the path once revealed.
 */
export function createRouteBeamMaterial(uniforms: ScanUniformSet): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: uniforms.uTime,
      uRouteProgress: uniforms.uRouteProgress,
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute float aProgress;
      attribute float aAcross;
      varying float vProgress;
      varying float vAcross;

      void main() {
        vProgress = aProgress;
        vAcross = aAcross;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uRouteProgress;
      varying float vProgress;
      varying float vAcross;

      void main() {
        if (uRouteProgress <= 0.002) discard;
        if (vProgress > uRouteProgress + 0.02) discard;

        float reveal = smoothstep(uRouteProgress + 0.02, uRouteProgress - 0.03, vProgress);
        float core = exp(-pow(vAcross / 0.34, 2.0));
        float edge = smoothstep(0.65, 0.95, abs(vAcross)) * 0.55;

        // Forward-flowing chevron wave along route
        float chevronCoord = vProgress * 26.0 - uTime * 1.65 - abs(vAcross) * 0.65;
        float chevron = smoothstep(0.55, 0.95, fract(chevronCoord)) * (1.0 - abs(vAcross) * 0.5);

        // Leading tip beacon sweeping to school gate
        float head = exp(-pow((vProgress - uRouteProgress) / 0.025, 2.0));

        vec3 amber = vec3(0.99, 0.68, 0.14);
        vec3 cyanTip = vec3(0.45, 0.96, 1.0);
        vec3 col = mix(amber, cyanTip, head * 0.72 + chevron * 0.15);

        float alpha = (core * 0.78 + edge * 0.45 + chevron * 0.48) * reveal + head * 1.25;
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
      }
    `,
  });
}
