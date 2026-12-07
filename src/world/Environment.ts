import * as THREE from 'three';

interface CloudPart {
  baseX: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  rotY: number;
  speed: number;
}

const CLOUD_WRAP_HALF = 1100;

/**
 * 爽やかな青空スカイドーム・太陽光（追従シャドウ）・照り返し光・フォグ・遠景地面・ローポリ雲を管理するクラス
 */
export class WorldEnvironment {
  private readonly skyMesh: THREE.Mesh;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly baseGround: THREE.Mesh;
  private readonly cloudInst: THREE.InstancedMesh;
  private readonly cloudParts: CloudPart[] = [];
  private readonly cloudDummy = new THREE.Object3D();

  constructor(scene: THREE.Scene) {
    // 空の地平線色に溶け込む爽やかなフォグ
    const horizonHex = 0xdaf0ff;
    scene.fog = new THREE.Fog(horizonHex, 260, 1250);
    scene.background = new THREE.Color(horizonHex);

    // 1. グラデーション青空スカイドーム + 太陽ハロー
    const sunDir = new THREE.Vector3(0.45, 0.72, 0.52).normalize();
    const skyGeo = new THREE.SphereGeometry(1800, 32, 20);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTopColor: { value: new THREE.Color(0x2b86f5) },
        uMidColor: { value: new THREE.Color(0x6fc6ff) },
        uHorizonColor: { value: new THREE.Color(horizonHex) },
        uBottomColor: { value: new THREE.Color(0xc4e2f2) },
        uSunDir: { value: sunDir },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldDir;
        void main() {
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uTopColor;
        uniform vec3 uMidColor;
        uniform vec3 uHorizonColor;
        uniform vec3 uBottomColor;
        uniform vec3 uSunDir;
        varying vec3 vWorldDir;

        void main() {
          vec3 dir = normalize(vWorldDir);
          float h = dir.y;
          vec3 col;
          if (h >= 0.0) {
            float t1 = smoothstep(0.0, 0.24, h);
            float t2 = smoothstep(0.24, 0.88, h);
            col = mix(uHorizonColor, uMidColor, t1);
            col = mix(col, uTopColor, t2);
          } else {
            col = mix(uHorizonColor, uBottomColor, smoothstep(0.0, -0.35, h));
          }

          // 太陽円盤＆柔らかな光輪
          float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
          float sunGlow = pow(sunDot, 16.0) * 0.28;
          float sunCore = smoothstep(0.9965, 0.9992, sunDot) * 0.85;
          col += vec3(1.0, 0.96, 0.84) * (sunGlow + sunCore);

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(skyGeo, skyMat);
    scene.add(this.skyMesh);

    // 2. 空と芝生の照り返しを再現する半球ライト
    const hemiLight = new THREE.HemisphereLight(0x9ee2ff, 0x77b863, 0.95);
    scene.add(hemiLight);

    // 3. 太陽光（追従シャドウカメラ付き）
    this.sunLight = new THREE.DirectionalLight(0xfff5e0, 1.85);
    this.sunLight.position.set(180, 260, 140);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.left = -170;
    this.sunLight.shadow.camera.right = 170;
    this.sunLight.shadow.camera.top = 170;
    this.sunLight.shadow.camera.bottom = -170;
    this.sunLight.shadow.camera.near = 20;
    this.sunLight.shadow.camera.far = 680;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.08;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    // 太陽反対側からの爽やかな補助フィルライト
    const fillLight = new THREE.DirectionalLight(0xb5dcff, 0.42);
    fillLight.position.set(-160, 120, -180);
    scene.add(fillLight);

    // 4. 街の外縁を自然に繋ぐ広大な芝生ベース平面
    const groundGeo = new THREE.PlaneGeometry(3600, 3600, 1, 1);
    groundGeo.rotateX(-Math.PI / 2);
    const groundMat = new THREE.MeshLambertMaterial({ color: 0x7bc96f });
    this.baseGround = new THREE.Mesh(groundGeo, groundMat);
    this.baseGround.position.y = -46.3;
    this.baseGround.receiveShadow = true;
    scene.add(this.baseGround);

    // 5. 上空を流れるローポリ雲（InstancedMesh）
    const clusterCount = 34;
    for (let c = 0; c < clusterCount; c += 1) {
      // 決定論的な配置（シード不要のゴールデンアングル分布）
      const t = (c + 0.5) / clusterCount;
      const angle = c * 2.3999632;
      const rad = 180 + Math.sqrt(t) * 920;
      const cx = Math.cos(angle) * rad;
      const cz = -180 + Math.sin(angle) * rad;
      const cy = 212 + (c % 5) * 16;
      const speed = 3.2 + (c % 4) * 1.1;
      const puffs = 3 + (c % 2);

      for (let p = 0; p < puffs; p += 1) {
        const offsetAngle = (p / puffs) * Math.PI * 2 + c * 0.7;
        const dist = p === 0 ? 0 : 12 + (p % 2) * 5;
        const baseScale = p === 0 ? 18 + (c % 4) * 3 : 12 + ((c + p) % 3) * 2.5;
        this.cloudParts.push({
          baseX: cx + Math.cos(offsetAngle) * dist,
          y: cy + (p === 0 ? 2 : -1.5),
          z: cz + Math.sin(offsetAngle) * dist * 0.7,
          sx: baseScale * 1.35,
          sy: baseScale * 0.62,
          sz: baseScale * 0.95,
          rotY: (c + p) * 0.6,
          speed,
        });
      }
    }

    const cloudGeo = new THREE.IcosahedronGeometry(1, 0);
    const cloudMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      flatShading: true,
    });
    this.cloudInst = new THREE.InstancedMesh(cloudGeo, cloudMat, this.cloudParts.length);
    this.cloudInst.frustumCulled = false;
    scene.add(this.cloudInst);
    this.updateClouds(0);
  }

  /**
   * プレイヤー／カメラ注視点に合わせてスカイドーム・追従シャドウカメラ・遠景地面・雲を更新する
   */
  public update(elapsedTime: number, focusPos: THREE.Vector3): void {
    this.skyMesh.position.copy(focusPos);
    this.baseGround.position.x = focusPos.x;
    this.baseGround.position.z = focusPos.z;

    // シャドウエッジのチラつき防止のため2m単位にスナップして追従
    const snapX = Math.round(focusPos.x / 2) * 2;
    const snapZ = Math.round(focusPos.z / 2) * 2;
    this.sunLight.target.position.set(snapX, -20, snapZ);
    this.sunLight.position.set(snapX + 180, 260, snapZ + 140);
    this.sunLight.target.updateMatrixWorld();

    this.updateClouds(elapsedTime);
  }

  private updateClouds(elapsedTime: number): void {
    const span = CLOUD_WRAP_HALF * 2;
    for (let i = 0; i < this.cloudParts.length; i += 1) {
      const p = this.cloudParts[i];
      const shifted = ((p.baseX + elapsedTime * p.speed + CLOUD_WRAP_HALF) % span + span) % span - CLOUD_WRAP_HALF;
      this.cloudDummy.position.set(shifted, p.y, p.z);
      this.cloudDummy.rotation.set(0, p.rotY, 0);
      this.cloudDummy.scale.set(p.sx, p.sy, p.sz);
      this.cloudDummy.updateMatrix();
      this.cloudInst.setMatrixAt(i, this.cloudDummy.matrix);
    }
    this.cloudInst.instanceMatrix.needsUpdate = true;
  }
}
