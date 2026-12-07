import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { COMBAT_CONFIG, CombatSystem } from '../src/combat/CombatSystem';
import { SwingPhysics } from '../src/physics/SwingPhysics';

describe('CombatSystem 空飛ぶ敵ロックオン・バレットタイム・ホーミング撃破', () => {
  it('視界内・射程内の空飛ぶ敵を画面中央優先でロックオンし、背後・射程外を除外する', () => {
    const combat = new CombatSystem('COMBAT-TEST');
    // テスト用に先頭3機以外の生存を一旦オフにして配置を制御
    combat.enemies.forEach((e, idx) => {
      e.alive = idx < 3;
    });

    const playerPos = new THREE.Vector3(0, 80, 0);
    const camForward = new THREE.Vector3(0, 0, -1);

    // 0: 画面中央前方 60m（最優先）
    combat.enemies[0].position.set(0, 82, -60);
    // 1: 背後（除外対象）
    combat.enemies[1].position.set(0, 82, 50);
    // 2: 射程外（除外対象）
    combat.enemies[2].position.set(0, 82, -(COMBAT_CONFIG.AIM_LOCK_MAX_DIST + 40));

    const target = combat.findBestEnemyTarget(playerPos, camForward);
    expect(target).not.toBeNull();
    expect(target?.enemy.id).toBe(combat.enemies[0].id);

    // 敵0も射程外に動かすとロックオン対象なし
    combat.enemies[0].position.set(0, 82, -(COMBAT_CONFIG.AIM_LOCK_MAX_DIST + 60));
    const none = combat.findBestEnemyTarget(playerPos, camForward);
    expect(none).toBeNull();
  });

  it('右クリック照準中に集中ゲージを消費してバレットタイムが有効になり、解除で回復する', () => {
    const combat = new CombatSystem('SLOWMO-TEST');
    const playerPos = new THREE.Vector3(0, 80, 0);

    // 照準開始 → timeScale 0.4、集中ゲージ減少
    const res1 = combat.update(0.5, true, playerPos, null);
    expect(res1.slowMoActive).toBe(true);
    expect(res1.timeScale).toBe(COMBAT_CONFIG.SLOWMO_TIME_SCALE);
    expect(combat.focusGauge).toBeLessThan(COMBAT_CONFIG.FOCUS_MAX);

    const drained = combat.focusGauge;
    // 照準解除 → timeScale 1.0、集中ゲージ回復
    const res2 = combat.update(0.5, false, playerPos, null);
    expect(res2.slowMoActive).toBe(false);
    expect(res2.timeScale).toBe(1.0);
    expect(combat.focusGauge).toBeGreaterThan(drained);

    // 集中ゲージ枯渇まで照準し続けると自動でバレットタイム終了
    for (let i = 0; i < 40; i += 1) {
      combat.update(0.1, true, playerPos, null);
    }
    expect(combat.slowMoActive).toBe(false);
    expect(combat.focusGauge).toBeLessThanOrEqual(0.002);
  });

  it('ホーミングプラズマ弾がロックオン敵を追尾して命中・撃破し、コンボと集中ゲージが回復する', () => {
    const combat = new CombatSystem('HOMING-TEST');
    combat.enemies.forEach((e, idx) => {
      e.alive = idx === 0;
    });

    const target = combat.enemies[0];
    target.archetype = 'scout';
    target.hp = 1;
    target.maxHp = 1;
    target.center.set(18, 86, -65);
    target.orbitRadiusX = 0;
    target.orbitRadiusZ = 0;
    target.position.set(18, 86, -65);

    combat.focusGauge = 0.4;
    const playerPos = new THREE.Vector3(0, 80, 0);
    // 少しずれた正面方向に向けて発射してもホーミングで命中する
    const fired = combat.fireShot(playerPos, new THREE.Vector3(0, 0, -1), target.id);
    expect(fired).toBe(true);

    let killCount = 0;
    for (let i = 0; i < 60; i += 1) {
      const res = combat.update(1 / 60, false, playerPos, target.id);
      killCount += res.kills.length;
    }

    expect(killCount).toBe(1);
    expect(combat.kills).toBe(1);
    expect(combat.airCombo).toBe(1);
    expect(target.alive).toBe(false);
    // 撃破リファンド + 自然回復で 0.4 より増加していること
    expect(combat.focusGauge).toBeGreaterThan(0.7);
  });

  it('撃破された敵が ENEMY_RESPAWN_DELAY 経過後に自動リスポーンする', () => {
    const combat = new CombatSystem('RESPAWN-TEST');
    const target = combat.enemies[0];
    target.alive = false;
    target.hp = 0;
    target.respawnTimer = 0.5;

    const playerPos = new THREE.Vector3(0, 80, 0);
    for (let i = 0; i < 10; i += 1) {
      combat.update(0.1, false, playerPos, null);
    }

    expect(target.alive).toBe(true);
    expect(target.hp).toBe(target.maxHp);
  });

  it('SwingPhysics.applyKillBoost が瞬間ブースト・コンボ加算・ブーストゲージ回復を行う', () => {
    const physics = new SwingPhysics(new THREE.Vector3(0, 80, 0));
    physics.velocity.set(0, 0, -20);
    const camForward = new THREE.Vector3(0, 0.2, -1).normalize();

    const afterKmh = physics.applyKillBoost(camForward);
    expect(afterKmh).toBeGreaterThanOrEqual(54 * 3.6 - 0.5);
    expect(physics.combo).toBe(1);
    expect(physics.boostGauge).toBeGreaterThan(0.4);
  });
});
