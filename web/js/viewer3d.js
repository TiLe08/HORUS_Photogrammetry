// Shared Three.js viewer. World convention: project-local x = east, y = north, z = up;
// three.js scene uses x = east, y = up, z = south (glTF Y-up). Use toV / fromV to convert.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

export const toV = (x, y, z = 0) => new THREE.Vector3(x, z, -y);
export const fromV = (v) => [v.x, -v.z, v.y];
export { THREE };

export class Viewer3D {
  constructor(container, opts = {}) {
    this.container = container;
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, logarithmicDepthBuffer: !!opts.logDepth });
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    container.append(r.domElement);
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(opts.background ?? 0x0b1118);
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.1, 20000);
    this.camera.position.set(80, 90, 120);
    this.controls = new OrbitControls(this.camera, r.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    this.controls.addEventListener('change', () => this.requestRender());
    this.hemi = new THREE.HemisphereLight(0xdde8ff, 0x403a30, 1.2);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xfff4e0, 1.6);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.05;
    this.scene.add(this.sun, this.sun.target);
    this.setSun(200, 40);
    this.world = new THREE.Group();
    this.scene.add(this.world);
    this.raycaster = new THREE.Raycaster();
    this.raycaster.firstHitOnly = true;
    this._needs = true;
    this._ro = new ResizeObserver(() => this.resize());
    this._ro.observe(container);
    this.resize();
    this._frame = () => {
      this._raf = requestAnimationFrame(this._frame);
      const moved = this.controls.update();
      if (this._needs || moved || this.animating) { this._needs = false; this.onBeforeRender?.(); r.render(this.scene, this.camera); }
    };
    this._frame();
  }
  requestRender() { this._needs = true; }
  resize() {
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = w + 'px';
    this.renderer.domElement.style.height = h + 'px';
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); this.requestRender();
  }
  // azimuth: compass degrees in the local grid (0 = north, 90 = east), elevation degrees
  setSun(az, el, radius = 400) {
    this.sunAz = az; this.sunEl = el;
    const a = az * Math.PI / 180, e = el * Math.PI / 180;
    const c = this.controls ? this.controls.target : new THREE.Vector3();
    const d = toV(Math.sin(a) * Math.cos(e), Math.cos(a) * Math.cos(e), Math.sin(e)).multiplyScalar(radius);
    this.sun.position.copy(c).add(d);
    this.sun.target.position.copy(c);
    this.sun.intensity = el > 0 ? 1.7 : 0.0;
    this.hemi.intensity = el > 0 ? 1.0 : 0.5;
    const s = this.sun.shadow.camera;
    s.left = s.bottom = -radius * 0.6; s.right = s.top = radius * 0.6; s.near = 1; s.far = radius * 2.5;
    s.updateProjectionMatrix();
    this.requestRender();
  }
  fitTo(box3, factor = 1.25) {
    const size = box3.getSize(new THREE.Vector3()), c = box3.getCenter(new THREE.Vector3());
    const r = Math.max(size.x, size.z, size.y * 0.5, 10) * factor;
    this.controls.target.copy(c);
    this.camera.position.set(c.x + r * 0.15, c.y + r * 0.8, c.z + r * 0.75);
    this.camera.near = Math.max(0.05, r / 5000); this.camera.far = r * 30; this.camera.updateProjectionMatrix();
    this.controls.update(); this.setSun(this.sunAz, this.sunEl, r * 1.2);
  }
  topView() {
    const c = this.controls.target, d = this.camera.position.distanceTo(c);
    this.camera.position.set(c.x, c.y + d, c.z + 0.001); this.controls.update(); this.requestRender();
  }
  async loadGLB(url, onProgress) {
    const gltf = await new Promise((res, rej) => new GLTFLoader().load(url, res, (e) => onProgress && e.total && onProgress(e.loaded / e.total), rej));
    const root = gltf.scene;
    root.traverse(o => {
      if (o.isMesh) {
        o.geometry.computeBoundsTree();
        o.castShadow = true; o.receiveShadow = true;
        const m = o.material;
        if (m.map) { m.map.anisotropy = this.renderer.capabilities.getMaxAnisotropy(); m.map.colorSpace = THREE.SRGBColorSpace; }
        m.side = THREE.DoubleSide;
      }
    });
    return root;
  }
  ndc(ev) {
    const r = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  }
  pick(ev, objects) {
    this.raycaster.setFromCamera(this.ndc(ev), this.camera);
    const hits = this.raycaster.intersectObjects(objects, true);
    return hits[0] || null;
  }
  screenshot(w, h) {
    if (w && h) {
      const old = [this.renderer.domElement.width, this.renderer.domElement.height, this.camera.aspect];
      this.renderer.setSize(w, h, false); this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
      this.renderer.render(this.scene, this.camera);
      const url = this.renderer.domElement.toDataURL('image/jpeg', 0.9);
      this.resize();
      return url;
    }
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL('image/jpeg', 0.9);
  }
  dispose() {
    cancelAnimationFrame(this._raf); this._ro.disconnect(); this.controls.dispose();
    this.scene.traverse(o => { if (o.geometry) { o.geometry.disposeBoundsTree?.(); o.geometry.dispose(); } if (o.material) [].concat(o.material).forEach(m => { m.map?.dispose(); m.dispose(); }); });
    this.renderer.dispose(); this.renderer.domElement.remove();
  }
}

// Compass rose overlay that follows the camera heading. convergence rotates grid north to true north.
export function compass(viewer, container, convergence = 0) {
  const c = document.createElement('canvas'); c.width = c.height = 88; c.className = 'compass';
  container.append(c);
  const g = c.getContext('2d');
  const draw = () => {
    const d = new THREE.Vector3(); viewer.camera.getWorldDirection(d);
    const heading = Math.atan2(d.x, -d.z) + convergence * Math.PI / 180;
    g.clearRect(0, 0, 88, 88); g.save(); g.translate(44, 44); g.rotate(-heading);
    g.fillStyle = 'rgba(10,14,20,.75)'; g.beginPath(); g.arc(0, 0, 40, 0, 7); g.fill();
    g.fillStyle = '#e0a33a'; g.beginPath(); g.moveTo(0, -34); g.lineTo(7, 0); g.lineTo(-7, 0); g.fill();
    g.fillStyle = '#8a9aab'; g.beginPath(); g.moveTo(0, 34); g.lineTo(7, 0); g.lineTo(-7, 0); g.fill();
    g.fillStyle = '#fff'; g.font = 'bold 13px sans-serif'; g.textAlign = 'center'; g.fillText('N', 0, -18); g.restore();
  };
  viewer.controls.addEventListener('change', draw); draw();
  return c;
}
