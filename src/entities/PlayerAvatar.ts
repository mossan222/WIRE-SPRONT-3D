import * as THREE from 'three';
import { PHYSICS_CONFIG } from '../config/physicsConfig';
import type { SweetSpotTier } from '../physics/SwingPhysics';

const TRAIL_SEGMENTS = 28;

/**
 * プレイヤーの3Dサイバーランナー機体・姿勢制御・速度連動リボントレイル・衝撃波リングを描画するクラス
 */
export class PlayerAvatar {
  public readonly group = new THREE.Group();

  private readonly bodyGroup = new THREE.Group();
  private readonly leftWing: THREE.Mesh;
  private readonly rightWing: THREE.Mesh;
  private readonly thrusterMat: THREE.MeshBasicMaterial;

  // トレイル（左右2本のリボンライン）
  private readonly trailPointsLeft: THREE.Vector3[] = [];
  private readonly trailPointsRight: THREE.Vector3[] = [];
  private readonly trailGeoLeft: THREE.BufferGeometry;
  private readonly trailGeoRight: THREE.BufferGeometry;
  private readonly trailMat: THREE.LineBasicMaterial;
  private readonly trailLineLeft: THREE.Line;
  private readonly trailLineRight: THREE.Line;

  // PERFECT RELEASE 衝撃波リング
  private readonly shockwaveMesh: THREE.Mesh;
  private readonly shockwaveMat: THREE.MeshBasicMaterial;
  private shockwaveLife = 0;

  private readonly targetQuat = new THREE.Quaternion();
  private readonly lookMatrix = new THREE.Matrix4();
  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private readonly forwardVec = new THREE.Vector3(0, 0, -1);
  private readonly leftTipWorld = new THREE.Vector3();
  private readonly rightTipWorld = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    // 機体プロシージャルメッシュ構成
    const hullMat = new THREE.MeshStandardMaterial({
      color: 0x16284c,
      metalness: 0.78,
      roughness: 0.22,
    });
    const visorMat = new THREE.MeshBasicMaterial({ color: 0x2df7ff });
    this.thrusterMat = new THREE.MeshBasicMaterial({ color: 0x2df7ff });

    // 流線型ボディコア
    const coreGeo = new THREE.ConeGeometry(0.62, 2.35, 6);
    coreGeo.rotateX(-Math.PI / 2);
    const coreMesh = new THREE.Mesh(coreGeo, hullMat);
    this.bodyGroup.add(coreMesh);

    // 発光バイザーライン
    const visorGeo = new THREE.BoxGeometry(0.64, 0.18, 0.85);
    const visorMesh = new THREE.Mesh(visorGeo, visorMat);
    visorMesh.position.set(0, 0.25, -0.35);
    this.bodyGroup.add(visorMesh);

    // 左右ブレードウィング
    const wingGeo = new THREE.BoxGeometry(1.45, 0.08, 0.72);
    const wingMat = new THREE.MeshStandardMaterial({
      color: 0x1e386d,
      emissive: 0x0a4f78,
      emissiveIntensity: 0.8,
      metalness: 0.7,
      roughness: 0.25,
    });
    this.leftWing = new THREE.Mesh(wingGeo, wingMat);
    this.leftWing.position.set(-0.92, 0.04, 0.22);
    this.leftWing.rotation.y = 0.28;
    this.bodyGroup.add(this.leftWing);

    this.rightWing = new THREE.Mesh(wingGeo, wingMat);
    this.rightWing.position.set(0.92, 0.04, 0.22);
    this.rightWing.rotation.y = -0.28;
    this.bodyGroup.add(this.rightWing);

    // 背部スラスターコア
    const thrusterGeo = new THREE.SphereGeometry(0.28, 10, 10);
    const thrusterMesh = new THREE.Mesh(thrusterGeo, this.thrusterMat);
    thrusterMesh.position.set(0, 0.05, 1.05);
    this.bodyGroup.add(thrusterMesh);

    this.group.add(this.bodyGroup);
    scene.add(this.group);

    // 左右トレイルバッファ初期化
    const posArrLeft = new Float32Array(TRAIL_SEGMENTS * 3);
    const posArrRight = new Float32Array(TRAIL_SEGMENTS * 3);
    this.trailGeoLeft = new THREE.BufferGeometry();
    this.trailGeoRight = new THREE.BufferGeometry();
    this.trailGeoLeft.setAttribute('position', new THREE.BufferAttribute(posArrLeft, 3));
    this.trailGeoRight.setAttribute('position', new THREE.BufferAttribute(posArrRight, 3));

    this.trailMat = new THREE.LineBasicMaterial({
      color: 0x28f2ff,
      transparent: true,
      opacity: 0.5,
    });
    this.trailLineLeft = new THREE.Line(this.trailGeoLeft, this.trailMat);
    this.trailLineRight = new THREE.Line(this.trailGeoRight, this.trailMat);
    this.trailLineLeft.frustumCulled = false;
    this.trailLineRight.frustumCulled = false;
    scene.add(this.trailLineLeft);
    scene.add(this.trailLineRight);

    for (let i = 0; i < TRAIL_SEGMENTS; i += 1) {
      this.trailPointsLeft.push(new THREE.Vector3());
      this.trailPointsRight.push(new THREE.Vector3());
    }

    // 衝撃波リング
    const shockGeo = new THREE.RingGeometry(0.8, 1.45, 32);
    this.shockwaveMat = new THREE.MeshBasicMaterial({
      color: 0xffd452,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.shockwaveMesh = new THREE.Mesh(shockGeo, this.shockwaveMat);
    this.shockwaveMesh.visible = false;
    scene.add(this.shockwaveMesh);
  }

  /**
   * PERFECT / GOOD RELEASE 時の3D衝撃波リングを発火させる
   */
  public triggerShockwave(position: THREE.Vector3, velocity: THREE.Vector3, isPerfect: boolean): void {
    this.shockwaveLife = 1.0;
    this.shockwaveMesh.visible = true;
    this.shockwaveMesh.position.copy(position);
    this.shockwaveMesh.scale.setScalar(1);
    this.shockwaveMat.color.setHex(isPerfect ? 0xffd452 : 0x35ff9f);
    this.shockwaveMat.opacity = 0.95;

    if (velocity.lengthSq() > 1) {
      const dir = velocity.clone().normalize();
      const target = position.clone().add(dir);
      this.shockwaveMesh.lookAt(target);
    }
  }

  /**
   * トレイル履歴を即座に現在位置へリセットする（リトライ時用）
   */
  public resetTrail(position: THREE.Vector3): void {
    for (let i = 0; i < TRAIL_SEGMENTS; i += 1) {
      this.trailPointsLeft[i].copy(position);
      this.trailPointsRight[i].copy(position);
    }
    this.writeTrailAttributes();
    this.shockwaveLife = 0;
    this.shockwaveMesh.visible = false;
  }

  /**
   * 機体の位置・姿勢・ウィング展開・トレイルを毎フレーム更新する
   */
  public update(
    dt: number,
    position: THREE.Vector3,
    velocity: THREE.Vector3,
    cameraForward: THREE.Vector3,
    sweetSpot: SweetSpotTier,
    wireActive: boolean
  ): void {
    this.group.position.copy(position);

    const speed = velocity.length();
    if (speed > 2.5) {
      this.forwardVec.copy(velocity).divideScalar(speed);
    } else {
      this.forwardVec.set(cameraForward.x, 0, cameraForward.z);
      if (this.forwardVec.lengthSq() < 1e-4) this.forwardVec.set(0, 0, -1);
      this.forwardVec.normalize();
    }

    // 進行方向へ向く回転を滑らかに補間
    const targetLook = position.clone().add(this.forwardVec);
    this.lookMatrix.lookAt(position, targetLook, this.worldUp);
    this.targetQuat.setFromRotationMatrix(this.lookMatrix);
    this.bodyGroup.quaternion.slerp(this.targetQuat, Math.min(1, dt * 14));

    // スピードに応じてウィングと発光色を変化
    const speedRatio = THREE.MathUtils.clamp(speed / (PHYSICS_CONFIG.MAX_SPEED * 0.75), 0, 1);
    const wingSweep = 0.25 + speedRatio * 0.42;
    this.leftWing.rotation.y = wingSweep;
    this.rightWing.rotation.y = -wingSweep;

    if (wireActive && sweetSpot === 'perfect') {
      this.thrusterMat.color.setHex(0xffd452);
      this.trailMat.color.setHex(0xffd452);
    } else if (wireActive && sweetSpot === 'good') {
      this.thrusterMat.color.setHex(0x35ff9f);
      this.trailMat.color.setHex(0x35ff9f);
    } else if (speedRatio > 0.68) {
      this.thrusterMat.color.setHex(0xff52c8);
      this.trailMat.color.setHex(0xff52c8);
    } else {
      this.thrusterMat.color.setHex(0x28f2ff);
      this.trailMat.color.setHex(0x28f2ff);
    }
    this.trailMat.opacity = THREE.MathUtils.clamp(0.18 + speedRatio * 0.75, 0.15, 0.92);

    // ウィング先端のワールド座標を計算してトレイル更新
    this.leftTipWorld.set(-1.35, 0.04, 0.45).applyMatrix4(this.bodyGroup.matrixWorld);
    this.rightTipWorld.set(1.35, 0.04, 0.45).applyMatrix4(this.bodyGroup.matrixWorld);

    for (let i = TRAIL_SEGMENTS - 1; i > 0; i -= 1) {
      this.trailPointsLeft[i].copy(this.trailPointsLeft[i - 1]);
      this.trailPointsRight[i].copy(this.trailPointsRight[i - 1]);
    }
    this.trailPointsLeft[0].copy(this.leftTipWorld);
    this.trailPointsRight[0].copy(this.rightTipWorld);
    this.writeTrailAttributes();

    // 衝撃波アニメーション
    if (this.shockwaveLife > 0) {
      this.shockwaveLife = Math.max(0, this.shockwaveLife - dt * 2.7);
      const progress = 1 - this.shockwaveLife;
      this.shockwaveMesh.scale.setScalar(1 + progress * 15);
      this.shockwaveMat.opacity = this.shockwaveLife * 0.9;
      if (this.shockwaveLife <= 0) {
        this.shockwaveMesh.visible = false;
      }
    }
  }

  private writeTrailAttributes(): void {
    const attrL = this.trailGeoLeft.getAttribute('position') as THREE.BufferAttribute;
    const attrR = this.trailGeoRight.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < TRAIL_SEGMENTS; i += 1) {
      const pL = this.trailPointsLeft[i];
      const pR = this.trailPointsRight[i];
      attrL.setXYZ(i, pL.x, pL.y, pL.z);
      attrR.setXYZ(i, pR.x, pR.y, pR.z);
    }
    attrL.needsUpdate = true;
    attrR.needsUpdate = true;
  }
}
