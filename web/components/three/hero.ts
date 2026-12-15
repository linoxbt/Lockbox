// The opening scene: a dark room, a light panel that descends, a steel plinth,
// and the Lockbox mark standing on it. On load the panel comes down, the room
// lights up, the camera moves in and the two halves close around the coin.
// Scrolling lifts the camera away.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { RectAreaLightUniformsLib } from "three/examples/jsm/lights/RectAreaLightUniformsLib.js";
import { gsap } from "gsap";
import { createMark } from "./mark3d.ts";
import { Stage, studioEnvironment } from "./stage.ts";

const NOISE = /* glsl */ `
float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
float fbm(vec2 p){ float v = 0.0, a = 0.5; for (int k = 0; k < 6; k++){ v += a*n(p); p = p*2.03 + 17.0; a *= 0.5; } return v; }
`;

export interface Hero { intro(): gsap.core.Timeline; setScroll(p: number): void; settle(): void; dispose(): void }

export async function createHero(canvas: HTMLCanvasElement): Promise<Hero> {
  RectAreaLightUniformsLib.init();
  const st = new Stage(canvas, { fov: 30, exposure: 1.05 });
  const { scene, camera, renderer } = st;
  scene.environment = await studioEnvironment(renderer);
  scene.environmentIntensity = 0.55;
  scene.fog = new THREE.Fog(0x050505, 16, 34);

  // State the timeline and scroll drive.
  const s = { light: 0, panelY: 9, camZ: 17, camY: 3.4, lookY: 2.5, scroll: 0, close: 0, coin: 0, px: 0, py: 0 };

  // Backdrop: rough stone, lit from the panel above, with a bright seam where it meets the floor.
  const wallMat = new THREE.ShaderMaterial({
    uniforms: { uLight: { value: 0 }, uPanel: { value: 9 } },
    vertexShader: `varying vec2 vUv; varying vec3 vW; void main(){ vUv = uv; vec4 w = modelMatrix*vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }`,
    fragmentShader: `${NOISE}
      uniform float uLight; uniform float uPanel; varying vec2 vUv; varying vec3 vW;
      void main(){
        vec2 p = vW.xy*vec2(0.55, 0.8);
        float r = fbm(p + fbm(p*1.7)*1.6);
        float ridge = pow(1.0 - abs(r*2.0 - 1.0), 3.0);
        float lit = exp(-length(vec2(vW.x*0.32, (vW.y - uPanel + 1.0)*0.42))) * 1.3;
        float seam = exp(-abs(vW.y - 0.05)*5.0) * (0.55 + 0.45*fbm(vec2(vW.x*3.0, 1.0)));
        float c = (0.012 + ridge*0.16*lit + r*0.03*lit + seam*0.32*smoothstep(-9.0, 0.0, -abs(vW.x))) * uLight;
        gl_FragColor = vec4(vec3(c)*vec3(0.92, 0.96, 1.0), 1.0);
      }`,
  });
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(44, 20), wallMat);
  wall.position.set(0, 6, -7);
  scene.add(wall);

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(60, 40),
    new THREE.MeshStandardMaterial({ color: 0x040404, roughness: 0.42, metalness: 0.75 }),
  );
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);

  // The plinth: brushed steel with a lit lip.
  const plinthMat = new THREE.MeshPhysicalMaterial({ color: 0xaab0b4, metalness: 1, roughness: 0.34, clearcoat: 0.35, clearcoatRoughness: 0.3 });
  const plinth = new THREE.Mesh(new RoundedBoxGeometry(3.8, 1.05, 2.5, 6, 0.04), plinthMat);
  plinth.position.y = 0.525;
  scene.add(plinth);
  const lipMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
  const lip = new THREE.Mesh(new THREE.BoxGeometry(3.86, 0.012, 2.56), lipMat);
  lip.position.y = 0.97;
  scene.add(lip);

  // The mark, standing on the plinth.
  const mark = createMark(1.5, 0.24);
  mark.group.position.set(0, 1.05 + 0.78, 0);
  mark.group.rotation.y = -0.38;
  scene.add(mark.group);
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(2.2, 0.9),
    new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.55, depthWrite: false }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(0, 1.053, 0);
  scene.add(shadow);

  // The light panel and the light it casts.
  const panelMat = new THREE.MeshBasicMaterial({ color: 0x000000, toneMapped: false, side: THREE.DoubleSide });
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 3), panelMat);
  panel.rotation.x = Math.PI / 2;
  scene.add(panel);
  const area = new THREE.RectAreaLight(0xffffff, 0, 4.6, 3);
  area.rotation.x = -Math.PI / 2;
  scene.add(area);
  const key = new THREE.SpotLight(0xffffff, 0, 18, 0.55, 0.7, 1.2);
  key.target.position.set(0, 1, 0);
  scene.add(key, key.target);
  const rimL = new THREE.PointLight(0x9fb4ff, 0, 9, 1.6);
  rimL.position.set(-3.2, 1.8, 1.6);
  const rimR = new THREE.PointLight(0xffffff, 0, 9, 1.6);
  rimR.position.set(3.4, 2.6, 1.2);
  scene.add(rimL, rimR);

  const onMove = (e: PointerEvent) => {
    gsap.to(s, { px: (e.clientX / window.innerWidth - 0.5) * 2, py: (e.clientY / window.innerHeight - 0.5) * 2, duration: 1.4, ease: "power3.out", overwrite: "auto" });
  };
  window.addEventListener("pointermove", onMove);

  const look = new THREE.Vector3();
  st.onFrame = ({ t }) => {
    const L = s.light * (1 - s.scroll * 0.55);
    wallMat.uniforms.uLight!.value = L;
    wallMat.uniforms.uPanel!.value = s.panelY;
    // A portrait screen sees higher (Stage widens its field of view), so the
    // panel hangs higher there to stay just above the frame.
    panel.position.y = s.panelY + s.scroll * 2 + Math.max(0, camera.fov - 32) * 0.13;
    area.position.set(0, panel.position.y - 0.02, 0);
    area.intensity = 9 * L;
    key.position.set(0, panel.position.y, 0.6);
    key.intensity = 60 * L;
    rimL.intensity = 6 * L;
    rimR.intensity = 7 * L;
    panelMat.color.setScalar(2.4 * s.light);
    lipMat.color.setScalar(1.6 * L);

    // The halves close and the coin seats itself.
    const open = 1 - s.close;
    mark.a.position.set(-0.42 * open, -0.42 * open, 0);
    mark.b.position.set(0.42 * open, 0.42 * open, 0);
    mark.coin.scale.setScalar(Math.max(0.0001, s.coin));
    mark.coin.rotation.z = (1 - s.coin) * 2.4;
    mark.group.rotation.y = -0.38 + Math.sin(t * 0.45) * 0.09 + s.scroll * 0.9 + s.px * 0.08;
    mark.group.position.y = 1.83 + Math.sin(t * 0.9) * 0.025;

    camera.position.set(s.px * 0.45, s.camY + s.scroll * 2.4 - s.py * 0.18, s.camZ + s.scroll * 1.5);
    look.set(0, s.lookY + s.scroll * 2.1, 0);
    camera.lookAt(look);
  };
  st.resize();

  return {
    intro() {
      const tl = gsap.timeline();
      tl.to(s, { panelY: 6.3, duration: 2, ease: "power2.inOut" }, 0)
        .to(s, { light: 1, duration: 1.8, ease: "power2.inOut" }, 0.5)
        .to(s, { camZ: 9.6, camY: 2.45, duration: 2.8, ease: "power3.inOut" }, 0.2)
        .to(s, { close: 1, duration: 1.2, ease: "expo.out" }, 1.6)
        .to(s, { coin: 1, duration: 1.1, ease: "back.out(2.2)" }, 2.1);
      return tl;
    },
    settle() {
      Object.assign(s, { panelY: 6.3, light: 1, camZ: 9.6, camY: 2.45, close: 1, coin: 1 });
    },
    setScroll(p) {
      s.scroll = p;
    },
    dispose() {
      window.removeEventListener("pointermove", onMove);
      st.dispose();
    },
  };
}
