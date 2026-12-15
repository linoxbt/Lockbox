// A WebGL stage: one renderer on one canvas, sized to its element, rendering
// only while it is on screen. Each scene on the front page owns one.
import * as THREE from "three";

export interface Frame { t: number; dt: number }

export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private ro: ResizeObserver;
  private io: IntersectionObserver;
  private visible = false;
  private raf = 0;
  private last = 0;
  private start = performance.now();
  onFrame: ((f: Frame) => void) | null = null;
  onResize: ((w: number, h: number) => void) | null = null;
  private readonly fov: number;

  constructor(readonly canvas: HTMLCanvasElement, opts: { fov?: number; alpha?: boolean; exposure?: number } = {}) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: !!opts.alpha, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = opts.exposure ?? 1;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    if (!opts.alpha) this.renderer.setClearColor(0x050505, 1);
    this.fov = opts.fov ?? 32;
    this.camera = new THREE.PerspectiveCamera(this.fov, 1, 0.1, 200);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    this.io = new IntersectionObserver(([e]) => {
      this.visible = !!e?.isIntersecting;
      if (this.visible) this.loop();
    }, { rootMargin: "120px" });
    this.io.observe(canvas);
    this.resize();
  }

  resize() {
    const w = Math.max(1, this.canvas.clientWidth), h = Math.max(1, this.canvas.clientHeight);
    this.renderer.setSize(w, h, false);
    // On a portrait screen, widen the vertical field of view so the scene keeps
    // roughly the width it has at a 4:5 aspect instead of cropping its sides.
    const aspect = w / h, keep = 0.8;
    this.camera.aspect = aspect;
    this.camera.fov = aspect >= keep ? this.fov
      : (2 * Math.atan(Math.tan((this.fov * Math.PI) / 360) * (keep / aspect)) * 180) / Math.PI;
    this.camera.updateProjectionMatrix();
    this.onResize?.(w, h);
    this.render();
  }

  private loop = () => {
    cancelAnimationFrame(this.raf);
    const step = (now: number) => {
      if (!this.visible) return;
      const dt = this.last ? Math.min(0.05, (now - this.last) / 1000) : 0.016;
      this.last = now;
      this.onFrame?.({ t: (now - this.start) / 1000, dt });
      this.render();
      this.raf = requestAnimationFrame(step);
    };
    this.last = 0;
    this.raf = requestAnimationFrame(step);
  };

  render() {
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.io.disconnect();
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose?.();
      const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
      for (const mat of mats) {
        for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose();
        mat.dispose();
      }
    });
    // The PMREM environment and any background texture belong to the scene, not a material.
    for (const t of [this.scene.environment, this.scene.background]) if (t instanceof THREE.Texture) t.dispose();
    this.scene.environment = null;
    this.renderer.dispose();
    // Hand the GL context back now: browsers cap live contexts, and a few visits
    // to the front page would otherwise use them up.
    this.renderer.forceContextLoss();
  }
}

/** Studio reflections without any downloaded HDR. */
export async function studioEnvironment(renderer: THREE.WebGLRenderer): Promise<THREE.Texture> {
  const { RoomEnvironment } = await import("three/examples/jsm/environments/RoomEnvironment.js");
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(new RoomEnvironment(), 0.035).texture;
  pmrem.dispose();
  return env;
}

/** Canvas helper for drawing textures with the page's fonts. */
export function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D, w: number, h: number) => void): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  draw(g, w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}
