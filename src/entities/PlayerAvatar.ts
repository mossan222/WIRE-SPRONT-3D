import * as THREE from 'three';
import { PHYSICS_CONFIG } from '../config/physicsConfig';
import type { SweetSpotTier } from '../physics/SwingPhysics';

const TRAIL_SEGMENTS = 26;
const SPARK_COUNT = 72;

interface SparkParticle {
  active: boolean;
  life: number;
  maxLife: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  scale: number;
}

/**
 * プレイヤーのローポリキャラクター（赤ヘルメット＋白スーツ＋ツインジェットパック）
 * およびバンク角制御・炎・リボン光トレイル・火花パーティクル・衝撃波リングを描画するクラス
 */
export class PlayerAvatar {
  public readonly group = new THREE.Group();

  private readonly bodyGroup = new THREE.Group();
  private readonly poseGroup = new THREE.Group();

  private readonly leftArmPivot = new THREE.Group();
  private readonly rightArmPivot = new THREE.Group();
  private readonly leftLegPivot = new THREE.Group();
  private readonly rightLegPivot = new THREE.Group();

  private readonly flameLeft: THREE.Mesh;
  private readonly flameRight: THREE.Mesh;
  private readonly flameMat: THREE.MeshBasicMaterial;
  private readonly nozzleLeftAnchor = new THREE.Object3D();
  private readonly nozzleRightAnchor = new THREE.Object3D();
  private readonly wireHandAnchor = new THREE.Object3D();

  // ツインジェットパックからのリボン光トレイル（2本の三角形ストリップメッシュ）
  private readonly trailPointsLeft: THREE.Vector3[] = [];
  private readonly trailPointsRight: THREE.Vector3[] = [];
  private readonly trailGeoLeft: THREE.BufferGeometry;
  private readonly trailGeoRight: THREE.BufferGeometry;
  private readonly trailMat: THREE.MeshBasicMaterial;
  private readonly trailMeshLeft: THREE.Mesh;
  private readonly trailMeshRight: THREE.Mesh;

  // 火花パーティクルプール（InstancedMesh）
  private readonly sparks: SparkParticle[] = [];
  private readonly sparkInst: THREE.InstancedMesh;
  private readonly sparkDummy = new THREE.Object3D();
  private sparkSpawnCursor = 0;
  private sparkEmitAccum = 0;

  // PERFECT RELEASE 衝撃波リング
  private readonly shockwaveMesh: THREE.Mesh;
  private readonly shockwaveMat: THREE.MeshBasicMaterial;
  private shockwaveLife = 0;

  private currentBankRad = 0;
  private currentPitchRad = 0;
  private elapsedTime = 0;

  private readonly targetQuat = new THREE.Quaternion();
  private readonly lookMatrix = new THREE.Matrix4();
  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private readonly forwardVec = new THREE.Vector3(0, 0, -1);
  private readonly rightVec = new THREE.Vector3(1, 0, 0);
  private readonly camRightVec = new THREE.Vector3(1, 0, 0);
  private readonly lookTargetVec = new THREE.Vector3();
  private readonly nozzleWorldLeft = new THREE.Vector3();
  private readonly nozzleWorldRight = new THREE.Vector3();
  private readonly ribbonSide = new THREE.Vector3();
  private readonly ribbonTangent = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    const suitMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.78,
      metalness: 0.08,
      flatShading: true,
    });
    const redMat = new THREE.MeshStandardMaterial({
      color: 0xe63946,
      roughness: 0.68,
      metalness: 0.12,
      flatShading: true,
    });
    const visorMat = new THREE.MeshStandardMaterial({
      color: 0x1b2a4a,
      roughness: 0.25,
      metalness: 0.45,
      flatShading: true,
    });
    const accentCyanMat = new THREE.MeshStandardMaterial({
      color: 0x00b4d8,
      roughness: 0.55,
      flatShading: true,
    });
    const packMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.52,
      metalness: 0.35,
      flatShading: true,
    });
    const nozzleMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.6,
      metalness: 0.4,
      flatShading: true,
    });

    // 1. 赤いヘルメット頭部＋バイザー
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 0.72, -0.04);

    const helmetGeo = new THREE.IcosahedronGeometry(0.42, 1);
    const helmetMesh = new THREE.Mesh(helmetGeo, redMat);
    helmetMesh.castShadow = true;
    headGroup.add(helmetMesh);

    const visorGeo = new THREE.BoxGeometry(0.56, 0.22, 0.36);
    const visorMesh = new THREE.Mesh(visorGeo, visorMat);
    visorMesh.position.set(0, 0.02, -0.24);
    headGroup.add(visorMesh);

    const earGeo = new THREE.BoxGeometry(0.92, 0.16, 0.18);
    const earMesh = new THREE.Mesh(earGeo, suitMat);
    earMesh.position.set(0, 0.02, 0.02);
    headGroup.add(earMesh);

    this.poseGroup.add(headGroup);

    // 2. 白いスーツ胴体＋胸部ライン
    const torsoGeo = new THREE.BoxGeometry(0.76, 0.86, 0.44);
    const torsoMesh = new THREE.Mesh(torsoGeo, suitMat);
    torsoMesh.position.set(0, 0.02, 0);
    torsoMesh.castShadow = true;
    this.poseGroup.add(torsoMesh);

    const chestStripeGeo = new THREE.BoxGeometry(0.78, 0.18, 0.46);
    const chestStripe = new THREE.Mesh(chestStripeGeo, accentCyanMat);
    chestStripe.position.set(0, 0.18, 0);
    this.poseGroup.add(chestStripe);

    const beltGeo = new THREE.BoxGeometry(0.78, 0.12, 0.46);
    const beltMesh = new THREE.Mesh(beltGeo, redMat);
    beltMesh.position.set(0, -0.34, 0);
    this.poseGroup.add(beltMesh);

    // 3. 左右の腕（肩ピボット）
    const armGeo = new THREE.BoxGeometry(0.22, 0.68, 0.22);
    const gloveGeo = new THREE.BoxGeometry(0.24, 0.22, 0.24);

    const buildArm = (pivot: THREE.Group, xPos: number): void => {
      pivot.position.set(xPos, 0.34, 0);
      const armMesh = new THREE.Mesh(armGeo, suitMat);
      armMesh.position.set(0, -0.3, 0);
      armMesh.castShadow = true;
      pivot.add(armMesh);

      const gloveMesh = new THREE.Mesh(gloveGeo, redMat);
      gloveMesh.position.set(0, -0.64, 0);
      gloveMesh.castShadow = true;
      pivot.add(gloveMesh);
      this.poseGroup.add(pivot);
    };
    buildArm(this.leftArmPivot, -0.52);
    buildArm(this.rightArmPivot, 0.52);
    this.wireHandAnchor.position.set(0, -0.68, -0.14);
    this.rightArmPivot.add(this.wireHandAnchor);

    // 4. 左右の脚（股関節ピボット）
    const legGeo = new THREE.BoxGeometry(0.26, 0.66, 0.26);
    const bootGeo = new THREE.BoxGeometry(0.28, 0.24, 0.34);

    const buildLeg = (pivot: THREE.Group, xPos: number): void => {
      pivot.position.set(xPos, -0.4, 0);
      const legMesh = new THREE.Mesh(legGeo, suitMat);
      legMesh.position.set(0, -0.32, 0);
      legMesh.castShadow = true;
      pivot.add(legMesh);

      const bootMesh = new THREE.Mesh(bootGeo, redMat);
      bootMesh.position.set(0, -0.68, -0.04);
      bootMesh.castShadow = true;
      pivot.add(bootMesh);
      this.poseGroup.add(pivot);
    };
    buildLeg(this.leftLegPivot, -0.2);
    buildLeg(this.rightLegPivot, 0.2);

    // 5. 背中のツインジェットパック＆発光炎コーン
    const packGroup = new THREE.Group();
    packGroup.position.set(0, 0.08, 0.34);

    const bridgeGeo = new THREE.BoxGeometry(0.56, 0.36, 0.18);
    const bridgeMesh = new THREE.Mesh(bridgeGeo, packMat);
    packGroup.add(bridgeMesh);

    const tankGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.72, 7);
    const nozzleGeo = new THREE.CylinderGeometry(0.11, 0.16, 0.2, 7);
    const flameGeo = new THREE.ConeGeometry(0.16, 0.95, 6);
    flameGeo.rotateX(Math.PI / 2); // 先端を +Z（後方）に向ける

    this.flameMat = new THREE.MeshBasicMaterial({
      color: 0xff9f1c,
      transparent: true,
      opacity: 0.92,
    });

    const addThruster = (xPos: number, anchor: THREE.Object3D): THREE.Mesh => {
      const tank = new THREE.Mesh(tankGeo, packMat);
      tank.position.set(xPos, 0.02, 0.06);
      tank.castShadow = true;
      packGroup.add(tank);

      const nozzle = new THREE.Mesh(nozzleGeo, nozzleMat);
      nozzle.position.set(xPos, -0.38, 0.1);
      nozzle.rotation.x = 0.28;
      packGroup.add(nozzle);

      anchor.position.set(xPos, -0.46, 0.16);
      packGroup.add(anchor);

      const flame = new THREE.Mesh(flameGeo, this.flameMat);
      flame.position.set(xPos, -0.46, 0.58);
      flame.rotation.x = 0.22;
      packGroup.add(flame);
      return flame;
    };

    this.flameLeft = addThruster(-0.22, this.nozzleLeftAnchor);
    this.flameRight = addThruster(0.22, this.nozzleRightAnchor);
    this.poseGroup.add(packGroup);

    this.bodyGroup.add(this.poseGroup);
    this.group.add(this.bodyGroup);
    scene.add(this.group);

    // 6. リボントレイルメッシュ（各セグメント 2頂点 → 三角形ストリップ）
    const vertCount = TRAIL_SEGMENTS * 2;
    const indices: number[] = [];
    for (let i = 0; i < TRAIL_SEGMENTS - 1; i += 1) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }

    this.trailGeoLeft = new THREE.BufferGeometry();
    this.trailGeoRight = new THREE.BufferGeometry();
    this.trailGeoLeft.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(vertCount * 3), 3)
    );
    this.trailGeoRight.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(vertCount * 3), 3)
    );
    this.trailGeoLeft.setIndex(indices);
    this.trailGeoRight.setIndex(indices);

    this.trailMat = new THREE.MeshBasicMaterial({
      color: 0x38e8ff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
    });
    this.trailMeshLeft = new THREE.Mesh(this.trailGeoLeft, this.trailMat);
    this.trailMeshRight = new THREE.Mesh(this.trailGeoRight, this.trailMat);
    this.trailMeshLeft.frustumCulled = false;
    this.trailMeshRight.frustumCulled = false;
    scene.add(this.trailMeshLeft);
    scene.add(this.trailMeshRight);

    for (let i = 0; i < TRAIL_SEGMENTS; i += 1) {
      this.trailPointsLeft.push(new THREE.Vector3());
      this.trailPointsRight.push(new THREE.Vector3());
    }

    // 7. 火花パーティクルプール（InstancedMesh）
    const sparkGeo = new THREE.OctahedronGeometry(0.18, 0);
    const sparkMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.sparkInst = new THREE.InstancedMesh(sparkGeo, sparkMat, SPARK_COUNT);
    this.sparkInst.frustumCulled = false;
    for (let i = 0; i < SPARK_COUNT; i += 1) {
      this.sparks.push({
        active: false,
        life: 0,
        maxLife: 0.4,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        scale: 0,
      });
      this.sparkDummy.scale.setScalar(0);
      this.sparkDummy.updateMatrix();
      this.sparkInst.setMatrixAt(i, this.sparkDummy.matrix);
      this.sparkInst.setColorAt(i, new THREE.Color(0xffb703));
    }
    this.sparkInst.instanceMatrix.needsUpdate = true;
    if (this.sparkInst.instanceColor) this.sparkInst.instanceColor.needsUpdate = true;
    scene.add(this.sparkInst);

    // 8. 衝撃波リング
    const shockGeo = new THREE.RingGeometry(0.85, 1.55, 32);
    this.shockwaveMat = new THREE.MeshBasicMaterial({
      color: 0xffc82c,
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
   * ワイヤー射出元となるプレイヤー右手付近のワールド座標を out に格納して返す
   */
  public getWireOriginWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    this.group.updateMatrixWorld(true);
    return this.wireHandAnchor.getWorldPosition(out);
  }

  /**
   * PERFECT / GOOD RELEASE 時の3D衝撃波リング＋火花バーストを発火させる
   */
  public triggerShockwave(
    position: THREE.Vector3,
    velocity: THREE.Vector3,
    isPerfect: boolean
  ): void {
    this.shockwaveLife = 1.0;
    this.shockwaveMesh.visible = true;
    this.shockwaveMesh.position.copy(position);
    this.shockwaveMesh.scale.setScalar(1);
    this.shockwaveMat.color.setHex(isPerfect ? 0xffc82c : 0x20e38c);
    this.shockwaveMat.opacity = 0.95;

    if (velocity.lengthSq() > 1) {
      const dir = velocity.clone().normalize();
      this.lookTargetVec.copy(position).add(dir);
      this.shockwaveMesh.lookAt(this.lookTargetVec);
    }

    // 火花バースト
    const burstCount = isPerfect ? 24 : 14;
    const burstColor = isPerfect ? 0xffd452 : 0x38e8ff;
    for (let i = 0; i < burstCount; i += 1) {
      this.spawnSpark(position, velocity, burstColor, 1.6);
    }
  }

  /**
   * トレイル履歴とパーティクルを即座に現在位置へリセットする（リトライ時用）
   */
  public resetTrail(position: THREE.Vector3): void {
    for (let i = 0; i < TRAIL_SEGMENTS; i += 1) {
      this.trailPointsLeft[i].copy(position);
      this.trailPointsRight[i].copy(position);
    }
    this.writeTrailAttributes(0.2);
    this.shockwaveLife = 0;
    this.shockwaveMesh.visible = false;

    for (let i = 0; i < SPARK_COUNT; i += 1) {
      this.sparks[i].active = false;
      this.sparkDummy.scale.setScalar(0);
      this.sparkDummy.updateMatrix();
      this.sparkInst.setMatrixAt(i, this.sparkDummy.matrix);
    }
    this.sparkInst.instanceMatrix.needsUpdate = true;
  }

  /**
   * キャラクターの位置・姿勢（遠心力バンク角）・手足ポーズ・炎・リボントレイル・火花を更新する
   */
  public update(
    dt: number,
    position: THREE.Vector3,
    velocity: THREE.Vector3,
    cameraForward: THREE.Vector3,
    sweetSpot: SweetSpotTier,
    wireActive: boolean,
    lateralAccel?: THREE.Vector3
  ): void {
    this.elapsedTime += dt;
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
    this.lookTargetVec.copy(position).add(this.forwardVec);
    this.lookMatrix.lookAt(position, this.lookTargetVec, this.worldUp);
    this.targetQuat.setFromRotationMatrix(this.lookMatrix);
    this.bodyGroup.quaternion.slerp(this.targetQuat, Math.min(1, dt * 14));

    // 遠心力・横加速度に応じたダイナミックなバンク角（最大 ±38°）
    this.rightVec.crossVectors(this.forwardVec, this.worldUp);
    if (this.rightVec.lengthSq() < 1e-4) {
      this.rightVec.set(1, 0, 0);
    } else {
      this.rightVec.normalize();
    }

    let sideAccel = 0;
    if (lateralAccel) {
      sideAccel = lateralAccel.dot(this.rightVec);
    }
    const maxBankRad = THREE.MathUtils.degToRad(38);
    const desiredBank = THREE.MathUtils.clamp(-sideAccel * 0.011, -maxBankRad, maxBankRad);
    this.currentBankRad = THREE.MathUtils.lerp(
      this.currentBankRad,
      desiredBank,
      Math.min(1, dt * 9)
    );

    const speedRatio = THREE.MathUtils.clamp(speed / (PHYSICS_CONFIG.MAX_SPEED * 0.75), 0, 1);
    const desiredPitch = -0.18 - speedRatio * 0.48 - (wireActive ? 0.14 : 0);
    this.currentPitchRad = THREE.MathUtils.lerp(
      this.currentPitchRad,
      desiredPitch,
      Math.min(1, dt * 10)
    );

    this.poseGroup.rotation.set(this.currentPitchRad, 0, this.currentBankRad);

    // スピード・スイング状態に応じた手足ポーズ
    if (wireActive) {
      this.leftArmPivot.rotation.set(-2.2, 0, 0.25);
      this.rightArmPivot.rotation.set(-2.2, 0, -0.25);
      this.leftLegPivot.rotation.set(0.55, 0, 0.08);
      this.rightLegPivot.rotation.set(0.25, 0, -0.08);
    } else if (speed > 14) {
      this.leftArmPivot.rotation.set(0.55 + speedRatio * 0.5, 0, 0.35);
      this.rightArmPivot.rotation.set(0.55 + speedRatio * 0.5, 0, -0.35);
      this.leftLegPivot.rotation.set(0.35 + Math.sin(this.elapsedTime * 8) * 0.12, 0, 0.06);
      this.rightLegPivot.rotation.set(0.35 - Math.sin(this.elapsedTime * 8) * 0.12, 0, -0.06);
    } else {
      const idleSwing = Math.sin(this.elapsedTime * 4) * 0.08;
      this.leftArmPivot.rotation.set(idleSwing, 0, 0.15);
      this.rightArmPivot.rotation.set(-idleSwing, 0, -0.15);
      this.leftLegPivot.rotation.set(-idleSwing, 0, 0.04);
      this.rightLegPivot.rotation.set(idleSwing, 0, -0.04);
    }

    // ジェットパック炎サイズとカラー更新
    const flicker = 0.85 + Math.sin(this.elapsedTime * 48) * 0.18;
    const flameLen = (0.35 + speedRatio * 1.45 + (wireActive ? 0.3 : 0)) * flicker;
    const flameRad = 0.75 + speedRatio * 0.55;
    this.flameLeft.scale.set(flameRad, flameRad, flameLen);
    this.flameRight.scale.set(flameRad, flameRad, flameLen);

    if (wireActive && sweetSpot === 'perfect') {
      this.flameMat.color.setHex(0xffd452);
      this.trailMat.color.setHex(0xffc82c);
    } else if (wireActive && sweetSpot === 'good') {
      this.flameMat.color.setHex(0x35ff9f);
      this.trailMat.color.setHex(0x20e38c);
    } else if (speedRatio > 0.62) {
      this.flameMat.color.setHex(0xff6b2b);
      this.trailMat.color.setHex(0xff7b29);
    } else {
      this.flameMat.color.setHex(0xff9f1c);
      this.trailMat.color.setHex(0x00d4ff);
    }
    this.trailMat.opacity = THREE.MathUtils.clamp(0.18 + speedRatio * 0.62, 0.14, 0.82);

    // ワールド行列確定後に左右ノズルの座標を取得してリボン＆火花を更新
    this.group.updateMatrixWorld(true);
    this.nozzleLeftAnchor.getWorldPosition(this.nozzleWorldLeft);
    this.nozzleRightAnchor.getWorldPosition(this.nozzleWorldRight);

    for (let i = TRAIL_SEGMENTS - 1; i > 0; i -= 1) {
      this.trailPointsLeft[i].copy(this.trailPointsLeft[i - 1]);
      this.trailPointsRight[i].copy(this.trailPointsRight[i - 1]);
    }
    this.trailPointsLeft[0].copy(this.nozzleWorldLeft);
    this.trailPointsRight[0].copy(this.nozzleWorldRight);

    this.camRightVec.crossVectors(cameraForward, this.worldUp);
    if (this.camRightVec.lengthSq() < 1e-4) {
      this.camRightVec.set(1, 0, 0);
    } else {
      this.camRightVec.normalize();
    }
    this.writeTrailAttributes(0.16 + speedRatio * 0.22);

    // 高速・スイング中の火花パーティクル放出
    if (speed > 28 || wireActive) {
      const emitRate = (wireActive ? 36 : 16) + speedRatio * 55;
      this.sparkEmitAccum += dt * emitRate;
      const sparkColor =
        wireActive && sweetSpot === 'perfect'
          ? 0xffd452
          : speedRatio > 0.65
            ? 0xff7b29
            : 0xffb703;
      while (this.sparkEmitAccum >= 1) {
        this.sparkEmitAccum -= 1;
        const origin =
          this.sparkSpawnCursor % 2 === 0 ? this.nozzleWorldLeft : this.nozzleWorldRight;
        this.spawnSpark(origin, velocity, sparkColor, 0.9);
      }
    }
    this.updateSparks(dt);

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

  private spawnSpark(
    origin: THREE.Vector3,
    playerVel: THREE.Vector3,
    colorHex: number,
    intensity: number
  ): void {
    const idx = this.sparkSpawnCursor;
    this.sparkSpawnCursor = (this.sparkSpawnCursor + 1) % SPARK_COUNT;
    const p = this.sparks[idx];
    p.active = true;
    p.maxLife = (0.28 + Math.random() * 0.28) * intensity;
    p.life = p.maxLife;
    p.scale = (0.75 + Math.random() * 0.75) * intensity;
    p.pos.set(
      origin.x + (Math.random() - 0.5) * 0.35,
      origin.y + (Math.random() - 0.5) * 0.35,
      origin.z + (Math.random() - 0.5) * 0.35
    );
    p.vel.set(
      playerVel.x * 0.15 + (Math.random() - 0.5) * 14,
      playerVel.y * 0.15 + (Math.random() - 0.3) * 10,
      playerVel.z * 0.15 + (Math.random() - 0.5) * 14
    );
    this.sparkInst.setColorAt(idx, new THREE.Color(colorHex));
    if (this.sparkInst.instanceColor) this.sparkInst.instanceColor.needsUpdate = true;
  }

  private updateSparks(dt: number): void {
    for (let i = 0; i < SPARK_COUNT; i += 1) {
      const p = this.sparks[i];
      if (!p.active) continue;

      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        this.sparkDummy.scale.setScalar(0);
        this.sparkDummy.updateMatrix();
        this.sparkInst.setMatrixAt(i, this.sparkDummy.matrix);
        continue;
      }

      p.vel.y -= 18 * dt;
      p.pos.addScaledVector(p.vel, dt);
      const t = p.life / p.maxLife;

      this.sparkDummy.position.copy(p.pos);
      this.sparkDummy.rotation.set(this.elapsedTime * 8 + i, this.elapsedTime * 6, 0);
      this.sparkDummy.scale.setScalar(p.scale * t);
      this.sparkDummy.updateMatrix();
      this.sparkInst.setMatrixAt(i, this.sparkDummy.matrix);
    }
    this.sparkInst.instanceMatrix.needsUpdate = true;
  }

  private writeTrailAttributes(halfWidth: number): void {
    const writeRibbon = (
      points: readonly THREE.Vector3[],
      geo: THREE.BufferGeometry
    ): void => {
      const attr = geo.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < TRAIL_SEGMENTS; i += 1) {
        const p = points[i];
        const taper = (1 - i / (TRAIL_SEGMENTS - 1)) * halfWidth;

        if (i < TRAIL_SEGMENTS - 1) {
          this.ribbonTangent.subVectors(p, points[i + 1]);
        } else {
          this.ribbonTangent.subVectors(points[i - 1], p);
        }
        if (this.ribbonTangent.lengthSq() > 1e-6) {
          this.ribbonSide.crossVectors(this.ribbonTangent, this.worldUp);
          if (this.ribbonSide.lengthSq() < 1e-6) {
            this.ribbonSide.copy(this.camRightVec);
          } else {
            this.ribbonSide.normalize();
          }
        } else {
          this.ribbonSide.copy(this.camRightVec);
        }

        const vIdx = i * 2;
        attr.setXYZ(
          vIdx,
          p.x - this.ribbonSide.x * taper,
          p.y - this.ribbonSide.y * taper,
          p.z - this.ribbonSide.z * taper
        );
        attr.setXYZ(
          vIdx + 1,
          p.x + this.ribbonSide.x * taper,
          p.y + this.ribbonSide.y * taper,
          p.z + this.ribbonSide.z * taper
        );
      }
      attr.needsUpdate = true;
    };

    writeRibbon(this.trailPointsLeft, this.trailGeoLeft);
    writeRibbon(this.trailPointsRight, this.trailGeoRight);
  }
}
