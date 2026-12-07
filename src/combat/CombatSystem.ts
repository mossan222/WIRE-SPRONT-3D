import * as THREE from 'three';
import { SeededPRNG } from '../core/PRNG';

export const COMBAT_CONFIG = {
  ENEMY_COUNT: 16,
  AIM_LOCK_MAX_DIST: 185,
  AIM_LOCK_MIN_DOT: 0.35,
  SLOWMO_TIME_SCALE: 0.4,
  FOCUS_MAX: 1.0,
  FOCUS_DRAIN_PER_SEC: 0.32,
  FOCUS_REGEN_PER_SEC: 0.24,
  FOCUS_MIN_ACTIVATE: 0.14,
  FOCUS_KILL_REFUND: 0.35,
  FIRE_COOLDOWN: 0.2,
  PROJECTILE_SPEED: 168,
  PROJECTILE_HOMING_TURN: 15,
  PROJECTILE_MAX_LIFE: 2.2,
  HITSTOP_HIT: 0.03,
  HITSTOP_KILL: 0.055,
  KILL_COMBO_TIMEOUT: 7.5,
  ENEMY_RESPAWN_DELAY: 6.0,
} as const;

export type EnemyArchetype = 'drone' | 'scout';

export interface FlyingEnemy {
  id: number;
  archetype: EnemyArchetype;
  alive: boolean;
  hp: number;
  maxHp: number;
  radius: number;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  center: THREE.Vector3;
  orbitRadiusX: number;
  orbitRadiusZ: number;
  orbitAlt: number;
  orbitSpeed: number;
  phase: number;
  figureEight: boolean;
  damageFlash: number;
  respawnTimer: number;
  evadeTimer: number;
}

export interface EnemyLockTarget {
  enemy: FlyingEnemy;
  distance: number;
  viewDot: number;
}

export interface PlasmaProjectile {
  id: number;
  active: boolean;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  life: number;
  targetEnemyId: number | null;
}

export interface EnemyHitEvent {
  enemyId: number;
  archetype: EnemyArchetype;
  position: THREE.Vector3;
  remainingHp: number;
}

export interface EnemyKillEvent {
  enemyId: number;
  archetype: EnemyArchetype;
  position: THREE.Vector3;
  totalKills: number;
  airCombo: number;
}

export interface CombatStepResult {
  timeScale: number;
  slowMoActive: boolean;
  hits: EnemyHitEvent[];
  kills: EnemyKillEvent[];
}

const MAX_PROJECTILES = 24;
const _toEnemy = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _desiredDir = new THREE.Vector3();
const _prevPos = new THREE.Vector3();
const _seg = new THREE.Vector3();
const _toPoint = new THREE.Vector3();
const _closest = new THREE.Vector3();
const _rightXZ = new THREE.Vector3();

/**
 * 空飛ぶ敵（通常ドローン・高速小型機）・バレットタイム集中ゲージ・敵ロックオン・ホーミング攻撃を管理するクラス
 */
export class CombatSystem {
  public readonly enemies: FlyingEnemy[] = [];
  public readonly projectiles: PlasmaProjectile[] = [];

  public focusGauge: number = COMBAT_CONFIG.FOCUS_MAX;
  public slowMoActive = false;
  public kills = 0;
  public airCombo = 0;
  public airComboTimer = 0;

  private fireCooldown = 0;
  private seed: string;
  private prng: SeededPRNG;

  constructor(seed = 'OPEN-CITY-01') {
    this.seed = seed;
    this.prng = new SeededPRNG(`${seed}-ENEMIES`);

    for (let i = 0; i < MAX_PROJECTILES; i += 1) {
      this.projectiles.push({
        id: i + 1,
        active: false,
        position: new THREE.Vector3(),
        velocity: new THREE.Vector3(),
        life: 0,
        targetEnemyId: null,
      });
    }

    this.spawnInitialEnemies();
  }

  /**
   * 戦闘状態・敵・弾・撃破数・集中ゲージを初期化する
   */
  public reset(seed = this.seed): void {
    this.seed = seed;
    this.prng = new SeededPRNG(`${seed}-ENEMIES`);
    this.focusGauge = COMBAT_CONFIG.FOCUS_MAX;
    this.slowMoActive = false;
    this.kills = 0;
    this.airCombo = 0;
    this.airComboTimer = 0;
    this.fireCooldown = 0;

    for (let i = 0; i < this.projectiles.length; i += 1) {
      this.projectiles[i].active = false;
    }
    this.enemies.length = 0;
    this.spawnInitialEnemies();
  }

  /**
   * バレットタイム開始可能か判定する
   */
  public canActivateSlowMo(): boolean {
    return this.slowMoActive
      ? this.focusGauge > 0.001
      : this.focusGauge >= COMBAT_CONFIG.FOCUS_MIN_ACTIVATE;
  }

  /**
   * 視界内・射程内の空飛ぶ敵から画面中央に最も近い敵を自動ロックオンする
   */
  public findBestEnemyTarget(
    playerPos: THREE.Vector3,
    cameraForward: THREE.Vector3,
    currentLockedId: number | null = null
  ): EnemyLockTarget | null {
    const maxDistSq = COMBAT_CONFIG.AIM_LOCK_MAX_DIST * COMBAT_CONFIG.AIM_LOCK_MAX_DIST;
    let bestTarget: EnemyLockTarget | null = null;
    let bestScore = -Infinity;

    for (let i = 0; i < this.enemies.length; i += 1) {
      const enemy = this.enemies[i];
      if (!enemy.alive) continue;

      _toEnemy.subVectors(enemy.position, playerPos);
      const distSq = _toEnemy.lengthSq();
      if (distSq < 4 || distSq > maxDistSq) continue;

      const dist = Math.sqrt(distSq);
      _dir.copy(_toEnemy).divideScalar(dist);

      const viewDot = _dir.dot(cameraForward);
      if (viewDot < COMBAT_CONFIG.AIM_LOCK_MIN_DOT) continue;

      // 画面中央への一致度を最優先し、距離・ヒステリシスで微調整
      const distBonus = (1 - dist / COMBAT_CONFIG.AIM_LOCK_MAX_DIST) * 0.16;
      const hysteresis = enemy.id === currentLockedId ? 0.06 : 0;
      const score = viewDot * 2.5 + distBonus + hysteresis;

      if (score > bestScore) {
        bestScore = score;
        bestTarget = {
          enemy,
          distance: dist,
          viewDot,
        };
      }
    }

    return bestTarget;
  }

  /**
   * プレイヤー位置からロックオン中の敵（または照準正面）へ向けてホーミングプラズマ弾を発射する
   */
  public fireShot(
    origin: THREE.Vector3,
    forward: THREE.Vector3,
    targetEnemyId: number | null
  ): boolean {
    if (this.fireCooldown > 0) {
      return false;
    }

    let slot: PlasmaProjectile | null = null;
    for (let i = 0; i < this.projectiles.length; i += 1) {
      if (!this.projectiles[i].active) {
        slot = this.projectiles[i];
        break;
      }
    }
    if (!slot) {
      slot = this.projectiles[0];
    }

    const target = targetEnemyId !== null ? this.getEnemyById(targetEnemyId) : null;
    if (target && target.alive) {
      _desiredDir.subVectors(target.position, origin);
      if (_desiredDir.lengthSq() > 1e-4) {
        _desiredDir.normalize();
      } else {
        _desiredDir.copy(forward).normalize();
      }
    } else {
      _desiredDir.copy(forward).normalize();
    }

    slot.active = true;
    slot.position.copy(origin);
    slot.velocity.copy(_desiredDir).multiplyScalar(COMBAT_CONFIG.PROJECTILE_SPEED);
    slot.life = COMBAT_CONFIG.PROJECTILE_MAX_LIFE;
    slot.targetEnemyId = target && target.alive ? target.id : null;

    this.fireCooldown = COMBAT_CONFIG.FIRE_COOLDOWN;
    return true;
  }

  /**
   * 毎フレームのバレットタイム制御・敵巡回・弾道誘導・命中撃破判定を更新する
   */
  public update(
    realDt: number,
    aimHeld: boolean,
    playerPos: THREE.Vector3,
    lockedEnemyId: number | null = null
  ): CombatStepResult {
    // 1. クールダウン＆空中コンボタイマー更新
    if (this.fireCooldown > 0) {
      this.fireCooldown = Math.max(0, this.fireCooldown - realDt);
    }
    if (this.airCombo > 0) {
      this.airComboTimer -= realDt;
      if (this.airComboTimer <= 0) {
        this.airCombo = 0;
        this.airComboTimer = 0;
      }
    }

    // 2. 集中ゲージ＆バレットタイム更新（照準維持中は枯渇後に勝手に再発動しないよう回復を保留）
    if (aimHeld) {
      if (this.canActivateSlowMo()) {
        this.slowMoActive = true;
        this.focusGauge = Math.max(
          0,
          this.focusGauge - COMBAT_CONFIG.FOCUS_DRAIN_PER_SEC * realDt
        );
        if (this.focusGauge <= 0.001) {
          this.focusGauge = 0;
          this.slowMoActive = false;
        }
      } else {
        this.slowMoActive = false;
      }
    } else {
      this.slowMoActive = false;
      this.focusGauge = Math.min(
        COMBAT_CONFIG.FOCUS_MAX,
        this.focusGauge + COMBAT_CONFIG.FOCUS_REGEN_PER_SEC * realDt
      );
    }

    const timeScale = this.slowMoActive ? COMBAT_CONFIG.SLOWMO_TIME_SCALE : 1.0;
    const worldDt = realDt * timeScale;

    // 3. 敵の巡回・追跡・回避・リスポーン更新
    this.updateEnemies(worldDt, realDt, playerPos, lockedEnemyId);

    // 4. プラズマ弾のホーミング＆命中判定（弾はスロー中でもキレよく飛ぶよう realDt で更新）
    const hits: EnemyHitEvent[] = [];
    const kills: EnemyKillEvent[] = [];
    this.updateProjectiles(realDt, playerPos, hits, kills);

    return {
      timeScale,
      slowMoActive: this.slowMoActive,
      hits,
      kills,
    };
  }

  private getEnemyById(id: number): FlyingEnemy | null {
    for (let i = 0; i < this.enemies.length; i += 1) {
      if (this.enemies[i].id === id) return this.enemies[i];
    }
    return null;
  }

  private spawnInitialEnemies(): void {
    // 導入スカイハイウェイ（スタート直後に視界に入る空域）に最初の5機を配置
    const introSpots: { x: number; y: number; z: number; archetype: EnemyArchetype }[] = [
      { x: -16, y: 76, z: -110, archetype: 'drone' },
      { x: 24, y: 82, z: -175, archetype: 'drone' },
      { x: -28, y: 90, z: -245, archetype: 'scout' },
      { x: 18, y: 86, z: -315, archetype: 'drone' },
      { x: -10, y: 94, z: -395, archetype: 'scout' },
    ];

    for (let i = 0; i < COMBAT_CONFIG.ENEMY_COUNT; i += 1) {
      let cx: number;
      let cy: number;
      let cz: number;
      let archetype: EnemyArchetype;

      if (i < introSpots.length) {
        const spot = introSpots[i];
        cx = spot.x;
        cy = spot.y;
        cz = spot.z;
        archetype = spot.archetype;
      } else {
        const angle = ((i - introSpots.length) / (COMBAT_CONFIG.ENEMY_COUNT - introSpots.length)) * Math.PI * 2;
        const rad = this.prng.range(140, 440);
        cx = Math.cos(angle) * rad;
        cz = -220 + Math.sin(angle) * rad;
        cy = this.prng.range(68, 118);
        archetype = i % 3 === 0 ? 'scout' : 'drone';
      }

      const isScout = archetype === 'scout';
      const enemy: FlyingEnemy = {
        id: i + 1,
        archetype,
        alive: true,
        hp: isScout ? 1 : 2,
        maxHp: isScout ? 1 : 2,
        radius: isScout ? 2.5 : 3.2,
        position: new THREE.Vector3(cx, cy, cz),
        velocity: new THREE.Vector3(0, 0, -1),
        center: new THREE.Vector3(cx, cy, cz),
        orbitRadiusX: isScout ? this.prng.range(38, 65) : this.prng.range(26, 52),
        orbitRadiusZ: isScout ? this.prng.range(38, 65) : this.prng.range(26, 52),
        orbitAlt: cy,
        orbitSpeed: isScout ? this.prng.range(0.68, 1.05) : this.prng.range(0.35, 0.58),
        phase: this.prng.range(0, Math.PI * 2),
        figureEight: i % 2 === 0,
        damageFlash: 0,
        respawnTimer: 0,
        evadeTimer: 0,
      };
      this.computeOrbitPosition(enemy, enemy.position);
      this.enemies.push(enemy);
    }
  }

  private computeOrbitPosition(enemy: FlyingEnemy, out: THREE.Vector3): void {
    const p = enemy.phase;
    if (enemy.figureEight) {
      out.set(
        enemy.center.x + Math.sin(p) * enemy.orbitRadiusX,
        enemy.orbitAlt + Math.sin(p * 1.5) * 8,
        enemy.center.z + Math.sin(p * 2) * enemy.orbitRadiusZ * 0.55
      );
    } else {
      out.set(
        enemy.center.x + Math.cos(p) * enemy.orbitRadiusX,
        enemy.orbitAlt + Math.sin(p * 2) * 6,
        enemy.center.z + Math.sin(p) * enemy.orbitRadiusZ
      );
    }
  }

  private updateEnemies(
    worldDt: number,
    realDt: number,
    playerPos: THREE.Vector3,
    lockedEnemyId: number | null
  ): void {
    for (let i = 0; i < this.enemies.length; i += 1) {
      const e = this.enemies[i];
      if (!e.alive) {
        e.respawnTimer -= worldDt;
        if (e.respawnTimer <= 0) {
          this.respawnEnemy(e, playerPos);
        }
        continue;
      }

      if (e.damageFlash > 0) {
        e.damageFlash = Math.max(0, e.damageFlash - realDt * 4.5);
      }

      _prevPos.copy(e.position);
      e.phase += e.orbitSpeed * worldDt;
      this.computeOrbitPosition(e, e.position);

      const distToPlayer = e.position.distanceTo(playerPos);
      if (e.archetype === 'scout') {
        // 小型スカウト機はロックオン時または近距離で左右回避ジグザグ機動
        if (e.id === lockedEnemyId || distToPlayer < 85) {
          e.evadeTimer += worldDt * 4.5;
          _dir.subVectors(e.position, playerPos).normalize();
          _rightXZ.set(-_dir.z, 0, _dir.x);
          e.position.addScaledVector(_rightXZ, Math.sin(e.evadeTimer) * 9.5);
          e.position.y += Math.cos(e.evadeTimer * 1.3) * 4.5;
        }
      } else if (distToPlayer < 95 && distToPlayer > 28) {
        // 通常ドローンは接近したプレイヤーに軽く間合いを合わせる
        e.center.x = THREE.MathUtils.lerp(e.center.x, playerPos.x, worldDt * 0.18);
        e.center.z = THREE.MathUtils.lerp(e.center.z, playerPos.z, worldDt * 0.18);
        e.orbitAlt = THREE.MathUtils.lerp(
          e.orbitAlt,
          THREE.MathUtils.clamp(playerPos.y + 10, 62, 125),
          worldDt * 0.35
        );
      }

      if (worldDt > 1e-5) {
        e.velocity.subVectors(e.position, _prevPos).divideScalar(worldDt);
      }
    }
  }

  private respawnEnemy(enemy: FlyingEnemy, playerPos: THREE.Vector3): void {
    const angle = this.prng.range(0, Math.PI * 2);
    const dist = this.prng.range(115, 255);
    enemy.center.set(
      THREE.MathUtils.clamp(playerPos.x + Math.cos(angle) * dist, -580, 580),
      this.prng.range(66, 116),
      THREE.MathUtils.clamp(playerPos.z + Math.sin(angle) * dist, -740, 380)
    );
    enemy.orbitAlt = enemy.center.y;
    enemy.phase = this.prng.range(0, Math.PI * 2);
    enemy.hp = enemy.maxHp;
    enemy.alive = true;
    enemy.damageFlash = 0;
    enemy.respawnTimer = 0;
    enemy.evadeTimer = 0;
    this.computeOrbitPosition(enemy, enemy.position);
  }

  private updateProjectiles(
    dt: number,
    playerPos: THREE.Vector3,
    hits: EnemyHitEvent[],
    kills: EnemyKillEvent[]
  ): void {
    for (let i = 0; i < this.projectiles.length; i += 1) {
      const p = this.projectiles[i];
      if (!p.active) continue;

      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        continue;
      }

      // ロックオン先が生存中なら滑らかにホーミング誘導
      if (p.targetEnemyId !== null) {
        const target = this.getEnemyById(p.targetEnemyId);
        if (target && target.alive) {
          _desiredDir.subVectors(target.position, p.position);
          if (_desiredDir.lengthSq() > 1e-4) {
            _desiredDir.normalize();
            const curSpeed = p.velocity.length() || COMBAT_CONFIG.PROJECTILE_SPEED;
            _dir.copy(p.velocity).divideScalar(curSpeed);
            _dir.lerp(_desiredDir, Math.min(1, COMBAT_CONFIG.PROJECTILE_HOMING_TURN * dt)).normalize();
            p.velocity.copy(_dir).multiplyScalar(COMBAT_CONFIG.PROJECTILE_SPEED);
          }
        }
      }

      _prevPos.copy(p.position);
      p.position.addScaledVector(p.velocity, dt);

      // 線分 [_prevPos, p.position] と生存敵球の最短距離でトンネルなし命中判定
      for (let eIdx = 0; eIdx < this.enemies.length; eIdx += 1) {
        const enemy = this.enemies[eIdx];
        if (!enemy.alive) continue;

        const hitRadius = enemy.radius + 1.45;
        if (segmentPointDistSq(_prevPos, p.position, enemy.position) <= hitRadius * hitRadius) {
          p.active = false;
          enemy.hp -= 1;
          enemy.damageFlash = 1.0;

          if (enemy.hp <= 0) {
            enemy.alive = false;
            enemy.respawnTimer = COMBAT_CONFIG.ENEMY_RESPAWN_DELAY;
            this.kills += 1;
            this.airCombo += 1;
            this.airComboTimer = COMBAT_CONFIG.KILL_COMBO_TIMEOUT;
            this.focusGauge = Math.min(
              COMBAT_CONFIG.FOCUS_MAX,
              this.focusGauge + COMBAT_CONFIG.FOCUS_KILL_REFUND
            );

            kills.push({
              enemyId: enemy.id,
              archetype: enemy.archetype,
              position: enemy.position.clone(),
              totalKills: this.kills,
              airCombo: this.airCombo,
            });
          } else {
            hits.push({
              enemyId: enemy.id,
              archetype: enemy.archetype,
              position: enemy.position.clone(),
              remainingHp: enemy.hp,
            });
          }
          break;
        }
      }

      // プレイヤーから離れすぎた弾は掃除
      if (p.active && p.position.distanceToSquared(playerPos) > 420 * 420) {
        p.active = false;
      }
    }
  }
}

function segmentPointDistSq(
  a: THREE.Vector3,
  b: THREE.Vector3,
  point: THREE.Vector3
): number {
  _seg.subVectors(b, a);
  const lenSq = _seg.lengthSq();
  if (lenSq < 1e-6) {
    return a.distanceToSquared(point);
  }
  _toPoint.subVectors(point, a);
  const t = THREE.MathUtils.clamp(_toPoint.dot(_seg) / lenSq, 0, 1);
  _closest.copy(a).addScaledVector(_seg, t);
  return _closest.distanceToSquared(point);
}
