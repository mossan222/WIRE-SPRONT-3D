import * as THREE from 'three';
import { SeededPRNG } from '../core/PRNG';
import {
  type AssetInstanceTransform,
  type CityAssetLibrary,
  type CityAssetName,
  computeWorldAABBFromBox,
} from './CityAssetLibrary';
import {
  createAwningTexture,
  createBuildingFacadeTexture,
  createGrassTexture,
  createIntersectionTexture,
  createRoadTexture,
  createSidewalkTexture,
} from './CityTextures';
import type { ColliderAABB } from './types';

export const CITY_GROUND_Y = -46;

export interface OccupiedBox {
  x: number;
  z: number;
  w: number;
  d: number;
}

export interface OccupiedArch {
  x: number;
  z: number;
  yaw: number;
  span: number;
}

interface BuildingSpec {
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  paletteIndex: number;
  hasGableRoof: boolean;
  roofColorIndex: number;
  yaw: number; // 0, PI/2, PI, -PI/2（道路向き）
  awningColorIndex: number;
}

interface TreeSpec {
  x: number;
  z: number;
  scale: number;
  rotY: number;
  colorIndex: number;
}

interface MovingVehicle {
  axis: 'x' | 'z';
  lanePos: number; // 固定軸の座標
  pos: number; // 進行軸の現在座標
  dir: 1 | -1;
  speed: number;
  scale: number;
  isTruck: boolean;
}

interface WalkingNPC {
  x: number;
  z: number;
  axis: 'x' | 'z';
  minBound: number;
  maxBound: number;
  dir: 1 | -1;
  speed: number;
  phase: number;
  walking: boolean;
}

const BLOCK_STEP = 120;
const ROAD_VEHICLE_WIDTH = 20;
const BLOCK_OUTER_SIZE = BLOCK_STEP - ROAD_VEHICLE_WIDTH; // 100m（縁石付き歩道含む）
const SIDEWALK_HEIGHT = 0.65;

const GRID_MIN_X = -720;
const GRID_MAX_X = 720;
const GRID_MIN_Z = -840;
const GRID_MAX_Z = 480;

/**
 * 外部アセットを使わず Three.js ジオメトリ＋CanvasTexture＋InstancedMesh のみで
 * 爽やかなローポリ街並み（道路・横断歩道・歩道・カラフル建物・公園・車・NPC）を生成・更新するクラス
 */
export class CityBuilder {
  private readonly vehicles: MovingVehicle[] = [];
  private readonly npcs: WalkingNPC[] = [];

  private carBodyInst: THREE.InstancedMesh | null = null;
  private carCabinInst: THREE.InstancedMesh | null = null;
  private carWheelInst: THREE.InstancedMesh | null = null;
  private truckCabInst: THREE.InstancedMesh | null = null;
  private truckCargoInst: THREE.InstancedMesh | null = null;

  private npcHeadInst: THREE.InstancedMesh | null = null;
  private npcTorsoInst: THREE.InstancedMesh | null = null;
  private npcLegsInst: THREE.InstancedMesh | null = null;

  private readonly dummy = new THREE.Object3D();

  /**
   * 街並みを構築して rootGroup に追加し、建物・木のAABBコリジョンリストを収集する
   */
  public build(
    rootGroup: THREE.Group,
    seed: string,
    towers: readonly OccupiedBox[],
    arches: readonly OccupiedArch[],
    outColliders?: ColliderAABB[],
    nextColliderId = 1,
    assets?: CityAssetLibrary | null
  ): number {
    this.vehicles.length = 0;
    this.npcs.length = 0;
    this.carBodyInst = null;
    this.carCabinInst = null;
    this.carWheelInst = null;
    this.truckCabInst = null;
    this.truckCargoInst = null;
    this.npcHeadInst = null;
    this.npcTorsoInst = null;
    this.npcLegsInst = null;

    // 既存コース生成の PRNG に干渉しない独立シードを使用
    const prng = new SeededPRNG(`${seed}-LOWPOLY-CITY`);

    // 既存タワー・アーチ柱・スタート滑走路下の占有領域判定
    const isBlocked = (x: number, z: number, pad: number): boolean => {
      // スタート橋脚の直下付近を少し空ける
      if (Math.abs(x) < 16 && z > -44 && z < 28) return true;

      for (const t of towers) {
        if (
          Math.abs(x - t.x) < t.w * 0.5 + pad &&
          Math.abs(z - t.z) < t.d * 0.5 + pad
        ) {
          return true;
        }
      }
      for (const a of arches) {
        const cos = Math.cos(a.yaw);
        const sin = Math.sin(a.yaw);
        const halfSpan = a.span * 0.5;
        for (const s of [-1, 1]) {
          const px = a.x + cos * halfSpan * s;
          const pz = a.z - sin * halfSpan * s;
          if (Math.hypot(x - px, z - pz) < pad + 4.5) return true;
        }
      }
      return false;
    };

    const xCols: number[] = [];
    for (let x = GRID_MIN_X; x <= GRID_MAX_X; x += BLOCK_STEP) xCols.push(x);
    const zRows: number[] = [];
    for (let z = GRID_MIN_Z; z <= GRID_MAX_Z; z += BLOCK_STEP) zRows.push(z);

    // 1. 道路・交差点・縁石付き歩道・街灯の敷設
    this.buildRoadNetwork(rootGroup, xCols, zRows);

    // 2. 街区（建物ブロック vs 公園ブロック）の振り分けと生成
    const buildings: BuildingSpec[] = [];
    const broadTrees: TreeSpec[] = [];
    const pineTrees: TreeSpec[] = [];
    const grassBlades: { x: number; z: number; scale: number; rotY: number; colorIdx: number }[] = [];
    const benches: { x: number; z: number; rotY: number }[] = [];
    const parkCenters: { x: number; z: number }[] = [];
    const streetLights: { x: number; z: number; rotY: number }[] = [];

    for (let xi = 0; xi < xCols.length - 1; xi += 1) {
      for (let zi = 0; zi < zRows.length - 1; zi += 1) {
        const cx = xCols[xi] + BLOCK_STEP * 0.5;
        const cz = zRows[zi] + BLOCK_STEP * 0.5;

        // 街灯を各ブロックの歩道四辺に配置
        const edge = BLOCK_OUTER_SIZE * 0.5 - 2.2;
        const lightSpots: [number, number, number][] = [
          [cx - 24, cz - edge, 0],
          [cx + 24, cz - edge, 0],
          [cx - 24, cz + edge, Math.PI],
          [cx + 24, cz + edge, Math.PI],
          [cx - edge, cz - 24, Math.PI * 0.5],
          [cx - edge, cz + 24, Math.PI * 0.5],
          [cx + edge, cz - 24, -Math.PI * 0.5],
          [cx + edge, cz + 24, -Math.PI * 0.5],
        ];
        for (const [lx, lz, lrot] of lightSpots) {
          if (!isBlocked(lx, lz, 2.5)) {
            streetLights.push({ x: lx, z: lz, rotY: lrot });
          }
        }

        // ブロック歩道上のNPC（全ブロックに少しずつ）
        const sidewalkNpcCount = prng.int(1, 3);
        for (let n = 0; n < sidewalkNpcCount; n += 1) {
          const side = prng.int(0, 3);
          const span = BLOCK_OUTER_SIZE * 0.5 - 3.0;
          const along = prng.range(-34, 34);
          let nx = cx;
          let nz = cz;
          let axis: 'x' | 'z' = 'x';
          let minB = cx - 38;
          let maxB = cx + 38;
          if (side === 0) {
            nx = cx + along;
            nz = cz - span;
          } else if (side === 1) {
            nx = cx + along;
            nz = cz + span;
          } else if (side === 2) {
            nx = cx - span;
            nz = cz + along;
            axis = 'z';
            minB = cz - 38;
            maxB = cz + 38;
          } else {
            nx = cx + span;
            nz = cz + along;
            axis = 'z';
            minB = cz - 38;
            maxB = cz + 38;
          }
          if (!isBlocked(nx, nz, 1.5)) {
            this.npcs.push({
              x: nx,
              z: nz,
              axis,
              minBound: minB,
              maxBound: maxB,
              dir: prng.next() > 0.5 ? 1 : -1,
              speed: prng.range(2.2, 4.0),
              phase: prng.range(0, Math.PI * 2),
              walking: true,
            });
          }
        }

        // 街区の約 30% を芝生公園ブロック（導入視界内の手前左・手前右にもバランス良く配置）
        const isIntroPark =
          (cx === -60 && cz === -180) ||
          (cx === 60 && cz === -300) ||
          (cx === -180 && cz === -60);
        const isPark = isIntroPark || prng.next() < 0.28;

        if (isPark) {
          parkCenters.push({ x: cx, z: cz });

          // 公園内の広葉樹・針葉樹を混ぜて配置
          const treeCount = prng.int(10, 16);
          for (let t = 0; t < treeCount; t += 1) {
            const tx = cx + prng.range(-38, 38);
            const tz = cz + prng.range(-38, 38);
            if (isBlocked(tx, tz, 4.5)) continue;
            const spec: TreeSpec = {
              x: tx,
              z: tz,
              scale: prng.range(0.85, 1.55),
              rotY: prng.range(0, Math.PI * 2),
              colorIndex: prng.int(0, 3),
            };
            if (prng.next() < 0.6) {
              broadTrees.push(spec);
            } else {
              pineTrees.push(spec);
            }
          }

          // 芝生上の小さな草ポリゴン
          const grassCount = prng.int(10, 18);
          for (let g = 0; g < grassCount; g += 1) {
            const gx = cx + prng.range(-41, 41);
            const gz = cz + prng.range(-41, 41);
            if (isBlocked(gx, gz, 1.5)) continue;
            grassBlades.push({
              x: gx,
              z: gz,
              scale: prng.range(0.8, 1.6),
              rotY: prng.range(0, Math.PI * 2),
              colorIdx: prng.int(0, 2),
            });
          }

          // 公園ベンチと休憩NPC
          for (let b = 0; b < 2; b += 1) {
            const bx = cx + (b === 0 ? -18 : 18);
            const bz = cz + prng.range(-18, 18);
            if (!isBlocked(bx, bz, 3)) {
              benches.push({ x: bx, z: bz, rotY: b * Math.PI * 0.5 });
            }
          }
          const parkNpcCount = prng.int(1, 3);
          for (let p = 0; p < parkNpcCount; p += 1) {
            const px = cx + prng.range(-26, 26);
            const pz = cz + prng.range(-26, 26);
            if (!isBlocked(px, pz, 2)) {
              this.npcs.push({
                x: px,
                z: pz,
                axis: 'x',
                minBound: cx - 30,
                maxBound: cx + 30,
                dir: 1,
                speed: 0,
                phase: prng.range(0, Math.PI * 2),
                walking: false,
              });
            }
          }
        } else {
          // 市街地ブロック：道路沿いにカラフルなローポリ建物を4〜5棟配置
          const slots: { ox: number; oz: number; yaw: number }[] = [
            { ox: -25, oz: -25, yaw: 0 },
            { ox: 25, oz: -25, yaw: 0 },
            { ox: -25, oz: 25, yaw: Math.PI },
            { ox: 25, oz: 25, yaw: Math.PI },
          ];
          if (prng.next() < 0.55) {
            slots.push({ ox: 0, oz: 0, yaw: prng.next() > 0.5 ? Math.PI * 0.5 : -Math.PI * 0.5 });
          }

          for (const slot of slots) {
            const bx = cx + slot.ox + prng.range(-2.5, 2.5);
            const bz = cz + slot.oz + prng.range(-2.5, 2.5);
            const bw = prng.range(18, 28);
            const bd = prng.range(18, 28);
            if (isBlocked(bx, bz, Math.max(bw, bd) * 0.52 + 2)) continue;

            // スタートデッキ周辺はあまり高すぎないように調整して視界を爽やかにする
            const nearStart = Math.hypot(bx, bz) < 130;
            const bh = nearStart ? prng.range(18, 36) : prng.range(22, 66);

            buildings.push({
              x: bx,
              z: bz,
              w: bw,
              d: bd,
              h: bh,
              paletteIndex: prng.int(0, 5),
              hasGableRoof: bh < 46 && prng.next() < 0.58,
              roofColorIndex: prng.int(0, 3),
              yaw: slot.yaw,
              awningColorIndex: prng.int(0, 3),
            });
          }

          // 市街地ブロックの街路樹（1〜2本）
          for (let st = 0; st < 2; st += 1) {
            const tx = cx + prng.range(-44, 44);
            const tz = cz + (st === 0 ? -44 : 44);
            if (!isBlocked(tx, tz, 4)) {
              broadTrees.push({
                x: tx,
                z: tz,
                scale: prng.range(0.75, 1.05),
                rotY: prng.range(0, Math.PI * 2),
                colorIndex: prng.int(0, 3),
              });
            }
          }
        }
      }
    }

    // 3. 各カテゴリを InstancedMesh で構築（GLB アセット利用可能時は 3D モデルへ差し替え＆実バウンディングボックス連動）
    let colliderId = nextColliderId;
    if (assets?.hasAllBuildings()) {
      colliderId = this.buildBuildingsFromAssets(rootGroup, buildings, assets, outColliders, colliderId);
    } else {
      this.buildBuildingsInstanced(rootGroup, buildings);
      if (outColliders) {
        const buildingBaseY = CITY_GROUND_Y + SIDEWALK_HEIGHT;
        for (let i = 0; i < buildings.length; i += 1) {
          const b = buildings[i];
          const isRotated90 = Math.abs(Math.sin(b.yaw)) > 0.5;
          const halfW = (isRotated90 ? b.d : b.w) * 0.5;
          const halfD = (isRotated90 ? b.w : b.d) * 0.5;
          const roofExtra = b.hasGableRoof ? Math.min(b.w, b.d) * 0.16 : 1.0;

          outColliders.push({
            id: colliderId,
            minX: b.x - halfW,
            maxX: b.x + halfW,
            minY: buildingBaseY,
            maxY: buildingBaseY + b.h + roofExtra,
            minZ: b.z - halfD,
            maxZ: b.z + halfD,
            kind: 'building',
            grappleable: true,
          });
          colliderId += 1;
        }
      }
    }

    colliderId = this.buildParksInstanced(
      rootGroup,
      parkCenters,
      broadTrees,
      pineTrees,
      grassBlades,
      benches,
      assets,
      outColliders,
      colliderId
    );

    if (assets?.hasAsset('Prop_Lamp')) {
      this.buildStreetLightsFromAssets(rootGroup, streetLights, assets);
    } else {
      this.buildStreetLightsInstanced(rootGroup, streetLights);
    }

    this.buildVehiclesInstanced(rootGroup, xCols, zRows, prng);
    this.buildNPCsInstanced(rootGroup, prng);

    // 初期フレームの動的要素行列を確定
    this.update(0, 0);
    return colliderId;
  }

  /**
   * 道路・横断歩道・車道上の走る車・歩くNPCを毎フレーム更新する
   */
  public update(dt: number, elapsedTime: number): void {
    // 1. 車両の移動更新
    const spanX = GRID_MAX_X - GRID_MIN_X;
    const spanZ = GRID_MAX_Z - GRID_MIN_Z;

    let carIdx = 0;
    let truckIdx = 0;

    for (let i = 0; i < this.vehicles.length; i += 1) {
      const v = this.vehicles[i];
      v.pos += v.dir * v.speed * dt;
      if (v.axis === 'x') {
        if (v.pos > GRID_MAX_X) v.pos -= spanX;
        if (v.pos < GRID_MIN_X) v.pos += spanX;
      } else {
        if (v.pos > GRID_MAX_Z) v.pos -= spanZ;
        if (v.pos < GRID_MIN_Z) v.pos += spanZ;
      }

      const vx = v.axis === 'x' ? v.pos : v.lanePos;
      const vz = v.axis === 'z' ? v.pos : v.lanePos;
      const rotY = v.axis === 'z' ? (v.dir > 0 ? 0 : Math.PI) : v.dir > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
      const yBase = CITY_GROUND_Y + 0.04;

      if (!v.isTruck && this.carBodyInst && this.carCabinInst && this.carWheelInst) {
        // 車体下部
        this.dummy.position.set(vx, yBase + 0.9 * v.scale, vz);
        this.dummy.rotation.set(0, rotY, 0);
        this.dummy.scale.setScalar(v.scale);
        this.dummy.updateMatrix();
        this.carBodyInst.setMatrixAt(carIdx, this.dummy.matrix);

        // キャビン
        this.dummy.position.set(
          vx - Math.sin(rotY) * 0.35 * v.scale,
          yBase + 1.85 * v.scale,
          vz - Math.cos(rotY) * 0.35 * v.scale
        );
        this.dummy.updateMatrix();
        this.carCabinInst.setMatrixAt(carIdx, this.dummy.matrix);

        // 4輪タイヤ（統合ジオメトリ）
        this.dummy.position.set(vx, yBase + 0.48 * v.scale, vz);
        this.dummy.updateMatrix();
        this.carWheelInst.setMatrixAt(carIdx, this.dummy.matrix);
        carIdx += 1;
      } else if (v.isTruck && this.truckCabInst && this.truckCargoInst) {
        // トラックキャブ（前方）
        this.dummy.position.set(
          vx + Math.sin(rotY) * 3.1 * v.scale,
          yBase + 1.6 * v.scale,
          vz + Math.cos(rotY) * 3.1 * v.scale
        );
        this.dummy.rotation.set(0, rotY, 0);
        this.dummy.scale.setScalar(v.scale);
        this.dummy.updateMatrix();
        this.truckCabInst.setMatrixAt(truckIdx, this.dummy.matrix);

        // 荷台ボックス（後方）
        this.dummy.position.set(
          vx - Math.sin(rotY) * 1.45 * v.scale,
          yBase + 2.0 * v.scale,
          vz - Math.cos(rotY) * 1.45 * v.scale
        );
        this.dummy.updateMatrix();
        this.truckCargoInst.setMatrixAt(truckIdx, this.dummy.matrix);
        truckIdx += 1;
      }
    }

    if (this.carBodyInst) this.carBodyInst.instanceMatrix.needsUpdate = true;
    if (this.carCabinInst) this.carCabinInst.instanceMatrix.needsUpdate = true;
    if (this.carWheelInst) this.carWheelInst.instanceMatrix.needsUpdate = true;
    if (this.truckCabInst) this.truckCabInst.instanceMatrix.needsUpdate = true;
    if (this.truckCargoInst) this.truckCargoInst.instanceMatrix.needsUpdate = true;

    // 2. NPC の歩行アニメーション更新
    if (this.npcHeadInst && this.npcTorsoInst && this.npcLegsInst) {
      const groundTop = CITY_GROUND_Y + SIDEWALK_HEIGHT;
      for (let i = 0; i < this.npcs.length; i += 1) {
        const npc = this.npcs[i];
        let bob = 0;
        let rotY = npc.phase;

        if (npc.walking) {
          if (npc.axis === 'x') {
            npc.x += npc.dir * npc.speed * dt;
            if (npc.x > npc.maxBound) {
              npc.x = npc.maxBound;
              npc.dir = -1;
            } else if (npc.x < npc.minBound) {
              npc.x = npc.minBound;
              npc.dir = 1;
            }
            rotY = npc.dir > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
          } else {
            npc.z += npc.dir * npc.speed * dt;
            if (npc.z > npc.maxBound) {
              npc.z = npc.maxBound;
              npc.dir = -1;
            } else if (npc.z < npc.minBound) {
              npc.z = npc.minBound;
              npc.dir = 1;
            }
            rotY = npc.dir > 0 ? 0 : Math.PI;
          }
          bob = Math.abs(Math.sin(elapsedTime * 7.5 + npc.phase)) * 0.16;
        }

        // 脚部
        this.dummy.position.set(npc.x, groundTop + 0.55 + bob * 0.3, npc.z);
        this.dummy.rotation.set(0, rotY, 0);
        this.dummy.scale.setScalar(1);
        this.dummy.updateMatrix();
        this.npcLegsInst.setMatrixAt(i, this.dummy.matrix);

        // 胴体
        this.dummy.position.set(npc.x, groundTop + 1.55 + bob, npc.z);
        this.dummy.updateMatrix();
        this.npcTorsoInst.setMatrixAt(i, this.dummy.matrix);

        // 頭部
        this.dummy.position.set(npc.x, groundTop + 2.45 + bob, npc.z);
        this.dummy.updateMatrix();
        this.npcHeadInst.setMatrixAt(i, this.dummy.matrix);
      }

      this.npcLegsInst.instanceMatrix.needsUpdate = true;
      this.npcTorsoInst.instanceMatrix.needsUpdate = true;
      this.npcHeadInst.instanceMatrix.needsUpdate = true;
    }
  }

  private buildRoadNetwork(
    rootGroup: THREE.Group,
    xCols: readonly number[],
    zRows: readonly number[]
  ): void {
    const segLen = BLOCK_STEP - ROAD_VEHICLE_WIDTH; // 100m
    const roadTex = createRoadTexture(4);
    const interTex = createIntersectionTexture();
    const sidewalkTex = createSidewalkTexture(12);

    // Z方向（南北）道路セグメント
    const roadSegGeo = new THREE.PlaneGeometry(ROAD_VEHICLE_WIDTH, segLen);
    roadSegGeo.rotateX(-Math.PI / 2);
    const roadMat = new THREE.MeshStandardMaterial({
      map: roadTex,
      roughness: 0.9,
      metalness: 0.04,
    });

    const nsCount = xCols.length * (zRows.length - 1);
    const ewCount = (xCols.length - 1) * zRows.length;
    const roadInst = new THREE.InstancedMesh(roadSegGeo, roadMat, nsCount + ewCount);
    roadInst.receiveShadow = true;

    let rIdx = 0;
    for (const x of xCols) {
      for (let zi = 0; zi < zRows.length - 1; zi += 1) {
        const cz = zRows[zi] + BLOCK_STEP * 0.5;
        this.dummy.position.set(x, CITY_GROUND_Y + 0.02, cz);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.setScalar(1);
        this.dummy.updateMatrix();
        roadInst.setMatrixAt(rIdx, this.dummy.matrix);
        rIdx += 1;
      }
    }
    for (const z of zRows) {
      for (let xi = 0; xi < xCols.length - 1; xi += 1) {
        const cx = xCols[xi] + BLOCK_STEP * 0.5;
        this.dummy.position.set(cx, CITY_GROUND_Y + 0.02, z);
        this.dummy.rotation.set(0, Math.PI * 0.5, 0);
        this.dummy.scale.setScalar(1);
        this.dummy.updateMatrix();
        roadInst.setMatrixAt(rIdx, this.dummy.matrix);
        rIdx += 1;
      }
    }
    roadInst.instanceMatrix.needsUpdate = true;
    rootGroup.add(roadInst);

    // 横断歩道付き交差点タイル
    const interGeo = new THREE.PlaneGeometry(ROAD_VEHICLE_WIDTH, ROAD_VEHICLE_WIDTH);
    interGeo.rotateX(-Math.PI / 2);
    const interMat = new THREE.MeshStandardMaterial({
      map: interTex,
      roughness: 0.9,
      metalness: 0.04,
    });
    const interInst = new THREE.InstancedMesh(interGeo, interMat, xCols.length * zRows.length);
    interInst.receiveShadow = true;

    let iIdx = 0;
    for (const x of xCols) {
      for (const z of zRows) {
        this.dummy.position.set(x, CITY_GROUND_Y + 0.03, z);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.setScalar(1);
        this.dummy.updateMatrix();
        interInst.setMatrixAt(iIdx, this.dummy.matrix);
        iIdx += 1;
      }
    }
    interInst.instanceMatrix.needsUpdate = true;
    rootGroup.add(interInst);

    // 縁石付き明るいグレーの歩道ブロックベース
    const blockGeo = new THREE.BoxGeometry(BLOCK_OUTER_SIZE, SIDEWALK_HEIGHT, BLOCK_OUTER_SIZE);
    const blockMat = new THREE.MeshStandardMaterial({
      map: sidewalkTex,
      roughness: 0.86,
      metalness: 0.05,
    });
    const blockCount = (xCols.length - 1) * (zRows.length - 1);
    const blockInst = new THREE.InstancedMesh(blockGeo, blockMat, blockCount);
    blockInst.receiveShadow = true;

    let bIdx = 0;
    for (let xi = 0; xi < xCols.length - 1; xi += 1) {
      for (let zi = 0; zi < zRows.length - 1; zi += 1) {
        const cx = xCols[xi] + BLOCK_STEP * 0.5;
        const cz = zRows[zi] + BLOCK_STEP * 0.5;
        this.dummy.position.set(cx, CITY_GROUND_Y + SIDEWALK_HEIGHT * 0.5, cz);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.setScalar(1);
        this.dummy.updateMatrix();
        blockInst.setMatrixAt(bIdx, this.dummy.matrix);
        bIdx += 1;
      }
    }
    blockInst.instanceMatrix.needsUpdate = true;
    rootGroup.add(blockInst);
  }

  /**
   * GLB アセットのビル群（Building_Shop / Building_Mid / Building_Tall / Building_Tower）を
   * InstancedMesh で配置し、配置後の実バウンディングボックスから当たり判定を自動生成する
   */
  private buildBuildingsFromAssets(
    rootGroup: THREE.Group,
    buildings: readonly BuildingSpec[],
    assets: CityAssetLibrary,
    outColliders: ColliderAABB[] | undefined,
    startColliderId: number
  ): number {
    let colliderId = startColliderId;
    if (buildings.length === 0) return colliderId;

    const buckets: Record<'Building_Shop' | 'Building_Mid' | 'Building_Tall' | 'Building_Tower', AssetInstanceTransform[]> = {
      Building_Shop: [],
      Building_Mid: [],
      Building_Tall: [],
      Building_Tower: [],
    };

    const baseY = CITY_GROUND_Y + SIDEWALK_HEIGHT;
    const worldBox = new THREE.Box3();

    for (const b of buildings) {
      let assetName: CityAssetName = 'Building_Mid';
      if (b.h < 25) {
        assetName = 'Building_Shop';
      } else if (b.h < 42) {
        assetName = 'Building_Mid';
      } else if (b.h < 56) {
        assetName = 'Building_Tall';
      } else {
        assetName = 'Building_Tower';
      }

      const tpl = assets.getTemplate(assetName);
      if (!tpl) continue;

      const sx = b.w / Math.max(tpl.baseSize.x, 0.01);
      const sz = b.d / Math.max(tpl.baseSize.z, 0.01);
      const rawSy = b.h / Math.max(tpl.baseSize.y, 0.01);
      // 極端な縦横比の歪みを抑えて GLB モデルの建築プロポーションを保つ
      const sy = THREE.MathUtils.clamp(rawSy, Math.min(sx, sz) * 0.65, Math.max(sx, sz) * 1.65);

      const position = new THREE.Vector3(b.x, baseY, b.z);
      const scale = new THREE.Vector3(sx, sy, sz);

      buckets[assetName].push({
        position,
        rotationY: b.yaw,
        scale,
      });

      if (outColliders) {
        computeWorldAABBFromBox(tpl.baseBox, position, b.yaw, scale, worldBox);
        outColliders.push({
          id: colliderId,
          minX: worldBox.min.x,
          maxX: worldBox.max.x,
          minY: worldBox.min.y,
          maxY: worldBox.max.y,
          minZ: worldBox.min.z,
          maxZ: worldBox.max.z,
          kind: 'building',
          grappleable: true,
        });
        colliderId += 1;
      }
    }

    (Object.keys(buckets) as Array<keyof typeof buckets>).forEach((name) => {
      const list = buckets[name];
      if (list.length === 0) return;
      const group = assets.buildInstancedGroup(name, list, {
        castShadow: true,
        receiveShadow: true,
      });
      if (group) {
        rootGroup.add(group);
      }
    });

    return colliderId;
  }

  private buildBuildingsInstanced(
    rootGroup: THREE.Group,
    buildings: readonly BuildingSpec[]
  ): void {
    if (buildings.length === 0) return;

    const palettes: { wall: string; trim: string; shop: string }[] = [
      { wall: '#f2dfc4', trim: '#e0c7a4', shop: '#e76f51' }, // ベージュ
      { wall: '#bce5c8', trim: '#98cfa9', shop: '#2a9d8f' }, // パステルグリーン
      { wall: '#db7f67', trim: '#c26852', shop: '#e9c46a' }, // レンガ色
      { wall: '#a9d6f5', trim: '#82bae3', shop: '#3d7ec7' }, // ライトブルー
      { wall: '#fff2d4', trim: '#e8d7b0', shop: '#f4a261' }, // クリーム
      { wall: '#f3a698', trim: '#dc8a7b', shop: '#e63946' }, // ソフトコーラル
    ];

    const groups: BuildingSpec[][] = palettes.map(() => []);
    for (const b of buildings) {
      groups[b.paletteIndex % palettes.length].push(b);
    }

    const baseY = CITY_GROUND_Y + SIDEWALK_HEIGHT;
    const unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);

    // 外壁カラーごとに InstancedMesh 構築
    for (let p = 0; p < palettes.length; p += 1) {
      const list = groups[p];
      if (list.length === 0) continue;

      const pal = palettes[p];
      const tex = createBuildingFacadeTexture(pal.wall, pal.trim, pal.shop);
      const mat = new THREE.MeshStandardMaterial({
        map: tex,
        roughness: 0.85,
        metalness: 0.05,
      });
      const inst = new THREE.InstancedMesh(unitBoxGeo, mat, list.length);
      inst.castShadow = true;
      inst.receiveShadow = true;

      for (let i = 0; i < list.length; i += 1) {
        const b = list[i];
        this.dummy.position.set(b.x, baseY + b.h * 0.5, b.z);
        this.dummy.rotation.set(0, b.yaw, 0);
        this.dummy.scale.set(b.w, b.h, b.d);
        this.dummy.updateMatrix();
        inst.setMatrixAt(i, this.dummy.matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
      rootGroup.add(inst);
    }

    // 切妻屋根とフラット屋根パラペット
    const gableList = buildings.filter((b) => b.hasGableRoof);
    const flatList = buildings.filter((b) => !b.hasGableRoof);

    if (gableList.length > 0) {
      const gableGeo = createGableRoofGeometry();
      const gableMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.88,
        metalness: 0.05,
        flatShading: true,
      });
      const gableInst = new THREE.InstancedMesh(gableGeo, gableMat, gableList.length);
      gableInst.castShadow = true;
      gableInst.receiveShadow = true;

      const roofPalette = [
        new THREE.Color(0xd15847), // レンガ赤
        new THREE.Color(0x4b6b8f), // スレート青
        new THREE.Color(0xd98448), // テラコッタ
        new THREE.Color(0x4c8a6b), // 深緑
      ];

      for (let i = 0; i < gableList.length; i += 1) {
        const b = gableList[i];
        const roofH = Math.min(b.w, b.d) * 0.34;
        this.dummy.position.set(b.x, baseY + b.h, b.z);
        this.dummy.rotation.set(0, b.yaw, 0);
        this.dummy.scale.set(b.w + 1.2, roofH, b.d + 1.2);
        this.dummy.updateMatrix();
        gableInst.setMatrixAt(i, this.dummy.matrix);
        gableInst.setColorAt(i, roofPalette[b.roofColorIndex % roofPalette.length]);
      }
      gableInst.instanceMatrix.needsUpdate = true;
      if (gableInst.instanceColor) gableInst.instanceColor.needsUpdate = true;
      rootGroup.add(gableInst);
    }

    if (flatList.length > 0) {
      // 屋上パラペット縁＋屋上空調ペントハウス
      const parapetGeo = new THREE.BoxGeometry(1, 1, 1);
      const parapetMat = new THREE.MeshStandardMaterial({
        color: 0xf1f5f9,
        roughness: 0.85,
        metalness: 0.05,
      });
      const parapetInst = new THREE.InstancedMesh(parapetGeo, parapetMat, flatList.length);
      parapetInst.castShadow = true;
      parapetInst.receiveShadow = true;

      const mechMat = new THREE.MeshStandardMaterial({
        color: 0xcbd5e1,
        roughness: 0.8,
        metalness: 0.12,
      });
      const mechInst = new THREE.InstancedMesh(parapetGeo, mechMat, flatList.length);
      mechInst.castShadow = true;

      for (let i = 0; i < flatList.length; i += 1) {
        const b = flatList[i];
        this.dummy.position.set(b.x, baseY + b.h + 0.55, b.z);
        this.dummy.rotation.set(0, b.yaw, 0);
        this.dummy.scale.set(b.w + 0.8, 1.1, b.d + 0.8);
        this.dummy.updateMatrix();
        parapetInst.setMatrixAt(i, this.dummy.matrix);

        this.dummy.position.set(b.x + 1.5, baseY + b.h + 2.2, b.z - 1.5);
        this.dummy.scale.set(b.w * 0.34, 2.4, b.d * 0.34);
        this.dummy.updateMatrix();
        mechInst.setMatrixAt(i, this.dummy.matrix);
      }
      parapetInst.instanceMatrix.needsUpdate = true;
      mechInst.instanceMatrix.needsUpdate = true;
      rootGroup.add(parapetInst);
      rootGroup.add(mechInst);
    }

    // 1階店舗庇（オーニング）
    const awningGeo = new THREE.BoxGeometry(1, 0.35, 2.6);
    const awningMat = new THREE.MeshStandardMaterial({
      map: createAwningTexture('#e76f51'),
      roughness: 0.82,
      metalness: 0.02,
    });
    const awningInst = new THREE.InstancedMesh(awningGeo, awningMat, buildings.length);
    awningInst.castShadow = true;

    const awningColors = [
      new THREE.Color(0xffffff),
      new THREE.Color(0xffe0b2),
      new THREE.Color(0xb2ebf2),
      new THREE.Color(0xc8e6c9),
    ];

    for (let i = 0; i < buildings.length; i += 1) {
      const b = buildings[i];
      // yaw に応じた正面方向へオフセット
      const fwdX = Math.sin(b.yaw);
      const fwdZ = Math.cos(b.yaw);
      const dist = b.d * 0.5 + 1.0;
      this.dummy.position.set(b.x + fwdX * dist, baseY + 4.8, b.z + fwdZ * dist);
      this.dummy.rotation.set(0.32, b.yaw, 0);
      this.dummy.scale.set(b.w * 0.72, 1, 1);
      this.dummy.updateMatrix();
      awningInst.setMatrixAt(i, this.dummy.matrix);
      awningInst.setColorAt(i, awningColors[b.awningColorIndex % awningColors.length]);
    }
    awningInst.instanceMatrix.needsUpdate = true;
    if (awningInst.instanceColor) awningInst.instanceColor.needsUpdate = true;
    rootGroup.add(awningInst);
  }

  private buildParksInstanced(
    rootGroup: THREE.Group,
    parkCenters: readonly { x: number; z: number }[],
    broadTrees: readonly TreeSpec[],
    pineTrees: readonly TreeSpec[],
    grassBlades: readonly { x: number; z: number; scale: number; rotY: number; colorIdx: number }[],
    benches: readonly { x: number; z: number; rotY: number }[],
    assets?: CityAssetLibrary | null,
    outColliders?: ColliderAABB[],
    startColliderId = 1
  ): number {
    let colliderId = startColliderId;
    const surfaceY = CITY_GROUND_Y + SIDEWALK_HEIGHT;

    // 芝生エリアプレート
    if (parkCenters.length > 0) {
      const lawnGeo = new THREE.PlaneGeometry(90, 90);
      lawnGeo.rotateX(-Math.PI / 2);
      const lawnMat = new THREE.MeshStandardMaterial({
        map: createGrassTexture(8),
        roughness: 0.92,
        metalness: 0.0,
      });
      const lawnInst = new THREE.InstancedMesh(lawnGeo, lawnMat, parkCenters.length);
      lawnInst.receiveShadow = true;

      for (let i = 0; i < parkCenters.length; i += 1) {
        this.dummy.position.set(parkCenters[i].x, surfaceY + 0.04, parkCenters[i].z);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.setScalar(1);
        this.dummy.updateMatrix();
        lawnInst.setMatrixAt(i, this.dummy.matrix);
      }
      lawnInst.instanceMatrix.needsUpdate = true;
      rootGroup.add(lawnInst);
    }

    // 公園の木・街路樹（GLB の Prop_Tree へ差し替え＆実バウンディングボックスからコリジョン生成）
    const treeTpl = assets?.getTemplate('Prop_Tree');
    if (treeTpl && assets) {
      const allTrees = [...broadTrees, ...pineTrees];
      if (allTrees.length > 0) {
        const transforms: AssetInstanceTransform[] = [];
        const worldBox = new THREE.Box3();
        const center = new THREE.Vector3();

        for (const tree of allTrees) {
          const modelScale = tree.scale * 1.45;
          const pos = new THREE.Vector3(tree.x, surfaceY, tree.z);
          const scale = new THREE.Vector3(modelScale, modelScale, modelScale);
          transforms.push({
            position: pos,
            rotationY: tree.rotY,
            scale,
          });

          if (outColliders) {
            computeWorldAABBFromBox(treeTpl.baseBox, pos, tree.rotY, scale, worldBox);
            worldBox.getCenter(center);
            // 樹冠先端ではなく幹＋主枝の実体範囲をバウンディングボックス比率から算出
            const halfX = Math.max(0.55, (worldBox.max.x - worldBox.min.x) * 0.24);
            const halfZ = Math.max(0.55, (worldBox.max.z - worldBox.min.z) * 0.24);
            outColliders.push({
              id: colliderId,
              minX: center.x - halfX,
              maxX: center.x + halfX,
              minY: worldBox.min.y,
              maxY: worldBox.max.y,
              minZ: center.z - halfZ,
              maxZ: center.z + halfZ,
              kind: 'structure',
              grappleable: false,
            });
            colliderId += 1;
          }
        }

        const treeGroup = assets.buildInstancedGroup('Prop_Tree', transforms, {
          castShadow: true,
          receiveShadow: true,
        });
        if (treeGroup) {
          rootGroup.add(treeGroup);
        }
      }
    } else {
      // フォールバック：従来のプロシージャル広葉樹・針葉樹
      const totalTrees = broadTrees.length + pineTrees.length;
      if (totalTrees > 0) {
        const trunkGeo = new THREE.CylinderGeometry(0.42, 0.62, 3.6, 6);
        const trunkMat = new THREE.MeshStandardMaterial({
          color: 0x8c5e3c,
          roughness: 0.9,
          flatShading: true,
        });
        const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, totalTrees);
        trunkInst.castShadow = true;

        let tIdx = 0;
        for (const tree of broadTrees) {
          this.dummy.position.set(tree.x, surfaceY + 1.8 * tree.scale, tree.z);
          this.dummy.rotation.set(0, tree.rotY, 0);
          this.dummy.scale.setScalar(tree.scale);
          this.dummy.updateMatrix();
          trunkInst.setMatrixAt(tIdx, this.dummy.matrix);
          tIdx += 1;
        }
        for (const tree of pineTrees) {
          this.dummy.position.set(tree.x, surfaceY + 1.6 * tree.scale, tree.z);
          this.dummy.rotation.set(0, tree.rotY, 0);
          this.dummy.scale.setScalar(tree.scale);
          this.dummy.updateMatrix();
          trunkInst.setMatrixAt(tIdx, this.dummy.matrix);
          tIdx += 1;
        }
        trunkInst.instanceMatrix.needsUpdate = true;
        rootGroup.add(trunkInst);
      }

      if (broadTrees.length > 0) {
        const crownGeo = new THREE.IcosahedronGeometry(2.6, 1);
        const crownMat = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          roughness: 0.88,
          flatShading: true,
        });
        const crownInst = new THREE.InstancedMesh(crownGeo, crownMat, broadTrees.length);
        crownInst.castShadow = true;
        crownInst.receiveShadow = true;

        const leafPalette = [
          new THREE.Color(0x63c94d),
          new THREE.Color(0x7dd856),
          new THREE.Color(0x4eb345),
          new THREE.Color(0x95de5b),
        ];

        for (let i = 0; i < broadTrees.length; i += 1) {
          const tree = broadTrees[i];
          this.dummy.position.set(tree.x, surfaceY + 4.8 * tree.scale, tree.z);
          this.dummy.rotation.set(0, tree.rotY, 0);
          this.dummy.scale.set(tree.scale * 1.08, tree.scale * 0.95, tree.scale * 1.08);
          this.dummy.updateMatrix();
          crownInst.setMatrixAt(i, this.dummy.matrix);
          crownInst.setColorAt(i, leafPalette[tree.colorIndex % leafPalette.length]);
        }
        crownInst.instanceMatrix.needsUpdate = true;
        if (crownInst.instanceColor) crownInst.instanceColor.needsUpdate = true;
        rootGroup.add(crownInst);
      }

      if (pineTrees.length > 0) {
        const pineGeo = createPineCrownGeometry();
        const pineMat = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          roughness: 0.88,
          flatShading: true,
        });
        const pineInst = new THREE.InstancedMesh(pineGeo, pineMat, pineTrees.length);
        pineInst.castShadow = true;
        pineInst.receiveShadow = true;

        const pinePalette = [
          new THREE.Color(0x2f9e5b),
          new THREE.Color(0x3ab069),
          new THREE.Color(0x26824b),
          new THREE.Color(0x46b873),
        ];

        for (let i = 0; i < pineTrees.length; i += 1) {
          const tree = pineTrees[i];
          this.dummy.position.set(tree.x, surfaceY + 2.4 * tree.scale, tree.z);
          this.dummy.rotation.set(0, tree.rotY, 0);
          this.dummy.scale.setScalar(tree.scale);
          this.dummy.updateMatrix();
          pineInst.setMatrixAt(i, this.dummy.matrix);
          pineInst.setColorAt(i, pinePalette[tree.colorIndex % pinePalette.length]);
        }
        pineInst.instanceMatrix.needsUpdate = true;
        if (pineInst.instanceColor) pineInst.instanceColor.needsUpdate = true;
        rootGroup.add(pineInst);
      }
    }

    // 草ポリゴン
    if (grassBlades.length > 0) {
      const grassGeo = new THREE.ConeGeometry(0.55, 1.35, 4);
      const grassMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.9,
        flatShading: true,
      });
      const grassInst = new THREE.InstancedMesh(grassGeo, grassMat, grassBlades.length);
      const grassPalette = [
        new THREE.Color(0x6fd154),
        new THREE.Color(0x88e063),
        new THREE.Color(0x55b844),
      ];
      for (let i = 0; i < grassBlades.length; i += 1) {
        const g = grassBlades[i];
        this.dummy.position.set(g.x, surfaceY + 0.5 * g.scale, g.z);
        this.dummy.rotation.set(0, g.rotY, 0);
        this.dummy.scale.setScalar(g.scale);
        this.dummy.updateMatrix();
        grassInst.setMatrixAt(i, this.dummy.matrix);
        grassInst.setColorAt(i, grassPalette[g.colorIdx % grassPalette.length]);
      }
      grassInst.instanceMatrix.needsUpdate = true;
      if (grassInst.instanceColor) grassInst.instanceColor.needsUpdate = true;
      rootGroup.add(grassInst);
    }

    // 公園ベンチ
    if (benches.length > 0) {
      const benchGeo = new THREE.BoxGeometry(3.4, 0.75, 1.2);
      const benchMat = new THREE.MeshStandardMaterial({
        color: 0xb87a4b,
        roughness: 0.88,
      });
      const benchInst = new THREE.InstancedMesh(benchGeo, benchMat, benches.length);
      benchInst.castShadow = true;
      for (let i = 0; i < benches.length; i += 1) {
        const b = benches[i];
        this.dummy.position.set(b.x, surfaceY + 0.42, b.z);
        this.dummy.rotation.set(0, b.rotY, 0);
        this.dummy.scale.setScalar(1);
        this.dummy.updateMatrix();
        benchInst.setMatrixAt(i, this.dummy.matrix);
      }
      benchInst.instanceMatrix.needsUpdate = true;
      rootGroup.add(benchInst);
    }
    return colliderId;
  }

  private buildStreetLightsFromAssets(
    rootGroup: THREE.Group,
    lights: readonly { x: number; z: number; rotY: number }[],
    assets: CityAssetLibrary
  ): void {
    if (lights.length === 0) return;
    const baseTop = CITY_GROUND_Y + SIDEWALK_HEIGHT;
    const scale = new THREE.Vector3(1.35, 1.35, 1.35);

    // Prop_Lamp は +Z 方向へアームが伸びているため Math.PI 加算して車道側へ向ける
    const transforms: AssetInstanceTransform[] = lights.map((l) => ({
      position: new THREE.Vector3(l.x, baseTop, l.z),
      rotationY: l.rotY + Math.PI,
      scale,
    }));

    const lampGroup = assets.buildInstancedGroup('Prop_Lamp', transforms, {
      castShadow: true,
      receiveShadow: false,
    });
    if (lampGroup) {
      rootGroup.add(lampGroup);
    }
  }

  private buildStreetLightsInstanced(
    rootGroup: THREE.Group,
    lights: readonly { x: number; z: number; rotY: number }[]
  ): void {
    if (lights.length === 0) return;
    const baseTop = CITY_GROUND_Y + SIDEWALK_HEIGHT;

    const poleGeo = new THREE.CylinderGeometry(0.18, 0.24, 7.2, 6);
    const poleMat = new THREE.MeshStandardMaterial({
      color: 0x475569,
      roughness: 0.65,
      metalness: 0.25,
    });
    const poleInst = new THREE.InstancedMesh(poleGeo, poleMat, lights.length);
    poleInst.castShadow = true;

    const lampGeo = new THREE.BoxGeometry(0.9, 0.35, 1.5);
    const lampMat = new THREE.MeshBasicMaterial({ color: 0xfff8dc });
    const lampInst = new THREE.InstancedMesh(lampGeo, lampMat, lights.length);

    for (let i = 0; i < lights.length; i += 1) {
      const l = lights[i];
      this.dummy.position.set(l.x, baseTop + 3.6, l.z);
      this.dummy.rotation.set(0, l.rotY, 0);
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      poleInst.setMatrixAt(i, this.dummy.matrix);

      this.dummy.position.set(
        l.x - Math.sin(l.rotY) * 0.65,
        baseTop + 7.2,
        l.z - Math.cos(l.rotY) * 0.65
      );
      this.dummy.updateMatrix();
      lampInst.setMatrixAt(i, this.dummy.matrix);
    }
    poleInst.instanceMatrix.needsUpdate = true;
    lampInst.instanceMatrix.needsUpdate = true;
    rootGroup.add(poleInst);
    rootGroup.add(lampInst);
  }

  private buildVehiclesInstanced(
    rootGroup: THREE.Group,
    xCols: readonly number[],
    zRows: readonly number[],
    prng: SeededPRNG
  ): void {
    const carCount = 74;
    const truckCount = 24;

    for (let i = 0; i < carCount; i += 1) {
      const axis: 'x' | 'z' = i % 2 === 0 ? 'x' : 'z';
      const dir: 1 | -1 = prng.next() > 0.5 ? 1 : -1;
      const roadCenter =
        axis === 'x'
          ? zRows[prng.int(0, zRows.length - 1)]
          : xCols[prng.int(0, xCols.length - 1)];
      // 車線オフセット
      const laneOffset = (axis === 'x' ? dir : -dir) * 4.6;
      this.vehicles.push({
        axis,
        lanePos: roadCenter + laneOffset,
        pos:
          axis === 'x'
            ? prng.range(GRID_MIN_X, GRID_MAX_X)
            : prng.range(GRID_MIN_Z, GRID_MAX_Z),
        dir,
        speed: prng.range(13, 24),
        scale: prng.range(0.92, 1.12),
        isTruck: false,
      });
    }

    for (let i = 0; i < truckCount; i += 1) {
      const axis: 'x' | 'z' = i % 2 === 0 ? 'z' : 'x';
      const dir: 1 | -1 = prng.next() > 0.5 ? 1 : -1;
      const roadCenter =
        axis === 'x'
          ? zRows[prng.int(0, zRows.length - 1)]
          : xCols[prng.int(0, xCols.length - 1)];
      const laneOffset = (axis === 'x' ? dir : -dir) * 4.6;
      this.vehicles.push({
        axis,
        lanePos: roadCenter + laneOffset,
        pos:
          axis === 'x'
            ? prng.range(GRID_MIN_X, GRID_MAX_X)
            : prng.range(GRID_MIN_Z, GRID_MAX_Z),
        dir,
        speed: prng.range(10, 17),
        scale: 1.0,
        isTruck: true,
      });
    }

    // 乗用車 InstancedMesh
    const carBodyGeo = new THREE.BoxGeometry(2.9, 1.15, 6.2);
    const carBodyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.45,
      metalness: 0.12,
    });
    this.carBodyInst = new THREE.InstancedMesh(carBodyGeo, carBodyMat, carCount);
    this.carBodyInst.castShadow = true;

    const carCabinGeo = new THREE.BoxGeometry(2.45, 0.95, 3.2);
    const carCabinMat = new THREE.MeshStandardMaterial({
      color: 0xe2f3ff,
      roughness: 0.28,
      metalness: 0.2,
    });
    this.carCabinInst = new THREE.InstancedMesh(carCabinGeo, carCabinMat, carCount);
    this.carCabinInst.castShadow = true;

    const wheelGeo = createFourWheelsGeometry(1.45, 2.0);
    const wheelMat = new THREE.MeshStandardMaterial({
      color: 0x1f2937,
      roughness: 0.9,
    });
    this.carWheelInst = new THREE.InstancedMesh(wheelGeo, wheelMat, carCount);

    const carPalette = [
      new THREE.Color(0xef4444), // 赤
      new THREE.Color(0x3b82f6), // 青
      new THREE.Color(0xfbbf24), // 黄
      new THREE.Color(0x10b981), // 緑
      new THREE.Color(0xf8fafc), // 白
      new THREE.Color(0xf97316), // オレンジ
    ];
    for (let i = 0; i < carCount; i += 1) {
      this.carBodyInst.setColorAt(i, carPalette[i % carPalette.length]);
    }
    if (this.carBodyInst.instanceColor) this.carBodyInst.instanceColor.needsUpdate = true;

    rootGroup.add(this.carBodyInst);
    rootGroup.add(this.carCabinInst);
    rootGroup.add(this.carWheelInst);

    // トラック InstancedMesh
    const truckCabGeo = new THREE.BoxGeometry(3.2, 2.5, 2.6);
    const truckCabMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.5,
      metalness: 0.1,
    });
    this.truckCabInst = new THREE.InstancedMesh(truckCabGeo, truckCabMat, truckCount);
    this.truckCabInst.castShadow = true;

    const truckCargoGeo = new THREE.BoxGeometry(3.4, 3.2, 6.4);
    const truckCargoMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.75,
      metalness: 0.05,
    });
    this.truckCargoInst = new THREE.InstancedMesh(truckCargoGeo, truckCargoMat, truckCount);
    this.truckCargoInst.castShadow = true;

    const cabColors = [
      new THREE.Color(0x2563eb),
      new THREE.Color(0xdc2626),
      new THREE.Color(0x059669),
      new THREE.Color(0xf59e0b),
    ];
    const cargoColors = [
      new THREE.Color(0xf8fafc),
      new THREE.Color(0xfef3c7),
      new THREE.Color(0xdbeafe),
    ];
    for (let i = 0; i < truckCount; i += 1) {
      this.truckCabInst.setColorAt(i, cabColors[i % cabColors.length]);
      this.truckCargoInst.setColorAt(i, cargoColors[i % cargoColors.length]);
    }
    if (this.truckCabInst.instanceColor) this.truckCabInst.instanceColor.needsUpdate = true;
    if (this.truckCargoInst.instanceColor) this.truckCargoInst.instanceColor.needsUpdate = true;

    rootGroup.add(this.truckCabInst);
    rootGroup.add(this.truckCargoInst);
  }

  private buildNPCsInstanced(rootGroup: THREE.Group, prng: SeededPRNG): void {
    const count = this.npcs.length;
    if (count === 0) return;

    const headGeo = new THREE.IcosahedronGeometry(0.42, 0);
    const headMat = new THREE.MeshStandardMaterial({
      color: 0xf7cbb2,
      roughness: 0.85,
      flatShading: true,
    });
    this.npcHeadInst = new THREE.InstancedMesh(headGeo, headMat, count);

    const torsoGeo = new THREE.BoxGeometry(0.92, 1.15, 0.56);
    const torsoMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.85,
      flatShading: true,
    });
    this.npcTorsoInst = new THREE.InstancedMesh(torsoGeo, torsoMat, count);

    const legsGeo = new THREE.BoxGeometry(0.76, 1.05, 0.46);
    const legsMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.9,
      flatShading: true,
    });
    this.npcLegsInst = new THREE.InstancedMesh(legsGeo, legsMat, count);

    const outfitPalette = [
      new THREE.Color(0xef4444),
      new THREE.Color(0x3b82f6),
      new THREE.Color(0xf59e0b),
      new THREE.Color(0x10b981),
      new THREE.Color(0xec4899),
      new THREE.Color(0x8b5cf6),
      new THREE.Color(0xf8fafc),
    ];
    for (let i = 0; i < count; i += 1) {
      this.npcTorsoInst.setColorAt(i, outfitPalette[prng.int(0, outfitPalette.length - 1)]);
    }
    if (this.npcTorsoInst.instanceColor) this.npcTorsoInst.instanceColor.needsUpdate = true;

    rootGroup.add(this.npcHeadInst);
    rootGroup.add(this.npcTorsoInst);
    rootGroup.add(this.npcLegsInst);
  }
}

/**
 * 切妻屋根ジオメトリ（底面 -0.5..+0.5、高さ 0..1）を生成する
 */
function createGableRoofGeometry(): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  // prettier-ignore
  const vertices = new Float32Array([
    // 左スロープ
    -0.5, 0,  0.5,   0, 1,  0.5,   0, 1, -0.5,
    -0.5, 0,  0.5,   0, 1, -0.5,  -0.5, 0, -0.5,
    // 右スロープ
     0.5, 0, -0.5,   0, 1, -0.5,   0, 1,  0.5,
     0.5, 0, -0.5,   0, 1,  0.5,   0.5, 0,  0.5,
    // 前切妻三角
    -0.5, 0,  0.5,   0.5, 0,  0.5,   0, 1,  0.5,
    // 後切妻三角
     0.5, 0, -0.5,  -0.5, 0, -0.5,   0, 1, -0.5,
  ]);
  geo.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * 針葉樹用の2段円錐を結合したジオメトリを生成する
 */
function createPineCrownGeometry(): THREE.BufferGeometry {
  const lower = new THREE.ConeGeometry(2.3, 4.2, 6);
  lower.translate(0, 2.1, 0);
  const upper = new THREE.ConeGeometry(1.7, 3.6, 6);
  upper.translate(0, 4.5, 0);

  return mergeSimpleGeometries([lower.toNonIndexed(), upper.toNonIndexed()]);
}

/**
 * 乗用車の4輪を1ジオメトリに結合して InstancedMesh 数を削減する
 */
function createFourWheelsGeometry(halfW: number, halfL: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const offsets: [number, number][] = [
    [-halfW, -halfL],
    [halfW, -halfL],
    [-halfW, halfL],
    [halfW, halfL],
  ];
  for (const [ox, oz] of offsets) {
    const w = new THREE.CylinderGeometry(0.48, 0.48, 0.45, 8);
    w.rotateZ(Math.PI * 0.5);
    w.translate(ox, 0, oz);
    parts.push(w.toNonIndexed());
  }
  return mergeSimpleGeometries(parts);
}

/**
 * non-indexed な BufferGeometry 同士を position 属性で結合する軽量ヘルパー
 */
function mergeSimpleGeometries(geos: readonly THREE.BufferGeometry[]): THREE.BufferGeometry {
  let totalVerts = 0;
  for (const g of geos) {
    totalVerts += g.getAttribute('position').count;
  }
  const positions = new Float32Array(totalVerts * 3);
  let offset = 0;
  for (const g of geos) {
    const attr = g.getAttribute('position') as THREE.BufferAttribute;
    positions.set(attr.array as Float32Array, offset);
    offset += attr.count * 3;
    g.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.computeVertexNormals();
  return merged;
}
