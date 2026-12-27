// This module only runs in the isolated viewer document. No board objects are exposed.
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { feature } from "topojson-client";
import land from "world-atlas/land-110m.json";

function earthTexture(doc) {
  const map = doc.createElement("canvas");
  map.width = 2048;
  map.height = 1024;
  const ctx = map.getContext("2d");
  const water = ctx.createLinearGradient(0, 0, 0, 1024);
  water.addColorStop(0, "#4ca9cf");
  water.addColorStop(0.47, "#0962a5");
  water.addColorStop(1, "#163d7d");
  ctx.fillStyle = water;
  ctx.fillRect(0, 0, 2048, 1024);
  const continents = ctx.createLinearGradient(0, 0, 0, 1024);
  for (const [at, color] of [
    [0, "#f6fdff"],
    [0.22, "#8dcab4"],
    [0.39, "#e4cf8f"],
    [0.52, "#4fbb83"],
    [0.75, "#abc898"],
    [1, "#fff"],
  ]) {
    continents.addColorStop(at, color);
  }
  ctx.fillStyle = continents;
  ctx.strokeStyle = "#b9ead0";
  ctx.lineWidth = 0.9;
  for (const shape of feature(land, land.objects.land).features) {
    const { type, coordinates } = shape.geometry;
    for (const rings of type === "Polygon" ? [coordinates] : coordinates) {
      ctx.beginPath();
      for (const ring of rings) {
        // Keep each coastline continuous at the antimeridian and draw the
        // wrapped copy on the other side of the equirectangular texture.
        let longitude = ring[0][0];
        const path = ring.map(([lon, lat]) => {
          longitude = lon + 360 * Math.round((longitude - lon) / 360);
          return [((180 + longitude) * 2048) / 360, ((90 - lat) * 1024) / 180];
        });
        if (Math.abs(longitude - ring[0][0]) > 180) {
          path.push([path.at(-1)[0], 1024], [path[0][0], 1024]);
        }
        for (const offset of [-2048, 0, 2048]) {
          if (!path.some(([x]) => x + offset >= 0 && x + offset <= 2048)) {
            continue;
          }
          path.forEach(([x, y], i) => {
            if (i === 0) {
              ctx.moveTo(x + offset, y);
            } else {
              ctx.lineTo(x + offset, y);
            }
          });
          ctx.closePath();
        }
      }
      ctx.fill("evenodd");
      ctx.stroke();
    }
  }
  ctx.strokeStyle = "rgba(209,242,255,0.23)";
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  for (let n = 0; n < 24; n++) {
    ctx.moveTo((n * 2048) / 24, 0);
    ctx.lineTo((n * 2048) / 24, 1024);
    if (n < 12) {
      ctx.moveTo(0, (n * 1024) / 12);
      ctx.lineTo(2048, (n * 1024) / 12);
    }
  }
  ctx.stroke();
  const texture = new THREE.CanvasTexture(map);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function start(canvas) {
  const doc = canvas.ownerDocument;
  const win = doc.defaultView;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 0.01, 1000);
  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
  });
  renderer.setPixelRatio(Math.min(win.devicePixelRatio, 2));
  const root = new THREE.Group();
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  camera.position.set(2, 1.3, 4);
  const key = new THREE.DirectionalLight(0xfff8eb, 2.5);
  key.position.set(4, 7, 6);
  scene.add(root, key, new THREE.HemisphereLight(0xe5f4ff, 0xadafc3, 1.65));
  const animations = [];
  const animate = (fn) => animations.push(fn);
  let radius = 1;
  let earth = null;
  let fitted = false;
  let dirty = true;
  let distance = 4;
  function size() {
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    const fov = THREE.MathUtils.degToRad(camera.fov / 2);
    const previous = distance;
    distance =
      (1.09 * radius) /
      Math.sin(Math.min(fov, Math.atan(Math.tan(fov) * camera.aspect)));
    if (fitted) {
      camera.position
        .sub(controls.target)
        .multiplyScalar(distance / previous)
        .add(controls.target);
    }
    camera.updateProjectionMatrix();
    dirty = true;
  }
  size();
  new win.ResizeObserver(size).observe(canvas);
  function fit() {
    const bounds = new THREE.Box3().setFromObject(root);
    if (bounds.isEmpty()) {
      return;
    }
    const sphere = bounds.getBoundingSphere(new THREE.Sphere());
    radius =
      root.children.length === 1 && root.children[0] === earth
        ? 1.012
        : Math.max(0.001, sphere.radius);
    fitted = false;
    size();
    controls.target.copy(sphere.center);
    camera.near = radius / 500;
    camera.far = radius * 500;
    controls.minDistance = radius * 0.12;
    controls.maxDistance = distance * 9;
    const pose = win.__rwPose;
    if (pose && pose.length === 3) {
      camera.position.fromArray(pose).multiplyScalar(distance);
    } else {
      camera.position.setLength(distance);
    }
    camera.position.add(controls.target);
    camera.updateProjectionMatrix();
    controls.update();
    fitted = true;
    dirty = true;
  }
  function makeEarth({ equator = false, spin = 0.055 } = {}) {
    doc.body.style.background =
      "radial-gradient(ellipse at 50% 40%, #143353 0%, #081528 65%, #030c19 100%)";
    const globe = new THREE.Group();
    const sphere = new THREE.SphereGeometry(1, 96, 64);
    const planet = new THREE.Mesh(
      sphere,
      new THREE.MeshPhongMaterial({
        map: earthTexture(doc),
        specular: 0x23405f,
        shininess: 18,
      }),
    );
    globe.add(planet);
    const air = new THREE.Mesh(
      sphere,
      new THREE.ShaderMaterial({
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        vertexShader:
          "varying float rim; void main(){ vec4 p = modelViewMatrix * vec4(position,1.); rim=pow(1.-max(0.,dot(normalize(normalMatrix*normal),normalize(-p.xyz))),3.); gl_Position=projectionMatrix*p; }",
        fragmentShader:
          "varying float rim; void main(){ gl_FragColor=vec4(.15,.65,1.,rim*.92); }",
      }),
    );
    air.scale.setScalar(1.007);
    globe.add(air);
    if (equator) {
      const line = new THREE.Mesh(
        new THREE.TorusGeometry(1.008, 0.007, 8, 150),
        new THREE.MeshBasicMaterial({ color: 0xffbc4e }),
      );
      line.rotation.x = Math.PI / 2;
      globe.add(line);
    }
    globe.rotation.y = -Math.PI * 0.98;
    earth = globe;
    root.add(globe);
    camera.position.set(0, 0.41, 1);
    key.position.set(-4, 4, 6);
    // The analytic sphere fits more closely than the bounding box corners.
    const points = [];
    for (let i = 0; i < 420; i++) {
      const u = (2 * i + 1) / 420 - 1;
      const a = i * 2.39996;
      const r = Math.sqrt(1 - u * u);
      points.push(8 * r * Math.cos(a), 8 * u, 8 * r * Math.sin(a));
    }
    const stars = new THREE.BufferGeometry();
    stars.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
    scene.add(
      new THREE.Points(
        stars,
        new THREE.PointsMaterial({
          color: 0xbad7f3,
          size: 0.016,
          opacity: 0.65,
          transparent: true,
        }),
      ),
    );
    if (
      spin &&
      !win.matchMedia("(prefers-reduced-motion: reduce)").matches &&
      !win.__rwPose
    ) {
      controls.autoRotate = true;
      controls.autoRotateSpeed = (spin * 30) / Math.PI;
      controls.addEventListener("start", () => {
        controls.autoRotate = false;
      });
    }
    return globe;
  }
  async function loadModel(bytes) {
    const manager = new THREE.LoadingManager();
    manager.setURLModifier((url) => {
      if (!url.startsWith("blob:") && !url.startsWith("data:")) {
        throw new Error("请使用内嵌所有资源的 GLB 模型");
      }
      return url;
    });
    const model = await new GLTFLoader(manager).parseAsync(bytes, "");
    root.add(model.scene);
    if (model.animations.length) {
      const mixer = new THREE.AnimationMixer(model.scene);
      mixer.clipAction(model.animations[0]).play();
      animate((t, dt) => mixer.update(dt));
    }
    fit();
  }
  controls.addEventListener("change", () => {
    dirty = true;
  });
  controls.addEventListener("end", () => {
    win.setTimeout(() => {
      const pose = camera.position
        .clone()
        .sub(controls.target)
        .divideScalar(distance)
        .toArray();
      win.parent.postMessage({ rewire: "pose", pose }, "*");
    }, 280);
  });
  let last = 0;
  function render(ms) {
    const dt = Math.min(0.1, (ms - last) / 1000);
    last = ms;
    if (!doc.hidden) {
      controls.update(dt);
      for (const tick of animations) {
        tick(ms / 1000, dt);
      }
      if (dirty || animations.length) {
        renderer.render(scene, camera);
        dirty = false;
      }
    }
    win.requestAnimationFrame(render);
  }
  win.requestAnimationFrame(render);
  win.__rwViewer = {
    THREE,
    root,
    scene,
    controls,
    camera,
    renderer,
    animate,
    makeEarth,
    loadModel,
    fit,
  };
}

start(document.getElementById("rw-view"));
