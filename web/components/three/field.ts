// The invoice field: a metal invoice card in the middle of the screen, turning
// over as you scroll, while the lockbox's real invoices drift past as tiles.
import * as THREE from "three";
import { canvasTexture, Stage, studioEnvironment } from "./stage.ts";
import { PATH_A, PATH_B, MARK } from "../logo.tsx";
import { CONFIG } from "@/lib/config.ts";

export interface TileData { id: string; amount: string; status: string; addr: string }
export interface CardData { id: string; amount: string; addr: string }
export interface Field { setScroll(p: number): void; setTiles(t: TileData[]): void; setCard(c: CardData): void; dispose(): void }

const SANS = '"Geist Variable", system-ui, sans-serif';
const MONO = '"Geist Mono Variable", ui-monospace, monospace';

function drawMark(g: CanvasRenderingContext2D, x: number, y: number, size: number, color: string) {
  g.save();
  g.translate(x, y);
  g.scale(size / 48, size / 48);
  g.fillStyle = color;
  g.fill(new Path2D(PATH_A));
  g.fill(new Path2D(PATH_B));
  g.beginPath();
  g.arc(24, 24, MARK.coin, 0, Math.PI * 2);
  g.fill();
  g.restore();
}

function roundedRect(w: number, h: number, r: number) {
  const s = new THREE.Shape();
  s.moveTo(-w / 2 + r, -h / 2);
  s.lineTo(w / 2 - r, -h / 2);
  s.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + r);
  s.lineTo(w / 2, h / 2 - r);
  s.quadraticCurveTo(w / 2, h / 2, w / 2 - r, h / 2);
  s.lineTo(-w / 2 + r, h / 2);
  s.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - r);
  s.lineTo(-w / 2, -h / 2 + r);
  s.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + r, -h / 2);
  return s;
}

/** A flat rounded face with UVs spanning 0..1. */
function face(w: number, h: number, r: number) {
  const g = new THREE.ShapeGeometry(roundedRect(w, h, r), 12);
  const pos = g.attributes.position!, uv = g.attributes.uv!;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / w + 0.5, pos.getY(i) / h + 0.5);
  return g;
}

function split(addr: string) {
  return [addr.slice(0, 23), addr.slice(23, 46), addr.slice(46)];
}

function frontTex(c: CardData) {
  return canvasTexture(1024, 1600, (g, w, h) => {
    const bg = g.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, "#22272b");
    bg.addColorStop(0.5, "#121518");
    bg.addColorStop(1, "#1b1f22");
    g.fillStyle = bg;
    g.fillRect(0, 0, w, h);
    g.globalAlpha = 0.05;
    for (let y = 0; y < h; y += 3) { g.fillStyle = y % 6 ? "#fff" : "#000"; g.fillRect(0, y, w, 1); }
    g.globalAlpha = 1;
    drawMark(g, 84, 84, 92, "#e1e5e5");
    g.fillStyle = "#e1e5e5";
    g.font = `500 44px ${SANS}`;
    g.fillText("Lockbox", 196, 146);
    g.fillStyle = "#8b9192";
    g.font = `500 34px ${SANS}`;
    g.fillText("INVOICE", 84, 700);
    g.fillStyle = "#e1e5e5";
    g.font = `500 150px ${SANS}`;
    g.fillText(`No. ${c.id}`, 78, 850);
    g.font = `500 64px ${SANS}`;
    g.fillText(`${c.amount} USDC`, 84, 950);
    g.fillStyle = "#8b9192";
    g.font = `500 30px ${SANS}`;
    g.fillText("PAY THIS ADDRESS", 84, 1300);
    g.fillStyle = "#c0c4c6";
    g.font = `400 34px ${MONO}`;
    split(c.addr).forEach((line, i) => g.fillText(line, 84, 1360 + i * 48));
    g.fillStyle = "#8b9192";
    g.font = `500 28px ${SANS}`;
    g.fillText(CONFIG.mainnet ? "STELLAR MAINNET" : "STELLAR TESTNET", w - 340, 146);
  });
}

function backTex(c: CardData) {
  return canvasTexture(1024, 1600, (g, w, h) => {
    const bg = g.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, "#eef1f2");
    bg.addColorStop(0.55, "#cfd5d8");
    bg.addColorStop(1, "#e4e8ea");
    g.fillStyle = bg;
    g.fillRect(0, 0, w, h);
    drawMark(g, w / 2 - 230, h / 2 - 330, 460, "rgba(8, 8, 8, 0.08)");
    g.fillStyle = "#080808";
    g.font = `500 60px ${SANS}`;
    ["REPAID FIRST.", "BY DESIGN."].forEach((t, i) => g.fillText(t, 84, 170 + i * 70));
    g.fillStyle = "#4a5053";
    g.font = `500 32px ${SANS}`;
    ["While an advance is open, every", "payment to this invoice repays", "the financier before the business", "can withdraw."].forEach((t, i) => g.fillText(t, 84, 1220 + i * 46));
    g.font = `400 30px ${MONO}`;
    g.fillText(`INVOICE ${c.id}`, 84, 1490);
    drawMark(g, w - 160, h - 170, 76, "#080808");
  });
}

function tileTex(t: TileData) {
  return canvasTexture(640, 400, (g, w, h) => {
    g.fillStyle = "#0e1012";
    g.fillRect(0, 0, w, h);
    g.strokeStyle = "#2a2f33";
    g.lineWidth = 3;
    g.strokeRect(1.5, 1.5, w - 3, h - 3);
    g.fillStyle = "#8b9192";
    g.font = `500 24px ${SANS}`;
    g.fillText(`INVOICE ${t.id}`, 36, 58);
    g.fillStyle = "#e1e5e5";
    g.font = `500 72px ${SANS}`;
    g.fillText(t.amount, 34, 170);
    g.fillStyle = "#8b9192";
    g.font = `500 26px ${SANS}`;
    g.fillText("USDC", 36, 214);
    g.fillStyle = "#c0c4c6";
    g.font = `400 24px ${MONO}`;
    g.fillText(t.addr, 36, 340);
    g.font = `500 22px ${SANS}`;
    const label = t.status.toUpperCase();
    const tw = g.measureText(label).width + 32;
    g.strokeStyle = "#3a4045";
    g.lineWidth = 2;
    g.beginPath();
    g.roundRect(w - tw - 36, 30, tw, 40, 20);
    g.stroke();
    g.fillStyle = "#c0c4c6";
    g.fillText(label, w - tw - 20, 58);
  });
}

export async function createField(canvas: HTMLCanvasElement): Promise<Field> {
  const st = new Stage(canvas, { fov: 34, exposure: 1.05 });
  const { scene, camera, renderer } = st;
  scene.environment = await studioEnvironment(renderer);
  scene.environmentIntensity = 0.7;
  scene.fog = new THREE.Fog(0x050505, 6, 26);

  // The card: a thin metal slab with printed faces.
  const CW = 2, CH = 3.125, CD = 0.045, CR = 0.14;
  const card = new THREE.Group();
  const edge = new THREE.Mesh(
    new THREE.ExtrudeGeometry(roundedRect(CW, CH, CR), { depth: CD, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.008, bevelSegments: 3, curveSegments: 16 }),
    new THREE.MeshPhysicalMaterial({ color: 0x9aa1a5, metalness: 1, roughness: 0.25 }),
  );
  edge.geometry.translate(0, 0, -CD / 2);
  const frontMat = new THREE.MeshPhysicalMaterial({ metalness: 0.55, roughness: 0.38, clearcoat: 1, clearcoatRoughness: 0.12 });
  const backMat = new THREE.MeshPhysicalMaterial({ metalness: 0.7, roughness: 0.26, clearcoat: 1, clearcoatRoughness: 0.1 });
  const front = new THREE.Mesh(face(CW, CH, CR), frontMat);
  front.position.z = CD / 2 + 0.0095;
  const back = new THREE.Mesh(face(CW, CH, CR), backMat);
  back.position.z = -CD / 2 - 0.0095;
  back.rotation.y = Math.PI;
  card.add(edge, front, back);
  scene.add(card);

  const key = new THREE.DirectionalLight(0xffffff, 2.2);
  key.position.set(3, 4, 6);
  const fill = new THREE.DirectionalLight(0x9fb4ff, 0.8);
  fill.position.set(-5, -2, 3);
  scene.add(key, fill, new THREE.AmbientLight(0xffffff, 0.15));

  // The field of tiles: a long tunnel the camera travels through.
  const tiles = new THREE.Group();
  scene.add(tiles);
  const tileGeo = new THREE.PlaneGeometry(1.6, 1);
  const slots: { x: number; y: number; z: number; r: number }[] = [];
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  for (let i = 0; i < 42; i++) {
    const side = i % 2 ? 1 : -1;
    slots.push({ x: side * (2.2 + rnd() * 3.2), y: (rnd() - 0.5) * 5.2, z: 4 - i * 0.95 - rnd() * 0.6, r: side * -(0.12 + rnd() * 0.25) });
  }

  let scroll = 0, pointerX = 0, pointerY = 0;
  const onMove = (e: PointerEvent) => { pointerX = e.clientX / window.innerWidth - 0.5; pointerY = e.clientY / window.innerHeight - 0.5; };
  window.addEventListener("pointermove", onMove);
  let tx = 0, ty = 0;
  st.onFrame = ({ t }) => {
    tx += (pointerX - tx) * 0.05;
    ty += (pointerY - ty) * 0.05;
    const travel = scroll * 30;
    camera.position.set(tx * 0.6, -ty * 0.4, 8 - travel);
    camera.lookAt(0, 0, -travel - 10);
    // Over the last stretch the card lifts away to leave room for the closing line.
    const out = Math.min(1, Math.max(0, (scroll - 0.8) / 0.2));
    const lift = out * out * (3 - 2 * out);
    card.position.set(0, Math.sin(t * 0.8) * 0.04 + lift * 1.35, 2.4 - travel - lift * 1.6);
    card.rotation.set(0.12 * Math.sin(scroll * Math.PI * 2) + ty * 0.2, -0.35 + scroll * Math.PI * 1.15 + tx * 0.4, 0.04);
  };

  return {
    setScroll(p) { scroll = p; },
    setCard(c) {
      frontMat.map?.dispose();
      backMat.map?.dispose();
      frontMat.map = frontTex(c);
      backMat.map = backTex(c);
      frontMat.needsUpdate = backMat.needsUpdate = true;
    },
    setTiles(list) {
      for (const m of [...tiles.children] as THREE.Mesh[]) {
        (m.material as THREE.MeshBasicMaterial).map?.dispose();
        (m.material as THREE.Material).dispose();
        tiles.remove(m);
      }
      if (!list.length) return;
      slots.forEach((s, i) => {
        const d = list[i % list.length]!;
        const m = new THREE.Mesh(tileGeo, new THREE.MeshBasicMaterial({ map: tileTex(d), transparent: true, opacity: 0.92 }));
        m.position.set(s.x, s.y, s.z);
        m.rotation.y = s.r;
        tiles.add(m);
      });
    },
    dispose() {
      window.removeEventListener("pointermove", onMove);
      tileGeo.dispose();
      st.dispose();
    },
  };
}
