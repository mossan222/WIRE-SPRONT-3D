import * as THREE from 'three';
import type { FlyingEnemy, PlasmaProjectile } from './CombatSystem';

const DEBRIS_COUNT = 96;
const SHOCK_POOL_SIZE = 6;
const TRAIL_POINTS = 10;

interface EnemyVisual {
  enemyId: number;
  group: THREE.Group;
  bodyMat: THREE.MeshStandardMaterial;
  spinPart: THREE.Object3D;
  beaconRing: THREE.Mesh;
  trailLine: THREE.Line;
  trailGeo: THREE.BufferGeometry;
  trailHistory: THREE.Vector3[];
  wasAlive: boolean;
}

interface DebrisParticle {
  active: boolean;
  life: number;
  maxLife: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rot: THREE.Euler;
  rotSpeed: THREE.Vector3;
  scale: number;
}

interface ShockwaveItem {
  active: boolean;
  life: number;
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
}

/**
 * 空飛ぶ敵（通常ドローン・高速小型機）・プラズマ弾・撃破爆発破片を描画する3Dレンダラー
 */
export class CombatRenderer {
  private readonly rootGroup = new THREE.Group();
  private readonly enemyVisuals = new Map<number, EnemyVisual>();

  private readonly shotCoreInst: THREE.InstancedMesh;
  private readonly shotGlowInst: THREE.InstancedMesh;

  private readonly debris: DebrisParticle[] = [];
  private readonly debrisInst: THREE.InstancedMesh;
  private debrisCursor = 0;

  private readonly shockwaves: ShockwaveItem[] = [];

  private readonly dummy = new THREE.Object3D();
  private readonly yAxis = new THREE.Vector3(0, 1, 0);
  private readonly dirVec = new THREE.Vector3();
  private readonly lookTarget = new THREE.Vector3();
  private readonly quat = new THREE.Quaternion();

  constructor(scene: THREE.Scene, enemies: readonly FlyingEnemy[]) {
    scene.add(this.rootGroup);

    // 1. プラズマエネルギー弾プール（InstancedMesh 2層）
    const maxShots = 24;
    const coreGeo = new THREE.CylinderGeometry(0.18, 0.18, 3.6, 6);
    const coreMat = new THREE.MeshBasicMaterial({ color: 0xfff3b0 });
    this.shotCoreInst = new THREE.InstancedMesh(coreGeo, coreMat, maxShots);
    this.shotCoreInst.frustumCulled = false;

    const glowGeo = new THREE.CylinderGeometry(0.45, 0.45, 4.4, 6);
    const glowMat = new THREE.MeshBasicMaterial({
      color: 0xff4d6d,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
    });
    this.shotGlowInst = new THREE.InstancedMesh(glowGeo, glowMat, maxShots);
    this.shotGlowInst.frustumCulled = false;

    this.dummy.scale.setScalar(0);
    this.dummy.updateMatrix();
    for (let i = 0; i < maxShots; i += 1) {
      this.shotCoreInst.setMatrixAt(i, this.dummy.matrix);
      this.shotGlowInst.setMatrixAt(i, this.dummy.matrix);
    }
    this.rootGroup.add(this.shotCoreInst);
    this.rootGroup.add(this.shotGlowInst);

    // 2. 撃破爆発ローポリ破片プール（InstancedMesh）
    const debrisGeo = new THREE.OctahedronGeometry(0.5, 0);
    const debrisMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.6,
      flatShading: true,
    });
    this.debrisInst = new THREE.InstancedMesh(debrisGeo, debrisMat, DEBRIS_COUNT);
    this.debrisInst.frustumCulled = false;

    for (let i = 0; i < DEBRIS_COUNT; i += 1) {
      this.debris.push({
        active: false,
        life: 0,
        maxLife: 0.9,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        rot: new THREE.Euler(),
        rotSpeed: new THREE.Vector3(),
        scale: 0,
      });
      this.debrisInst.setMatrixAt(i, this.dummy.matrix);
      this.debrisInst.setColorAt(i, new THREE.Color(0xff595e));
    }
    this.debrisInst.instanceMatrix.needsUpdate = true;
    if (this.debrisInst.instanceColor) this.debrisInst.instanceColor.needsUpdate = true;
    this.rootGroup.add(this.debrisInst);

    // 3. 爆発衝撃波リングプール
    const shockGeo = new THREE.RingGeometry(1.0, 2.2, 24);
    for (let i = 0; i < SHOCK_POOL_SIZE; i += 1) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xff6b35,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(shockGeo, mat);
      mesh.visible = false;
      this.rootGroup.add(mesh);
      this.shockwaves.push({
        active: false,
        life: 0,
        mesh,
        mat,
      });
    }

    // 4. 敵3Dメッシュ生成
    this.syncEnemies(enemies);
  }

  /**
   * 敵配列とビジュアルマップを同期する（初期化・リトライ時用）
   */
  public syncEnemies(enemies: readonly FlyingEnemy[]): void {
    for (const vis of this.enemyVisuals.values()) {
      this.rootGroup.remove(vis.group);
      this.rootGroup.remove(vis.trailLine);
      vis.trailGeo.dispose();
    }
    this.enemyVisuals.clear();

    for (let i = 0; i < enemies.length; i += 1) {
      const enemy = enemies[i];
      const vis = this.createEnemyVisual(enemy);
      this.enemyVisuals.set(enemy.id, vis);
      this.rootGroup.add(vis.group);
      this.rootGroup.add(vis.trailLine);
    }
  }

  /**
   * 非撃破ヒット時の小火花を発生させる
   */
  public spawnHitSpark(position: THREE.Vector3): void {
    const colors = [0xffd166, 0xff4d6d, 0xffffff];
    for (let i = 0; i < 8; i += 1) {
      this.emitDebris(position, colors[i % colors.length], 0.55, 22);
    }
  }

  /**
   * 敵撃破時のローポリ破片爆発＋衝撃波リングを発生させる
   */
  public spawnExplosion(position: THREE.Vector3, isScout: boolean): void {
    const colors = [0xff3b58, 0xff9f1c, 0xffd166, 0x334155];
    const count = isScout ? 20 : 28;
    for (let i = 0; i < count; i += 1) {
      this.emitDebris(position, colors[i % colors.length], isScout ? 1.05 : 1.35, 36);
    }

    for (let i = 0; i < this.shockwaves.length; i += 1) {
      const s = this.shockwaves[i];
      if (!s.active) {
        s.active = true;
        s.life = 1.0;
        s.mesh.visible = true;
        s.mesh.position.copy(position);
        s.mesh.scale.setScalar(1);
        s.mat.opacity = 0.95;
        break;
      }
    }
  }

  /**
   * 毎フレーム敵モデル・トレイル・プラズマ弾・爆発破片・衝撃波を更新する
   */
  public update(
    dt: number,
    elapsedTime: number,
    camera: THREE.Camera,
    enemies: readonly FlyingEnemy[],
    projectiles: readonly PlasmaProjectile[],
    lockedEnemyId: number | null
  ): void {
    // 1. 敵更新
    for (let i = 0; i < enemies.length; i += 1) {
      const enemy = enemies[i];
      const vis = this.enemyVisuals.get(enemy.id);
      if (!vis) continue;

      if (!enemy.alive) {
        vis.group.visible = false;
        vis.trailLine.visible = false;
        vis.wasAlive = false;
        continue;
      }

      if (!vis.wasAlive) {
        vis.wasAlive = true;
        for (let t = 0; t < TRAIL_POINTS; t += 1) {
          vis.trailHistory[t].copy(enemy.position);
        }
      }

      vis.group.visible = true;
      vis.trailLine.visible = true;
      vis.group.position.copy(enemy.position);

      // 進行方向へ機体を向ける
      if (enemy.velocity.lengthSq() > 0.5) {
        this.lookTarget.copy(enemy.position).add(enemy.velocity);
        vis.group.lookAt(this.lookTarget);
      }

      // ローター／エネルギーリング回転
      vis.spinPart.rotation.z = elapsedTime * (enemy.archetype === 'scout' ? 10 : 6);
      vis.spinPart.rotation.y = elapsedTime * 2.4;

      // 遠距離視認用マーカーをカメラ向きに
      vis.beaconRing.quaternion.copy(vis.group.quaternion).invert().multiply(camera.quaternion);
      const isLocked = enemy.id === lockedEnemyId;
      vis.beaconRing.scale.setScalar(isLocked ? 1.25 + Math.sin(elapsedTime * 14) * 0.14 : 1.0);

      // 被弾ダメージフラッシュ
      if (enemy.damageFlash > 0.01) {
        vis.bodyMat.emissive.setHex(0xffffff);
        vis.bodyMat.emissiveIntensity = enemy.damageFlash * 2.2;
      } else {
        vis.bodyMat.emissive.setHex(0x2a0814);
        vis.bodyMat.emissiveIntensity = 0.25;
      }

      // 敵発光トレイル更新
      for (let t = TRAIL_POINTS - 1; t > 0; t -= 1) {
        vis.trailHistory[t].copy(vis.trailHistory[t - 1]);
      }
      vis.trailHistory[0].copy(enemy.position);
      const attr = vis.trailGeo.getAttribute('position') as THREE.BufferAttribute;
      for (let t = 0; t < TRAIL_POINTS; t += 1) {
        const pt = vis.trailHistory[t];
        attr.setXYZ(t, pt.x, pt.y, pt.z);
      }
      attr.needsUpdate = true;
    }

    // 2. プラズマ弾 InstancedMesh 更新
    for (let i = 0; i < projectiles.length; i += 1) {
      const p = projectiles[i];
      if (!p.active) {
        this.dummy.scale.setScalar(0);
        this.dummy.updateMatrix();
        this.shotCoreInst.setMatrixAt(i, this.dummy.matrix);
        this.shotGlowInst.setMatrixAt(i, this.dummy.matrix);
        continue;
      }

      this.dirVec.copy(p.velocity);
      if (this.dirVec.lengthSq() > 1e-4) {
        this.dirVec.normalize();
      } else {
        this.dirVec.set(0, 0, -1);
      }
      this.quat.setFromUnitVectors(this.yAxis, this.dirVec);

      this.dummy.position.copy(p.position);
      this.dummy.quaternion.copy(this.quat);
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.shotCoreInst.setMatrixAt(i, this.dummy.matrix);
      this.shotGlowInst.setMatrixAt(i, this.dummy.matrix);
    }
    this.shotCoreInst.instanceMatrix.needsUpdate = true;
    this.shotGlowInst.instanceMatrix.needsUpdate = true;

    // 3. 爆発破片更新
    let debrisUpdated = false;
    for (let i = 0; i < DEBRIS_COUNT; i += 1) {
      const d = this.debris[i];
      if (!d.active) continue;

      debrisUpdated = true;
      d.life -= dt;
      if (d.life <= 0) {
        d.active = false;
        this.dummy.scale.setScalar(0);
        this.dummy.updateMatrix();
        this.debrisInst.setMatrixAt(i, this.dummy.matrix);
        continue;
      }

      d.vel.y -= 26 * dt;
      d.pos.addScaledVector(d.vel, dt);
      d.rot.x += d.rotSpeed.x * dt;
      d.rot.y += d.rotSpeed.y * dt;
      d.rot.z += d.rotSpeed.z * dt;

      const t = d.life / d.maxLife;
      this.dummy.position.copy(d.pos);
      this.dummy.rotation.copy(d.rot);
      this.dummy.scale.setScalar(d.scale * (0.35 + 0.65 * t));
      this.dummy.updateMatrix();
      this.debrisInst.setMatrixAt(i, this.dummy.matrix);
    }
    if (debrisUpdated) {
      this.debrisInst.instanceMatrix.needsUpdate = true;
    }

    // 4. 爆発衝撃波リング更新
    for (let i = 0; i < this.shockwaves.length; i += 1) {
      const s = this.shockwaves[i];
      if (!s.active) continue;

      s.life -= dt * 2.5;
      if (s.life <= 0) {
        s.active = false;
        s.mesh.visible = false;
        continue;
      }
      const progress = 1 - s.life;
      s.mesh.lookAt(camera.position);
      s.mesh.scale.setScalar(1 + progress * 11);
      s.mat.opacity = s.life * 0.92;
    }
  }

  private emitDebris(
    origin: THREE.Vector3,
    colorHex: number,
    scale: number,
    speedRange: number
  ): void {
    const idx = this.debrisCursor;
    this.debrisCursor = (this.debrisCursor + 1) % DEBRIS_COUNT;
    const d = this.debris[idx];
    d.active = true;
    d.maxLife = 0.55 + Math.random() * 0.55;
    d.life = d.maxLife;
    d.scale = scale * (0.7 + Math.random() * 0.75);
    d.pos.set(
      origin.x + (Math.random() - 0.5) * 1.6,
      origin.y + (Math.random() - 0.5) * 1.6,
      origin.z + (Math.random() - 0.5) * 1.6
    );
    d.vel.set(
      (Math.random() - 0.5) * speedRange,
      (Math.random() - 0.15) * speedRange * 0.85,
      (Math.random() - 0.5) * speedRange
    );
    d.rot.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
    d.rotSpeed.set(
      (Math.random() - 0.5) * 14,
      (Math.random() - 0.5) * 14,
      (Math.random() - 0.5) * 14
    );

    this.debrisInst.setColorAt(idx, new THREE.Color(colorHex));
    if (this.debrisInst.instanceColor) this.debrisInst.instanceColor.needsUpdate = true;
  }

  private createEnemyVisual(enemy: FlyingEnemy): EnemyVisual {
    const group = new THREE.Group();
    const isScout = enemy.archetype === 'scout';

    const bodyMat = new THREE.MeshStandardMaterial({
      color: isScout ? 0x1e293b : 0x2a354d,
      emissive: 0x2a0814,
      emissiveIntensity: 0.25,
      roughness: 0.55,
      metalness: 0.35,
      flatShading: true,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.7,
      flatShading: true,
    });
    const coreMat = new THREE.MeshBasicMaterial({ color: 0xff2a4b });
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xff546f });

    const spinPart = new THREE.Group();

    if (isScout) {
      // 高速小型機（デルタウィング戦闘ドローン）
      const noseGeo = new THREE.ConeGeometry(0.95, 3.8, 5);
      noseGeo.rotateX(Math.PI / 2); // 先端 +Z (lookAt方向)
      const nose = new THREE.Mesh(noseGeo, bodyMat);
      nose.castShadow = true;
      group.add(nose);

      const wingGeo = new THREE.BoxGeometry(4.4, 0.18, 1.5);
      const wings = new THREE.Mesh(wingGeo, accentMat);
      wings.position.set(0, 0, -0.45);
      wings.castShadow = true;
      group.add(wings);

      const coreGeo = new THREE.SphereGeometry(0.55, 8, 8);
      const core = new THREE.Mesh(coreGeo, coreMat);
      core.position.set(0, 0.35, 0.3);
      group.add(core);

      const ringGeo = new THREE.TorusGeometry(1.45, 0.16, 6, 14);
      const ring = new THREE.Mesh(ringGeo, ringMat);
      spinPart.add(ring);
      spinPart.position.set(0, 0, -1.2);
      group.add(spinPart);
    } else {
      // 通常ドローン（八面体ボディ＋4ローター＋回転エネルギーリング）
      const hullGeo = new THREE.OctahedronGeometry(1.75, 0);
      const hull = new THREE.Mesh(hullGeo, bodyMat);
      hull.scale.set(1.25, 0.82, 1.25);
      hull.castShadow = true;
      group.add(hull);

      const plateGeo = new THREE.BoxGeometry(3.4, 0.35, 1.1);
      const plate = new THREE.Mesh(plateGeo, accentMat);
      plate.castShadow = true;
      group.add(plate);

      const coreGeo = new THREE.SphereGeometry(0.75, 8, 8);
      const core = new THREE.Mesh(coreGeo, coreMat);
      core.position.set(0, 0.15, 1.05);
      group.add(core);

      const ringGeo = new THREE.TorusGeometry(2.55, 0.2, 6, 16);
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = Math.PI * 0.5;
      spinPart.add(ring);

      const rotorGeo = new THREE.BoxGeometry(0.85, 0.1, 0.22);
      for (const [rx, rz] of [
        [-2.2, -2.2],
        [2.2, -2.2],
        [-2.2, 2.2],
        [2.2, 2.2],
      ]) {
        const rotor = new THREE.Mesh(rotorGeo, accentMat);
        rotor.position.set(rx, 0.6, rz);
        spinPart.add(rotor);
      }
      group.add(spinPart);
    }

    // 遠距離からでも見つけやすい控えめな赤いマーカーリング
    const beaconGeo = new THREE.RingGeometry(isScout ? 2.5 : 3.2, isScout ? 2.9 : 3.65, 16);
    const beaconMat = new THREE.MeshBasicMaterial({
      color: 0xff3b58,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.58,
    });
    const beaconRing = new THREE.Mesh(beaconGeo, beaconMat);
    group.add(beaconRing);

    // 飛行軌跡トレイルライン
    const trailHistory: THREE.Vector3[] = [];
    const posArr = new Float32Array(TRAIL_POINTS * 3);
    for (let i = 0; i < TRAIL_POINTS; i += 1) {
      trailHistory.push(enemy.position.clone());
      posArr[i * 3] = enemy.position.x;
      posArr[i * 3 + 1] = enemy.position.y;
      posArr[i * 3 + 2] = enemy.position.z;
    }
    const trailGeo = new THREE.BufferGeometry();
    trailGeo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    const trailMat = new THREE.LineBasicMaterial({
      color: 0xff4d6d,
      transparent: true,
      opacity: 0.52,
    });
    const trailLine = new THREE.Line(trailGeo, trailMat);
    trailLine.frustumCulled = false;

    return {
      enemyId: enemy.id,
      group,
      bodyMat,
      spinPart,
      beaconRing,
      trailLine,
      trailGeo,
      trailHistory,
      wasAlive: true,
    };
  }
}
