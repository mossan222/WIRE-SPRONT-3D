import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { PHYSICS_CONFIG } from '../src/config/physicsConfig';
import { SwingPhysics } from '../src/physics/SwingPhysics';
import type { AnchorNode, BoostRingData, PlatformBox } from '../src/world/types';

describe('SwingPhysics コア振り子物理とスイートスポット加速', () => {
  const emptyPlatforms: PlatformBox[] = [];
  const forwardCam = new THREE.Vector3(0, 0, -1);

  it('ワイヤー拘束中にプレイヤーがロープ長を大きく超えず、外向き速度が除去される', () => {
    const physics = new SwingPhysics(new THREE.Vector3(0, 50, 0));
    physics.velocity.set(0, -18, -35);

    const anchor: AnchorNode = {
      id: 1,
      position: new THREE.Vector3(0, 95, -20),
      kind: 'floating',
    };
    const attached = physics.attachWire(anchor);
    expect(attached).toBe(true);

    const ropeLen = physics.wire.ropeLength;
    for (let i = 0; i < 60; i += 1) {
      physics.step(
        PHYSICS_CONFIG.FIXED_DT,
        { moveX: 0, moveZ: 0, jumpPressed: false, cameraForward: forwardCam },
        emptyPlatforms
      );
      const dist = physics.position.distanceTo(anchor.position);
      expect(dist).toBeLessThanOrEqual(ropeLen + 0.05);
    }
  });

  it('スイング推進アシストにより振り子スイング中に加速する', () => {
    const physics = new SwingPhysics(new THREE.Vector3(0, 72, 0));
    physics.velocity.set(0, -4, -14);

    const anchor: AnchorNode = {
      id: 2,
      position: new THREE.Vector3(0, 108, -28),
      kind: 'floating',
    };
    physics.attachWire(anchor);

    const speedStart = physics.velocity.length();
    for (let i = 0; i < 90; i += 1) {
      physics.step(
        PHYSICS_CONFIG.FIXED_DT,
        { moveX: 0, moveZ: 0, jumpPressed: false, cameraForward: forwardCam },
        emptyPlatforms
      );
    }

    expect(physics.velocity.length()).toBeGreaterThan(speedStart + 8);
  });

  it('上昇角 26° 付近のスイートスポットで解放すると PERFECT RELEASE になり大幅加速＆コンボ加算される', () => {
    const physics = new SwingPhysics(new THREE.Vector3(0, 60, -30));
    const anchor: AnchorNode = {
      id: 3,
      position: new THREE.Vector3(0, 105, -25),
      kind: 'floating',
    };
    physics.attachWire(anchor);
    physics.wire.swingTime = 0.45;

    // 水平前方に 40 m/s、上昇角が約 26° になるよう速度を設定
    const rad = THREE.MathUtils.degToRad(26);
    physics.velocity.set(0, Math.sin(rad) * 40, -Math.cos(rad) * 40);
    const speedBefore = physics.velocity.length();

    const release = physics.releaseWire();
    expect(release).not.toBeNull();
    expect(release?.tier).toBe('perfect');
    expect(physics.velocity.length()).toBeGreaterThan(speedBefore * 1.15);
    expect(physics.combo).toBe(1);
    expect(physics.boostGauge).toBeGreaterThan(0);
  });

  it('下降中（負の角度）でのリリースでは PERFECT にならない', () => {
    const physics = new SwingPhysics(new THREE.Vector3(0, 80, 0));
    const anchor: AnchorNode = {
      id: 4,
      position: new THREE.Vector3(0, 110, -25),
      kind: 'floating',
    };
    physics.attachWire(anchor);
    physics.wire.swingTime = 0.45;
    physics.velocity.set(0, -15, -32);

    const release = physics.releaseWire();
    expect(release).not.toBeNull();
    expect(release?.tier).toBe('normal');
    expect(physics.combo).toBe(0);
  });

  it('加速リングを通過すると速度が引き上がりイベントが返る', () => {
    const physics = new SwingPhysics(new THREE.Vector3(0, 74, -82));
    physics.velocity.set(0, 0, -25);

    const rings: BoostRingData[] = [
      {
        id: 1,
        position: new THREE.Vector3(0, 74, -84),
        normal: new THREE.Vector3(0, 0, -1),
        radius: 9.5,
        lastTriggeredAt: -999,
        flashIntensity: 0,
      },
    ];

    let triggeredCount = 0;
    for (let i = 0; i < 20; i += 1) {
      const events = physics.step(
        PHYSICS_CONFIG.FIXED_DT,
        { moveX: 0, moveZ: 0, jumpPressed: false, cameraForward: forwardCam },
        emptyPlatforms,
        rings
      );
      triggeredCount += events.length;
    }

    expect(triggeredCount).toBe(1);
    expect(physics.velocity.length()).toBeGreaterThanOrEqual(PHYSICS_CONFIG.BOOST_RING_MIN_EXIT_SPEED - 1);
  });

  it('奈落落下および reset() で初期スポーン位置へ即復帰する', () => {
    const spawn = new THREE.Vector3(0, 62, 0);
    const physics = new SwingPhysics(spawn);
    physics.position.set(10, PHYSICS_CONFIG.ABYSS_Y - 1, -20);
    physics.velocity.set(20, -30, -20);

    physics.step(
      PHYSICS_CONFIG.FIXED_DT,
      { moveX: 0, moveZ: 0, jumpPressed: false, cameraForward: forwardCam },
      emptyPlatforms
    );

    expect(physics.abyssFallen).toBe(true);
    expect(physics.position.distanceTo(spawn)).toBeLessThan(0.01);
    expect(physics.velocity.length()).toBe(0);
  });
});
