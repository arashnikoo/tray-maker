// viewer.js: the 3D preview of the generated pieces (three.js). Draws only when something changes.
import {
  WebGLRenderer, Scene, PerspectiveCamera, HemisphereLight, DirectionalLight, BufferGeometry, BufferAttribute,
  Mesh, MeshStandardMaterial, EdgesGeometry, LineSegments, LineBasicMaterial, Group, Object3D, Vector3, Color,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export class Viewer {
  constructor(canvas) {
    Object3D.DEFAULT_UP.set(0, 0, 1);
    this.canvas = canvas;
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.scene = new Scene();
    this.camera = new PerspectiveCamera(32, 1, 1, 20000);
    this.scene.add(new HemisphereLight(0xffffff, 0x777f7c, 2.2));
    this.sun = new DirectionalLight(0xffffff, 2.0); this.scene.add(this.sun);
    this.group = new Group(); this.scene.add(this.group);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.addEventListener('change', () => this.render());
    this.explode = 0; this.key = '';
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    this.resize();
  }
  css(name) { return new Color(getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#999'); }
  setPieces(pieces, design) {
    for (const o of this.group.children) { o.traverse((c) => { c.geometry?.dispose(); c.material?.dispose(); }); }
    this.group.clear();
    const tint = [this.css('--piece-a'), this.css('--piece-b')], edge = this.css('--edge');
    const nx = Math.max(...pieces.map((p) => p.i)) + 1, ny = Math.max(...pieces.map((p) => p.j)) + 1;
    for (const p of pieces) {
      const g = new BufferGeometry();
      let pos = p.positions;
      if (p.numProp !== 3) { pos = new Float32Array((p.positions.length / p.numProp) * 3); for (let i = 0, j = 0; i < p.positions.length; i += p.numProp, j += 3) { pos[j] = p.positions[i]; pos[j + 1] = p.positions[i + 1]; pos[j + 2] = p.positions[i + 2]; } }
      g.setAttribute('position', new BufferAttribute(pos, 3)); g.setIndex(new BufferAttribute(p.indices, 1));
      const o = new Group();
      o.add(new Mesh(g, new MeshStandardMaterial({ color: tint[(p.i + p.j) % 2], roughness: 0.8, metalness: 0, flatShading: true })));
      o.add(new LineSegments(new EdgesGeometry(g, 28), new LineBasicMaterial({ color: edge, transparent: true, opacity: 0.45 })));
      o.userData = { fx: p.i - (nx - 1) / 2, fy: p.j - (ny - 1) / 2 };
      this.group.add(o);
    }
    this.applyExplode();
    const key = [design.W, design.D, design.H].join('x');
    if (key !== this.key) { this.key = key; this.fit(design); }
    this.render();
  }
  applyExplode() { for (const o of this.group.children) o.position.set(o.userData.fx * this.explode, o.userData.fy * this.explode, 0); }
  setExplode(e) { this.explode = e; this.applyExplode(); this.render(); }
  fit(d) {
    const c = new Vector3(d.W / 2, d.D / 2, d.H / 2), r = Math.hypot(d.W, d.D, d.H) / 2;
    const dist = (r / Math.sin((this.camera.fov * Math.PI) / 360)) * 1.02;
    this.camera.position.copy(c).add(new Vector3(-0.42, -1, 0.95).normalize().multiplyScalar(dist));
    this.camera.near = dist / 100; this.camera.far = dist * 10; this.camera.updateProjectionMatrix();
    this.controls.target.copy(c); this.controls.update();
  }
  refit(d) { this.fit(d); this.render(); }
  resize() {
    const box = this.canvas.parentElement.getBoundingClientRect();
    const w = Math.max(50, Math.floor(box.width)), h = Math.max(50, Math.floor(box.height));
    this.renderer.setSize(w, h, false); this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); this.render();
  }
  render() {
    this.sun.position.copy(this.camera.position).add(new Vector3(-150, 80, 260));
    this.renderer.render(this.scene, this.camera);
  }
}
