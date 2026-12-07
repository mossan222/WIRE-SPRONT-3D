import * as THREE from 'three';
import { PHYSICS_CONFIG } from '../config/physicsConfig';
import type { AnchorNode, BoostRingData, ColliderAABB, PlatformBox } from '../world/types';
import type { CollisionGrid } from './CollisionGrid';

/**
 * スイートスポット評価状態
 */
export type SweetSpotTier = 'none' | 'good' | 'perfect';

/**
 * ワイヤー解放時イベント情報
 */
export interface ReleaseEvent {
  tier: 'normal' | 'good' | 'perfect';
  angleDeg: number;
  speedBeforeKmh: number;
  speedAfterKmh: number;
  addedKmh: number;
  combo: number;
  position: THREE.Vector3;
}

/**
 * 加速リング通過イベント情報
 */
export interface BoostRingEvent {
  ringId: number;
  speedAfterKmh: number;
  position: THREE.Vector3;
}

/**
 * ワイヤー接続状態
 */
export interface WireState {
  active: boolean;
  anchorId: number | null;
  anchorKind: AnchorNode['kind'];
  anchorPosition: THREE.Vector3;
  anchorNormal: THREE.Vector3;
  ropeLength: number;
  swingTime: number;
  sweetSpot: SweetSpotTier;
  releaseAngleDeg: number;
}

/**
 * 物理ステップ入力
 */
export interface PhysicsStepInput {
  /** ローカル水平移動入力 x: 右(+), z: 前(+) */
  moveX: number;
  moveZ: number;
  jumpPressed: boolean;
  cameraForward: THREE.Vector3;
}

const _camFlatFwd = new THREE.Vector3();
const _camFlatRight = new THREE.Vector3();
const _wishDir = new THREE.Vector3();
const _toPlayer = new THREE.Vector3();
const _tangent = new THREE.Vector3();
const _velDir = new THREE.Vector3();
const _worldUp = new THREE.Vector3(0, 1, 0);
const _colliderBuf: ColliderAABB[] = [];

/**
 * 「WIRE SPRINT 3D」のカスタム振り子・張力ベクトル物理エンジン
 * 汎用物理エンジンの硬さを排し、アクションゲームとして気持ちいいスイングと
 * スイートスポット解放ブーストを実現する。
 */
export class SwingPhysics {
  public readonly position = new THREE.Vector3(...PHYSICS_CONFIG.SPAWN_POSITION);
  public readonly velocity = new THREE.Vector3(0, 0, 0);
  public readonly lateralAccel = new THREE.Vector3(0, 0, 0);

  public grounded = false;
  public combo = 0;
  public comboTimer = 0;
  public boostGauge = 0;
  public elapsedTime = 0;
  public maxSpeedKmh = 0;
  public abyssFallen = false;

  // 壁接触・壁蹴りジャンプ用状態
  public wallContactTimer = 0;
  public readonly wallNormal = new THREE.Vector3(0, 0, 0);
  public wallKickedThisStep = false;

  public readonly wire: WireState = {
    active: false,
    anchorId: null,
    anchorKind: 'floating',
    anchorPosition: new THREE.Vector3(),
    anchorNormal: new THREE.Vector3(),
    ropeLength: 0,
    swingTime: 0,
    sweetSpot: 'none',
    releaseAngleDeg: 0,
  };

  private spawnPosition = new THREE.Vector3(...PHYSICS_CONFIG.SPAWN_POSITION);

  constructor(spawn?: THREE.Vector3) {
    if (spawn) {
      this.spawnPosition.copy(spawn);
      this.position.copy(spawn);
    }
  }

  /**
   * スタート位置を変更する
   */
  public setSpawnPosition(spawn: THREE.Vector3): void {
    this.spawnPosition.copy(spawn);
  }

  /**
   * プレイヤー位置・速度・ワイヤー・コンボ状態をロード時間ゼロで初期化する
   */
  public reset(): void {
    this.position.copy(this.spawnPosition);
    this.velocity.set(0, 0, 0);
    this.lateralAccel.set(0, 0, 0);
    this.grounded = false;
    this.combo = 0;
    this.comboTimer = 0;
    this.boostGauge = 0;
    this.elapsedTime = 0;
    this.abyssFallen = false;
    this.wallContactTimer = 0;
    this.wallNormal.set(0, 0, 0);
    this.wallKickedThisStep = false;
    this.clearWireState();
  }

  /**
   * ワイヤーをターゲットアンカーへ射出・接続する
   */
  public attachWire(anchor: AnchorNode): boolean {
    const dist = this.position.distanceTo(anchor.position);
    if (dist < PHYSICS_CONFIG.LOCKON_MIN_DIST || dist > PHYSICS_CONFIG.LOCKON_MAX_DIST) {
      return false;
    }

    this.wire.active = true;
    this.wire.anchorId = anchor.id;
    this.wire.anchorKind = anchor.kind;
    this.wire.anchorPosition.copy(anchor.position);
    if (anchor.normal) {
      this.wire.anchorNormal.copy(anchor.normal);
    } else {
      this.wire.anchorNormal.set(0, 0, 0);
    }
    this.wire.ropeLength = Math.max(
      PHYSICS_CONFIG.MIN_ROPE_LENGTH,
      dist * PHYSICS_CONFIG.INITIAL_ROPE_SLACK_FACTOR
    );
    this.wire.swingTime = 0;
    this.wire.sweetSpot = 'none';
    this.wire.releaseAngleDeg = this.computeClimbAngleDeg();

    // 地上からの射出時は引っ掛かりを防ぎ即座に気持ちよく離陸できるよう上向きアシスト
    if (this.grounded) {
      this.velocity.y = Math.max(this.velocity.y, PHYSICS_CONFIG.TAKEOFF_UPWARD_ASSIST);
      this.grounded = false;
    }

    return true;
  }

  /**
   * ワイヤーを解放し、スイートスポット判定に応じた加速ブーストを適用する
   */
  public releaseWire(): ReleaseEvent | null {
    if (!this.wire.active) {
      return null;
    }

    const speedBefore = this.velocity.length();
    const speedBeforeKmh = speedBefore * PHYSICS_CONFIG.MS_TO_KMH;
    const angleDeg = this.computeClimbAngleDeg();
    const tier = this.evaluateSweetSpot(angleDeg, speedBefore, this.wire.swingTime);

    let speedAfter = speedBefore;
    const comboMult =
      1 + Math.min(PHYSICS_CONFIG.MAX_COMBO_BONUS, this.combo * PHYSICS_CONFIG.COMBO_BONUS_PER_STACK);

    if (tier === 'perfect') {
      this.combo += 1;
      this.comboTimer = PHYSICS_CONFIG.COMBO_TIMEOUT;
      this.boostGauge = Math.min(1, this.boostGauge + PHYSICS_CONFIG.BOOST_GAUGE_PERFECT_GAIN);

      const targetSpeed = Math.min(
        PHYSICS_CONFIG.MAX_SPEED,
        (speedBefore * PHYSICS_CONFIG.PERFECT_SPEED_MULT + PHYSICS_CONFIG.PERFECT_SPEED_ADD) * comboMult
      );
      if (speedBefore > 0.001) {
        _velDir.copy(this.velocity).divideScalar(speedBefore);
        this.velocity.copy(_velDir).multiplyScalar(targetSpeed);
      }
      this.velocity.y += PHYSICS_CONFIG.PERFECT_UPWARD_IMPULSE;
      speedAfter = this.velocity.length();
    } else if (tier === 'good') {
      this.combo += 1;
      this.comboTimer = PHYSICS_CONFIG.COMBO_TIMEOUT;
      this.boostGauge = Math.min(1, this.boostGauge + PHYSICS_CONFIG.BOOST_GAUGE_GOOD_GAIN);

      const targetSpeed = Math.min(
        PHYSICS_CONFIG.MAX_SPEED,
        (speedBefore * PHYSICS_CONFIG.GOOD_SPEED_MULT + PHYSICS_CONFIG.GOOD_SPEED_ADD) *
          (1 + (comboMult - 1) * 0.6)
      );
      if (speedBefore > 0.001) {
        _velDir.copy(this.velocity).divideScalar(speedBefore);
        this.velocity.copy(_velDir).multiplyScalar(targetSpeed);
      }
      this.velocity.y += PHYSICS_CONFIG.GOOD_UPWARD_IMPULSE;
      speedAfter = this.velocity.length();
    }

    this.clampMaxSpeed();
    speedAfter = this.velocity.length();
    const speedAfterKmh = speedAfter * PHYSICS_CONFIG.MS_TO_KMH;
    this.maxSpeedKmh = Math.max(this.maxSpeedKmh, speedAfterKmh);

    const event: ReleaseEvent = {
      tier: tier === 'none' ? 'normal' : tier,
      angleDeg,
      speedBeforeKmh,
      speedAfterKmh,
      addedKmh: Math.max(0, speedAfterKmh - speedBeforeKmh),
      combo: this.combo,
      position: this.position.clone(),
    };

    this.clearWireState();
    return event;
  }

  /**
   * 固定タイムステップ dt で物理シミュレーションを1ステップ進める
   */
  public step(
    dt: number,
    input: PhysicsStepInput,
    platforms: readonly PlatformBox[],
    boostRings: BoostRingData[] = [],
    collisionGrid?: CollisionGrid
  ): BoostRingEvent[] {
    this.elapsedTime += dt;
    this.abyssFallen = false;
    this.wallKickedThisStep = false;
    if (this.wallContactTimer > 0) {
      this.wallContactTimer = Math.max(0, this.wallContactTimer - dt);
    }

    // コンボ・ブーストゲージ減衰
    if (this.combo > 0) {
      this.comboTimer -= dt;
      if (this.comboTimer <= 0) {
        this.combo = 0;
        this.comboTimer = 0;
      }
    }
    this.boostGauge = Math.max(0, this.boostGauge - PHYSICS_CONFIG.BOOST_GAUGE_DECAY * dt);

    // カメラ水平基底ベクトルを算出
    _camFlatFwd.set(input.cameraForward.x, 0, input.cameraForward.z);
    if (_camFlatFwd.lengthSq() < 1e-6) {
      _camFlatFwd.set(0, 0, -1);
    } else {
      _camFlatFwd.normalize();
    }
    _camFlatRight.crossVectors(_camFlatFwd, _worldUp).normalize();

    _wishDir
      .set(0, 0, 0)
      .addScaledVector(_camFlatFwd, input.moveZ)
      .addScaledVector(_camFlatRight, input.moveX);
    if (_wishDir.lengthSq() > 1) {
      _wishDir.normalize();
    }

    if (this.wire.active) {
      this.stepSwing(dt, input.moveZ, _wishDir, _camFlatFwd, collisionGrid);
    } else {
      this.stepFreeMotion(dt, input.jumpPressed, _wishDir);
    }

    // 高速移動時の壁すり抜け（トンネリング）を防止するサブステップ位置更新＆衝突解決
    const moveDist = this.velocity.length() * dt;
    const maxSubDist = PHYSICS_CONFIG.PLAYER_RADIUS * 0.45;
    const substeps = Math.min(24, Math.max(1, Math.ceil(moveDist / maxSubDist)));
    const subDt = dt / substeps;

    this.grounded = false;
    for (let s = 0; s < substeps; s += 1) {
      this.position.addScaledVector(this.velocity, subDt);
      this.resolvePlatforms(platforms);
      if (collisionGrid) {
        this.resolveBuildings(collisionGrid);
      }
    }

    // 加速リング通過判定
    const ringEvents = this.checkBoostRings(boostRings);

    // 速度上限と記録更新
    this.clampMaxSpeed();
    const currentKmh = this.getSpeedKmh();
    if (currentKmh > this.maxSpeedKmh) {
      this.maxSpeedKmh = currentKmh;
    }

    // 奈落チェック
    if (this.position.y < PHYSICS_CONFIG.ABYSS_Y) {
      this.reset();
      this.abyssFallen = true;
    }

    return ringEvents;
  }

  /**
   * 現在の速度 (km/h) を返す
   */
  public getSpeedKmh(): number {
    return this.velocity.length() * PHYSICS_CONFIG.MS_TO_KMH;
  }

  /**
   * 空飛ぶ敵を撃破した際の瞬間ブースト＆コンボ・ゲージ回復を適用する
   */
  public applyKillBoost(cameraForward: THREE.Vector3): number {
    const curSpeed = this.velocity.length();
    const targetSpeed = Math.min(PHYSICS_CONFIG.MAX_SPEED, Math.max(54, curSpeed + 20));

    if (curSpeed > 4) {
      _velDir.copy(this.velocity).divideScalar(curSpeed);
    } else {
      _velDir.copy(cameraForward);
      if (_velDir.lengthSq() < 1e-4) _velDir.set(0, 0, -1);
      _velDir.normalize();
    }
    // 空中での浮遊感を維持するため最低限の上向き成分を確保
    _velDir.y = Math.max(_velDir.y, 0.12);
    _velDir.normalize();

    this.velocity.copy(_velDir).multiplyScalar(targetSpeed);
    this.grounded = false;
    this.combo += 1;
    this.comboTimer = PHYSICS_CONFIG.COMBO_TIMEOUT;
    this.boostGauge = Math.min(1, this.boostGauge + 0.42);

    const kmh = this.getSpeedKmh();
    this.maxSpeedKmh = Math.max(this.maxSpeedKmh, kmh);
    return kmh;
  }

  /**
   * ワイヤー未接続時の地上・空中移動処理
   */
  private stepFreeMotion(dt: number, jumpPressed: boolean, wishDir: THREE.Vector3): void {
    this.lateralAccel.set(0, 0, 0);

    if (this.grounded) {
      // 地上摩擦
      const speed = Math.hypot(this.velocity.x, this.velocity.z);
      if (speed > 0.001) {
        const drop = speed * PHYSICS_CONFIG.GROUND_FRICTION * dt;
        const scale = Math.max(0, speed - drop) / speed;
        this.velocity.x *= scale;
        this.velocity.z *= scale;
      }

      // 地上加速
      if (wishDir.lengthSq() > 0) {
        const targetVx = wishDir.x * PHYSICS_CONFIG.GROUND_SPEED;
        const targetVz = wishDir.z * PHYSICS_CONFIG.GROUND_SPEED;
        const dvx = targetVx - this.velocity.x;
        const dvz = targetVz - this.velocity.z;
        const maxDelta = PHYSICS_CONFIG.GROUND_ACCEL * dt;
        const deltaLen = Math.hypot(dvx, dvz);
        if (deltaLen > maxDelta && deltaLen > 1e-6) {
          this.velocity.x += (dvx / deltaLen) * maxDelta;
          this.velocity.z += (dvz / deltaLen) * maxDelta;
        } else {
          this.velocity.x = targetVx;
          this.velocity.z = targetVz;
        }
      }

      if (jumpPressed) {
        this.velocity.y = PHYSICS_CONFIG.JUMP_SPEED;
        this.grounded = false;
      } else {
        this.velocity.y -= PHYSICS_CONFIG.GRAVITY * dt;
      }
      return;
    }

    // 空中：壁蹴りジャンプ or 重力 + エアコントロール + 空気抵抗
    if (jumpPressed && this.wallContactTimer > 0) {
      this.velocity.y = Math.max(this.velocity.y, PHYSICS_CONFIG.WALL_JUMP_UP_SPEED);
      this.velocity.x += this.wallNormal.x * PHYSICS_CONFIG.WALL_JUMP_PUSH_SPEED;
      this.velocity.z += this.wallNormal.z * PHYSICS_CONFIG.WALL_JUMP_PUSH_SPEED;
      this.wallContactTimer = 0;
      this.wallKickedThisStep = true;
    }

    this.velocity.y -= PHYSICS_CONFIG.GRAVITY * dt;
    if (wishDir.lengthSq() > 0) {
      this.velocity.addScaledVector(wishDir, PHYSICS_CONFIG.AIR_CONTROL_ACCEL * dt);
    }
    this.applyAirDrag(dt);
  }

  /**
   * ワイヤー接続中のカスタム振り子・張力ベクトル物理
   */
  private stepSwing(
    dt: number,
    moveZ: number,
    wishDir: THREE.Vector3,
    camFlatFwd: THREE.Vector3,
    collisionGrid?: CollisionGrid
  ): void {
    this.wire.swingTime += dt;
    this.grounded = false;

    // 1. 重力適用
    this.velocity.y -= PHYSICS_CONFIG.GRAVITY * dt;

    // 2. スイング中の空中微調整（左右のカーブ制御）
    if (wishDir.lengthSq() > 0) {
      this.velocity.addScaledVector(wishDir, PHYSICS_CONFIG.AIR_CONTROL_ACCEL * 0.72 * dt);
    }

    // 3. ロープ巻き上げアシスト（低空保護 or Wキー前進時）
    const shouldProtectLift =
      this.position.y < PHYSICS_CONFIG.SWING_LIFT_PROTECT_Y &&
      this.wire.anchorPosition.y > this.position.y;
    const reelInput = moveZ > 0.2 ? 1 : shouldProtectLift ? 0.85 : 0;
    if (reelInput > 0 && this.wire.ropeLength > PHYSICS_CONFIG.MIN_ROPE_LENGTH) {
      this.wire.ropeLength = Math.max(
        PHYSICS_CONFIG.MIN_ROPE_LENGTH,
        this.wire.ropeLength - PHYSICS_CONFIG.SWING_REEL_IN_SPEED * reelInput * dt
      );
    }

    // 4. 球面拘束計算前の速度を記録
    const prevSpeed = this.velocity.length();

    // アンカーからプレイヤーへのベクトル
    _toPlayer.subVectors(this.position, this.wire.anchorPosition);
    const dist = _toPlayer.length();

    if (dist > 0.001) {
      _toPlayer.divideScalar(dist); // アンカー->プレイヤー単位法線

      // カメラ前方を球面上の接線方向へ射影し、スイング推進アシストを加える
      const radialCam = camFlatFwd.dot(_toPlayer);
      _tangent.copy(camFlatFwd).addScaledVector(_toPlayer, -radialCam);
      const tangentLenSq = _tangent.lengthSq();
      if (tangentLenSq > 1e-4) {
        _tangent.divideScalar(Math.sqrt(tangentLenSq));
        // 振り子の下半分〜前方へ向かうほど推進アシストが心地よく乗る
        const pumpFactor = THREE.MathUtils.clamp(0.55 + Math.max(0, -_toPlayer.y) * 0.6, 0.45, 1.15);
        this.velocity.addScaledVector(
          _tangent,
          PHYSICS_CONFIG.SWING_TANGENTIAL_ASSIST * pumpFactor * dt
        );
      }

      // 5. 張力拘束：ロープ長を超えている場合、位置補正と外向き法線速度を除去
      if (dist >= this.wire.ropeLength) {
        const stretch = dist - this.wire.ropeLength;
        if (stretch > 0) {
          this.position.copy(this.wire.anchorPosition).addScaledVector(_toPlayer, this.wire.ropeLength);
        }

        const radialVel = this.velocity.dot(_toPlayer);
        if (radialVel > 0) {
          // 遠心力による横加速度を記録（カメラロール・機体バンク演出用）
          this.lateralAccel.copy(_toPlayer).multiplyScalar(-radialVel / Math.max(dt, 1e-4));
          this.velocity.addScaledVector(_toPlayer, -radialVel);

          // 離散化に伴うエネルギー損失を補い、振り子の伸びを維持
          const postSpeed = this.velocity.length();
          if (postSpeed > 0.001 && prevSpeed > postSpeed) {
            const blended = THREE.MathUtils.lerp(postSpeed, prevSpeed, 0.35);
            this.velocity.multiplyScalar((blended / postSpeed) * PHYSICS_CONFIG.SWING_ENERGY_PRESERVE);
          }
        } else {
          this.lateralAccel.set(0, 0, 0);
        }
      } else {
        this.lateralAccel.set(0, 0, 0);
      }
    }

    // 5b. 建物スイング時の接近回避・ソフト反発アシスト（ビルの間を気持ちよく抜けられるようにする）
    if (collisionGrid) {
      const repelDist = PHYSICS_CONFIG.BUILDING_SWING_REPEL_DIST;
      collisionGrid.querySphere(
        this.position.x,
        this.position.y,
        this.position.z,
        PHYSICS_CONFIG.PLAYER_RADIUS + repelDist,
        PHYSICS_CONFIG.PLAYER_HALF_HEIGHT,
        _colliderBuf
      );

      for (let i = 0; i < _colliderBuf.length; i += 1) {
        const box = _colliderBuf[i];
        if (box.kind === 'structure') continue;
        if (this.position.y < box.minY || this.position.y > box.maxY) continue;

        const cx = THREE.MathUtils.clamp(this.position.x, box.minX, box.maxX);
        const cz = THREE.MathUtils.clamp(this.position.z, box.minZ, box.maxZ);
        const dx = this.position.x - cx;
        const dz = this.position.z - cz;
        const dist = Math.hypot(dx, dz);

        if (dist > 0.001 && dist < repelDist) {
          const proximity = 1 - dist / repelDist;
          const nx = dx / dist;
          const nz = dz / dist;
          const push = PHYSICS_CONFIG.BUILDING_SWING_REPEL_ACCEL * proximity * dt;
          this.velocity.x += nx * push;
          this.velocity.z += nz * push;

          // 建物際では少しロープを巻き上げて擦り抜けを助ける
          if (this.wire.ropeLength > PHYSICS_CONFIG.MIN_ROPE_LENGTH) {
            this.wire.ropeLength = Math.max(
              PHYSICS_CONFIG.MIN_ROPE_LENGTH,
              this.wire.ropeLength - 4.5 * proximity * dt
            );
          }
        }
      }
    }

    // 6. 微弱な空気抵抗（最高速暴走を抑える）
    this.applyAirDrag(dt * 0.65);

    // 7. リアルタイムでスイートスポット判定を更新
    this.wire.releaseAngleDeg = this.computeClimbAngleDeg();
    this.wire.sweetSpot = this.evaluateSweetSpot(
      this.wire.releaseAngleDeg,
      this.velocity.length(),
      this.wire.swingTime
    );
  }

  /**
   * 線形＋二乗空気抵抗を適用する
   */
  private applyAirDrag(dt: number): void {
    const speed = this.velocity.length();
    if (speed <= 0.0001) return;

    const decel =
      (PHYSICS_CONFIG.AIR_DRAG_LINEAR * speed + PHYSICS_CONFIG.AIR_DRAG_QUADRATIC * speed * speed) *
      dt;
    const nextSpeed = Math.max(0, speed - decel);
    this.velocity.multiplyScalar(nextSpeed / speed);
  }

  /**
   * プラットフォームとの着地・押し出し解決
   */
  private resolvePlatforms(platforms: readonly PlatformBox[]): void {
    const halfH = PHYSICS_CONFIG.PLAYER_HALF_HEIGHT;
    const radius = PHYSICS_CONFIG.PLAYER_RADIUS;

    for (let i = 0; i < platforms.length; i += 1) {
      const box = platforms[i];
      const dx = this.position.x - box.center.x;
      const dz = this.position.z - box.center.z;
      const overlapX = box.halfSize.x + radius - Math.abs(dx);
      const overlapZ = box.halfSize.z + radius - Math.abs(dz);

      if (overlapX <= 0 || overlapZ <= 0) continue;

      const topY = box.center.y + box.halfSize.y;
      const bottomY = box.center.y - box.halfSize.y;
      const playerFeet = this.position.y - halfH;
      const playerHead = this.position.y + halfH;

      // 上面への着地判定（上から降りてきたケース）
      if (playerFeet <= topY && playerFeet >= topY - 1.8 && this.velocity.y <= 4) {
        this.position.y = topY + halfH;
        if (this.velocity.y < 0) {
          this.velocity.y = 0;
        }
        this.grounded = true;
        continue;
      }

      // 側面・下面との接触押し出し
      if (playerHead > bottomY && playerFeet < topY) {
        const overlapTop = topY - playerFeet;
        const overlapBottom = playerHead - bottomY;
        const minHoriz = Math.min(overlapX, overlapZ);

        if (minHoriz < overlapTop && minHoriz < overlapBottom) {
          if (overlapX < overlapZ) {
            this.position.x += dx >= 0 ? overlapX : -overlapX;
            if ((dx >= 0 && this.velocity.x < 0) || (dx < 0 && this.velocity.x > 0)) {
              this.velocity.x *= -0.15;
            }
          } else {
            this.position.z += dz >= 0 ? overlapZ : -overlapZ;
            if ((dz >= 0 && this.velocity.z < 0) || (dz < 0 && this.velocity.z > 0)) {
              this.velocity.z *= -0.15;
            }
          }
        } else if (overlapBottom < overlapTop) {
          this.position.y = bottomY - halfH;
          if (this.velocity.y > 0) this.velocity.y = 0;
        }
      }
    }
  }

  /**
   * 建物・高層ビル・柱AABBとの衝突解決（押し戻し・壁スライド・屋上着地・壁接触記録）
   */
  private resolveBuildings(collisionGrid: CollisionGrid): void {
    const halfH = PHYSICS_CONFIG.PLAYER_HALF_HEIGHT;
    const radius = PHYSICS_CONFIG.PLAYER_RADIUS;

    collisionGrid.querySphere(
      this.position.x,
      this.position.y,
      this.position.z,
      radius + 0.5,
      halfH + 0.5,
      _colliderBuf
    );

    for (let i = 0; i < _colliderBuf.length; i += 1) {
      const box = _colliderBuf[i];
      if (box.kind === 'structure') continue;

      const feetY = this.position.y - halfH;
      const headY = this.position.y + halfH;
      if (headY <= box.minY || feetY > box.maxY + 0.05) continue;

      const closestX = THREE.MathUtils.clamp(this.position.x, box.minX, box.maxX);
      const closestZ = THREE.MathUtils.clamp(this.position.z, box.minZ, box.maxZ);
      const dx = this.position.x - closestX;
      const dz = this.position.z - closestZ;
      const distSq = dx * dx + dz * dz;
      const insideRect =
        this.position.x > box.minX &&
        this.position.x < box.maxX &&
        this.position.z > box.minZ &&
        this.position.z < box.maxZ;

      if (!insideRect && distSq >= radius * radius) continue;

      const feetPenTop = box.maxY - feetY;
      const horizPen = insideRect
        ? Math.min(
            this.position.x - box.minX,
            box.maxX - this.position.x,
            this.position.z - box.minZ,
            box.maxZ - this.position.z
          ) + radius
        : radius - Math.sqrt(distSq);

      // 1. 屋上（maxY）への着地判定
      if (
        feetY <= box.maxY + 0.05 &&
        feetY >= box.maxY - 2.2 &&
        this.velocity.y <= 4.5 &&
        (insideRect || feetPenTop <= horizPen + 0.35)
      ) {
        this.position.y = box.maxY + halfH;
        if (this.velocity.y < 0) this.velocity.y = 0;
        this.grounded = true;
        continue;
      }

      // 2. 建物下面への接触
      const headPenBottom = headY - box.minY;
      if (feetY < box.minY && headPenBottom < horizPen) {
        this.position.y = box.minY - halfH;
        if (this.velocity.y > 0) this.velocity.y = 0;
        continue;
      }

      // 3. 建物壁面・角エッジの押し出し＆壁スライド
      let nx = 0;
      let nz = 0;
      if (insideRect) {
        const dMinX = this.position.x - box.minX;
        const dMaxX = box.maxX - this.position.x;
        const dMinZ = this.position.z - box.minZ;
        const dMaxZ = box.maxZ - this.position.z;
        const minSide = Math.min(dMinX, dMaxX, dMinZ, dMaxZ);
        if (minSide === dMinX) {
          this.position.x = box.minX - radius;
          nx = -1;
        } else if (minSide === dMaxX) {
          this.position.x = box.maxX + radius;
          nx = 1;
        } else if (minSide === dMinZ) {
          this.position.z = box.minZ - radius;
          nz = -1;
        } else {
          this.position.z = box.maxZ + radius;
          nz = 1;
        }
      } else {
        const dist = Math.sqrt(distSq);
        if (dist > 1e-6) {
          nx = dx / dist;
          nz = dz / dist;
          const pen = radius - dist;
          this.position.x += nx * pen;
          this.position.z += nz * pen;
        } else {
          this.position.x += radius;
          nx = 1;
        }
      }

      // 壁の法線方向の速度成分のみ除去し、壁に沿って滑らかにスライドさせる
      const vn = this.velocity.x * nx + this.velocity.z * nz;
      if (vn < 0) {
        this.velocity.x -= vn * nx;
        this.velocity.z -= vn * nz;
      }

      this.wallContactTimer = PHYSICS_CONFIG.WALL_CONTACT_COYOTE;
      this.wallNormal.set(nx, 0, nz);
    }
  }

  /**
   * 加速リングとの通過判定を行い、通過時にブーストを適用する
   */
  private checkBoostRings(rings: BoostRingData[]): BoostRingEvent[] {
    const events: BoostRingEvent[] = [];

    for (let i = 0; i < rings.length; i += 1) {
      const ring = rings[i];
      if (this.elapsedTime - ring.lastTriggeredAt < PHYSICS_CONFIG.BOOST_RING_COOLDOWN) {
        continue;
      }

      const distSq = this.position.distanceToSquared(ring.position);
      const triggerR = ring.radius + 1.6;
      if (distSq <= triggerR * triggerR) {
        ring.lastTriggeredAt = this.elapsedTime;
        ring.flashIntensity = 1.0;

        const curSpeed = this.velocity.length();
        const targetSpeed = Math.min(
          PHYSICS_CONFIG.MAX_SPEED,
          Math.max(PHYSICS_CONFIG.BOOST_RING_MIN_EXIT_SPEED, curSpeed + PHYSICS_CONFIG.BOOST_RING_ADD_SPEED)
        );

        if (curSpeed > 2) {
          _velDir.copy(this.velocity).divideScalar(curSpeed);
          // 速度方向とリング正面方向をブレンドして気持ちよく通す
          const sign = _velDir.dot(ring.normal) >= 0 ? 1 : -1;
          _velDir.addScaledVector(ring.normal, sign * 0.35).normalize();
          this.velocity.copy(_velDir).multiplyScalar(targetSpeed);
        } else {
          this.velocity.copy(ring.normal).multiplyScalar(targetSpeed);
        }

        this.boostGauge = Math.min(1, this.boostGauge + PHYSICS_CONFIG.BOOST_GAUGE_RING_GAIN);
        if (this.combo > 0) {
          this.comboTimer = PHYSICS_CONFIG.COMBO_TIMEOUT;
        }

        events.push({
          ringId: ring.id,
          speedAfterKmh: this.velocity.length() * PHYSICS_CONFIG.MS_TO_KMH,
          position: ring.position.clone(),
        });
      }
    }

    return events;
  }

  /**
   * 現在の上昇角度（度）を算出する
   */
  public computeClimbAngleDeg(): number {
    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    if (horizSpeed < 0.01 && Math.abs(this.velocity.y) < 0.01) {
      return 0;
    }
    return Math.atan2(this.velocity.y, horizSpeed) * THREE.MathUtils.RAD2DEG;
  }

  /**
   * 角度・速度・スイング経過時間からスイートスポット評価を返す
   */
  private evaluateSweetSpot(
    angleDeg: number,
    speed: number,
    swingTime: number
  ): SweetSpotTier {
    if (
      swingTime < PHYSICS_CONFIG.MIN_SWING_TIME_FOR_BOOST ||
      speed < PHYSICS_CONFIG.MIN_SPEED_FOR_BOOST
    ) {
      return 'none';
    }

    if (
      angleDeg >= PHYSICS_CONFIG.PERFECT_ANGLE_MIN_DEG &&
      angleDeg <= PHYSICS_CONFIG.PERFECT_ANGLE_MAX_DEG
    ) {
      return 'perfect';
    }

    if (
      angleDeg >= PHYSICS_CONFIG.GOOD_ANGLE_MIN_DEG &&
      angleDeg <= PHYSICS_CONFIG.GOOD_ANGLE_MAX_DEG
    ) {
      return 'good';
    }

    return 'none';
  }

  private clampMaxSpeed(): void {
    const speedSq = this.velocity.lengthSq();
    const maxSq = PHYSICS_CONFIG.MAX_SPEED * PHYSICS_CONFIG.MAX_SPEED;
    if (speedSq > maxSq) {
      this.velocity.multiplyScalar(PHYSICS_CONFIG.MAX_SPEED / Math.sqrt(speedSq));
    }
  }

  private clearWireState(): void {
    this.wire.active = false;
    this.wire.anchorId = null;
    this.wire.anchorKind = 'floating';
    this.wire.anchorNormal.set(0, 0, 0);
    this.wire.ropeLength = 0;
    this.wire.swingTime = 0;
    this.wire.sweetSpot = 'none';
    this.wire.releaseAngleDeg = 0;
  }
}
