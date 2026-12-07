import * as THREE from 'three';
import { PHYSICS_CONFIG } from '../config/physicsConfig';
import { SeededPRNG } from '../core/PRNG';
import { CollisionGrid } from '../physics/CollisionGrid';
import {
  type AssetInstanceTransform,
  type CityAssetLibrary,
  computeWorldAABBFromBox,
} from './CityAssetLibrary';
import { CITY_GROUND_Y, CityBuilder } from './CityBuilder';
import { createBuildingFacadeTexture, createGrassTexture } from './CityTextures';
import type { AnchorNode, BoostRingData, ColliderAABB, PlatformBox, WorldData } from './types';

interface TowerSpec {
  x: number;
  z: number;
  w: number;
  d: number;
  baseY: number;
  h: number;
  colorIndex: number;
  yaw: number;
  assetName?: 'Building_Tower' | 'Building_Tall';
  transform?: AssetInstanceTransform;
  worldBox?: THREE.Box3;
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
 * プロシージャルジオメトリを用いて広大なローポリ都市オープンワールドを構築・描画するビルダー
 */
export class WorldBuilder {
  public readonly rootGroup = new THREE.Group();
  private readonly cityBuilder = new CityBuilder();
  private readonly ringVisuals: RingVisual[] = [];
  private readonly targetHighlight: THREE.Group;
  private readonly targetRingMesh: THREE.Mesh;
  private readonly targetOuterMat: THREE.MeshBasicMaterial;
  private readonly targetInnerMat: THREE.MeshBasicMaterial;
  private readonly targetLookPos = new THREE.Vector3();
  private readonly attachedHighlight: THREE.Group;
  private readonly anchorDummy = new THREE.Object3D();

  private anchorCoreInst: THREE.InstancedMesh | null = null;
  private anchorHaloInst: THREE.InstancedMesh | null = null;
  private worldData: WorldData | null = null;

  constructor(scene: THREE.Scene) {
    scene.add(this.rootGroup);

    // ロックオン中のアンカーを明るい青空でもくっきりハイライトする二重リングマーカー
    this.targetHighlight = new THREE.Group();
    const lockOuterGeo = new THREE.RingGeometry(2.8, 3.55, 24);
    this.targetOuterMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
    });
    const lockInnerGeo = new THREE.RingGeometry(2.2, 2.78, 24);
    this.targetInnerMat = new THREE.MeshBasicMaterial({
      color: 0x00d4ff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.98,
      depthTest: false,
    });
    this.targetRingMesh = new THREE.Mesh(lockOuterGeo, this.targetOuterMat);
    const lockInnerMesh = new THREE.Mesh(lockInnerGeo, this.targetInnerMat);
    this.targetHighlight.add(this.targetRingMesh);
    this.targetHighlight.add(lockInnerMesh);
    this.targetHighlight.visible = false;
    scene.add(this.targetHighlight);

    // 現在ワイヤー接続中のアンカーマーカー
    this.attachedHighlight = new THREE.Group();
    const attachGeo = new THREE.TorusGeometry(2.9, 0.28, 8, 24);
    const attachMat = new THREE.MeshBasicMaterial({
      color: 0xffc82c,
      transparent: true,
      opacity: 0.96,
    });
    const attachMesh = new THREE.Mesh(attachGeo, attachMat);
    this.attachedHighlight.add(attachMesh);
    this.attachedHighlight.visible = false;
    scene.add(this.attachedHighlight);
  }

  /**
   * シード値から決定論的に3Dオープンワールドを生成してシーンに構築する
   */
  public buildOpenWorld(seed: string = 'OPEN-CITY-01', assets?: CityAssetLibrary | null): WorldData {
    this.clearRoot();
    this.ringVisuals.length = 0;
    this.anchorCoreInst = null;
    this.anchorHaloInst = null;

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
      if (Math.hypot(cx, cz) < 95) continue;

      const alt = 75 + Math.sin(t * 3) * 28 + prng.range(-6, 10);
      addAnchor(cx, alt + 22, cz, 'floating');

      const radialX = Math.sin(t);
      const radialZ = Math.cos(t);
      addAnchor(cx + radialX * 36, alt + 16, cz + radialZ * 36, 'floating');

      if (i % 3 === 0) {
        const tangent = new THREE.Vector3(
          Math.cos(t) * circuitRadiusX,
          0.05,
          -Math.sin(t) * circuitRadiusZ
        ).normalize();
        addRing(cx, alt - 4, cz, tangent, 10);
      }
    }

    // 4. 高層ランドマークタワー群（GLB アセット利用可能時は Building_Tower / Building_Tall へ差し替え＆実バウンディングボックス連動）
    const useTowerAssets = Boolean(
      assets?.hasAsset('Building_Tower') && assets.hasAsset('Building_Tall')
    );
    const towerCount = 84;
    for (let i = 0; i < towerCount; i += 1) {
      const angle = prng.range(0, Math.PI * 2);
      const radius = prng.range(95, 680);
      const tx = Math.cos(angle) * radius;
      const tz = -140 + Math.sin(angle) * radius;

      if (Math.abs(tx) < 42 && tz > -130 && tz < 65) continue;

      const w = prng.range(18, 38);
      const d = prng.range(18, 38);
      const baseY = -52;
      const topY = prng.range(48, 175);
      const h = topY - baseY;
      const yaw = (i % 4) * (Math.PI * 0.5);

      let assetName: 'Building_Tower' | 'Building_Tall' | undefined;
      let transform: AssetInstanceTransform | undefined;
      let worldBox: THREE.Box3 | undefined;

      if (useTowerAssets && assets) {
        const drawH = topY - CITY_GROUND_Y;
        assetName = drawH >= 145 || i % 2 === 0 ? 'Building_Tower' : 'Building_Tall';
        const tpl = assets.getTemplate(assetName);
        if (tpl) {
          const sx = w / Math.max(tpl.baseSize.x, 0.01);
          const sz = d / Math.max(tpl.baseSize.z, 0.01);
          const sy = drawH / Math.max(tpl.baseSize.y, 0.01);
          const pos = new THREE.Vector3(tx, CITY_GROUND_Y, tz);
          const scale = new THREE.Vector3(sx, sy, sz);
          transform = { position: pos, rotationY: yaw, scale };
          worldBox = computeWorldAABBFromBox(tpl.baseBox, pos, yaw, scale);
        }
      }

      towers.push({
        x: tx,
        z: tz,
        w,
        d,
        baseY,
        h,
        colorIndex: i % 4,
        yaw,
        assetName,
        transform,
        worldBox,
      });

      const actualTopY = worldBox ? worldBox.max.y : topY;
      const actualHalfW = worldBox ? (worldBox.max.x - worldBox.min.x) * 0.5 : w * 0.5;
      const actualHalfD = worldBox ? (worldBox.max.z - worldBox.min.z) * 0.5 : d * 0.5;

      if (i % 2 === 0 || radius < 420) {
        addAnchor(tx, actualTopY + 24, tz, 'tower');
      }
      if (topY > 95 && i % 3 === 0) {
        const sideAngle = prng.range(0, Math.PI * 2);
        const radialClear = Math.max(actualHalfW, actualHalfD) * 1.15 + 14;
        addAnchor(
          tx + Math.cos(sideAngle) * radialClear,
          actualTopY - 28,
          tz + Math.sin(sideAngle) * radialClear,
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
      this.buildFloatingIslandVisual(spot, half, assets);
      addAnchor(spot.x, spot.y + 34, spot.z, 'floating');
    }

    // 6. 実メッシュ生成（InstancedMesh活用でドローコール削減）
    if (useTowerAssets && assets) {
      this.buildTowersFromAssets(towers, assets);
    } else {
      this.buildTowersInstanced(towers);
    }
    this.buildArchesInstanced(arches);
    this.buildBoostRingsVisual(boostRings);

    // 7. 地上ローポリ街並み（道路・横断歩道・歩道・建物・公園・車・NPC）を構築し全AABBを収集
    const colliders: ColliderAABB[] = [];
    let nextColliderId = 1;

    // 7a. 高層タワー群 AABB（モデル配置後の実バウンディングボックスへ自動調整）
    for (let i = 0; i < towers.length; i += 1) {
      const t = towers[i];
      if (t.worldBox) {
        colliders.push({
          id: nextColliderId,
          minX: t.worldBox.min.x,
          maxX: t.worldBox.max.x,
          minY: t.worldBox.min.y,
          maxY: t.worldBox.max.y,
          minZ: t.worldBox.min.z,
          maxZ: t.worldBox.max.z,
          kind: 'tower',
          grappleable: true,
        });
      } else {
        colliders.push({
          id: nextColliderId,
          minX: t.x - t.w * 0.5,
          maxX: t.x + t.w * 0.5,
          minY: CITY_GROUND_Y,
          maxY: t.baseY + t.h,
          minZ: t.z - t.d * 0.5,
          maxZ: t.z + t.d * 0.5,
          kind: 'tower',
          grappleable: true,
        });
      }
      nextColliderId += 1;
    }

    // 7b. スカイハイウェイアーチ柱 AABB（左右2本ずつ）
    for (let i = 0; i < arches.length; i += 1) {
      const a = arches[i];
      const cos = Math.cos(a.yaw);
      const sin = Math.sin(a.yaw);
      const halfSpan = a.span * 0.5;
      const beamY = a.y + a.height;
      for (const side of [-1, 1]) {
        const px = a.x + cos * halfSpan * side;
        const pz = a.z - sin * halfSpan * side;
        colliders.push({
          id: nextColliderId,
          minX: px - 1.45,
          maxX: px + 1.45,
          minY: CITY_GROUND_Y,
          maxY: beamY,
          minZ: pz - 1.45,
          maxZ: pz + 1.45,
          kind: 'pillar',
          grappleable: true,
        });
        nextColliderId += 1;
      }
    }

    // 7c. スタートデッキ高架橋脚 AABB（4本）
    const legTopY = startDeckCenter.y - startDeckHalf.y;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const lx = startDeckCenter.x + sx * (startDeckHalf.x - 2.2);
        const lz = startDeckCenter.z + sz * (startDeckHalf.z - 5);
        colliders.push({
          id: nextColliderId,
          minX: lx - 1.3,
          maxX: lx + 1.3,
          minY: CITY_GROUND_Y,
          maxY: legTopY,
          minZ: lz - 1.3,
          maxZ: lz + 1.3,
          kind: 'pillar',
          grappleable: false,
        });
        nextColliderId += 1;
      }
    }

    // 7d. スタートデッキ＆浮遊アイランド（カメラめり込み防止用の遮蔽物登録、物理は platforms で処理）
    for (let i = 0; i < platforms.length; i += 1) {
      const p = platforms[i];
      colliders.push({
        id: nextColliderId,
        minX: p.center.x - p.halfSize.x,
        maxX: p.center.x + p.halfSize.x,
        minY: p.center.y - p.halfSize.y,
        maxY: p.center.y + p.halfSize.y,
        minZ: p.center.z - p.halfSize.z,
        maxZ: p.center.z + p.halfSize.z,
        kind: 'structure',
        grappleable: false,
      });
      nextColliderId += 1;
    }

    // 7e. 市街地建物構築＋AABB収集
    nextColliderId = this.cityBuilder.build(
      this.rootGroup,
      seed,
      towers,
      arches,
      colliders,
      nextColliderId,
      assets
    );

    // 7f. 隣接する建物・タワー内部にアンカーが埋まっていないか検証し、埋まっている場合は屋上より上へ逃がす
    const margin = 2.0;
    for (let pass = 0; pass < 4; pass += 1) {
      let moved = false;
      for (let i = 0; i < anchors.length; i += 1) {
        const pos = anchors[i].position;
        for (let j = 0; j < colliders.length; j += 1) {
          const c = colliders[j];
          if (c.kind !== 'tower' && c.kind !== 'building') continue;
          if (
            pos.x >= c.minX - margin &&
            pos.x <= c.maxX + margin &&
            pos.y >= c.minY - margin &&
            pos.y <= c.maxY + margin &&
            pos.z >= c.minZ - margin &&
            pos.z <= c.maxZ + margin
          ) {
            pos.y = c.maxY + 16;
            moved = true;
          }
        }
      }
      if (!moved) break;
    }

    // アンカー最終座標が確定した後にメッシュインスタンスを構築
    this.buildAnchorsInstanced(anchors);

    const collisionGrid = new CollisionGrid(colliders, 60);

    const spawnPosition = new THREE.Vector3(...PHYSICS_CONFIG.SPAWN_POSITION);
    this.worldData = {
      seed,
      anchors,
      platforms,
      boostRings,
      colliders,
      collisionGrid,
      spawnPosition,
    };

    return this.worldData;
  }

  /**
   * 毎フレームの演出更新（リング回転・通過フラッシュ・アンカー浮遊回転・街の車＆NPC・ロックオンハイライト）
   */
  public updateVisuals(
    dt: number,
    elapsedTime: number,
    camera: THREE.Camera,
    lockedAnchor: AnchorNode | null,
    attachedAnchorPos: THREE.Vector3 | null
  ): void {
    // 街の車・NPC更新
    this.cityBuilder.update(dt, elapsedTime);

    // アンカーのゆっくりした回転・上下浮遊アニメーション
    if (this.worldData && this.anchorCoreInst && this.anchorHaloInst) {
      const anchors = this.worldData.anchors;
      for (let i = 0; i < anchors.length; i += 1) {
        const basePos = anchors[i].position;
        const bobY = Math.sin(elapsedTime * 2.1 + i * 0.7) * 0.45;
        const rotY = elapsedTime * 1.15 + i * 0.4;

        this.anchorDummy.position.set(basePos.x, basePos.y + bobY, basePos.z);
        this.anchorDummy.rotation.set(0, rotY, 0);
        this.anchorDummy.scale.setScalar(1);
        this.anchorDummy.updateMatrix();
        this.anchorCoreInst.setMatrixAt(i, this.anchorDummy.matrix);

        this.anchorDummy.rotation.set(
          Math.PI * 0.35 + Math.sin(elapsedTime * 1.4 + i) * 0.18,
          -rotY * 0.85,
          0
        );
        this.anchorDummy.updateMatrix();
        this.anchorHaloInst.setMatrixAt(i, this.anchorDummy.matrix);
      }
      this.anchorCoreInst.instanceMatrix.needsUpdate = true;
      this.anchorHaloInst.instanceMatrix.needsUpdate = true;
    }

    // 加速リングの回転＆フラッシュ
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
        vis.outerMat.emissiveIntensity = 0.75 + data.flashIntensity * 2.2;
        vis.innerMat.opacity = 0.82 + data.flashIntensity * 0.18;
      }
    }

    if (lockedAnchor) {
      this.targetHighlight.visible = true;
      if (lockedAnchor.kind === 'building' && lockedAnchor.normal) {
        // 建物の壁面・角にピタッと貼り付く照準マーカー
        this.targetHighlight.position
          .copy(lockedAnchor.position)
          .addScaledVector(lockedAnchor.normal, 0.25);
        this.targetLookPos
          .copy(this.targetHighlight.position)
          .add(lockedAnchor.normal);
        this.targetHighlight.lookAt(this.targetLookPos);
        this.targetInnerMat.color.setHex(0xff7b29);
        this.targetOuterMat.color.setHex(0xfff3b0);
        this.targetHighlight.scale.setScalar(0.86 + Math.sin(elapsedTime * 9) * 0.1);
      } else {
        this.targetHighlight.position.copy(lockedAnchor.position);
        this.targetHighlight.quaternion.copy(camera.quaternion);
        this.targetInnerMat.color.setHex(0x00d4ff);
        this.targetOuterMat.color.setHex(0xffffff);
        const pulse = 1 + Math.sin(elapsedTime * 8) * 0.12;
        this.targetHighlight.scale.setScalar(pulse);
      }
      this.targetRingMesh.rotation.z = elapsedTime * 3.2;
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
    // 明るいコンクリート製スカイデッキ本体
    const deckGeo = new THREE.BoxGeometry(half.x * 2, half.y * 2, half.z * 2);
    const deckMat = new THREE.MeshStandardMaterial({
      color: 0xe6ebf2,
      roughness: 0.82,
      metalness: 0.08,
    });
    const deckMesh = new THREE.Mesh(deckGeo, deckMat);
    deckMesh.position.copy(center);
    deckMesh.castShadow = true;
    deckMesh.receiveShadow = true;
    this.rootGroup.add(deckMesh);

    // 滑走路面（明るいアスファルト＋白線ガイド）
    const runwayGeo = new THREE.BoxGeometry(half.x * 1.72, 0.14, half.z * 1.94);
    const runwayMat = new THREE.MeshStandardMaterial({
      color: 0x4b5563,
      roughness: 0.88,
    });
    const runway = new THREE.Mesh(runwayGeo, runwayMat);
    runway.position.set(center.x, center.y + half.y + 0.05, center.z);
    runway.receiveShadow = true;
    this.rootGroup.add(runway);

    // 中央の爽やかな白＆シアンライン
    const stripeGeo = new THREE.BoxGeometry(1.1, 0.18, half.z * 1.85);
    const stripeMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const stripe = new THREE.Mesh(stripeGeo, stripeMat);
    stripe.position.set(center.x, center.y + half.y + 0.08, center.z);
    this.rootGroup.add(stripe);

    // サイドガードレール（鮮やかなオレンジ＋白）
    const railGeo = new THREE.BoxGeometry(0.5, 0.55, half.z * 2);
    const railMat = new THREE.MeshStandardMaterial({
      color: 0xff7b29,
      roughness: 0.72,
    });
    for (const side of [-1, 1]) {
      const rail = new THREE.Mesh(railGeo, railMat);
      rail.position.set(center.x + side * (half.x - 0.55), center.y + half.y + 0.25, center.z);
      rail.castShadow = true;
      this.rootGroup.add(rail);
    }

    // 発射ゲートアーチ（白柱＋オレンジ上部バー）
    const gatePillarMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.75,
    });
    const gateBarMat = new THREE.MeshStandardMaterial({
      color: 0xff7b29,
      emissive: 0xff5a00,
      emissiveIntensity: 0.35,
      roughness: 0.65,
    });
    const pillarGeo = new THREE.BoxGeometry(1.0, 12, 1.0);
    for (const side of [-1, 1]) {
      const p = new THREE.Mesh(pillarGeo, gatePillarMat);
      p.position.set(
        center.x + side * (half.x - 1),
        center.y + half.y + 6,
        center.z - half.z + 2
      );
      p.castShadow = true;
      this.rootGroup.add(p);
    }
    const barGeo = new THREE.BoxGeometry(half.x * 2 - 1.2, 1.0, 1.0);
    const bar = new THREE.Mesh(barGeo, gateBarMat);
    bar.position.set(center.x, center.y + half.y + 12, center.z - half.z + 2);
    bar.castShadow = true;
    this.rootGroup.add(bar);

    // 街の地上まで降りる高架橋脚（4本）
    const legHeight = center.y - half.y - CITY_GROUND_Y;
    const legGeo = new THREE.BoxGeometry(2.6, legHeight, 2.6);
    const legMat = new THREE.MeshStandardMaterial({
      color: 0xd1d9e4,
      roughness: 0.85,
    });
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const leg = new THREE.Mesh(legGeo, legMat);
        leg.position.set(
          center.x + sx * (half.x - 2.2),
          CITY_GROUND_Y + legHeight * 0.5,
          center.z + sz * (half.z - 5)
        );
        leg.castShadow = true;
        leg.receiveShadow = true;
        this.rootGroup.add(leg);
      }
    }
  }

  private buildFloatingIslandVisual(
    center: THREE.Vector3,
    half: THREE.Vector3,
    assets?: CityAssetLibrary | null
  ): void {
    // 下部の明るい石材ベース
    const geo = new THREE.BoxGeometry(half.x * 2, half.y * 2, half.z * 2);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xdbe3ec,
      roughness: 0.86,
      metalness: 0.05,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(center);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.rootGroup.add(mesh);

    // 上面の鮮やかな芝生テラス
    const lawnGeo = new THREE.BoxGeometry(half.x * 1.92, 0.36, half.z * 1.92);
    const lawnMat = new THREE.MeshStandardMaterial({
      map: createGrassTexture(4),
      roughness: 0.9,
    });
    const lawn = new THREE.Mesh(lawnGeo, lawnMat);
    lawn.position.set(center.x, center.y + half.y + 0.12, center.z);
    lawn.receiveShadow = true;
    this.rootGroup.add(lawn);

    // 外周の白い安全縁取り
    const trimGeo = new THREE.BoxGeometry(half.x * 2 + 0.6, 0.5, half.z * 2 + 0.6);
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      roughness: 0.7,
    });
    const trim = new THREE.Mesh(trimGeo, trimMat);
    trim.position.set(center.x, center.y + half.y - 0.15, center.z);
    this.rootGroup.add(trim);

    // テラス隅のアクセント木（GLB の Prop_Tree へ差し替え、未読込時のみフォールバック）
    const spots: [number, number, number][] = [
      [-half.x + 3.2, -half.z + 3.2, 0.4],
      [half.x - 3.2, half.z - 3.2, 2.3],
    ];

    if (assets?.hasAsset('Prop_Tree')) {
      for (const [ox, oz, rot] of spots) {
        const treeObj = assets.cloneAsset('Prop_Tree', {
          castShadow: true,
          receiveShadow: true,
        });
        if (treeObj) {
          treeObj.position.set(center.x + ox, center.y + half.y + 0.3, center.z + oz);
          treeObj.rotation.y = rot;
          treeObj.scale.setScalar(1.05);
          this.rootGroup.add(treeObj);
        }
      }
      return;
    }

    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x8c5e3c, roughness: 0.9, flatShading: true });
    const leafMat = new THREE.MeshStandardMaterial({ color: 0x67cb4e, roughness: 0.88, flatShading: true });
    const trunkGeo = new THREE.CylinderGeometry(0.32, 0.45, 2.6, 6);
    const crownGeo = new THREE.IcosahedronGeometry(1.9, 1);

    for (const [ox, oz] of spots) {
      const trunk = new THREE.Mesh(trunkGeo, trunkMat);
      trunk.position.set(center.x + ox, center.y + half.y + 1.5, center.z + oz);
      trunk.castShadow = true;
      this.rootGroup.add(trunk);

      const crown = new THREE.Mesh(crownGeo, leafMat);
      crown.position.set(center.x + ox, center.y + half.y + 3.8, center.z + oz);
      crown.castShadow = true;
      this.rootGroup.add(crown);
    }
  }

  /**
   * 高層ランドマークタワー群を GLB の Building_Tower / Building_Tall で InstancedMesh 配置する
   */
  private buildTowersFromAssets(towers: readonly TowerSpec[], assets: CityAssetLibrary): void {
    const towerTransforms: AssetInstanceTransform[] = [];
    const tallTransforms: AssetInstanceTransform[] = [];

    for (const t of towers) {
      if (!t.transform || !t.assetName) continue;
      if (t.assetName === 'Building_Tower') {
        towerTransforms.push(t.transform);
      } else {
        tallTransforms.push(t.transform);
      }
    }

    if (towerTransforms.length > 0) {
      const g = assets.buildInstancedGroup('Building_Tower', towerTransforms, {
        castShadow: true,
        receiveShadow: true,
      });
      if (g) this.rootGroup.add(g);
    }
    if (tallTransforms.length > 0) {
      const g = assets.buildInstancedGroup('Building_Tall', tallTransforms, {
        castShadow: true,
        receiveShadow: true,
      });
      if (g) this.rootGroup.add(g);
    }
  }

  private buildTowersInstanced(towers: readonly TowerSpec[]): void {
    if (towers.length === 0) return;

    const palettes: { wall: string; trim: string; shop: string }[] = [
      { wall: '#f6ead7', trim: '#dfd0b8', shop: '#3b82f6' }, // クリームベージュ
      { wall: '#c9e8f9', trim: '#9ccbe6', shop: '#0ea5e9' }, // スカイブルー
      { wall: '#d6eedc', trim: '#add4b8', shop: '#10b981' }, // パステルミント
      { wall: '#f3d2c7', trim: '#dbb0a2', shop: '#f97316' }, // テラコッタパステル
    ];

    const groups: TowerSpec[][] = palettes.map(() => []);
    for (const t of towers) {
      groups[t.colorIndex % palettes.length].push(t);
    }

    const bodyGeo = new THREE.BoxGeometry(1, 1, 1);
    const dummy = new THREE.Object3D();

    for (let p = 0; p < palettes.length; p += 1) {
      const list = groups[p];
      if (list.length === 0) continue;

      const pal = palettes[p];
      const tex = createBuildingFacadeTexture(pal.wall, pal.trim, pal.shop, 10, 5);
      const bodyMat = new THREE.MeshStandardMaterial({
        map: tex,
        roughness: 0.85,
        metalness: 0.05,
      });
      const bodyInst = new THREE.InstancedMesh(bodyGeo, bodyMat, list.length);
      bodyInst.castShadow = true;
      bodyInst.receiveShadow = true;

      for (let i = 0; i < list.length; i += 1) {
        const t = list[i];
        const topY = t.baseY + t.h;
        const drawH = topY - CITY_GROUND_Y;
        dummy.position.set(t.x, CITY_GROUND_Y + drawH * 0.5, t.z);
        dummy.scale.set(t.w, drawH, t.d);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        bodyInst.setMatrixAt(i, dummy.matrix);
      }
      bodyInst.instanceMatrix.needsUpdate = true;
      this.rootGroup.add(bodyInst);
    }

    // 屋上パラペット＆ペントハウス設備
    const capGeo = new THREE.BoxGeometry(1.03, 1.6, 1.03);
    const capMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.82,
    });
    const capInst = new THREE.InstancedMesh(capGeo, capMat, towers.length);
    capInst.castShadow = true;

    const pentGeo = new THREE.BoxGeometry(0.42, 4.2, 0.42);
    const pentMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      roughness: 0.8,
      metalness: 0.12,
    });
    const pentInst = new THREE.InstancedMesh(pentGeo, pentMat, towers.length);
    pentInst.castShadow = true;

    for (let i = 0; i < towers.length; i += 1) {
      const t = towers[i];
      const topY = t.baseY + t.h;

      dummy.position.set(t.x, topY - 0.6, t.z);
      dummy.scale.set(t.w, 1, t.d);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      capInst.setMatrixAt(i, dummy.matrix);

      dummy.position.set(t.x, topY + 2.1, t.z);
      dummy.scale.set(t.w, 1, t.d);
      dummy.updateMatrix();
      pentInst.setMatrixAt(i, dummy.matrix);
    }
    capInst.instanceMatrix.needsUpdate = true;
    pentInst.instanceMatrix.needsUpdate = true;
    this.rootGroup.add(capInst);
    this.rootGroup.add(pentInst);
  }

  private buildArchesInstanced(arches: readonly ArchSpec[]): void {
    if (arches.length === 0) return;

    const colGeo = new THREE.BoxGeometry(2.6, 1, 2.6);
    const colMat = new THREE.MeshStandardMaterial({
      color: 0xf1f5f9,
      roughness: 0.78,
      metalness: 0.1,
    });
    const pillarInst = new THREE.InstancedMesh(colGeo, colMat, arches.length * 2);
    pillarInst.castShadow = true;
    pillarInst.receiveShadow = true;

    const beamGeo = new THREE.BoxGeometry(1, 2.6, 3.4);
    const beamMat = new THREE.MeshStandardMaterial({
      color: 0xff7b29,
      emissive: 0xff6200,
      emissiveIntensity: 0.25,
      roughness: 0.65,
    });
    const beamInst = new THREE.InstancedMesh(beamGeo, beamMat, arches.length);
    beamInst.castShadow = true;

    const dummy = new THREE.Object3D();
    for (let i = 0; i < arches.length; i += 1) {
      const a = arches[i];
      const cos = Math.cos(a.yaw);
      const sin = Math.sin(a.yaw);
      const halfSpan = a.span * 0.5;
      const beamY = a.y + a.height;
      const colHeight = beamY - CITY_GROUND_Y;

      for (let side = 0; side < 2; side += 1) {
        const s = side === 0 ? -1 : 1;
        dummy.position.set(
          a.x + cos * halfSpan * s,
          CITY_GROUND_Y + colHeight * 0.5,
          a.z - sin * halfSpan * s
        );
        dummy.rotation.set(0, a.yaw, 0);
        dummy.scale.set(1, colHeight, 1);
        dummy.updateMatrix();
        pillarInst.setMatrixAt(i * 2 + side, dummy.matrix);
      }

      dummy.position.set(a.x, beamY, a.z);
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

    // 明るい青空の中で瞬時に見つかる発光ゴールド／オレンジ系の立体アンカー
    const coreGeo = new THREE.OctahedronGeometry(1.65, 0);
    const coreMat = new THREE.MeshStandardMaterial({
      color: 0xffc83d,
      emissive: 0xff8c00,
      emissiveIntensity: 1.15,
      roughness: 0.3,
      flatShading: true,
    });
    this.anchorCoreInst = new THREE.InstancedMesh(coreGeo, coreMat, anchors.length);

    const haloGeo = new THREE.TorusGeometry(2.6, 0.26, 8, 20);
    const haloMat = new THREE.MeshBasicMaterial({ color: 0xff9f1c });
    this.anchorHaloInst = new THREE.InstancedMesh(haloGeo, haloMat, anchors.length);

    for (let i = 0; i < anchors.length; i += 1) {
      const pos = anchors[i].position;
      this.anchorDummy.position.copy(pos);
      this.anchorDummy.rotation.set(0, 0, 0);
      this.anchorDummy.scale.setScalar(1);
      this.anchorDummy.updateMatrix();
      this.anchorCoreInst.setMatrixAt(i, this.anchorDummy.matrix);

      this.anchorDummy.rotation.set(Math.PI * 0.35, i * 0.5, 0);
      this.anchorDummy.updateMatrix();
      this.anchorHaloInst.setMatrixAt(i, this.anchorDummy.matrix);
    }

    this.anchorCoreInst.instanceMatrix.needsUpdate = true;
    this.anchorHaloInst.instanceMatrix.needsUpdate = true;
    this.rootGroup.add(this.anchorCoreInst);
    this.rootGroup.add(this.anchorHaloInst);
  }

  private buildBoostRingsVisual(rings: readonly BoostRingData[]): void {
    const quat = new THREE.Quaternion();
    const zAxis = new THREE.Vector3(0, 0, 1);

    for (const ring of rings) {
      const group = new THREE.Group();
      group.position.copy(ring.position);
      quat.setFromUnitVectors(zAxis, ring.normal);
      group.quaternion.copy(quat);

      const outerGeo = new THREE.TorusGeometry(ring.radius, 0.58, 10, 32);
      const outerMat = new THREE.MeshStandardMaterial({
        color: 0xf8fafc,
        emissive: 0x00b8ff,
        emissiveIntensity: 0.75,
        metalness: 0.35,
        roughness: 0.32,
      });
      const outerMesh = new THREE.Mesh(outerGeo, outerMat);
      outerMesh.castShadow = true;
      group.add(outerMesh);

      const innerGeo = new THREE.TorusGeometry(ring.radius * 0.84, 0.26, 8, 6);
      const innerMat = new THREE.MeshBasicMaterial({
        color: 0xffb703,
        transparent: true,
        opacity: 0.88,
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
