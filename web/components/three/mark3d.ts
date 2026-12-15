// The logo as an object: the two halves and the coin, extruded from the exact
// 2D geometry in components/logo.tsx.
import * as THREE from "three";
import { drawA, drawB, MARK, type Pen } from "../logo.tsx";

export interface MarkObject { group: THREE.Group; a: THREE.Mesh; b: THREE.Mesh; coin: THREE.Mesh; size: number }

export function createMark(size = 1.6, depth = 0.24): MarkObject {
  const k = size / MARK.size, h = size / 2;
  const shapeOf = (draw: (p: Pen) => void) => {
    const s = new THREE.Shape();
    // SVG y runs down; three's runs up. Centre the mark on the origin.
    draw({
      moveTo: (x, y) => s.moveTo(x * k - h, h - y * k),
      lineTo: (x, y) => s.lineTo(x * k - h, h - y * k),
      quadraticCurveTo: (cx, cy, x, y) => s.quadraticCurveTo(cx * k - h, h - cy * k, x * k - h, h - y * k),
    });
    return s;
  };
  const extrude = (shape: THREE.Shape) => {
    const g = new THREE.ExtrudeGeometry(shape, {
      depth, bevelEnabled: true, bevelThickness: 0.018, bevelSize: 0.014, bevelSegments: 5, curveSegments: 24,
    });
    g.translate(0, 0, -depth / 2);
    g.computeVertexNormals();
    return g;
  };

  const body = new THREE.MeshPhysicalMaterial({
    color: 0x1a1e21, metalness: 1, roughness: 0.3, clearcoat: 0.6, clearcoatRoughness: 0.22, envMapIntensity: 1.2,
  });
  const coinMat = new THREE.MeshPhysicalMaterial({
    color: 0xdfe4e6, metalness: 1, roughness: 0.16, clearcoat: 1, clearcoatRoughness: 0.08, envMapIntensity: 1.5,
  });

  const a = new THREE.Mesh(extrude(shapeOf(drawA)), body);
  const b = new THREE.Mesh(extrude(shapeOf(drawB)), body);
  const coinGeo = new THREE.CylinderGeometry(MARK.coin * k, MARK.coin * k, depth * 1.25, 72, 1);
  coinGeo.rotateX(Math.PI / 2);
  const coin = new THREE.Mesh(coinGeo, coinMat);

  const group = new THREE.Group();
  group.add(a, b, coin);
  return { group, a, b, coin, size };
}
