import * as THREE from 'three';
import { PHYSICS_CONFIG } from '../config/physicsConfig';
import type { CollisionGrid } from '../physics/CollisionGrid';

/**
 * 速度連動FOV・ロール・キック演出を備えたTPSビハインドカメラ
 */
export class ChaseCamera {
  public readonly camera: THREE.PerspectiveCamera;
  public yaw = 0;
  public pitch = 0.08;

  private currentFov: number = PHYSICS_CONFIG.FOV_BASE;
  private fovKick = 0;
  private shakeIntensity = 0;
  private currentRoll = 0;
  private currentAimBlend = 0;

  private readonly forward = new THREE.Vector3(0, 0, -1);
  private readonly right = new THREE.Vector3(1, 0, 0);
  private readonly targetPos = new THREE.Vector3();
  private readonly lookTarget = new THREE.Vector3();
  private readonly rayPivot = new THREE.Vector3();
  private readonly rayDir = new THREE.Vector3();
  private readonly currentCamPos = new THREE.Vector3(...PHYSICS_CONFIG.SPAWN_POSITION);

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(PHYSICS_CONFIG.FOV_BASE, aspect, 0.25, 2400);
    this.updateForwardVector();
  }

  /**
   * 画面リサイズ時にアスペクト比を更新する
   */
  public setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  /**
   * マウス／タッチのデルタ量に応じてカメラ向きを回転する
   */
  public addLookDelta(deltaX: number, deltaY: number, sensitivity: number): void {
    this.yaw -= deltaX * sensitivity;
    this.pitch = THREE.MathUtils.clamp(
      this.pitch - deltaY * sensitivity,
      -Math.PI * 0.43,
      Math.PI * 0.43
    );
    this.updateForwardVector();
  }

  /**
   * 向きとカメラ位置を初期化する
   */
  public reset(playerPos: THREE.Vector3): void {
    this.yaw = 0;
    this.pitch = 0.08;
    this.fovKick = 0;
    this.shakeIntensity = 0;
    this.currentRoll = 0;
    this.currentAimBlend = 0;
    this.updateForwardVector();
    this.currentCamPos
      .copy(playerPos)
      .addScaledVector(this.forward, -PHYSICS_CONFIG.CAMERA_DISTANCE_BASE)
      .add(new THREE.Vector3(0, PHYSICS_CONFIG.CAMERA_HEIGHT, 0));
  }

  /**
   * リリース・リング通過時のFOVキック＆シェイクを発火させる
   */
  public triggerBoostKick(strength: number = 1.0): void {
    this.fovKick = Math.max(this.fovKick, PHYSICS_CONFIG.FOV_PERFECT_KICK * strength);
    this.shakeIntensity = Math.max(this.shakeIntensity, 0.45 * strength);
  }

  /**
   * 現在のカメラ前方単位ベクトルを返す
   */
  public getForward(): THREE.Vector3 {
    this.updateForwardVector();
    return this.forward;
  }

  /**
   * タイトル画面用の自動オービット旋回カメラを更新する
   */
  public updateDemoOrbit(elapsedTime: number, centerPos: THREE.Vector3): void {
    const angle = elapsedTime * 0.18;
    const radius = 34;
    this.camera.position.set(
      centerPos.x + Math.sin(angle) * radius,
      centerPos.y + 14 + Math.sin(elapsedTime * 0.3) * 4,
      centerPos.z - 28 + Math.cos(angle) * radius
    );
    this.camera.lookAt(centerPos.x, centerPos.y + 4, centerPos.z - 36);
    if (this.camera.fov !== PHYSICS_CONFIG.FOV_BASE) {
      this.camera.fov = PHYSICS_CONFIG.FOV_BASE;
      this.camera.updateProjectionMatrix();
    }
  }

  /**
   * プレイ中のTPSビハインド追従カメラを更新する（建物めり込み防止＋肩越し照準ズーム対応）
   */
  public updatePlay(
    dt: number,
    playerPos: THREE.Vector3,
    velocity: THREE.Vector3,
    lateralAccel: THREE.Vector3,
    collisionGrid?: CollisionGrid,
    aimMode = false
  ): void {
    this.updateForwardVector();

    this.currentAimBlend = THREE.MathUtils.lerp(
      this.currentAimBlend,
      aimMode ? 1 : 0,
      Math.min(1, dt * 14)
    );

    const speed = velocity.length();
    const speedRatio = THREE.MathUtils.clamp(speed / (PHYSICS_CONFIG.MAX_SPEED * 0.85), 0, 1);

    // 速度に応じた距離・FOVスケール（照準中は肩越しズーム）
    const baseDist = THREE.MathUtils.lerp(
      PHYSICS_CONFIG.CAMERA_DISTANCE_BASE,
      PHYSICS_CONFIG.CAMERA_DISTANCE_MAX,
      speedRatio
    );
    const camDist = THREE.MathUtils.lerp(baseDist, 5.4, this.currentAimBlend);

    this.targetPos
      .copy(playerPos)
      .addScaledVector(this.forward, -camDist)
      .addScaledVector(this.right, 1.25 * this.currentAimBlend)
      .add(new THREE.Vector3(0, PHYSICS_CONFIG.CAMERA_HEIGHT - 0.35 * this.currentAimBlend, 0));

    // 建物へのカメラめり込み防止（プレイヤー頭部〜カメラ位置間のレイキャスト）
    let blockedByWall = false;
    if (collisionGrid) {
      this.rayPivot.set(playerPos.x, playerPos.y + 1.4, playerPos.z);
      this.rayDir.subVectors(this.targetPos, this.rayPivot);
      const desiredRayDist = this.rayDir.length();
      if (desiredRayDist > 0.5) {
        this.rayDir.divideScalar(desiredRayDist);
        const hit = collisionGrid.raycastAABB(this.rayPivot, this.rayDir, desiredRayDist, {
          minDist: 0.1,
        });
        if (hit) {
          const safeDist = Math.max(1.8, hit.distance - 0.65);
          this.targetPos.copy(this.rayPivot).addScaledVector(this.rayDir, safeDist);
          blockedByWall = true;
        }
      }
    }

    // スムーズ追従（遮蔽時は壁裏へ潜り込まないよう即座に引き寄せる）
    const followRate = blockedByWall ? 42 : 20 + speedRatio * 10;
    const followAlpha = 1 - Math.exp(-dt * followRate);
    this.currentCamPos.lerp(this.targetPos, followAlpha);
    this.camera.position.copy(this.currentCamPos);

    // 微細カメラシェイク
    if (this.shakeIntensity > 0.001) {
      this.camera.position.x += (Math.random() - 0.5) * this.shakeIntensity;
      this.camera.position.y += (Math.random() - 0.5) * this.shakeIntensity;
      this.shakeIntensity = Math.max(0, this.shakeIntensity - dt * 2.4);
    }

    // 注視点（肩越し時はやや右＆前方に合わせて画面中央の敵照準を揃える）
    this.lookTarget
      .copy(playerPos)
      .addScaledVector(this.forward, 10 + 4 * this.currentAimBlend)
      .addScaledVector(this.right, 0.5 * this.currentAimBlend)
      .add(new THREE.Vector3(0, 1.0, 0));
    this.camera.lookAt(this.lookTarget);

    // 遠心力によるカメラロール（左右バンク）
    const sideAccel = lateralAccel.dot(this.right);
    const maxRollRad = THREE.MathUtils.degToRad(PHYSICS_CONFIG.CAMERA_MAX_ROLL_DEG);
    const desiredRoll =
      THREE.MathUtils.clamp(-sideAccel * 0.0025, -maxRollRad, maxRollRad) *
      (1 - this.currentAimBlend * 0.65);
    this.currentRoll = THREE.MathUtils.lerp(this.currentRoll, desiredRoll, Math.min(1, dt * 8));
    this.camera.rotateZ(this.currentRoll);

    // 動的FOV + 照準ズーム + キック減衰
    this.fovKick = Math.max(0, this.fovKick - dt * 22);
    const desiredFov = Math.max(
      54,
      THREE.MathUtils.lerp(PHYSICS_CONFIG.FOV_BASE, PHYSICS_CONFIG.FOV_MAX, speedRatio) -
        14 * this.currentAimBlend +
        this.fovKick
    );
    this.currentFov = THREE.MathUtils.lerp(this.currentFov, desiredFov, Math.min(1, dt * 11));

    if (Math.abs(this.camera.fov - this.currentFov) > 0.02) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }
  }

  private updateForwardVector(): void {
    const cosPitch = Math.cos(this.pitch);
    this.forward.set(
      -Math.sin(this.yaw) * cosPitch,
      Math.sin(this.pitch),
      -Math.cos(this.yaw) * cosPitch
    );
    this.forward.normalize();
    this.right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw)).normalize();
  }
}
