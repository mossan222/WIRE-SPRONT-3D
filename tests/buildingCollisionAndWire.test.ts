import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ChaseCamera } from '../src/camera/ChaseCamera';
import { PHYSICS_CONFIG } from '../src/config/physicsConfig';
import { CollisionGrid } from '../src/physics/CollisionGrid';
import { findBestAnchor } from '../src/physics/LockOnSystem';
import { SwingPhysics } from '../src/physics/SwingPhysics';
import type { AnchorNode, ColliderAABB, PlatformBox } from '../src/world/types';

describe('建物コリジョン・壁スライド・壁蹴り・屋上着地・建物ワイヤーロックオン', () => {
  const emptyPlatforms: PlatformBox[] = [];
  const forwardCam = new THREE.Vector3(0, 0, -1);

  it('最高速（135 m/s）で建物壁に突っ込んでもトンネリングせず貫通しない', () => {
    const building: ColliderAABB = {
      id: 1,
      minX: -12,
      maxX: 12,
      minY: -46,
      maxY: 40,
      minZ: -50,
      maxZ: -30,
      kind: 'building',
      grappleable: true,
    };
    const grid = new CollisionGrid([building], 60);

    // 建物手前（z = -24）から -Z 方向へ最高速 135 m/s で突進
    const physics = new SwingPhysics(new THREE.Vector3(0, 10, -24));
    physics.velocity.set(0, 0, -PHYSICS_CONFIG.MAX_SPEED);

    for (let i = 0; i < 20; i += 1) {
      physics.step(
        PHYSICS_CONFIG.FIXED_DT,
        { moveX: 0, moveZ: 0, jumpPressed: false, cameraForward: forwardCam },
        emptyPlatforms,
        [],
        grid
      );
      // 建物手前側の表面 + プレイヤー半径より奥（-Z側）へ侵入しないこと
      expect(physics.position.z).toBeGreaterThanOrEqual(building.maxZ + PHYSICS_CONFIG.PLAYER_RADIUS - 0.05);
    }
  });

  it('建物壁へ斜め衝突した際、法線速度のみ除去されて壁に沿って滑らかにスライドする', () => {
    const building: ColliderAABB = {
      id: 2,
      minX: -12,
      maxX: 12,
      minY: -46,
      maxY: 40,
      minZ: -50,
      maxZ: -30,
      kind: 'building',
      grappleable: true,
    };
    const grid = new CollisionGrid([building], 60);

    const physics = new SwingPhysics(new THREE.Vector3(-4, 10, -28.8));
    // 右斜め前（+X 30 m/s, -Z 20 m/s）で z = -30 の壁に衝突
    physics.velocity.set(30, 0, -20);

    for (let i = 0; i < 6; i += 1) {
      physics.step(
        PHYSICS_CONFIG.FIXED_DT,
        { moveX: 0, moveZ: 0, jumpPressed: false, cameraForward: forwardCam },
        emptyPlatforms,
        [],
        grid
      );
    }

    // Z方向めり込みは抑えられつつ、X方向の移動速度は滑らかに維持されている
    expect(physics.position.z).toBeGreaterThanOrEqual(building.maxZ + PHYSICS_CONFIG.PLAYER_RADIUS - 0.05);
    expect(physics.velocity.x).toBeGreaterThan(22);
    expect(Math.abs(physics.velocity.z)).toBeLessThan(0.5);
    expect(physics.wallContactTimer).toBeGreaterThan(0);
  });

  it('壁接触中のジャンプ入力で壁蹴りジャンプ（上＋壁外向き）が発動する', () => {
    const building: ColliderAABB = {
      id: 3,
      minX: -12,
      maxX: 12,
      minY: -46,
      maxY: 40,
      minZ: -50,
      maxZ: -30,
      kind: 'building',
      grappleable: true,
    };
    const grid = new CollisionGrid([building], 60);

    const physics = new SwingPhysics(new THREE.Vector3(0, 10, -29.0));
    physics.velocity.set(0, -5, -15);

    // 数ステップ壁へ当てて壁接触状態を作る
    for (let i = 0; i < 4; i += 1) {
      physics.step(
        PHYSICS_CONFIG.FIXED_DT,
        { moveX: 0, moveZ: 0, jumpPressed: false, cameraForward: forwardCam },
        emptyPlatforms,
        [],
        grid
      );
    }
    expect(physics.wallContactTimer).toBeGreaterThan(0);
    expect(physics.wallNormal.z).toBeGreaterThan(0.5);

    // 次ステップでジャンプ入力（壁蹴り）
    physics.step(
      PHYSICS_CONFIG.FIXED_DT,
      { moveX: 0, moveZ: 0, jumpPressed: true, cameraForward: forwardCam },
      emptyPlatforms,
      [],
      grid
    );

    expect(physics.wallKickedThisStep).toBe(true);
    expect(physics.velocity.y).toBeGreaterThan(15);
    expect(physics.velocity.z).toBeGreaterThan(14);
  });

  it('建物屋上（maxY）へ上から降下して着地・歩行できる', () => {
    const building: ColliderAABB = {
      id: 4,
      minX: -12,
      maxX: 12,
      minY: -46,
      maxY: 20,
      minZ: -50,
      maxZ: -30,
      kind: 'building',
      grappleable: true,
    };
    const grid = new CollisionGrid([building], 60);

    const physics = new SwingPhysics(
      new THREE.Vector3(0, building.maxY + PHYSICS_CONFIG.PLAYER_HALF_HEIGHT + 0.8, -40)
    );
    physics.velocity.set(0, -12, 0);

    for (let i = 0; i < 15; i += 1) {
      physics.step(
        PHYSICS_CONFIG.FIXED_DT,
        { moveX: 1, moveZ: 0, jumpPressed: false, cameraForward: forwardCam },
        emptyPlatforms,
        [],
        grid
      );
    }

    expect(physics.grounded).toBe(true);
    expect(physics.position.y).toBeCloseTo(building.maxY + PHYSICS_CONFIG.PLAYER_HALF_HEIGHT, 2);
    expect(physics.position.x).toBeGreaterThan(0.05);
  });

  it('空中アンカーが無い場所でも前方斜め上の建物壁面を自動ロックオンし、法線を返す', () => {
    const building: ColliderAABB = {
      id: 5,
      minX: 18,
      maxX: 42,
      minY: -46,
      maxY: 45,
      minZ: -65,
      maxZ: -40,
      kind: 'building',
      grappleable: true,
    };
    const grid = new CollisionGrid([building], 60);

    const playerPos = new THREE.Vector3(0, 12, -10);
    const camForward = new THREE.Vector3(0.45, 0.35, -0.82).normalize();
    const playerVel = new THREE.Vector3(0, 0, -18);

    const target = findBestAnchor(playerPos, camForward, playerVel, [], null, grid);
    expect(target).not.toBeNull();
    expect(target?.anchor.kind).toBe('building');
    expect(target?.anchor.normal).toBeDefined();
    // プレイヤー側の面（x = 18 または z = -40）付近に吸着していること
    expect(target!.anchor.position.x).toBeGreaterThanOrEqual(building.minX - 0.01);
    expect(target!.anchor.position.x).toBeLessThanOrEqual(building.maxX + 0.01);
    expect(target!.anchor.position.y).toBeGreaterThan(playerPos.y);
    expect(target!.anchor.position.y).toBeLessThanOrEqual(building.maxY);
  });

  it('空中アンカーと建物アンカーのうち画面中央に近い方が優先ロックオンされる', () => {
    const building: ColliderAABB = {
      id: 6,
      minX: 25,
      maxX: 45,
      minY: -46,
      maxY: 50,
      minZ: -70,
      maxZ: -45,
      kind: 'building',
      grappleable: true,
    };
    const grid = new CollisionGrid([building], 60);
    const floatingAnchor: AnchorNode = {
      id: 100,
      position: new THREE.Vector3(0, 32, -55),
      kind: 'floating',
    };

    const playerPos = new THREE.Vector3(0, 12, -10);
    const playerVel = new THREE.Vector3(0, 0, -20);

    // 空中アンカー正面を向いている場合は空中アンカーが優先
    const camCenterFloat = floatingAnchor.position.clone().sub(playerPos).normalize();
    const resFloat = findBestAnchor(playerPos, camCenterFloat, playerVel, [floatingAnchor], null, grid);
    expect(resFloat?.anchor.id).toBe(100);
    expect(resFloat?.anchor.kind).toBe('floating');

    // 建物側を向いている場合は建物アンカーが優先
    const camCenterBuilding = new THREE.Vector3(25, 30, -48).sub(playerPos).normalize();
    const resBuild = findBestAnchor(playerPos, camCenterBuilding, playerVel, [floatingAnchor], null, grid);
    expect(resBuild?.anchor.kind).toBe('building');
  });

  it('プレイヤーとカメラの間に建物がある場合、ChaseCamera がカメラを壁の手前へ引き寄せる', () => {
    const wallBehindPlayer: ColliderAABB = {
      id: 7,
      minX: -20,
      maxX: 20,
      minY: -46,
      maxY: 50,
      minZ: 2.5,
      maxZ: 15,
      kind: 'building',
      grappleable: true,
    };
    const grid = new CollisionGrid([wallBehindPlayer], 60);

    const cam = new ChaseCamera(16 / 9);
    const playerPos = new THREE.Vector3(0, 15, 0);
    cam.reset(playerPos);

    for (let i = 0; i < 20; i += 1) {
      cam.updatePlay(1 / 60, playerPos, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0), grid);
    }

    // 通常の後方距離（8.2m -> z=+8.2）ではなく、壁（z=2.5）より手前に引き寄せられていること
    expect(cam.camera.position.z).toBeLessThan(wallBehindPlayer.minZ);
  });
});
