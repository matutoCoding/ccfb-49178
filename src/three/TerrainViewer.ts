/**
 * Three.js 三维地形查看器。
 *
 * 一致性要点：地形顶点 y = h * VEX，水面 y = tideLevelAt(station, clockMs) * VEX，
 * 同一 VEX 下水面与地形的交线数学上就是 h = eta；金色等值线由
 * terrain.contourSegments(grid, eta) 逐帧提取，与曲线/露滩计算同一潮位函数。
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { tideLevelAt } from '../core/tide';
import { contourSegments, heightAt, SEDIMENT_META } from '../core/terrain';
import type { Quadrat, ShoreSection, TransectLayout } from '../core/types';

/** 垂直夸张倍数（仅渲染用，所有高度统一乘它，不影响计算） */
export const VERTICAL_EXAGGERATION = 3;

export type ColorMode = 'sediment' | 'elevation';

const ELEVATION_RAMP: Array<[number, string]> = [
  [-3.6, '#3f6f8e'],
  [-1.6, '#7fb3a6'],
  [-0.1, '#c9c08a'],
  [1.2, '#ddc78f'],
  [2.6, '#b39a72'],
  [4.0, '#8d7d66'],
];

function elevationColor(h: number, target: THREE.Color): THREE.Color {
  if (h <= ELEVATION_RAMP[0][0]) return target.set(ELEVATION_RAMP[0][1]);
  for (let i = 1; i < ELEVATION_RAMP.length; i++) {
    const [h1, c1] = ELEVATION_RAMP[i];
    const [h0, c0] = ELEVATION_RAMP[i - 1];
    if (h <= h1) {
      const t = (h - h0) / (h1 - h0);
      return target.set(c0).lerp(new THREE.Color(c1), t);
    }
  }
  return target.set(ELEVATION_RAMP[ELEVATION_RAMP.length - 1][1]);
}

function makeLabelSprite(text: string, bg: string): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 96);
  ctx.fillStyle = bg;
  const r = 22;
  ctx.beginPath();
  ctx.roundRect(8, 10, 240, 76, r);
  ctx.fill();
  ctx.font = 'bold 44px "Microsoft YaHei", sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 50);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: true });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(20, 7.5, 1);
  return sprite;
}

export class TerrainViewer {
  private container: HTMLElement;
  private section: ShoreSection;
  private clockProvider: () => number;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private raf = 0;
  private resizeObs: ResizeObserver;
  private disposed = false;

  private terrainMesh!: THREE.Mesh;
  private terrainGeom!: THREE.BufferGeometry;
  private waterMesh!: THREE.Mesh;
  private waterMat!: THREE.ShaderMaterial;
  private contourLines!: THREE.LineSegments;
  private contourGeom!: THREE.BufferGeometry;
  private contourPos!: Float32Array;
  private readonly maxContourSegments = 4096;
  private transectGroup = new THREE.Group();
  private transectAlongPos: number | null = null;

  private colorMode: ColorMode = 'sediment';
  private waterVisible = true;
  private contourVisible = true;
  private transectVisible = true;
  private lastContourLevel = Infinity;
  private frameCount = 0;
  private onError?: (msg: string) => void;

  constructor(
    container: HTMLElement,
    section: ShoreSection,
    clockProvider: () => number,
    onError?: (msg: string) => void,
  ) {
    this.container = container;
    this.section = section;
    this.clockProvider = clockProvider;
    this.onError = onError;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    } catch (e) {
      this.onError?.('当前浏览器/环境不支持 WebGL，三维视图无法渲染；潮汐曲线与其余页面仍可正常使用。');
      throw e;
    }
    this.renderer = renderer;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(container.clientWidth || 800, container.clientHeight || 600);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.className = 'terrain-canvas';
    container.appendChild(renderer.domElement);

    this.scene.background = new THREE.Color('#cfe7f4');
    this.scene.fog = new THREE.Fog('#cfe7f4', 1400, 3600);

    const w = container.clientWidth || 800;
    const h = container.clientHeight || 600;
    this.camera = new THREE.PerspectiveCamera(46, w / h, 1, 6000);
    const dist = Math.max(section.grid.length, section.grid.width);
    this.camera.position.set(section.grid.length * 0.46, dist * 0.66, section.grid.width * 0.95);

    this.controls = new OrbitControls(this.camera, renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.target.set(0, 0, 0);
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.minDistance = 18;
    this.controls.maxDistance = 2600;
    this.controls.update();

    // 光照
    const hemi = new THREE.HemisphereLight('#e8f5ff', '#8d7c63', 1.05);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight('#fff2d8', 1.9);
    sun.position.set(section.grid.length * 0.4, 320, section.grid.width * 0.5);
    this.scene.add(sun);
    const fill = new THREE.DirectionalLight('#bfe0ff', 0.5);
    fill.position.set(-300, 180, -200);
    this.scene.add(fill);

    this.buildTerrain();
    this.buildBase();
    this.buildWater();
    this.buildContour();
    this.scene.add(this.transectGroup);

    this.resizeObs = new ResizeObserver(() => this.handleResize());
    this.resizeObs.observe(container);

    this.loop();
  }

  /* ---------------- 地形 ---------------- */

  private worldX(x: number): number {
    return x - this.section.grid.length / 2;
  }
  private worldZ(z: number): number {
    return z - this.section.grid.width / 2;
  }
  private worldY(h: number): number {
    return h * VERTICAL_EXAGGERATION;
  }

  private buildTerrain(): void {
    const g = this.section.grid;
    const vertexCount = g.nx * g.nz;
    const positions = new Float32Array(vertexCount * 3);
    const colors = new Float32Array(vertexCount * 3);
    const tmp = new THREE.Color();
    for (let j = 0; j < g.nz; j++) {
      for (let i = 0; i < g.nx; i++) {
        const idx = j * g.nx + i;
        const h = g.heights[idx];
        positions[idx * 3] = this.worldX(i * g.dx);
        positions[idx * 3 + 1] = this.worldY(h);
        positions[idx * 3 + 2] = this.worldZ(j * g.dz);
        this.vertexColor(idx, h, g.sediment[idx], tmp, colors);
      }
    }
    const indices: number[] = [];
    for (let j = 0; j < g.nz - 1; j++) {
      for (let i = 0; i < g.nx - 1; i++) {
        const a = j * g.nx + i;
        const b = a + 1;
        const c = a + g.nx;
        const d = c + 1;
        // 朝上的绕序
        indices.push(a, c, b, b, c, d);
      }
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geom.setIndex(indices);
    geom.computeVertexNormals();
    this.terrainGeom = geom;
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.94,
      metalness: 0.03,
    });
    this.terrainMesh = new THREE.Mesh(geom, mat);
    this.terrainMesh.name = 'terrain';
    this.scene.add(this.terrainMesh);
  }

  private vertexColor(idx: number, h: number, sediment: Quadrat['sediment'] | keyof typeof SEDIMENT_META, tmp: THREE.Color, out: Float32Array): void {
    if (this.colorMode === 'elevation') {
      elevationColor(h, tmp);
    } else {
      tmp.set(SEDIMENT_META[sediment as keyof typeof SEDIMENT_META].color);
      // 确定性明暗微调，避免大片纯色
      const variation = 0.9 + ((Math.sin(idx * 12.9898) * 43758.5453) % 1) * 0.16;
      tmp.multiplyScalar(variation);
    }
    out[idx * 3] = tmp.r;
    out[idx * 3 + 1] = tmp.g;
    out[idx * 3 + 2] = tmp.b;
  }

  setColorMode(mode: ColorMode): void {
    this.colorMode = mode;
    const attr = this.terrainGeom.getAttribute('color') as THREE.BufferAttribute;
    const g = this.section.grid;
    const tmp = new THREE.Color();
    const arr = attr.array as Float32Array;
    for (let idx = 0; idx < g.nx * g.nz; idx++) {
      this.vertexColor(idx, g.heights[idx], g.sediment[idx], tmp, arr);
    }
    attr.needsUpdate = true;
  }

  /** 地形底座（切块模型侧壁） */
  private buildBase(): void {
    const g = this.section.grid;
    const minH = Math.min(...g.heights);
    const topY = this.worldY(minH) - 0.4;
    const height = 16;
    const geo = new THREE.BoxGeometry(g.length + 6, height, g.width + 6);
    const mat = new THREE.MeshStandardMaterial({ color: '#6e5f4c', roughness: 1 });
    const base = new THREE.Mesh(geo, mat);
    base.position.set(0, topY - height / 2, 0);
    this.scene.add(base);
  }

  /* ---------------- 水面（自定义着色器，高度严格等于潮位） ---------------- */

  private buildWater(): void {
    const g = this.section.grid;
    const sizeX = g.length + 120;
    const sizeZ = g.width + 120;
    const geo = new THREE.PlaneGeometry(sizeX, sizeZ, 150, 150);
    geo.rotateX(-Math.PI / 2);
    this.waterMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 0.78 },
        uDeep: { value: new THREE.Color('#0f5d86') },
        uShallow: { value: new THREE.Color('#3fa7d6') },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        varying vec3 vWorld;
        varying float vWave;
        void main() {
          vec3 p = position;
          float w1 = sin(p.x * 0.055 + uTime * 1.5);
          float w2 = sin(p.z * 0.085 - uTime * 1.15 + p.x * 0.02);
          float wave = (w1 + w2) * 0.5;
          p.y += wave * 0.10;
          vWave = wave;
          vec4 wp = modelMatrix * vec4(p, 1.0);
          vWorld = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uOpacity;
        uniform vec3 uDeep;
        uniform vec3 uShallow;
        varying vec3 vWorld;
        varying float vWave;
        void main() {
          float bands = sin(vWorld.x * 0.055 + uTime * 1.7) * sin(vWorld.z * 0.085 - uTime * 1.3);
          float sparkle = pow(max(bands, 0.0), 3.0);
          vec3 col = mix(uDeep, uShallow, clamp(0.42 + 0.22 * vWave + 0.08 * sin(vWorld.x*0.02), 0.0, 1.0));
          col += vec3(1.0, 0.97, 0.88) * sparkle * 0.22;
          gl_FragColor = vec4(col, uOpacity);
          #include <colorspace_fragment>
        }
      `,
    });
    this.waterMesh = new THREE.Mesh(geo, this.waterMat);
    this.waterMesh.position.y = this.worldY(0);
    this.waterMesh.renderOrder = 2;
    this.scene.add(this.waterMesh);
  }

  setWaterVisible(v: boolean): void {
    this.waterVisible = v;
    this.waterMesh.visible = v;
  }

  /* ---------------- 精确岸线等值线 ---------------- */

  private buildContour(): void {
    this.contourPos = new Float32Array(this.maxContourSegments * 2 * 3);
    this.contourGeom = new THREE.BufferGeometry();
    const attr = new THREE.BufferAttribute(this.contourPos, 3);
    attr.setUsage(THREE.DynamicDrawUsage);
    this.contourGeom.setAttribute('position', attr);
    this.contourGeom.setDrawRange(0, 0);
    const mat = new THREE.LineBasicMaterial({ color: '#fff3c4', transparent: true, opacity: 0.95 });
    this.contourLines = new THREE.LineSegments(this.contourGeom, mat);
    this.contourLines.renderOrder = 3;
    this.scene.add(this.contourLines);
  }

  private updateContour(level: number): void {
    if (!this.contourVisible) return;
    const segs = contourSegments(this.section.grid, level);
    const n = Math.min(segs.length, this.maxContourSegments);
    let o = 0;
    for (let i = 0; i < n; i++) {
      const s = segs[i];
      this.contourPos[o++] = this.worldX(s.x1);
      this.contourPos[o++] = this.worldY(level) + 0.12;
      this.contourPos[o++] = this.worldZ(s.z1);
      this.contourPos[o++] = this.worldX(s.x2);
      this.contourPos[o++] = this.worldY(level) + 0.12;
      this.contourPos[o++] = this.worldZ(s.z2);
    }
    const attr = this.contourGeom.getAttribute('position') as THREE.BufferAttribute;
    attr.needsUpdate = true;
    this.contourGeom.setDrawRange(0, n * 2);
  }

  setContourVisible(v: boolean): void {
    this.contourVisible = v;
    this.contourLines.visible = v;
    if (v) this.lastContourLevel = Infinity;
  }

  /* ---------------- 样带与样方叠加 ---------------- */

  setTransect(layout: TransectLayout | null): void {
    // 清空旧组
    while (this.transectGroup.children.length) {
      const child = this.transectGroup.children.pop() as THREE.Object3D;
      this.disposeObject(child);
    }
    if (!layout || !this.transectVisible) return;
    const grid = this.section.grid;
    this.transectAlongPos = layout.alongPos;
    const zoneColor = (z: Quadrat['zone']) =>
      z === 'high' ? '#e8833a' : z === 'mid' ? '#2f9e6e' : '#2f7fd1';

    // 样带地形贴合线
    const pts: THREE.Vector3[] = [];
    for (let z = layout.highCross; z <= layout.lowCross; z += 2) {
      const h = heightAt(grid, layout.alongPos, z);
      pts.push(new THREE.Vector3(this.worldX(layout.alongPos), this.worldY(h) + 0.4, this.worldZ(z)));
    }
    if (pts.length >= 2) {
      const lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
      const lineMat = new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.95 });
      const line = new THREE.Line(lineGeo, lineMat);
      line.renderOrder = 4;
      this.transectGroup.add(line);
    }

    // 样方方块 + 标记球 + 标签
    for (const q of layout.quadrats) {
      const color = zoneColor(q.zone);
      const side = Math.sqrt(layout.quadratAreaM2);
      const qGeo = new THREE.PlaneGeometry(Math.max(side, 0.6), Math.max(side, 0.6));
      qGeo.rotateX(-Math.PI / 2);
      const qMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(color),
        transparent: true,
        opacity: 0.82,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const square = new THREE.Mesh(qGeo, qMat);
      square.position.set(this.worldX(q.alongPos), this.worldY(q.elevation) + 0.22, this.worldZ(q.crossPos));
      square.renderOrder = 4;
      this.transectGroup.add(square);

      const marker = new THREE.Mesh(
        new THREE.SphereGeometry(2.4, 18, 14),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(color) }),
      );
      marker.position.set(this.worldX(q.alongPos), this.worldY(q.elevation) + 2.2, this.worldZ(q.crossPos));
      marker.renderOrder = 5;
      this.transectGroup.add(marker);

      const label = makeLabelSprite(q.id, color);
      label.position.set(this.worldX(q.alongPos), this.worldY(q.elevation) + 9, this.worldZ(q.crossPos));
      label.renderOrder = 6;
      this.transectGroup.add(label);
    }
  }

  setTransectVisible(v: boolean): void {
    this.transectVisible = v;
    this.transectGroup.visible = v;
  }

  resetView(): void {
    const g = this.section.grid;
    const dist = Math.max(g.length, g.width);
    this.camera.position.set(g.length * 0.46, dist * 0.66, g.width * 0.95);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
  }

  /* ---------------- 主循环 ---------------- */

  private loop = (): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const tMs = this.clockProvider();
    const level = tideLevelAt(this.section.station, tMs);

    if (this.waterVisible) {
      this.waterMesh.position.y = this.worldY(level);
      this.waterMat.uniforms.uTime.value = performance.now() / 1000;
    }
    this.frameCount++;
    if (this.contourVisible && (this.frameCount % 2 === 0 || Math.abs(level - this.lastContourLevel) > 0.05)) {
      this.updateContour(level);
      this.lastContourLevel = level;
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };

  /** 当前时钟下的潮位（米） */
  currentLevel(): number {
    return tideLevelAt(this.section.station, this.clockProvider());
  }

  private handleResize(): void {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (w === 0 || h === 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  private disposeObject(obj: THREE.Object3D): void {
    obj.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = (mesh as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => this.disposeMaterial(m));
      else if (mat) this.disposeMaterial(mat);
    });
  }
  private disposeMaterial(m: THREE.Material): void {
    const anyMat = m as THREE.Material & { map?: THREE.Texture };
    if (anyMat.map) anyMat.map.dispose();
    m.dispose();
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObs.disconnect();
    this.controls.dispose();
    this.disposeObject(this.scene);
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
