import * as THREE from 'three';

/**
 * ワイヤーを接続可能な空中アンカーノード
 */
export interface AnchorNode {
  id: number;
  position: THREE.Vector3;
  kind: 'floating' | 'tower' | 'arch';
}

/**
 * プレイヤーが着地・走行可能な静的プラットフォーム（スタートデッキや浮遊床）
 */
export interface PlatformBox {
  center: THREE.Vector3;
  halfSize: THREE.Vector3;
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
  spawnPosition: THREE.Vector3;
}
