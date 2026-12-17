import * as THREE from 'three';
import { MapRegion, mapRegionAt } from './world-map';

const ICE: Rgb = [198, 236, 244];
const TIDE: Rgb = [58, 154, 184];
const BLUE: Rgb = [18, 132, 176];
const DEEP: Rgb = [12, 78, 104];
const SIGNAL: Rgb = [242, 169, 59];
const WHITE: Rgb = [234, 246, 250];
const ABYSS: Rgb = [7, 20, 25];
const LAND: Rgb = [150, 214, 228];
const MICHIGAN_COAST: Rgb = [255, 214, 140];
const LEFT_HALO = new THREE.Color('#2bd7ff');
const RIGHT_HALO = new THREE.Color('#ff7658');
/** Rest-pose halo positions in screen UV (top-left origin). */
const LEFT_HALO_REST = new THREE.Vector2(0.18, 0.58);
const RIGHT_HALO_REST = new THREE.Vector2(0.76, 0.3);
/**
 * Earth point turned toward the viewer at rest (Michigan), and the southernmost latitude the polar
 * map reaches at the bottom of the viewport.
 */
const MAP_FOCUS_LON = -85;
const MAP_FOCUS_LAT = 44;
const MAP_SOUTH_LAT = 10;
/** Play mode: furthest the planet tips toward or away from the viewer, and momentum limits. */
const MAX_USER_TILT = 1;
const MAX_SPIN_SPEED = 12;
const SPIN_FRICTION = 1.4;

type Rgb = [number, number, number];

interface Mote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  settled: boolean;
  size: number;
  color: Rgb;
}

/** Three.js rendering of the original stippled horizon and gravity motes. */
export class SignalField {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(0, 1, 0, 1, -10000, 10000);
  private readonly particleLayer = new THREE.Group();
  private backgroundPlane: THREE.Mesh | null = null;
  private backgroundMaterial: THREE.ShaderMaterial | null = null;
  private readonly clock = new THREE.Clock();
  private renderer: THREE.WebGLRenderer | null = null;
  private fieldPoints: THREE.Points | null = null;
  private planetPoints: THREE.Points | null = null;
  private planetSurface: THREE.Mesh | null = null;
  /**
   * North-polar azimuthal world map on the planet: Earth's pole sits on the planet's spin axis,
   * colatitude scales by `mapK`, and `mapAzimuth` is where MAP_FOCUS_LON faces at rest.
   */
  private mapK = 1;
  private mapAzimuth = 0;
  private fieldMaterial: THREE.ShaderMaterial | null = null;
  private planetMaterial: THREE.ShaderMaterial | null = null;
  private motePoints: THREE.Points | null = null;
  private moteMaterial: THREE.ShaderMaterial | null = null;
  private moteGeometry: THREE.BufferGeometry | null = null;
  private motes: Mote[] = [];
  private resizeObserver: ResizeObserver | null = null;
  private resizeGeometryTimer: number | null = null;
  private animationFrame = 0;
  private running = false;
  private reducedMotion = false;
  private width = 0;
  private height = 0;
  private cx = 0;
  private cy = 0;
  private radius = 0;
  private ang0 = 0;
  private sweep = 1;
  private nextLoft = 0;
  private pointerX = -9999;
  private pointerY = -9999;
  private pointerActive = false;
  private scrollY = 0;
  private scrollTarget = 0;
  private scrollElement: HTMLElement | Window = window;
  private lastRenderTime = 0;
  /** Play mode lets the user drag the planet; the spin they add rides on top of the scroll-driven spin. */
  private playing = false;
  private dragging = false;
  private dragPointer = -1;
  private dragX = 0;
  private dragY = 0;
  private dragTime = 0;
  private userSpin = 0;
  private userTilt = 0;
  /** Radians per second the planet keeps turning after a fling. */
  private spinVelocity = 0;
  /** Halo anchors in the planet's local frame; they orbit with the planet's rotation. */
  private readonly leftHaloAnchor = new THREE.Vector3();
  private readonly rightHaloAnchor = new THREE.Vector3();
  /** Shared by every material so one per-frame update moves halos and reflections together. */
  private readonly haloUniforms = {
    uLeftHalo: { value: new THREE.Vector3(LEFT_HALO_REST.x, LEFT_HALO_REST.y, 1) },
    uRightHalo: { value: new THREE.Vector3(RIGHT_HALO_REST.x, RIGHT_HALO_REST.y, 1) },
    uLeftHaloWorld: { value: new THREE.Vector3() },
    uRightHaloWorld: { value: new THREE.Vector3() },
    uPlanetRadius: { value: 1 },
    uTime: { value: 0 },
    /** World-space key light; sweeps over time and scroll so the terminator moves across the surface. */
    uKeyLight: { value: new THREE.Vector3(0, 0.6, 0.8).normalize() },
    uLeftColor: { value: LEFT_HALO },
    uRightColor: { value: RIGHT_HALO },
  };
  /** Cursor hit on the planet surface in world space; points near it lift off in pixel terraces. */
  private readonly pointerUniforms = {
    uPointerHit: { value: new THREE.Vector3(0, 0, -1e5) },
    uPointerLift: { value: 0 },
    uPointerRadius: { value: 80 },
  };

  private readonly onResize = () => this.resize();
  private readonly onPointer = (event: PointerEvent) => {
    const rect = this.canvas.getBoundingClientRect();
    this.pointerX = event.clientX - rect.left;
    this.pointerY = event.clientY - rect.top;
    this.pointerActive = true;
  };
  /** Mouse leaving the window, or a touch ending, drops the lift instead of freezing it in place. */
  private readonly onPointerEnd = (event: PointerEvent) => {
    if (event.type === 'pointerout' ? !event.relatedTarget : event.pointerType !== 'mouse') {
      this.pointerActive = false;
    }
  };
  private readonly onScroll = () => {
    this.scrollTarget = this.readScrollTop();
    if (this.reducedMotion && this.running) this.render(0);
  };

  private readScrollTop(): number {
    if (this.scrollElement === window) return window.scrollY;
    return (this.scrollElement as HTMLElement).scrollTop;
  }
  private readonly onVisibility = () => {
    if (document.hidden) this.cancelFrame();
    else if (this.running && !this.reducedMotion) this.scheduleFrame();
  };
  private readonly onDragStart = (event: PointerEvent) => {
    if (event.button !== 0) return;
    this.dragging = true;
    this.dragPointer = event.pointerId;
    this.dragX = event.clientX;
    this.dragY = event.clientY;
    this.dragTime = performance.now();
    this.spinVelocity = 0;
    this.canvas.setPointerCapture(event.pointerId);
    this.canvas.addEventListener('pointermove', this.onDragMove);
    this.canvas.addEventListener('pointerup', this.onDragEnd);
    this.canvas.addEventListener('pointercancel', this.onDragEnd);
  };
  private readonly onDragMove = (event: PointerEvent) => {
    if (!this.dragging || event.pointerId !== this.dragPointer) return;
    const now = performance.now();
    const dx = event.clientX - this.dragX;
    const dy = event.clientY - this.dragY;
    this.dragX = event.clientX;
    this.dragY = event.clientY;
    // Dragging across the planet's full width turns it half a revolution.
    const perPixel = Math.PI / Math.max(this.radius * 2, 200);
    this.userSpin += dx * perPixel;
    this.userTilt = THREE.MathUtils.clamp(this.userTilt + dy * perPixel, -MAX_USER_TILT, MAX_USER_TILT);
    const seconds = Math.max((now - this.dragTime) / 1000, 1 / 240);
    const instant = THREE.MathUtils.clamp((dx * perPixel) / seconds, -MAX_SPIN_SPEED, MAX_SPIN_SPEED);
    this.spinVelocity = this.spinVelocity * 0.6 + instant * 0.4;
    this.dragTime = now;
    if (this.reducedMotion) this.render(0);
  };
  private readonly onDragEnd = (event: PointerEvent) => {
    if (event.pointerId === this.dragPointer) this.endDrag();
  };
  private readonly onResetView = () => this.resetView();

  constructor(private readonly canvas: HTMLCanvasElement) {}

  setScrollElement(element: HTMLElement | null): void {
    if (this.scrollElement === window) window.removeEventListener('scroll', this.onScroll);
    else this.scrollElement.removeEventListener('scroll', this.onScroll);
    this.scrollElement = element ?? window;
    this.scrollY = this.readScrollTop();
    this.scrollTarget = this.scrollY;
    this.scrollElement.addEventListener('scroll', this.onScroll, { passive: true });
  }

  /** Turns dragging on the canvas into spinning the planet. The caller makes the canvas reachable by the pointer. */
  setPlayMode(on: boolean): void {
    if (on === this.playing) {
      if (!on) this.cancelFrame();
      return;
    }
    this.playing = on;
    if (on) {
      this.canvas.addEventListener('pointerdown', this.onDragStart);
      this.canvas.addEventListener('dblclick', this.onResetView);
      this.scheduleFrame();
      return;
    }
    this.canvas.removeEventListener('pointerdown', this.onDragStart);
    this.canvas.removeEventListener('dblclick', this.onResetView);
    this.endDrag();
    this.resetView();
    this.cancelFrame();
    if (this.running) this.render(this.clock.getElapsedTime());
  }

  private endDrag(): void {
    if (!this.dragging) return;
    this.dragging = false;
    if (this.canvas.hasPointerCapture(this.dragPointer)) this.canvas.releasePointerCapture(this.dragPointer);
    this.canvas.removeEventListener('pointermove', this.onDragMove);
    this.canvas.removeEventListener('pointerup', this.onDragEnd);
    this.canvas.removeEventListener('pointercancel', this.onDragEnd);
    // Holding still before letting go means "put it here", not a fling.
    if (this.reducedMotion || performance.now() - this.dragTime > 80) this.spinVelocity = 0;
  }

  /** Eases back to the rest pose. Whole turns are dropped first so it never unwinds several spins. */
  private resetView(): void {
    const turns = Math.round(this.userSpin / (Math.PI * 2)) * Math.PI * 2;
    this.particleLayer.rotation.y -= turns;
    this.userSpin = 0;
    this.userTilt = 0;
    this.spinVelocity = 0;
    if (this.reducedMotion) this.render(0);
  }

  start(): void {
    if (this.running) return;
    if (typeof WebGLRenderingContext === 'undefined' && typeof WebGL2RenderingContext === 'undefined') {
      return;
    }

    try {
      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        alpha: true,
        antialias: false,
        powerPreference: 'low-power',
      });
    } catch {
      return;
    }

    this.renderer.setClearColor(0x000000, 0);
    this.camera.position.z = 1;
    this.backgroundMaterial = this.createBackgroundMaskMaterial();
    this.backgroundPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      this.backgroundMaterial,
    );
    this.backgroundPlane.renderOrder = -1;
    this.scene.add(this.backgroundPlane);
    this.scene.add(this.particleLayer);
    this.scrollY = this.readScrollTop();
    this.scrollTarget = this.scrollY;
    this.fieldMaterial = this.createParticleMaterial();
    this.planetMaterial = this.createParticleMaterial(true);
    this.moteMaterial = this.createParticleMaterial(true);
    this.reducedMotion =
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.running = true;
    this.resize();

    window.addEventListener('resize', this.onResize);
    window.addEventListener('pointermove', this.onPointer, { passive: true });
    window.addEventListener('pointerout', this.onPointerEnd, { passive: true });
    window.addEventListener('pointerup', this.onPointerEnd, { passive: true });
    window.addEventListener('pointercancel', this.onPointerEnd, { passive: true });
    window.addEventListener('scroll', this.onScroll, { passive: true });
    document.addEventListener('visibilitychange', this.onVisibility);

    if (typeof ResizeObserver === 'function') {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(this.canvas);
    }

    if (this.reducedMotion) this.render(0);
    else this.scheduleFrame();
  }

  stop(): void {
    this.setPlayMode(false);
    this.running = false;
    this.cancelFrame();
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('pointermove', this.onPointer);
    window.removeEventListener('pointerout', this.onPointerEnd);
    window.removeEventListener('pointerup', this.onPointerEnd);
    window.removeEventListener('pointercancel', this.onPointerEnd);
    document.removeEventListener('visibilitychange', this.onVisibility);
    if (this.scrollElement === window) window.removeEventListener('scroll', this.onScroll);
    else this.scrollElement.removeEventListener('scroll', this.onScroll);
    this.scrollElement = window;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.resizeGeometryTimer !== null) {
      window.clearTimeout(this.resizeGeometryTimer);
      this.resizeGeometryTimer = null;
    }
    this.particleLayer.clear();
    this.scene.remove(this.particleLayer);
    if (this.fieldPoints) this.scene.remove(this.fieldPoints);
    this.backgroundPlane?.geometry.dispose();
    this.backgroundMaterial?.dispose();
    this.backgroundPlane = null;
    this.fieldPoints?.geometry.dispose();
    this.planetPoints?.geometry.dispose();
    this.planetSurface?.geometry.dispose();
    (this.planetSurface?.material as THREE.Material | undefined)?.dispose();
    this.moteGeometry?.dispose();
    this.fieldPoints = null;
    this.planetPoints = null;
    this.planetSurface = null;
    this.motePoints = null;
    this.moteGeometry = null;
    this.fieldMaterial?.dispose();
    this.planetMaterial?.dispose();
    this.moteMaterial?.dispose();
    this.fieldMaterial = null;
    this.planetMaterial = null;
    this.moteMaterial = null;
    this.renderer = null;
  }

  private createBackgroundMaskMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        ...this.haloUniforms,
        uResolution: { value: new THREE.Vector2(1, 1) },
      },
      vertexShader: `
        void main() {
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec2 uResolution;
        uniform float uTime;
        uniform vec3 uLeftHalo;
        uniform vec3 uRightHalo;
        uniform vec3 uLeftColor;
        uniform vec3 uRightColor;

        void main() {
          vec2 uv = vec2(gl_FragCoord.x / uResolution.x, 1.0 - gl_FragCoord.y / uResolution.y);
          float leftPulse = 0.82 + sin(uTime * 0.23 + 1.7) * 0.14;
          float rightPulse = 0.78 + sin(uTime * 0.18) * 0.16;
          float leftHalo = exp(-distance(uv, uLeftHalo.xy) * 3.0) * uLeftHalo.z * leftPulse;
          float rightHalo = exp(-distance(uv, uRightHalo.xy) * 3.4) * uRightHalo.z * rightPulse;
          float tide = exp(-distance(uv, vec2(0.55, 0.55)) * 2.0);
          vec3 mask = vec3(0.009, 0.026, 0.034);
          mask += leftHalo * uLeftColor * 0.85;
          mask += rightHalo * uRightColor * 0.85;
          mask += tide * vec3(0.0, 0.05, 0.085);
          gl_FragColor = vec4(mask, 0.96);
        }
      `,
    });
  }

  /** `surface` lights points from the halos' 3D positions; otherwise halos tint by screen distance. */
  private createParticleMaterial(surface = false): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      transparent: true,
      depthTest: surface,
      depthWrite: surface,
      vertexColors: true,
      defines: surface ? { SURFACE: '' } : {},
      uniforms: {
        ...this.haloUniforms,
        ...this.pointerUniforms,
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
      },
      vertexShader: `
        attribute float aSize;
        varying vec3 vColor;
        varying vec2 vUv;
        #ifdef SURFACE
        varying vec3 vWorld;
        varying vec3 vNormal;
        varying float vLift;
        uniform vec3 uPointerHit;
        uniform float uPointerLift;
        uniform float uPointerRadius;
        uniform float uTime;
        #endif
        uniform float uPixelRatio;

        void main() {
          vColor = color;
          vec4 world = modelMatrix * vec4(position, 1.0);
          float size = aSize;
          #ifdef SURFACE
          vec3 normal = normalize(mat3(modelMatrix) * position);
          // Pixels near the cursor come alive individually: a wobbling noise field gives the
          // region an irregular, shifting footprint; each pixel joins by chance (sparser toward
          // the edge), wakes on its own delay, and hops on its own clock to a whole-pixel height.
          float seed = fract(sin(dot(position, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
          float seed2 = fract(seed * 7.13 + 0.37);
          float wobble = sin(position.x * 0.045 + uTime * 0.7)
            * sin(position.y * 0.05 - uTime * 0.55)
            * sin(position.z * 0.04 + uTime * 0.4);
          float reach = clamp(
            1.0 - distance(world.xyz, uPointerHit) / uPointerRadius * (0.75 + 0.5 * wobble),
            0.0,
            1.0
          );
          float alive = smoothstep(seed - 0.15, seed + 0.15, reach * 1.25);
          float stagger = smoothstep(seed2 * 0.6, seed2 * 0.6 + 0.4, uPointerLift);
          float hop = 0.5 + 0.5 * sin(uTime * (1.4 + seed * 2.6) + seed2 * 40.0);
          vLift = alive * stagger * (0.25 + 0.75 * hop * hop);
          world.xyz += normal * floor(vLift * (6.0 + 10.0 * seed2) + 0.5);
          size *= 1.0 + 0.25 * vLift;
          vWorld = world.xyz;
          vNormal = normal;
          #endif
          gl_Position = projectionMatrix * viewMatrix * world;
          vUv = vec2(
            gl_Position.x / gl_Position.w * 0.5 + 0.5,
            0.5 - gl_Position.y / gl_Position.w * 0.5
          );
          gl_PointSize = size * uPixelRatio;
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        varying vec2 vUv;
        uniform vec3 uLeftHalo;
        uniform vec3 uRightHalo;
        uniform vec3 uLeftColor;
        uniform vec3 uRightColor;
        uniform float uTime;
        #ifdef SURFACE
        varying vec3 vWorld;
        varying vec3 vNormal;
        varying float vLift;
        uniform vec3 uLeftHaloWorld;
        uniform vec3 uRightHaloWorld;
        uniform float uPlanetRadius;
        uniform vec3 uKeyLight;

        float haloLight(vec3 normal, vec3 halo, float visibility) {
          vec3 toHalo = halo - vWorld;
          float facing = max(dot(normal, normalize(toHalo)), 0.0);
          return pow(facing, 1.5) * exp(-length(toHalo) / (uPlanetRadius * 0.55)) * visibility;
        }
        #endif

        void main() {
          float leftPulse = 0.82 + sin(uTime * 0.23 + 1.7) * 0.14;
          float rightPulse = 0.78 + sin(uTime * 0.18) * 0.16;
          #ifdef SURFACE
          vec3 normal = normalize(vNormal);
          float leftHalo = haloLight(normal, uLeftHaloWorld, uLeftHalo.z) * leftPulse;
          float rightHalo = haloLight(normal, uRightHaloWorld, uRightHalo.z) * rightPulse;
          float key = smoothstep(0.05, 0.95, dot(normal, uKeyLight));
          float rim = pow(1.0 - clamp(normal.z, 0.0, 1.0), 3.0);
          vec3 base = vColor * (0.6 + 0.95 * key) + vec3(0.12, 0.32, 0.4) * rim * 0.5;
          base *= 1.0 + 0.5 * vLift;
          #else
          float leftHalo = exp(-distance(vUv, uLeftHalo.xy) * 3.0) * uLeftHalo.z * leftPulse;
          float rightHalo = exp(-distance(vUv, uRightHalo.xy) * 3.4) * uRightHalo.z * rightPulse;
          vec3 base = vColor;
          #endif
          float total = leftHalo + rightHalo;
          vec3 reflection = (uLeftColor * leftHalo + uRightColor * rightHalo) / max(total, 0.0001);
          float intensity = clamp(total * 0.8, 0.0, 0.75);
          gl_FragColor = vec4(mix(base, reflection, intensity), 0.92);
        }
      `,
    });
  }

  private resize(): void {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (width < 2 || height < 2 || !this.renderer) return;

    const widthChanged = Math.abs(width - this.width) > 2;
    const heightChanged = Math.abs(height - this.height) > 2;
    const changed = widthChanged || heightChanged;
    this.width = width;
    this.height = height;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height, false);
    for (const material of [this.fieldMaterial, this.planetMaterial, this.moteMaterial]) {
      if (material) material.uniforms['uPixelRatio'].value = dpr;
    }
    this.camera.left = -width / 2;
    this.camera.right = width / 2;
    this.camera.top = height / 2;
    this.camera.bottom = -height / 2;
    this.camera.updateProjectionMatrix();
    if (this.backgroundPlane) {
      this.backgroundPlane.scale.set(width, height, 1);
      this.backgroundPlane.position.set(0, 0, -0.5);
    }
    if (this.backgroundMaterial) {
      this.backgroundMaterial.uniforms['uResolution'].value.set(width * dpr, height * dpr);
    }

    if (!changed && this.fieldPoints) return;
    if (this.fieldPoints && !widthChanged) {
      this.scheduleGeometryResize();
      return;
    }
    if (this.resizeGeometryTimer !== null) {
      window.clearTimeout(this.resizeGeometryTimer);
      this.resizeGeometryTimer = null;
    }
    this.rebuildGeometry();
  }

  /**
   * Mobile browser chrome changes the fixed canvas height during a scroll. Keep the camera
   * responsive immediately, but defer the expensive particle rebuild until that resize settles.
   */
  private scheduleGeometryResize(): void {
    if (this.resizeGeometryTimer !== null) window.clearTimeout(this.resizeGeometryTimer);
    this.resizeGeometryTimer = window.setTimeout(() => {
      this.resizeGeometryTimer = null;
      if (this.running) this.rebuildGeometry();
    }, 120);
  }

  private rebuildGeometry(): void {
    this.solvePlanet();
    this.solveMap();
    this.particleLayer.position.set(
      this.cx - this.width / 2,
      this.height / 2 - this.cy,
      0,
    );
    this.haloUniforms.uPlanetRadius.value = this.radius;
    this.placeHaloAnchor(this.leftHaloAnchor, LEFT_HALO_REST);
    this.placeHaloAnchor(this.rightHaloAnchor, RIGHT_HALO_REST);
    this.resetMotes();
    this.buildField();
    this.seedMotes();
    this.syncMotes();
    if (this.reducedMotion) this.render(0);
  }

  /**
   * Scales the polar map so MAP_SOUTH_LAT meets the viewport bottom at rest, then turns it so the
   * focus point (Michigan) faces the visible cap, left of the centered hero actions.
   */
  private solveMap(): void {
    const visiblePolar = Math.acos(THREE.MathUtils.clamp((this.cy - this.height) / this.radius, -1, 1));
    this.mapK = Math.min(1, visiblePolar / THREE.MathUtils.degToRad(90 - MAP_SOUTH_LAT));
    const focusPolar = this.mapK * THREE.MathUtils.degToRad(90 - MAP_FOCUS_LAT);
    const focusX = THREE.MathUtils.clamp(this.cx, this.width * 0.2, this.width * 0.35) - this.cx;
    this.mapAzimuth = Math.acos(
      THREE.MathUtils.clamp(focusX / (this.radius * Math.sin(focusPolar)), -1, 1),
    );
  }

  /** A whole stippled disk, centered in the open area beside the left pane. */
  private solvePlanet(): void {
    const rail = document.querySelector('.rail')?.getBoundingClientRect().width ?? 0;
    const area = Math.max(this.width - rail, this.width * 0.55);
    const span = Math.min(area, this.height);
    this.radius = span * 0.4;
    this.cx = rail + area / 2;
    this.cy = this.height * 0.5;
    this.solveArc();
  }

  private solveArc(): void {
    const points: Array<{ x: number; y: number }> = [];
    const add = (x: number, y: number) => {
      if (x >= -2 && x <= this.width + 2 && y >= -2 && y <= this.height + 2) {
        points.push({ x, y });
      }
    };
    const hitX = (x: number) => {
      const under = this.radius * this.radius - (x - this.cx) ** 2;
      if (under < 0) return;
      const span = Math.sqrt(under);
      add(x, this.cy + span);
      add(x, this.cy - span);
    };
    const hitY = (y: number) => {
      const under = this.radius * this.radius - (y - this.cy) ** 2;
      if (under < 0) return;
      const span = Math.sqrt(under);
      add(this.cx + span, y);
      add(this.cx - span, y);
    };
    hitX(0);
    hitX(this.width);
    hitY(0);
    hitY(this.height);

    const edge = points.filter(
      (point) =>
        point.x <= 1 ||
        point.y <= 1 ||
        point.x >= this.width - 1 ||
        point.y >= this.height - 1,
    );
    if (edge.length < 2) {
      this.ang0 = -Math.PI;
      this.sweep = Math.PI * 2;
      return;
    }

    edge.sort((a, b) => a.x - b.x || a.y - b.y);
    const start = edge[0];
    const end = edge[edge.length - 1];
    const a0 = Math.atan2(start.y - this.cy, start.x - this.cx);
    const a1 = Math.atan2(end.y - this.cy, end.x - this.cx);
    let sweep = a1 - a0;
    while (sweep > Math.PI) sweep -= Math.PI * 2;
    while (sweep < -Math.PI) sweep += Math.PI * 2;
    const mid = a0 + sweep / 2;
    const mx = this.cx + Math.cos(mid) * this.radius;
    const my = this.cy + Math.sin(mid) * this.radius;
    if (mx < -40 || my < -40 || mx > this.width + 40 || my > this.height + 40) {
      sweep += sweep > 0 ? -Math.PI * 2 : Math.PI * 2;
    }
    this.ang0 = a0;
    this.sweep = sweep;
  }

  private buildField(): void {
    const fieldMaterial = this.fieldMaterial;
    const planetMaterial = this.planetMaterial;
    if (!fieldMaterial || !planetMaterial) return;
    const step = 3;
    const backgroundPositions: number[] = [];
    const backgroundColors: number[] = [];
    const backgroundSizes: number[] = [];
    const planetPositions: number[] = [];
    const planetColors: number[] = [];
    const planetSizes: number[] = [];
    const cols = Math.ceil(this.width / step);
    const rows = Math.ceil(this.height / step);

    const pointSize = step * 0.82;
    for (let row = 0; row < rows; row++) {
      const y = row * step + step / 2;
      for (let col = 0; col < cols; col++) {
        const x = col * step + step / 2;
        const localX = x - this.cx;
        const localY = this.cy - y;
        if (localX * localX + localY * localY <= this.radius * this.radius) continue;
        const color = this.sample(x, y, col + row * cols);
        if (!color) continue;
        backgroundPositions.push(x - this.width / 2, this.height / 2 - y, 0);
        backgroundColors.push(color[0] / 255, color[1] / 255, color[2] / 255);
        backgroundSizes.push(pointSize);
      }
    }

    // Evenly spaced points over every surface region the tilted spin can bring into view.
    const surfaceScale = (this.radius + 6) / this.radius;
    const tiltReach = this.radius * (Math.sin(0.13) + Math.sin(0.04)) + 24;
    const minY = Math.max(-this.radius, this.cy - this.height - tiltReach);
    const minLat = Math.asin(Math.min(1, minY / this.radius));
    const latSpan = Math.PI / 2 - minLat;
    const latSteps = Math.max(1, Math.ceil((latSpan * this.radius) / step));
    let surfaceCell = 0;
    for (let latIndex = 0; latIndex <= latSteps; latIndex++) {
      const lat = minLat + (latSpan * latIndex) / latSteps;
      const ring = Math.cos(lat) * this.radius;
      const y = Math.sin(lat) * this.radius;
      const lonSteps = Math.max(1, Math.ceil((Math.PI * 2 * ring) / step));
      // Polar map: distance from the spin axis is Earth colatitude; neighbors one step away find coasts.
      const earthLat = 90 - THREE.MathUtils.radToDeg((Math.PI / 2 - lat) / this.mapK);
      const latReach = THREE.MathUtils.radToDeg(step / (this.radius * this.mapK));
      const lonReach = 360 / lonSteps;
      for (let lonIndex = 0; lonIndex < lonSteps; lonIndex++) {
        const lon = (Math.PI * 2 * lonIndex) / lonSteps;
        const x = Math.cos(lon) * ring;
        const z = Math.sin(lon) * ring;
        const cell = surfaceCell++;
        // Azimuth grows toward screen-left on the front, so east (growing longitude) runs right.
        const earthLon = MAP_FOCUS_LON - THREE.MathUtils.radToDeg(lon - this.mapAzimuth);
        const region = earthLat < -90 ? MapRegion.Water : mapRegionAt(earthLon, earthLat);
        let color = this.sample(this.cx + x, this.cy - y, cell) ?? DEEP;
        // Oceans sink a little so the continents read against them.
        let gain = 0.6;
        let size = pointSize;
        if (region !== MapRegion.Water) {
          gain = 1;
          const coast =
            mapRegionAt(earthLon + lonReach, earthLat) !== region ||
            mapRegionAt(earthLon - lonReach, earthLat) !== region ||
            mapRegionAt(earthLon, earthLat + latReach) !== region ||
            mapRegionAt(earthLon, earthLat - latReach) !== region;
          const michigan = region === MapRegion.Michigan;
          const seed = hash(cell ^ 0x5bd1e995);
          // Sparse interior stipple; coastlines and Michigan stay solid.
          if (!coast && !michigan && seed % 5 === 0) continue;
          const base = michigan ? (coast ? MICHIGAN_COAST : SIGNAL) : coast ? WHITE : LAND;
          const grain = (seed % 9) - 4;
          color = [clampByte(base[0] + grain), clampByte(base[1] + grain), clampByte(base[2] + grain)];
          // Michigan runs hot (>1) so it stays vivid through the key light and halo tint.
          if (michigan) {
            gain = 1.45;
            size = step;
          }
        }
        planetPositions.push(x * surfaceScale, y * surfaceScale, z * surfaceScale);
        planetColors.push((color[0] / 255) * gain, (color[1] / 255) * gain, (color[2] / 255) * gain);
        planetSizes.push(size);
      }
    }

    const backgroundGeometry = new THREE.BufferGeometry();
    backgroundGeometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(backgroundPositions, 3),
    );
    backgroundGeometry.setAttribute(
      'color',
      new THREE.Float32BufferAttribute(backgroundColors, 3),
    );
    backgroundGeometry.setAttribute(
      'aSize',
      new THREE.Float32BufferAttribute(backgroundSizes, 1),
    );
    const planetGeometry = new THREE.BufferGeometry();
    planetGeometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(planetPositions, 3),
    );
    planetGeometry.setAttribute('color', new THREE.Float32BufferAttribute(planetColors, 3));
    planetGeometry.setAttribute('aSize', new THREE.Float32BufferAttribute(planetSizes, 1));

    if (this.fieldPoints) {
      this.scene.remove(this.fieldPoints);
      this.fieldPoints.geometry.dispose();
    }
    if (this.planetPoints) {
      this.particleLayer.remove(this.planetPoints);
      this.planetPoints.geometry.dispose();
    }
    if (this.planetSurface) {
      this.particleLayer.remove(this.planetSurface);
      this.planetSurface.geometry.dispose();
      (this.planetSurface.material as THREE.Material).dispose();
    }
    this.planetSurface = new THREE.Mesh(
      new THREE.SphereGeometry(this.radius, 48, 32),
      new THREE.MeshBasicMaterial({ color: 0x091a20 }),
    );
    this.planetSurface.renderOrder = 0;
    this.particleLayer.add(this.planetSurface);
    this.fieldPoints = new THREE.Points(backgroundGeometry, fieldMaterial);
    this.planetPoints = new THREE.Points(planetGeometry, planetMaterial);
    this.planetPoints.renderOrder = 1;
    this.scene.add(this.fieldPoints);
    this.particleLayer.add(this.planetPoints);
  }

  private sample(x: number, y: number, cell: number): Rgb | null {
    const dx = x - this.cx;
    const dy = y - this.cy;
    const signed = Math.hypot(dx, dy) - this.radius;
    const abs = Math.abs(signed);
    const theta = Math.atan2(dy, dx);
    const spokes = 0.84 + 0.16 * Math.sin(theta * 24);

    const rim = Math.exp(-abs / 4.5) * (0.78 + 0.22 * spokes);
    const atmosphere = Math.exp(-abs / 18) * 0.55 * spokes;
    const body = signed < 0 ? Math.exp(signed / 340) * 0.92 * spokes : 0;
    const glow = signed > 0 ? Math.exp(-signed / 36) * 0.4 : 0;

    const roll = hash(cell) / 4294967295;
    const spark = hash(cell ^ 0x9e3779b9);
    let color: Rgb = ABYSS;
    const iceEnd = rim;
    const tideEnd = iceEnd + atmosphere * 0.45;
    const bodyEnd = tideEnd + body;
    const glowEnd = bodyEnd + glow;

    if (roll < iceEnd) color = ICE;
    else if (roll < tideEnd) color = TIDE;
    else if (roll < bodyEnd) color = signed < -200 ? DEEP : signed < -70 ? BLUE : TIDE;
    else if (roll < glowEnd) color = TIDE;

    if ((color === ICE || color === TIDE) && spark % 23 === 0 && abs < 28) color = SIGNAL;
    else if (color !== ABYSS && spark % 240 === 0) color = WHITE;
    if (color === ABYSS) return null;

    const grain = (hash(cell ^ 0xc2b2ae35) % 13) - 6;
    return [
      clampByte(color[0] + grain),
      clampByte(color[1] + grain),
      clampByte(color[2] + grain),
    ];
  }

  private seedMotes(): void {
    const count = Math.round(Math.min(2000, Math.max(700, (this.width * this.height) / 1500)));
    this.motes = Array.from({ length: count }, (_, index) => {
      const mote = this.blankMote(index);
      if (index / count < 0.6) this.placeOnLimb(mote, (index + 0.5) / count);
      else this.loft(mote, Math.random());
      return mote;
    });
  }

  private blankMote(index: number): Mote {
    const palette = [ICE, TIDE, ICE, BLUE, TIDE, ICE, TIDE, SIGNAL];
    return {
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      settled: true,
      size: index % 6 === 0 ? 2.5 : 1.45,
      color: palette[index % palette.length],
    };
  }

  private placeOnLimb(mote: Mote, t: number): void {
    const angle = this.ang0 + this.sweep * t;
    const nx = Math.cos(angle);
    const ny = Math.sin(angle);
    mote.x = this.cx + nx * this.radius;
    mote.y = this.cy + ny * this.radius;
    const drift = 10 + (hash(Math.floor(t * 10000)) % 16);
    mote.vx = -ny * drift * Math.sign(this.sweep || 1);
    mote.vy = nx * drift * Math.sign(this.sweep || 1);
    mote.settled = true;
  }

  private loft(mote: Mote, t: number): void {
    const angle = this.ang0 + this.sweep * t;
    const nx = Math.cos(angle);
    const ny = Math.sin(angle);
    const lift = 16 + Math.random() * 100;
    mote.x = this.cx + nx * (this.radius + lift);
    mote.y = this.cy + ny * (this.radius + lift);
    if (mote.y < -40 || mote.y > this.height + 40 || mote.x < -40 || mote.x > this.width + 40) {
      this.placeOnLimb(mote, t);
      return;
    }
    const inward = 16 + Math.random() * 48;
    mote.vx = -nx * inward - ny * (Math.random() * 24 - 12);
    mote.vy = -ny * inward + nx * (Math.random() * 24 - 12);
    mote.settled = false;
  }

  private resetMotes(): void {
    if (this.motePoints) this.particleLayer.remove(this.motePoints);
    this.moteGeometry?.dispose();
    this.motePoints = null;
    this.moteGeometry = null;
  }

  private syncMotes(): void {
    const moteMaterial = this.moteMaterial;
    if (!moteMaterial) return;
    if (!this.moteGeometry) {
      this.moteGeometry = new THREE.BufferGeometry();
      this.moteGeometry.setAttribute(
        'position',
        new THREE.Float32BufferAttribute(new Float32Array(this.motes.length * 3), 3),
      );
      this.moteGeometry.setAttribute(
        'color',
        new THREE.Float32BufferAttribute(new Float32Array(this.motes.length * 3), 3),
      );
      this.moteGeometry.setAttribute(
        'aSize',
        new THREE.Float32BufferAttribute(new Float32Array(this.motes.length), 1),
      );
      this.motePoints = new THREE.Points(this.moteGeometry, moteMaterial);
      this.motePoints.renderOrder = 2;
      this.particleLayer.add(this.motePoints);
    }

    const positions = this.moteGeometry.getAttribute('position') as THREE.BufferAttribute;
    const colors = this.moteGeometry.getAttribute('color') as THREE.BufferAttribute;
    const sizes = this.moteGeometry.getAttribute('aSize') as THREE.BufferAttribute;
    this.motes.forEach((mote, index) => {
      const localX = mote.x - this.cx;
      const localY = this.cy - mote.y;
      const surfaceDepth = Math.sqrt(
        Math.max(0, this.radius * this.radius - localX * localX - localY * localY),
      );
      const surfaceScale = (this.radius + 6) / this.radius;
      positions.setXYZ(index, localX * surfaceScale, localY * surfaceScale, (surfaceDepth + 4) * surfaceScale);
      colors.setXYZ(index, mote.color[0] / 255, mote.color[1] / 255, mote.color[2] / 255);
      sizes.setX(index, mote.size);
    });
    positions.needsUpdate = true;
    colors.needsUpdate = true;
    sizes.needsUpdate = true;
  }

  private scheduleFrame(): void {
    if (this.animationFrame || !this.running) return;
    this.animationFrame = requestAnimationFrame(() => {
      this.animationFrame = 0;
      if (!this.running || document.hidden) return;
      this.render(this.clock.getElapsedTime());
      this.scheduleFrame();
    });
  }

  private cancelFrame(): void {
    if (this.animationFrame) cancelAnimationFrame(this.animationFrame);
    this.animationFrame = 0;
  }

  private render(time: number): void {
    if (!this.renderer || !this.fieldPoints || !this.planetPoints || !this.motePoints || this.width < 2) return;
    this.scrollTarget = this.readScrollTop();
    const frameDelta =
      this.lastRenderTime > 0 ? Math.min(time - this.lastRenderTime, 0.1) : 1 / 60;
    this.lastRenderTime = time;
    const scrollEase = 1 - Math.exp(-6.3 * frameDelta);
    this.scrollY += (this.scrollTarget - this.scrollY) * scrollEase;
    const scrollSpin = this.reducedMotion ? 0 : this.scrollY * 0.0042;
    if (!this.dragging && this.spinVelocity !== 0) {
      this.userSpin += this.spinVelocity * frameDelta;
      this.spinVelocity *= Math.exp(-SPIN_FRICTION * frameDelta);
      if (Math.abs(this.spinVelocity) < 0.01) this.spinVelocity = 0;
    }
    const targetTiltX = (this.reducedMotion ? 0 : -Math.sin(scrollSpin * 0.45) * 0.12) + this.userTilt;
    const targetTiltY = scrollSpin + this.userSpin;
    const targetTiltZ = this.reducedMotion ? 0 : Math.sin(scrollSpin * 0.22) * 0.035;
    // Follow the finger closely while dragging; drift gently otherwise. Reduced motion snaps.
    const rotationEase = this.reducedMotion ? 1 : 1 - Math.exp(-(this.dragging ? 16 : 5) * frameDelta);
    this.particleLayer.rotation.x += (targetTiltX - this.particleLayer.rotation.x) * rotationEase;
    this.particleLayer.rotation.y += (targetTiltY - this.particleLayer.rotation.y) * rotationEase;
    this.particleLayer.rotation.z += (targetTiltZ - this.particleLayer.rotation.z) * rotationEase;
    this.particleLayer.updateMatrixWorld();
    this.updatePointerLift(frameDelta);
    this.projectHalo(this.leftHaloAnchor, this.haloUniforms.uLeftHalo.value, this.haloUniforms.uLeftHaloWorld.value);
    this.projectHalo(this.rightHaloAnchor, this.haloUniforms.uRightHalo.value, this.haloUniforms.uRightHaloWorld.value);
    const sweep = this.reducedMotion ? 0.6 : time * 0.11 + this.scrollY * 0.0022;
    this.haloUniforms.uKeyLight.value
      .set(Math.sin(sweep) * 0.95, 0.2, 0.45 + Math.cos(sweep) * 0.3)
      .normalize();
    this.haloUniforms.uTime.value = time;
    if (!this.reducedMotion) this.stepMotes(time * 1000);
    this.syncMotes();
    this.renderer.render(this.scene, this.camera);
  }

  /** Ray-casts the cursor onto the planet (orthographic, along -z) and eases the lift in or out. */
  private updatePointerLift(frameDelta: number): void {
    const uniforms = this.pointerUniforms;
    const center = this.particleLayer.position;
    const surface = this.radius + 6;
    const dx = this.pointerX - this.width / 2 - center.x;
    const dy = this.height / 2 - this.pointerY - center.y;
    const under = surface * surface - dx * dx - dy * dy;
    const onPlanet = this.pointerActive && !this.reducedMotion && under > 0;
    if (onPlanet) uniforms.uPointerHit.value.set(center.x + dx, center.y + dy, center.z + Math.sqrt(under));
    uniforms.uPointerRadius.value = THREE.MathUtils.clamp(this.width * 0.08, 60, 120);
    const target = onPlanet ? 1 : 0;
    uniforms.uPointerLift.value += (target - uniforms.uPointerLift.value) * (1 - Math.exp(-3 * frameDelta));
  }

  /**
   * Puts a halo in the planet's local frame so it projects to `rest` at zero rotation,
   * half a radius in front of the rotation axis. Spinning the planet then swings it in azimuth.
   */
  private placeHaloAnchor(anchor: THREE.Vector3, rest: THREE.Vector2): void {
    anchor.set(rest.x * this.width - this.cx, this.cy - rest.y * this.height, this.radius * 0.5);
  }

  /** Writes the halo's world position and its screen UV + visibility for the current rotation. */
  private projectHalo(anchor: THREE.Vector3, screen: THREE.Vector3, world: THREE.Vector3): void {
    world.copy(anchor).applyMatrix4(this.particleLayer.matrixWorld);
    const center = this.particleLayer.position;
    const offAxis = Math.hypot(world.x - center.x, world.y - center.y);
    const occluded =
      world.z < center.z
        ? 1 - THREE.MathUtils.smoothstep(offAxis, this.radius * 0.96, this.radius * 1.04)
        : 0;
    const orbit = Math.hypot(anchor.x, anchor.z) || 1;
    const facing = THREE.MathUtils.clamp((world.z - center.z) / orbit, -1, 1);
    screen.set(
      (world.x + this.width / 2) / this.width,
      (this.height / 2 - world.y) / this.height,
      (1 - occluded) * (0.55 + 0.225 * (facing + 1)),
    );
  }


  private stepMotes(time: number): void {
    const dt = 1 / 60;
    if (time - this.nextLoft > 420) {
      this.nextLoft = time;
      for (let n = 0; n < 3; n++) {
        const mote = this.motes[(Math.floor(time / 17) + n * 97) % this.motes.length];
        if (mote) this.loft(mote, Math.random());
      }
    }

    const reach = 150;
    for (const mote of this.motes) {
      const dx = this.cx - mote.x;
      const dy = this.cy - mote.y;
      const distance = Math.hypot(dx, dy) || 1;
      const outside = distance - this.radius;

      if (!mote.settled) {
        const pull = 80 + 180 * Math.min(1, Math.max(outside, 0) / 360);
        mote.vx += (dx / distance) * pull * dt;
        mote.vy += (dy / distance) * pull * dt;
      } else {
        mote.vx *= 0.992;
        mote.vy *= 0.992;
        const drift = 14;
        mote.vx += (-dy / distance) * drift * dt * Math.sign(this.sweep || 1);
        mote.vy += (dx / distance) * drift * dt * Math.sign(this.sweep || 1);
      }

      if (this.pointerActive) {
        const px = mote.x - this.pointerX;
        const py = mote.y - this.pointerY;
        const pd = Math.hypot(px, py);
        if (pd < reach && pd > 0.5) {
          const falloff = (1 - pd / reach) ** 2;
          mote.vx += (px / pd) * 920 * falloff * dt;
          mote.vy += (py / pd) * 920 * falloff * dt;
          if (pd < reach * 0.85) mote.settled = false;
        }
      }

      const speed = Math.hypot(mote.vx, mote.vy);
      if (speed > 380) {
        mote.vx *= 380 / speed;
        mote.vy *= 380 / speed;
      }

      mote.x += mote.vx * dt;
      mote.y += mote.vy * dt;

      const nx = mote.x - this.cx;
      const ny = mote.y - this.cy;
      const next = Math.hypot(nx, ny) || 1;
      if (next < this.radius) {
        const surfaceX = nx / next;
        const surfaceY = ny / next;
        mote.x = this.cx + surfaceX * this.radius;
        mote.y = this.cy + surfaceY * this.radius;
        const radial = mote.vx * surfaceX + mote.vy * surfaceY;
        if (radial < 0) {
          mote.vx -= radial * surfaceX;
          mote.vy -= radial * surfaceY;
        }
        mote.vx *= 0.9;
        mote.vy *= 0.9;
        mote.settled = true;
      } else if (mote.y < this.height * 0.52 && outside > 80) {
        this.placeOnLimb(mote, Math.random());
      }

      if (mote.x < -80 || mote.y < -80 || mote.x > this.width + 80 || mote.y > this.height + 80) {
        this.placeOnLimb(mote, Math.random());
      }
    }
  }
}

function hash(n: number): number {
  let t = n >>> 0;
  t = Math.imul(t ^ (t >>> 16), 2146121005);
  t = Math.imul(t ^ (t >>> 15), 2221713035);
  return (t ^ (t >>> 16)) >>> 0;
}

function clampByte(value: number): number {
  return value < 0 ? 0 : value > 255 ? 255 : value;
}
