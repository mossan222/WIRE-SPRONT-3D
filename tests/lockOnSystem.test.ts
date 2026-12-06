import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { PHYSICS_CONFIG } from '../src/config/physicsConfig';
import { findBestAnchor } from '../src/physics/LockOnSystem';
import type { AnchorNode } from '../src/world/types';

describe('LockOnSystem 最適アンカー自動ロックオン', () => {
  it('視線前方・理想距離・上方のアンカーを最優先で選別する', () => {
    const playerPos = new THREE.Vector3(0, 60, 0);
    const camForward = new THREE.Vector3(0, 0.25, -1).normalize();
    const playerVel = new THREE.Vector3(0, 0, -20);

    const anchors: AnchorNode[] = [
      { id: 1, position: new THREE.Vector3(42, 70, -40), kind: 'floating' }, // 横寄り
      { id: 2, position: new THREE.Vector3(0, 92, -52), kind: 'floating' }, // 視線ど真ん中・理想距離＆仰角
      { id: 3, position: new THREE.Vector3(0, 88, 45), kind: 'floating' }, // 背後
    ];

    const best = findBestAnchor(playerPos, camForward, playerVel, anchors);
    expect(best).not.toBeNull();
    expect(best?.anchor.id).toBe(2);
  });

  it('背後や最大ロックオン距離外のアンカーはすべて除外される', () => {
    const playerPos = new THREE.Vector3(0, 60, 0);
    const camForward = new THREE.Vector3(0, 0, -1);
    const playerVel = new THREE.Vector3(0, 0, 0);

    const anchors: AnchorNode[] = [
      { id: 10, position: new THREE.Vector3(0, 80, 40), kind: 'floating' }, // 背後
      { id: 11, position: new THREE.Vector3(0, 90, -(PHYSICS_CONFIG.LOCKON_MAX_DIST + 20)), kind: 'floating' }, // 遠すぎ
      { id: 12, position: new THREE.Vector3(0, 62, -2), kind: 'floating' }, // 近すぎ
    ];

    const best = findBestAnchor(playerPos, camForward, playerVel, anchors);
    expect(best).toBeNull();
  });
});
