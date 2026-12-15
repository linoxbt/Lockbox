// The globe: Earth at night, generated here from Natural Earth's land outlines
// (public domain, via world-atlas) and procedurally clustered city lights. No
// photograph is downloaded. HTML chips float over cities, showing the
// lockbox's real recent events.
import * as THREE from "three";
import { feature } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import land110 from "world-atlas/land-110m.json";
import { Stage } from "./stage.ts";

const W = 2048, H = 1024;
const CITIES: [number, number, number][] = [
  // lat, lon, size
  [6.5, 3.4, 1.3], [51.5, -0.1, 1.5], [40.7, -74, 1.6], [37.7, -122.4, 1.1], [34.05, -118.2, 1.4], [35.7, 139.7, 1.7],
  [1.35, 103.8, 1.0], [-23.5, -46.6, 1.5], [19.1, 72.9, 1.5], [48.9, 2.35, 1.3], [52.5, 13.4, 1.1], [25.2, 55.3, 1.1],
  [-26.2, 28.0, 1.1], [-1.3, 36.8, 0.9], [19.4, -99.1, 1.5], [37.6, 127, 1.4], [-33.9, 151.2, 1.0], [30.0, 31.2, 1.3],
  [41.0, 29.0, 1.2], [43.7, -79.4, 1.1], [-34.6, -58.4, 1.2], [-6.2, 106.8, 1.4], [-12.0, -77.0, 1.0], [31.2, 121.5, 1.6],
  [39.9, 116.4, 1.5], [22.3, 114.2, 1.2], [28.6, 77.2, 1.5], [55.8, 37.6, 1.3], [41.9, 12.5, 1.0], [40.4, -3.7, 1.1],
  [9.0, 7.5, 0.8], [5.6, -0.2, 0.8], [33.6, -7.6, 0.8], [41.9, -87.6, 1.3], [29.8, -95.4, 1.1], [25.8, -80.2, 1.0],
  [47.6, -122.3, 0.9], [45.5, -73.6, 0.9], [13.7, 100.5, 1.2], [14.6, 121, 1.2], [-37.8, 145, 0.9], [59.3, 18.1, 0.8],
];

function rand(seed: number) {
  return () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
}

function textures(): { land: THREE.CanvasTexture; lights: THREE.CanvasTexture } {
  const topo = land110 as unknown as Topology<{ land: GeometryCollection }>;
  const geo = feature(topo, topo.objects.land) as unknown as GeoJSON.FeatureCollection<GeoJSON.Polygon | GeoJSON.MultiPolygon>;
  const px = (lon: number, lat: number): [number, number] => [((lon + 180) / 360) * W, ((90 - lat) / 180) * H];

  const landC = document.createElement("canvas");
  landC.width = W;
  landC.height = H;
  const g = landC.getContext("2d")!;
  g.fillStyle = "#020304";
  g.fillRect(0, 0, W, H);
  g.fillStyle = "#0d1114";
  for (const f of geo.features) {
    const polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
    for (const poly of polys) {
      g.beginPath();
      for (const ring of poly) {
        ring.forEach(([lon, lat], i) => {
          const [x, y] = px(lon!, lat!);
          if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
        });
        g.closePath();
      }
      g.fill("evenodd");
    }
  }
  const mask = g.getImageData(0, 0, W, H).data;
  const onLand = (x: number, y: number) => {
    const i = ((Math.floor(y) * W + Math.floor(x)) * 4);
    return (mask[i + 1] ?? 0) > 12;
  };

  const lightC = document.createElement("canvas");
  lightC.width = W;
  lightC.height = H;
  const l = lightC.getContext("2d")!;
  l.fillStyle = "#000";
  l.fillRect(0, 0, W, H);
  const r = rand(7);
  const dot = (x: number, y: number, rad: number, a: number) => {
    l.fillStyle = `rgba(255, ${200 + Math.floor(r() * 40)}, ${140 + Math.floor(r() * 50)}, ${a})`;
    l.beginPath();
    l.arc(x, y, rad, 0, Math.PI * 2);
    l.fill();
  };
  // A sparse scatter over inhabited land, thinner towards the poles.
  for (let i = 0; i < 26000; i++) {
    const x = r() * W, y = H * (0.12 + r() * 0.62);
    if (!onLand(x, y) || r() > 0.42) continue;
    dot(x, y, 0.5 + r() * 0.7, 0.12 + r() * 0.35);
  }
  // Cities: dense cores with a halo.
  for (const [lat, lon, size] of CITIES) {
    const [cx, cy] = px(lon, lat);
    const n = Math.floor(160 * size);
    for (let i = 0; i < n; i++) {
      const a = r() * Math.PI * 2, d = Math.pow(r(), 1.8) * 16 * size;
      const x = cx + Math.cos(a) * d, y = cy + Math.sin(a) * d * 0.8;
      if (!onLand(x, y) && d > 3) continue;
      dot(x, y, 0.5 + r() * 0.9, 0.25 + (1 - d / (16 * size)) * 0.7);
    }
    const halo = l.createRadialGradient(cx, cy, 0, cx, cy, 14 * size);
    halo.addColorStop(0, "rgba(255, 220, 170, 0.35)");
    halo.addColorStop(1, "rgba(255, 220, 170, 0)");
    l.fillStyle = halo;
    l.fillRect(cx - 20 * size, cy - 20 * size, 40 * size, 40 * size);
  }

  const land = new THREE.CanvasTexture(landC);
  land.colorSpace = THREE.SRGBColorSpace;
  const lights = new THREE.CanvasTexture(lightC);
  lights.colorSpace = THREE.SRGBColorSpace;
  return { land, lights };
}

export interface Chip { el: HTMLElement; lat: number; lon: number }
export interface Globe { setScroll(p: number): void; setChips(c: Chip[]): void; dispose(): void }

export function createGlobe(canvas: HTMLCanvasElement): Globe {
  const st = new Stage(canvas, { fov: 30, alpha: true, exposure: 1.1 });
  const { scene, camera, renderer } = st;
  renderer.setClearColor(0x000000, 0);
  camera.position.set(0, 0, 11);

  const R = 2.6;
  const { land, lights } = textures();
  const earth = new THREE.Mesh(
    new THREE.SphereGeometry(R, 128, 96),
    new THREE.MeshStandardMaterial({ map: land, emissiveMap: lights, emissive: 0xffffff, emissiveIntensity: 1.9, roughness: 0.75, metalness: 0.1 }),
  );
  const atmosphere = new THREE.Mesh(
    new THREE.SphereGeometry(R * 1.06, 96, 64),
    new THREE.ShaderMaterial({
      transparent: true, side: THREE.BackSide, blending: THREE.AdditiveBlending, depthWrite: false,
      vertexShader: `varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix*vec4(position,1.0); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix*mv; }`,
      fragmentShader: `varying vec3 vN; varying vec3 vV; void main(){ float f = pow(max(0.0, 0.72 + dot(vN, vV)), 6.0); gl_FragColor = vec4(vec3(0.42, 0.62, 1.0)*f*1.4, f); }`,
    }),
  );
  const rim = new THREE.Mesh(
    new THREE.SphereGeometry(R * 1.002, 96, 64),
    new THREE.ShaderMaterial({
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
      vertexShader: `varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix*vec4(position,1.0); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix*mv; }`,
      fragmentShader: `varying vec3 vN; varying vec3 vV; void main(){ float f = pow(1.0 - max(0.0, dot(vN, vV)), 3.5); gl_FragColor = vec4(vec3(0.55, 0.72, 1.0)*f, f); }`,
    }),
  );
  const globe = new THREE.Group();
  globe.add(earth, rim);
  globe.rotation.z = 0.18;
  scene.add(globe, atmosphere);
  const sun = new THREE.DirectionalLight(0xc9d6ff, 1.1);
  sun.position.set(-6, 5, 4);
  scene.add(sun, new THREE.AmbientLight(0xffffff, 0.08));

  let scroll = 0, chips: Chip[] = [];
  const v = new THREE.Vector3(), n = new THREE.Vector3(), toCam = new THREE.Vector3();
  const place = () => {
    const y = -R * 1.05 + scroll * 1.6;
    globe.position.y = y;
    atmosphere.position.y = y;
  };
  st.onFrame = ({ t }) => {
    place();
    globe.rotation.y = 4.35 + t * 0.03 + scroll * 1.1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    for (const c of chips) {
      const phi = ((c.lon + 180) * Math.PI) / 180, th = ((90 - c.lat) * Math.PI) / 180;
      v.set(-R * Math.cos(phi) * Math.sin(th), R * Math.cos(th), R * Math.sin(phi) * Math.sin(th));
      earth.localToWorld(v);
      n.copy(v).sub(globe.position).normalize();
      toCam.copy(camera.position).sub(v).normalize();
      const facing = n.dot(toCam);
      v.project(camera);
      const x = (v.x * 0.5 + 0.5) * w, y = (-v.y * 0.5 + 0.5) * h;
      const vis = facing > 0.28 && y < h - 20;
      c.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
      c.el.style.opacity = vis ? String(Math.min(1, (facing - 0.28) * 4)) : "0";
    }
  };
  place();
  st.resize();

  return {
    setScroll(p) { scroll = p; },
    setChips(c) { chips = c; },
    dispose() { st.dispose(); },
  };
}
