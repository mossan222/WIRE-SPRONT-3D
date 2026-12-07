import * as THREE from 'three';
import { PHYSICS_CONFIG } from '../config/physicsConfig';
import type { AnchorNode, ColliderAABB } from '../world/types';
import type { CollisionGrid } from './CollisionGrid';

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
const _candidatePos = new THREE.Vector3();
const _candidateNorm = new THREE.Vector3();
const _buildingQueryBuf: ColliderAABB[] = [];

/**
 * プレイヤーの視線・進行方向・位置関係から最も気持ちよくスイングできるアンカーを1つ選別する
 * 空中アンカーに加え、collisionGrid が渡された場合は建物の壁面・角エッジ・屋上付近も自動検索する。
 */
export function findBestAnchor(
  playerPos: THREE.Vector3,
  cameraForward: THREE.Vector3,
  playerVelocity: THREE.Vector3,
  anchors: readonly AnchorNode[],
  currentTargetId: number | null = null,
  collisionGrid?: CollisionGrid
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

  const evaluateScore = (
    targetPos: THREE.Vector3,
    targetId: number,
    minViewDot: number,
    minElevDeg: number
  ): { distance: number; score: number } | null => {
    _toAnchor.subVectors(targetPos, playerPos);
    const distSq = _toAnchor.lengthSq();
    if (distSq < minDistSq || distSq > maxDistSq) {
      return null;
    }

    const dist = Math.sqrt(distSq);
    _dir.copy(_toAnchor).divideScalar(dist);

    const viewDot = _dir.dot(cameraForward);
    if (viewDot < minViewDot) {
      return null;
    }

    const elevationDeg =
      Math.asin(THREE.MathUtils.clamp(_dir.y, -1, 1)) * THREE.MathUtils.RAD2DEG;
    if (elevationDeg < minElevDeg) {
      return null;
    }

    // 1. 視線一致度（画面中央への近さを最優先）
    const viewScore = viewDot * 2.2;

    // 2. 理想距離スコア（58m 付近が高評価）
    const distDiff = Math.abs(dist - PHYSICS_CONFIG.LOCKON_IDEAL_DIST);
    const distScore = 1 - THREE.MathUtils.clamp(distDiff / PHYSICS_CONFIG.LOCKON_MAX_DIST, 0, 1);

    // 3. 理想仰角スコア（+32° 付近が高評価）
    const elevDiff = Math.abs(elevationDeg - PHYSICS_CONFIG.LOCKON_IDEAL_ELEVATION_DEG);
    const elevScore = 1 - THREE.MathUtils.clamp(elevDiff / 75, 0, 1);

    // 4. 進行方向との親和性
    const velScore = hasVelocity ? Math.max(0, _dir.dot(_velDir)) * 0.45 : 0;

    // 5. 現在ロックオン中のターゲットへのヒステリシス（チラつき防止）
    const hysteresis = targetId === currentTargetId ? PHYSICS_CONFIG.LOCKON_HYSTERESIS_BONUS : 0;

    const totalScore = viewScore + distScore * 0.65 + elevScore * 0.75 + velScore + hysteresis;
    return { distance: dist, score: totalScore };
  };

  // 1. 空中アンカー候補を評価
  for (let i = 0; i < anchors.length; i += 1) {
    const anchor = anchors[i];
    const res = evaluateScore(anchor.position, anchor.id, PHYSICS_CONFIG.LOCKON_MIN_DOT, -24);
    if (res && res.score > bestScore) {
      bestScore = res.score;
      bestTarget = {
        anchor,
        distance: res.distance,
        score: res.score,
      };
    }
  }

  // 2. 建物壁面・角・屋上エッジアンカー候補を評価
  if (collisionGrid) {
    // 2a. 視線中央へのダイレクトレイキャスト
    const rayHit = collisionGrid.raycastAABB(
      playerPos,
      cameraForward,
      PHYSICS_CONFIG.LOCKON_MAX_DIST,
      {
        grappleableOnly: true,
        minDist: PHYSICS_CONFIG.LOCKON_MIN_DIST,
      }
    );

    if (rayHit && rayHit.collider.maxY >= playerPos.y - 4 && rayHit.normal.y > -0.5) {
      const box = rayHit.collider;
      _candidatePos.copy(rayHit.point);
      if (rayHit.normal.y < 0.5) {
        // 壁面ヒット時は、スイングしやすい高さ（プレイヤーより少し上〜屋上直下）へ補正
        const idealMinY = Math.min(box.maxY - 0.4, playerPos.y + 4);
        _candidatePos.y = THREE.MathUtils.clamp(
          rayHit.point.y,
          Math.max(box.minY + 3, idealMinY),
          box.maxY - 0.35
        );
      }
      const buildingId = -box.id;
      const res = evaluateScore(_candidatePos, buildingId, 0.3, -12);
      if (res && res.score > bestScore) {
        bestScore = res.score;
        bestTarget = {
          anchor: {
            id: buildingId,
            position: _candidatePos.clone(),
            kind: 'building',
            normal: rayHit.normal.clone(),
          },
          distance: res.distance,
          score: res.score,
        };
      }
    }

    // 2b. 周辺建物の壁面・角エッジ・屋上付近を探索
    collisionGrid.queryRadiusXZ(
      playerPos.x,
      playerPos.z,
      PHYSICS_CONFIG.LOCKON_MAX_DIST,
      _buildingQueryBuf,
      true
    );

    for (let i = 0; i < _buildingQueryBuf.length; i += 1) {
      const box = _buildingQueryBuf[i];
      if (box.maxY < playerPos.y - 4) continue;

      const nearX = THREE.MathUtils.clamp(playerPos.x, box.minX, box.maxX);
      const nearZ = THREE.MathUtils.clamp(playerPos.z, box.minZ, box.maxZ);
      const horizDist = Math.hypot(nearX - playerPos.x, nearZ - playerPos.z);
      if (horizDist < 1.5 || horizDist > PHYSICS_CONFIG.LOCKON_MAX_DIST) continue;

      // 視線方向へ建物距離分だけ進んだ参照点を建物の外側壁面・角へ投影
      const refX = playerPos.x + cameraForward.x * horizDist;
      const refZ = playerPos.z + cameraForward.z * horizDist;
      let px = THREE.MathUtils.clamp(refX, box.minX, box.maxX);
      let pz = THREE.MathUtils.clamp(refZ, box.minZ, box.maxZ);

      // 参照点が建物内部に落ちた場合は、プレイヤーに面している最寄り外壁面へ押し出す
      if (px > box.minX && px < box.maxX && pz > box.minZ && pz < box.maxZ) {
        const faceX = playerPos.x < (box.minX + box.maxX) * 0.5 ? box.minX : box.maxX;
        const faceZ = playerPos.z < (box.minZ + box.maxZ) * 0.5 ? box.minZ : box.maxZ;
        const distFaceX = Math.abs(playerPos.x - faceX);
        const distFaceZ = Math.abs(playerPos.z - faceZ);
        if (distFaceX > distFaceZ) {
          px = faceX;
        } else {
          pz = faceZ;
        }
      }

      // 外向き法線を算出（角エッジの場合は斜め45°に正規化）
      let nx = 0;
      let nz = 0;
      if (px <= box.minX + 1e-3 && playerPos.x <= box.minX + 0.5) nx = -1;
      else if (px >= box.maxX - 1e-3 && playerPos.x >= box.maxX - 0.5) nx = 1;
      if (pz <= box.minZ + 1e-3 && playerPos.z <= box.minZ + 0.5) nz = -1;
      else if (pz >= box.maxZ - 1e-3 && playerPos.z >= box.maxZ - 0.5) nz = 1;

      if (nx === 0 && nz === 0) {
        // プレイヤー側から見て裏側の面にクランプされた場合はスキップ
        continue;
      }
      _candidateNorm.set(nx, 0, nz).normalize();

      const idealY = playerPos.y + Math.max(4, horizDist * 0.42);
      const minAttachY = Math.min(box.maxY - 0.35, Math.max(box.minY + 4, playerPos.y + 3));
      const py = THREE.MathUtils.clamp(idealY, minAttachY, box.maxY - 0.35);

      _candidatePos.set(px, py, pz);
      const buildingId = -box.id;
      const res = evaluateScore(_candidatePos, buildingId, 0.32, -12);
      if (res && res.score > bestScore) {
        bestScore = res.score;
        bestTarget = {
          anchor: {
            id: buildingId,
            position: _candidatePos.clone(),
            kind: 'building',
            normal: _candidateNorm.clone(),
          },
          distance: res.distance,
          score: res.score,
        };
      }
    }
  }

  return bestTarget;
}
