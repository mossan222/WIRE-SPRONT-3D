import * as THREE from 'three';
import type { CollisionGrid } from '../physics/CollisionGrid';

/**
 * ワイヤーを接続可能な空中アンカーまたは建物壁面アンカーノード
 */
export interface AnchorNode {
  id: number;
  position: THREE.Vector3;
  kind: 'floating' | 'tower' | 'arch' | 'building';
  /** 建物壁面アンカー時の外向き法線ベクトル */
  normal?: THREE.Vector3;
}

/**
 * プレイヤーが着地・走行可能な静的プラットフォーム（スタートデッキや浮遊床）
 */
export interface PlatformBox {
  center: THREE.Vector3;
  halfSize: THREE.Vector3;
}

/**
 * 建物・高層タワー・柱などの衝突判定＆ワイヤー吸着対象AABB
 */
export interface ColliderAABB {
  id: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  kind: 'building' | 'tower' | 'pillar' | 'structure';
  grappleable: boolean;
}

/**
 * 通過すると高速ブーストが得られる空中加速リング
 */
export interface BoostRingData {
  id: number;
  position: THREE.Vector3;
  normal: THREE.Vector3;
  radius: number;
  lastTriggeredAt: number;
  flashIntensity: number;
}

/**
 * 生成された3Dオープンワールドデータ
 */
export interface WorldData {
  seed: string;
  anchors: AnchorNode[];
  platforms: PlatformBox[];
  boostRings: BoostRingData[];
  colliders: ColliderAABB[];
  collisionGrid: CollisionGrid;
  spawnPosition: THREE.Vector3;
}
