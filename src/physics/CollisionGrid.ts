import * as THREE from 'three';
import type { ColliderAABB } from '../world/types';

export interface RaycastAABBHit {
  collider: ColliderAABB;
  distance: number;
  point: THREE.Vector3;
  normal: THREE.Vector3;
}

/**
 * 2D（XZ平面）空間分割グリッドにより、多数の建物AABBに対する衝突検索とレイキャストを高速化するクラス
 */
export class CollisionGrid {
  private readonly cellSize: number;
  private readonly entries: readonly ColliderAABB[];
  private readonly cells = new Map<number, number[]>();
  private readonly visitedStamp: Int32Array;
  private stamp = 1;

  constructor(colliders: readonly ColliderAABB[], cellSize = 60) {
    this.cellSize = cellSize;
    this.entries = colliders;
    this.visitedStamp = new Int32Array(colliders.length);

    for (let i = 0; i < colliders.length; i += 1) {
      const c = colliders[i];
      const minCx = Math.floor(c.minX / cellSize);
      const maxCx = Math.floor(c.maxX / cellSize);
      const minCz = Math.floor(c.minZ / cellSize);
      const maxCz = Math.floor(c.maxZ / cellSize);

      for (let cx = minCx; cx <= maxCx; cx += 1) {
        for (let cz = minCz; cz <= maxCz; cz += 1) {
          const key = cellKey(cx, cz);
          let list = this.cells.get(key);
          if (!list) {
            list = [];
            this.cells.set(key, list);
          }
          list.push(i);
        }
      }
    }
  }

  /**
   * プレイヤーの球体/カプセル周辺にある AABB を重複排除して out に格納する（GCゼロ）
   */
  public querySphere(
    x: number,
    y: number,
    z: number,
    radius: number,
    halfHeight: number,
    out: ColliderAABB[]
  ): ColliderAABB[] {
    out.length = 0;
    const stamp = this.nextStamp();
    const minCx = Math.floor((x - radius) / this.cellSize);
    const maxCx = Math.floor((x + radius) / this.cellSize);
    const minCz = Math.floor((z - radius) / this.cellSize);
    const maxCz = Math.floor((z + radius) / this.cellSize);
    const minY = y - halfHeight - 1;
    const maxY = y + halfHeight + 1;

    for (let cx = minCx; cx <= maxCx; cx += 1) {
      for (let cz = minCz; cz <= maxCz; cz += 1) {
        const list = this.cells.get(cellKey(cx, cz));
        if (!list) continue;
        for (let k = 0; k < list.length; k += 1) {
          const idx = list[k];
          if (this.visitedStamp[idx] === stamp) continue;
          this.visitedStamp[idx] = stamp;

          const box = this.entries[idx];
          if (box.maxY < minY || box.minY > maxY) continue;
          out.push(box);
        }
      }
    }
    return out;
  }

  /**
   * XZ平面上の指定半径内にある AABB を重複排除して out に格納する（建物ロックオン検索用）
   */
  public queryRadiusXZ(
    x: number,
    z: number,
    radius: number,
    out: ColliderAABB[],
    grappleableOnly = false
  ): ColliderAABB[] {
    out.length = 0;
    const stamp = this.nextStamp();
    const minCx = Math.floor((x - radius) / this.cellSize);
    const maxCx = Math.floor((x + radius) / this.cellSize);
    const minCz = Math.floor((z - radius) / this.cellSize);
    const maxCz = Math.floor((z + radius) / this.cellSize);
    const rSq = radius * radius;

    for (let cx = minCx; cx <= maxCx; cx += 1) {
      for (let cz = minCz; cz <= maxCz; cz += 1) {
        const list = this.cells.get(cellKey(cx, cz));
        if (!list) continue;
        for (let k = 0; k < list.length; k += 1) {
          const idx = list[k];
          if (this.visitedStamp[idx] === stamp) continue;
          this.visitedStamp[idx] = stamp;

          const box = this.entries[idx];
          if (grappleableOnly && !box.grappleable) continue;

          const clampedX = Math.max(box.minX, Math.min(x, box.maxX));
          const clampedZ = Math.max(box.minZ, Math.min(z, box.maxZ));
          const dx = x - clampedX;
          const dz = z - clampedZ;
          if (dx * dx + dz * dz <= rSq) {
            out.push(box);
          }
        }
      }
    }
    return out;
  }

  /**
   * 3Dレイ（origin + dir * t）と AABB 群の交差判定（Slab法）を行い、最近接ヒットを返す
   */
  public raycastAABB(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number,
    options?: {
      grappleableOnly?: boolean;
      minDist?: number;
    }
  ): RaycastAABBHit | null {
    const grappleableOnly = options?.grappleableOnly ?? false;
    const minDist = options?.minDist ?? 0;
    const stamp = this.nextStamp();

    const endX = origin.x + dir.x * maxDist;
    const endY = origin.y + dir.y * maxDist;
    const endZ = origin.z + dir.z * maxDist;

    const minCx = Math.floor((Math.min(origin.x, endX) - 1) / this.cellSize);
    const maxCx = Math.floor((Math.max(origin.x, endX) + 1) / this.cellSize);
    const minCz = Math.floor((Math.min(origin.z, endZ) - 1) / this.cellSize);
    const maxCz = Math.floor((Math.max(origin.z, endZ) + 1) / this.cellSize);
    const rayMinY = Math.min(origin.y, endY);
    const rayMaxY = Math.max(origin.y, endY);

    let bestDist = maxDist;
    let bestCollider: ColliderAABB | null = null;
    let bestNx = 0;
    let bestNy = 0;
    let bestNz = 0;

    for (let cx = minCx; cx <= maxCx; cx += 1) {
      for (let cz = minCz; cz <= maxCz; cz += 1) {
        const list = this.cells.get(cellKey(cx, cz));
        if (!list) continue;
        for (let k = 0; k < list.length; k += 1) {
          const idx = list[k];
          if (this.visitedStamp[idx] === stamp) continue;
          this.visitedStamp[idx] = stamp;

          const box = this.entries[idx];
          if (grappleableOnly && !box.grappleable) continue;
          if (box.maxY < rayMinY || box.minY > rayMaxY) continue;

          // Slab 法（X / Y / Z）
          let tMin = 0;
          let tMax = bestDist;
          let hitNx = 0;
          let hitNy = 0;
          let hitNz = 0;

          // X軸
          if (Math.abs(dir.x) < 1e-8) {
            if (origin.x < box.minX || origin.x > box.maxX) continue;
          } else {
            const invX = 1 / dir.x;
            let t1 = (box.minX - origin.x) * invX;
            let t2 = (box.maxX - origin.x) * invX;
            let nx = -1;
            if (t1 > t2) {
              const tmp = t1;
              t1 = t2;
              t2 = tmp;
              nx = 1;
            }
            if (t1 > tMin) {
              tMin = t1;
              hitNx = nx;
              hitNy = 0;
              hitNz = 0;
            }
            if (t2 < tMax) tMax = t2;
            if (tMin > tMax) continue;
          }

          // Y軸
          if (Math.abs(dir.y) < 1e-8) {
            if (origin.y < box.minY || origin.y > box.maxY) continue;
          } else {
            const invY = 1 / dir.y;
            let t1 = (box.minY - origin.y) * invY;
            let t2 = (box.maxY - origin.y) * invY;
            let ny = -1;
            if (t1 > t2) {
              const tmp = t1;
              t1 = t2;
              t2 = tmp;
              ny = 1;
            }
            if (t1 > tMin) {
              tMin = t1;
              hitNx = 0;
              hitNy = ny;
              hitNz = 0;
            }
            if (t2 < tMax) tMax = t2;
            if (tMin > tMax) continue;
          }

          // Z軸
          if (Math.abs(dir.z) < 1e-8) {
            if (origin.z < box.minZ || origin.z > box.maxZ) continue;
          } else {
            const invZ = 1 / dir.z;
            let t1 = (box.minZ - origin.z) * invZ;
            let t2 = (box.maxZ - origin.z) * invZ;
            let nz = -1;
            if (t1 > t2) {
              const tmp = t1;
              t1 = t2;
              t2 = tmp;
              nz = 1;
            }
            if (t1 > tMin) {
              tMin = t1;
              hitNx = 0;
              hitNy = 0;
              hitNz = nz;
            }
            if (t2 < tMax) tMax = t2;
            if (tMin > tMax) continue;
          }

          // 始点がAABB内部（法線0）は除外し、指定最小距離以降の有効ヒットのみ採用
          if (tMin >= minDist && tMin < bestDist && (hitNx !== 0 || hitNy !== 0 || hitNz !== 0)) {
            bestDist = tMin;
            bestCollider = box;
            bestNx = hitNx;
            bestNy = hitNy;
            bestNz = hitNz;
          }
        }
      }
    }

    if (!bestCollider) {
      return null;
    }

    return {
      collider: bestCollider,
      distance: bestDist,
      point: new THREE.Vector3(
        origin.x + dir.x * bestDist,
        origin.y + dir.y * bestDist,
        origin.z + dir.z * bestDist
      ),
      normal: new THREE.Vector3(bestNx, bestNy, bestNz),
    };
  }

  private nextStamp(): number {
    this.stamp += 1;
    if (this.stamp >= 2_000_000_000) {
      this.visitedStamp.fill(0);
      this.stamp = 1;
    }
    return this.stamp;
  }
}

function cellKey(cx: number, cz: number): number {
  return (cx + 1024) * 2048 + (cz + 1024);
}
