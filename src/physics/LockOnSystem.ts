import * as THREE from 'three';
import { PHYSICS_CONFIG } from '../config/physicsConfig';
import type { AnchorNode } from '../world/types';

/**
 * ロックオン結果
 */
export interface LockOnTarget {
  anchor: AnchorNode;
  distance: number;
  score: number;
}

const _toAnchor = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _velDir = new THREE.Vector3();

/**
 * プレイヤーの視線・進行方向・位置関係から最も気持ちよくスイングできるアンカーを1つ選別する
 * @param playerPos プレイヤー現在位置
 * @param cameraForward カメラ前方単位ベクトル
 * @param playerVelocity プレイヤー現在速度ベクトル
 * @param anchors ワールド内の全アンカー
 * @param currentTargetId 現在ロックオン中のアンカーID（ヒステリシス適用用）
 * @returns 最適ターゲット（条件を満たすものが無い場合は null）
 */
export function findBestAnchor(
  playerPos: THREE.Vector3,
  cameraForward: THREE.Vector3,
  playerVelocity: THREE.Vector3,
  anchors: readonly AnchorNode[],
  currentTargetId: number | null = null
): LockOnTarget | null {
  const minDistSq = PHYSICS_CONFIG.LOCKON_MIN_DIST * PHYSICS_CONFIG.LOCKON_MIN_DIST;
  const maxDistSq = PHYSICS_CONFIG.LOCKON_MAX_DIST * PHYSICS_CONFIG.LOCKON_MAX_DIST;
  const speed = playerVelocity.length();
  const hasVelocity = speed > 6;
  if (hasVelocity) {
    _velDir.copy(playerVelocity).divideScalar(speed);
  }

  let bestTarget: LockOnTarget | null = null;
  let bestScore = -Infinity;

  for (let i = 0; i < anchors.length; i += 1) {
    const anchor = anchors[i];
    _toAnchor.subVectors(anchor.position, playerPos);
    const distSq = _toAnchor.lengthSq();

    if (distSq < minDistSq || distSq > maxDistSq) {
      continue;
    }

    const dist = Math.sqrt(distSq);
    _dir.copy(_toAnchor).divideScalar(dist);

    // 視線方向との一致度（背後や極端な真横を除外）
    const viewDot = _dir.dot(cameraForward);
    if (viewDot < PHYSICS_CONFIG.LOCKON_MIN_DOT) {
      continue;
    }

    // 上昇角（理想はプレイヤーより少し上にあるアンカー）
    const elevationDeg = Math.asin(THREE.MathUtils.clamp(_dir.y, -1, 1)) * THREE.MathUtils.RAD2DEG;
    if (elevationDeg < -24) {
      // プレイヤーより大きく下にあるアンカーは振り子にならないため除外
      continue;
    }

    // 複合スコア算出
    // 1. 視線一致度（最重要）
    const viewScore = viewDot * 2.1;

    // 2. 理想距離スコア（58m 付近が高評価）
    const distDiff = Math.abs(dist - PHYSICS_CONFIG.LOCKON_IDEAL_DIST);
    const distScore = 1 - THREE.MathUtils.clamp(distDiff / PHYSICS_CONFIG.LOCKON_MAX_DIST, 0, 1);

    // 3. 理想仰角スコア（+32° 付近が高評価、高すぎ・低すぎを減点）
    const elevDiff = Math.abs(elevationDeg - PHYSICS_CONFIG.LOCKON_IDEAL_ELEVATION_DEG);
    const elevScore = 1 - THREE.MathUtils.clamp(elevDiff / 75, 0, 1);

    // 4. 進行方向との親和性
    const velScore = hasVelocity ? Math.max(0, _dir.dot(_velDir)) * 0.45 : 0;

    // 5. 現在ロックオン中のターゲットへのヒステリシス（チラつき防止）
    const hysteresis = anchor.id === currentTargetId ? PHYSICS_CONFIG.LOCKON_HYSTERESIS_BONUS : 0;

    const totalScore = viewScore + distScore * 0.65 + elevScore * 0.75 + velScore + hysteresis;

    if (totalScore > bestScore) {
      bestScore = totalScore;
      bestTarget = {
        anchor,
        distance: dist,
        score: totalScore,
      };
    }
  }

  return bestTarget;
}
