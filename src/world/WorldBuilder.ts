import * as THREE from 'three';
import { PHYSICS_CONFIG } from '../config/physicsConfig';
import { SeededPRNG } from '../core/PRNG';
import type { AnchorNode, BoostRingData, PlatformBox, WorldData } from './types';

interface TowerSpec {
  x: number;
  z: number;
  w: number;
  d: number;
  baseY: number;
  h: number;
  colorIndex: number;
}

interface ArchSpec {
  x: number;
  y: number;
  z: number;
  yaw: number;
  span: number;
  height: number;
}

interface RingVisual {
  group: THREE.Group;
  innerRing: THREE.Mesh;
  outerMat: THREE.MeshStandardMaterial;
  innerMat: THREE.MeshBasicMaterial;
}

/**
 * プロシージャルジオメトリを用いて広大な3Dオープンワールドを構築・描画するビルダー
 */
export class WorldBuilder {
  public readonly rootGroup = new THREE.Group();
  private readonly ringVisuals: RingVisual[] = [];
  private readonly targetHighlight: THREE.Group;
  private readonly targetRingMesh: THREE.Mesh;
  private readonly attachedHighlight: THREE.Group;

  private worldData: WorldData | null = null;

  constructor(scene: THREE.Scene) {
    scene.add(this.rootGroup);

    // ロックオン中のアンカーを3D空間上でもハイライトするマーカー
    this.targetHighlight = new THREE.Group();
    const lockGeo = new THREE.RingGeometry(2.3, 2.9, 24);
    const lockMat = new THREE.MeshBasicMaterial({
      color: 0x22f3ff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
    });
    this.targetRingMesh = new THREE.Mesh(lockGeo, lockMat);
    this.targetHighlight.add(this.targetRingMesh);
    this.targetHighlight.visible = false;
    scene.add(this.targetHighlight);

    // 現在ワイヤー接続中のアンカーマーカー
    this.attachedHighlight = new THREE.Group();
    const attachGeo = new THREE.TorusGeometry(2.6, 0.22, 8, 24);
    const attachMat = new THREE.MeshBasicMaterial({
      color: 0xffd15c,
      transparent: true,
      opacity: 0.95,
    });
    const attachMesh = new THREE.Mesh(attachGeo, attachMat);
    this.attachedHighlight.add(attachMesh);
    this.attachedHighlight.visible = false;
    scene.add(this.attachedHighlight);
  }

  /**
   * シード値から決定論的に3Dオープンワールドを生成してシーンに構築する
   */
  public buildOpenWorld(seed: string = 'OPEN-CITY-01'): WorldData {
    this.clearRoot();
    this.ringVisuals.length = 0;

    const prng = new SeededPRNG(seed);
    const anchors: AnchorNode[] = [];
    const platforms: PlatformBox[] = [];
    const boostRings: BoostRingData[] = [];
    const towers: TowerSpec[] = [];
    const arches: ArchSpec[] = [];

    let nextAnchorId = 1;
    let nextRingId = 1;

    const addAnchor = (x: number, y: number, z: number, kind: AnchorNode['kind']): void => {
      anchors.push({
        id: nextAnchorId,
        position: new THREE.Vector3(x, y, z),
        kind,
      });
      nextAnchorId += 1;
    };

    const addRing = (
      x: number,
      y: number,
      z: number,
      normal: THREE.Vector3,
      radius: number = 9.5
    ): void => {
      boostRings.push({
        id: nextRingId,
        position: new THREE.Vector3(x, y, z),
        normal: normal.clone().normalize(),
        radius,
        lastTriggeredAt: -999,
        flashIntensity: 0,
      });
      nextRingId += 1;
    };

    // 1. スタート発射デッキ（[0, 56, -8] 中心、幅24m・長さ64m）
    const startDeckCenter = new THREE.Vector3(0, 56, -8);
    const startDeckHalf = new THREE.Vector3(12, 2.5, 32);
    platforms.push({ center: startDeckCenter, halfSize: startDeckHalf });
    this.buildStartDeckVisual(startDeckCenter, startDeckHalf);

    // 2. 最初の5秒で極上のスイング体験を味わえる導入スカイハイウェイ (-Z方向へ伸びる高速回廊)
    addAnchor(0, 86, -48, 'floating');
    addAnchor(-22, 92, -96, 'floating');
    addAnchor(22, 96, -148, 'floating');
    addRing(0, 74, -84, new THREE.Vector3(0, 0.08, -1), 10.5);

    // 連続スカイハイウェイ（Z = -190 から -820 までカーブしながら展開）
    let laneX = 0;
    let laneY = 88;
    for (let step = 0; step < 12; step += 1) {
      const z = -195 - step * 54;
      laneX = Math.sin(step * 0.55) * 48;
      laneY = 88 + Math.cos(step * 0.65) * 14;

      // 左右交互または頭上のスイングアンカー
      const sideOffset = step % 2 === 0 ? -18 : 18;
      addAnchor(laneX + sideOffset, laneY + 18, z, 'arch');
      arches.push({
        x: laneX,
        y: laneY - 26,
        z,
        yaw: Math.cos(step * 0.55) * 0.24,
        span: 42,
        height: 46,
      });

      if (step % 2 === 1) {
        const nextX = Math.sin((step + 0.5) * 0.55) * 48;
        const dir = new THREE.Vector3(nextX - laneX, 0.06, -54).normalize();
        addRing(laneX, laneY - 2, z - 24, dir, 9.5);
      }
    }

    // 3. 大規模オープンワールドリング（左右・後方にも自由に飛び回れる周回スカイサーキット）
    const circuitCount = 26;
    const circuitRadiusX = 340;
    const circuitRadiusZ = 380;
    for (let i = 0; i < circuitCount; i += 1) {
      const t = (i / circuitCount) * Math.PI * 2;
      const cx = Math.sin(t) * circuitRadiusX;
      const cz = -240 + Math.cos(t) * circuitRadiusZ;
      // スタート台付近の空間は空ける
      if (Math.hypot(cx, cz) < 95) continue;

      const alt = 75 + Math.sin(t * 3) * 28 + prng.range(-6, 10);
      addAnchor(cx, alt + 22, cz, 'floating');

      // 外側と内側にサブアンカーを配置して進路変更しやすくする
      const radialX = Math.sin(t);
      const radialZ = Math.cos(t);
      addAnchor(cx + radialX * 36, alt + 16, cz + radialZ * 36, 'floating');

      if (i % 3 === 0) {
        const tangent = new THREE.Vector3(Math.cos(t) * circuitRadiusX, 0.05, -Math.sin(t) * circuitRadiusZ).normalize();
        addRing(cx, alt - 4, cz, tangent, 10);
      }
    }

    // 4. 高層サイバータワー群（周囲のランドマーク＆側面・頂上アンカー）
    const towerCount = 84;
    for (let i = 0; i < towerCount; i += 1) {
      const angle = prng.range(0, Math.PI * 2);
      const radius = prng.range(95, 680);
      const tx = Math.cos(angle) * radius;
      const tz = -140 + Math.sin(angle) * radius;

      // スタート滑走路直前(x付近かつzが0〜-110)は回避
      if (Math.abs(tx) < 42 && tz > -130 && tz < 65) continue;

      const w = prng.range(18, 38);
      const d = prng.range(18, 38);
      const baseY = -52;
      const topY = prng.range(48, 175);
      const h = topY - baseY;

      towers.push({
        x: tx,
        z: tz,
        w,
        d,
        baseY,
        h,
        colorIndex: i % 3,
      });

      // タワー上空アンカー
      if (i % 2 === 0 || radius < 420) {
        addAnchor(tx, topY + 24, tz, 'tower');
      }
      // タワー中腹の側面アンカー（高層ビル街のスイング用）
      if (topY > 95 && i % 3 === 0) {
        const sideAngle = prng.range(0, Math.PI * 2);
        addAnchor(
          tx + Math.cos(sideAngle) * (w * 0.75 + 14),
          topY - 28,
          tz + Math.sin(sideAngle) * (d * 0.75 + 14),
          'tower'
        );
      }
    }

    // 5. 高高度の浮遊アイランドプラットフォーム＆高空アンカー
    const islandSpots = [
      new THREE.Vector3(-140, 78, -220),
      new THREE.Vector3(150, 86, -260),
      new THREE.Vector3(0, 102, -520),
      new THREE.Vector3(-230, 92, -460),
      new THREE.Vector3(240, 96, -480),
      new THREE.Vector3(0, 82, 190),
    ];
    for (const spot of islandSpots) {
      const half = new THREE.Vector3(18, 2, 18);
      platforms.push({ center: spot, halfSize: half });
      this.buildFloatingIslandVisual(spot, half);
      addAnchor(spot.x, spot.y + 34, spot.z, 'floating');
    }

    // 6. 実メッシュ生成（InstancedMesh活用でドローコール削減）
    this.buildTowersInstanced(towers);
    this.buildArchesInstanced(arches);
    this.buildAnchorsInstanced(anchors);
    this.buildBoostRingsVisual(boostRings);

    const spawnPosition = new THREE.Vector3(...PHYSICS_CONFIG.SPAWN_POSITION);
    this.worldData = {
      seed,
      anchors,
      platforms,
      boostRings,
      spawnPosition,
    };

    return this.worldData;
  }

  /**
   * 毎フレームの演出更新（リング回転・通過フラッシュ・ロックオンハイライト）
   */
  public updateVisuals(
    dt: number,
    elapsedTime: number,
    camera: THREE.Camera,
    lockedAnchor: AnchorNode | null,
    attachedAnchorPos: THREE.Vector3 | null
  ): void {
    if (this.worldData) {
      const rings = this.worldData.boostRings;
      for (let i = 0; i < rings.length && i < this.ringVisuals.length; i += 1) {
        const data = rings[i];
        const vis = this.ringVisuals[i];
        vis.innerRing.rotation.z = elapsedTime * 2.4 + i * 0.5;
        if (data.flashIntensity > 0) {
          data.flashIntensity = Math.max(0, data.flashIntensity - dt * 2.8);
        }
        const scale = 1 + data.flashIntensity * 0.24;
        vis.group.scale.setScalar(scale);
        vis.outerMat.emissiveIntensity = 1.2 + data.flashIntensity * 3.0;
        vis.innerMat.opacity = 0.72 + data.flashIntensity * 0.28;
      }
    }

    if (lockedAnchor) {
      this.targetHighlight.visible = true;
      this.targetHighlight.position.copy(lockedAnchor.position);
      this.targetHighlight.quaternion.copy(camera.quaternion);
      this.targetRingMesh.rotation.z = elapsedTime * 3.2;
      const pulse = 1 + Math.sin(elapsedTime * 8) * 0.1;
      this.targetHighlight.scale.setScalar(pulse);
    } else {
      this.targetHighlight.visible = false;
    }

    if (attachedAnchorPos) {
      this.attachedHighlight.visible = true;
      this.attachedHighlight.position.copy(attachedAnchorPos);
      this.attachedHighlight.rotation.y = elapsedTime * 5.0;
      this.attachedHighlight.rotation.x = Math.sin(elapsedTime * 4.0) * 0.5;
    } else {
      this.attachedHighlight.visible = false;
    }
  }

  private buildStartDeckVisual(center: THREE.Vector3, half: THREE.Vector3): void {
    const deckGeo = new THREE.BoxGeometry(half.x * 2, half.y * 2, half.z * 2);
    const deckMat = new THREE.MeshStandardMaterial({
      color: 0x101c38,
      metalness: 0.65,
      roughness: 0.35,
    });
    const deckMesh = new THREE.Mesh(deckGeo, deckMat);
    deckMesh.position.copy(center);
    this.rootGroup.add(deckMesh);

    // 滑走路の中央ネオンガイド＆エッジライト
    const stripeGeo = new THREE.BoxGeometry(1.4, 0.12, half.z * 1.9);
    const stripeMat = new THREE.MeshBasicMaterial({ color: 0x22f3ff });
    const stripe = new THREE.Mesh(stripeGeo, stripeMat);
    stripe.position.set(center.x, center.y + half.y + 0.06, center.z);
    this.rootGroup.add(stripe);

    const railGeo = new THREE.BoxGeometry(0.45, 0.35, half.z * 2);
    const railMat = new THREE.MeshBasicMaterial({ color: 0xff42b8 });
    for (const side of [-1, 1]) {
      const rail = new THREE.Mesh(railGeo, railMat);
      rail.position.set(center.x + side * (half.x - 0.5), center.y + half.y + 0.15, center.z);
      this.rootGroup.add(rail);
    }

    // 発射ゲートアーチ
    const gateMat = new THREE.MeshBasicMaterial({ color: 0x22f3ff });
    const pillarGeo = new THREE.BoxGeometry(0.8, 12, 0.8);
    for (const side of [-1, 1]) {
      const p = new THREE.Mesh(pillarGeo, gateMat);
      p.position.set(center.x + side * (half.x - 1), center.y + half.y + 6, center.z - half.z + 2);
      this.rootGroup.add(p);
    }
    const barGeo = new THREE.BoxGeometry(half.x * 2 - 1.2, 0.8, 0.8);
    const bar = new THREE.Mesh(barGeo, gateMat);
    bar.position.set(center.x, center.y + half.y + 12, center.z - half.z + 2);
    this.rootGroup.add(bar);
  }

  private buildFloatingIslandVisual(center: THREE.Vector3, half: THREE.Vector3): void {
    const geo = new THREE.BoxGeometry(half.x * 2, half.y * 2, half.z * 2);
    const mat = new THREE.MeshStandardMaterial({
      color: 0x122246,
      metalness: 0.55,
      roughness: 0.4,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(center);
    this.rootGroup.add(mesh);

    const trimGeo = new THREE.BoxGeometry(half.x * 2 + 0.4, 0.4, half.z * 2 + 0.4);
    const trimMat = new THREE.MeshBasicMaterial({ color: 0x35e8ff });
    const trim = new THREE.Mesh(trimGeo, trimMat);
    trim.position.set(center.x, center.y + half.y - 0.1, center.z);
    this.rootGroup.add(trim);
  }

  private buildTowersInstanced(towers: readonly TowerSpec[]): void {
    if (towers.length === 0) return;

    const bodyGeo = new THREE.BoxGeometry(1, 1, 1);
    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0x0b1630,
      metalness: 0.7,
      roughness: 0.32,
    });
    const bodyInst = new THREE.InstancedMesh(bodyGeo, bodyMat, towers.length);

    const capGeo = new THREE.BoxGeometry(1.03, 1.4, 1.03);
    const capMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const capInst = new THREE.InstancedMesh(capGeo, capMat, towers.length);

    const dummy = new THREE.Object3D();
    const palette = [
      new THREE.Color(0x1cf2ff),
      new THREE.Color(0xff42b8),
      new THREE.Color(0x6d7cff),
    ];

    for (let i = 0; i < towers.length; i += 1) {
      const t = towers[i];
      dummy.position.set(t.x, t.baseY + t.h * 0.5, t.z);
      dummy.scale.set(t.w, t.h, t.d);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      bodyInst.setMatrixAt(i, dummy.matrix);

      dummy.position.set(t.x, t.baseY + t.h - 0.7, t.z);
      dummy.scale.set(t.w, 1, t.d);
      dummy.updateMatrix();
      capInst.setMatrixAt(i, dummy.matrix);
      capInst.setColorAt(i, palette[t.colorIndex]);
    }

    bodyInst.instanceMatrix.needsUpdate = true;
    capInst.instanceMatrix.needsUpdate = true;
    if (capInst.instanceColor) capInst.instanceColor.needsUpdate = true;

    this.rootGroup.add(bodyInst);
    this.rootGroup.add(capInst);
  }

  private buildArchesInstanced(arches: readonly ArchSpec[]): void {
    if (arches.length === 0) return;

    const colGeo = new THREE.BoxGeometry(2.6, 1, 2.6);
    const colMat = new THREE.MeshStandardMaterial({
      color: 0x152752,
      metalness: 0.65,
      roughness: 0.3,
    });
    const pillarInst = new THREE.InstancedMesh(colGeo, colMat, arches.length * 2);

    const beamGeo = new THREE.BoxGeometry(1, 2.4, 3.2);
    const beamMat = new THREE.MeshBasicMaterial({ color: 0x2de2ff });
    const beamInst = new THREE.InstancedMesh(beamGeo, beamMat, arches.length);

    const dummy = new THREE.Object3D();
    for (let i = 0; i < arches.length; i += 1) {
      const a = arches[i];
      const cos = Math.cos(a.yaw);
      const sin = Math.sin(a.yaw);
      const halfSpan = a.span * 0.5;

      // 左右の柱
      for (let side = 0; side < 2; side += 1) {
        const s = side === 0 ? -1 : 1;
        dummy.position.set(a.x + cos * halfSpan * s, a.y + a.height * 0.5, a.z - sin * halfSpan * s);
        dummy.rotation.set(0, a.yaw, 0);
        dummy.scale.set(1, a.height, 1);
        dummy.updateMatrix();
        pillarInst.setMatrixAt(i * 2 + side, dummy.matrix);
      }

      // 上部ビーム
      dummy.position.set(a.x, a.y + a.height, a.z);
      dummy.rotation.set(0, a.yaw, 0);
      dummy.scale.set(a.span + 4, 1, 1);
      dummy.updateMatrix();
      beamInst.setMatrixAt(i, dummy.matrix);
    }

    pillarInst.instanceMatrix.needsUpdate = true;
    beamInst.instanceMatrix.needsUpdate = true;
    this.rootGroup.add(pillarInst);
    this.rootGroup.add(beamInst);
  }

  private buildAnchorsInstanced(anchors: readonly AnchorNode[]): void {
    if (anchors.length === 0) return;

    const coreGeo = new THREE.OctahedronGeometry(1.35, 1);
    const coreMat = new THREE.MeshBasicMaterial({ color: 0x4df6ff });
    const coreInst = new THREE.InstancedMesh(coreGeo, coreMat, anchors.length);

    const haloGeo = new THREE.TorusGeometry(2.1, 0.16, 6, 18);
    const haloMat = new THREE.MeshBasicMaterial({ color: 0xff52c8 });
    const haloInst = new THREE.InstancedMesh(haloGeo, haloMat, anchors.length);

    const dummy = new THREE.Object3D();
    for (let i = 0; i < anchors.length; i += 1) {
      const pos = anchors[i].position;
      dummy.position.copy(pos);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      coreInst.setMatrixAt(i, dummy.matrix);

      dummy.rotation.set(Math.PI * 0.35, i * 0.5, 0);
      dummy.updateMatrix();
      haloInst.setMatrixAt(i, dummy.matrix);
    }

    coreInst.instanceMatrix.needsUpdate = true;
    haloInst.instanceMatrix.needsUpdate = true;
    this.rootGroup.add(coreInst);
    this.rootGroup.add(haloInst);
  }

  private buildBoostRingsVisual(rings: readonly BoostRingData[]): void {
    const quat = new THREE.Quaternion();
    const zAxis = new THREE.Vector3(0, 0, 1);

    for (const ring of rings) {
      const group = new THREE.Group();
      group.position.copy(ring.position);
      quat.setFromUnitVectors(zAxis, ring.normal);
      group.quaternion.copy(quat);

      const outerGeo = new THREE.TorusGeometry(ring.radius, 0.52, 10, 32);
      const outerMat = new THREE.MeshStandardMaterial({
        color: 0x102848,
        emissive: 0x00e5ff,
        emissiveIntensity: 1.3,
        metalness: 0.7,
        roughness: 0.25,
      });
      const outerMesh = new THREE.Mesh(outerGeo, outerMat);
      group.add(outerMesh);

      const innerGeo = new THREE.TorusGeometry(ring.radius * 0.84, 0.22, 8, 6);
      const innerMat = new THREE.MeshBasicMaterial({
        color: 0xffd24c,
        transparent: true,
        opacity: 0.8,
      });
      const innerMesh = new THREE.Mesh(innerGeo, innerMat);
      group.add(innerMesh);

      this.rootGroup.add(group);
      this.ringVisuals.push({
        group,
        innerRing: innerMesh,
        outerMat,
        innerMat,
      });
    }
  }

  private clearRoot(): void {
    while (this.rootGroup.children.length > 0) {
      const child = this.rootGroup.children[0];
      this.rootGroup.remove(child);
    }
  }
}
