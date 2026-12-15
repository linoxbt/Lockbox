// The close-up: the mark large and dark, a beam of light crossing it as the
// section scrolls, a warm edge while the lockbox is locked.
import * as THREE from "three";
import { createMark } from "./mark3d.ts";
import { Stage, studioEnvironment } from "./stage.ts";

export interface Vault { setScroll(p: number): void; setLocked(l: boolean): void; dispose(): void }

export async function createVault(canvas: HTMLCanvasElement): Promise<Vault> {
  const st = new Stage(canvas, { fov: 28, exposure: 1 });
  const { scene, camera, renderer } = st;
  scene.environment = await studioEnvironment(renderer);
  scene.environmentIntensity = 0.25;

  const mark = createMark(3.4, 0.5);
  scene.add(mark.group);

  const beam = new THREE.SpotLight(0xffffff, 140, 30, 0.22, 0.55, 1.4);
  scene.add(beam, beam.target);
  const warm = new THREE.PointLight(0xe8b64a, 0, 12, 1.5);
  warm.position.set(3.2, -2.2, 2.5);
  const cool = new THREE.PointLight(0x8fa8ff, 10, 12, 1.5);
  cool.position.set(-3.6, 2.6, 2.2);
  scene.add(warm, cool);

  let scroll = 0, locked = false, warmNow = 0;
  st.onFrame = ({ t }) => {
    warmNow += ((locked ? 26 : 8) - warmNow) * 0.04;
    warm.intensity = warmNow;
    const x = -6 + scroll * 12;
    beam.position.set(x, 4.5, 6);
    beam.target.position.set(x * 0.25, 0, 0);
    mark.group.rotation.set(0.25 - scroll * 0.3, -0.7 + scroll * 1.2 + Math.sin(t * 0.3) * 0.04, -0.08);
    mark.coin.rotation.z = scroll * 4;
    camera.position.set(0, 0, 11 - scroll * 2.2);
    camera.lookAt(0, 0, 0);
  };
  st.resize();

  return {
    setScroll(p) { scroll = p; },
    setLocked(l) { locked = l; },
    dispose() { st.dispose(); },
  };
}
