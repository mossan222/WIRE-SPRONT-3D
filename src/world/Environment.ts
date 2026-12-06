import * as THREE from 'three';

/**
 * 3Dオープンワールドのスカイドーム・ライティング・フォグ・無限グリッド海を管理するクラス
 */
export class WorldEnvironment {
  private readonly skyMesh: THREE.Mesh;
  private readonly gridPlane: THREE.Mesh;
  private readonly gridMaterial: THREE.ShaderMaterial;

  constructor(scene: THREE.Scene) {
    // 遠景を美しく溶け込ませる指数フォグ
    scene.fog = new THREE.FogExp2(0x071028, 0.00145);
    scene.background = new THREE.Color(0x050919);

    // グラデーションスカイドーム
    const skyGeo = new THREE.SphereGeometry(1600, 32, 20);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTopColor: { value: new THREE.Color(0x040717) },
        uMidColor: { value: new THREE.Color(0x0c1b44) },
        uHorizonColor: { value: new THREE.Color(0x16386b) },
        uBottomColor: { value: new THREE.Color(0x050918) },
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
        varying vec3 vWorldDir;
        void main() {
          float h = vWorldDir.y;
          vec3 col;
          if (h >= 0.0) {
            float t1 = smoothstep(0.0, 0.25, h);
            float t2 = smoothstep(0.25, 0.9, h);
            col = mix(uHorizonColor, uMidColor, t1);
            col = mix(col, uTopColor, t2);
          } else {
            col = mix(uHorizonColor, uBottomColor, smoothstep(0.0, -0.35, h));
          }
          // 遠いネオンの帯光
          float band = exp(-abs(h - 0.03) * 18.0) * 0.22;
          col += vec3(0.05, 0.72, 0.95) * band;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(skyGeo, skyMat);
    scene.add(this.skyMesh);

    // ライティング設定
    const hemiLight = new THREE.HemisphereLight(0x7cd6ff, 0x161233, 1.15);
    scene.add(hemiLight);

    const mainDirLight = new THREE.DirectionalLight(0xd9f4ff, 1.8);
    mainDirLight.position.set(160, 280, 120);
    scene.add(mainDirLight);

    const rimLight = new THREE.DirectionalLight(0xff4fc8, 0.65);
    rimLight.position.set(-180, 80, -220);
    scene.add(rimLight);

    // 奈落ライン下に広がる発光サイバーグリッド海（シェーダによる無限スクロール感）
    const gridGeo = new THREE.PlaneGeometry(3600, 3600, 1, 1);
    gridGeo.rotateX(-Math.PI / 2);

    this.gridMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uPlayerPos: { value: new THREE.Vector3() },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uPlayerPos;
        varying vec3 vWorldPos;

        float gridLine(vec2 coord, float scale, float width) {
          vec2 p = coord / scale;
          vec2 grid = abs(fract(p - 0.5) - 0.5) / fwidth(p);
          float line = min(grid.x, grid.y);
          return 1.0 - min(line / width, 1.0);
        }

        void main() {
          float gSmall = gridLine(vWorldPos.xz, 18.0, 1.2) * 0.28;
          float gLarge = gridLine(vWorldPos.xz, 90.0, 1.6) * 0.65;
          float dist = length(vWorldPos.xz - uPlayerPos.xz);
          float fade = exp(-dist * 0.0018);

          vec3 baseCol = vec3(0.015, 0.035, 0.09);
          vec3 cyanCol = vec3(0.08, 0.85, 1.0);
          vec3 magentaCol = vec3(0.95, 0.25, 0.78);

          float pulse = 0.85 + 0.15 * sin(uTime * 1.4 + dist * 0.02);
          vec3 col = baseCol + cyanCol * gSmall + mix(cyanCol, magentaCol, 0.35) * gLarge * pulse;
          float alpha = clamp((0.35 + gLarge * 0.6) * fade, 0.0, 0.92);
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });

    this.gridPlane = new THREE.Mesh(gridGeo, this.gridMaterial);
    this.gridPlane.position.y = -52;
    scene.add(this.gridPlane);
  }

  /**
   * プレイヤー位置に合わせてスカイドームとグリッドを追従更新する
   */
  public update(elapsedTime: number, playerPos: THREE.Vector3): void {
    this.skyMesh.position.copy(playerPos);
    this.gridPlane.position.x = playerPos.x;
    this.gridPlane.position.z = playerPos.z;
    this.gridMaterial.uniforms.uTime.value = elapsedTime;
    this.gridMaterial.uniforms.uPlayerPos.value.copy(playerPos);
  }
}
