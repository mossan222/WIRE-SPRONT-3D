import * as THREE from 'three';
import { ChaseCamera } from './camera/ChaseCamera';
import { CombatRenderer } from './combat/CombatRenderer';
import { COMBAT_CONFIG, CombatSystem, type EnemyLockTarget } from './combat/CombatSystem';
import { PHYSICS_CONFIG } from './config/physicsConfig';
import { InputManager } from './core/InputManager';
import { SoundEngine } from './core/SoundEngine';
import { PlayerAvatar } from './entities/PlayerAvatar';
import { WireRenderer } from './entities/WireRenderer';
import { findBestAnchor, type LockOnTarget } from './physics/LockOnSystem';
import { SwingPhysics } from './physics/SwingPhysics';
import { PWAController } from './pwa/registerSW';
import './styles/main.css';
import { HUDManager } from './ui/HUDManager';
import { SpeedLinesOverlay } from './ui/SpeedLinesOverlay';
import { TitleOverlay } from './ui/TitleOverlay';
import { CityAssetLibrary } from './world/CityAssetLibrary';
import { WorldEnvironment } from './world/Environment';
import { WorldBuilder } from './world/WorldBuilder';

type GameState = 'title' | 'playing' | 'paused';

/**
 * WIRE SPRINT 3D アプリケーションのメインエントリポイント
 */
class WireSprintApp {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly environment: WorldEnvironment;
  private readonly worldBuilder: WorldBuilder;
  private readonly chaseCamera: ChaseCamera;
  private readonly playerAvatar: PlayerAvatar;
  private readonly wireRenderer: WireRenderer;
  private readonly combatSystem: CombatSystem;
  private readonly combatRenderer: CombatRenderer;
  private readonly physics: SwingPhysics;
  private readonly sound: SoundEngine;
  private readonly input: InputManager;
  private readonly speedLines: SpeedLinesOverlay;
  private readonly hud: HUDManager;
  private readonly titleOverlay: TitleOverlay;
  private readonly pwa: PWAController;

  private readonly worldData;
  private readonly wireStartPos = new THREE.Vector3();
  private gameState: GameState = 'title';
  private sensitivity = 1.0;
  private lockTarget: LockOnTarget | null = null;
  private enemyLock: EnemyLockTarget | null = null;
  private hitstopTimer = 0;
  private accumulator = 0;
  private lastTimestamp = performance.now();
  private totalTime = 0;

  constructor(cityAssets: CityAssetLibrary | null) {
    const appEl = document.getElementById('app');
    if (!appEl) {
      throw new Error('#app コンテナ要素が見つかりません。');
    }
    this.container = appEl;

    // 1. WebGL レンダラー＆シーン構築
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.className = 'webgl-canvas';
    this.container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.environment = new WorldEnvironment(this.scene);
    this.worldBuilder = new WorldBuilder(this.scene);
    this.worldData = this.worldBuilder.buildOpenWorld('OPEN-CITY-01', cityAssets);

    // 2. 物理・カメラ・エンティティ初期化
    this.physics = new SwingPhysics(this.worldData.spawnPosition);
    this.chaseCamera = new ChaseCamera(window.innerWidth / window.innerHeight);
    this.chaseCamera.reset(this.physics.position);
    this.playerAvatar = new PlayerAvatar(this.scene);
    this.playerAvatar.resetTrail(this.physics.position);
    this.wireRenderer = new WireRenderer(this.scene);
    this.combatSystem = new CombatSystem(this.worldData.seed);
    this.combatRenderer = new CombatRenderer(this.scene, this.combatSystem.enemies);

    // 3. サウンド・入力・UI初期化
    this.sound = new SoundEngine();
    this.speedLines = new SpeedLinesOverlay(this.container);

    this.input = new InputManager(this.renderer.domElement, {
      onLockChange: (locked) => {
        if (!locked && this.gameState === 'playing') {
          this.setGameState('paused');
        }
      },
      onMuteToggle: () => {
        const nextMuted = !this.sound.isMuted();
        this.sound.setMuted(nextMuted);
        this.titleOverlay.syncMuteLabel(nextMuted);
      },
    });

    this.hud = new HUDManager(
      this.container,
      (held) => this.input.setTouchSwing(held),
      () => this.input.triggerRetry()
    );

    this.titleOverlay = new TitleOverlay(this.container, {
      initialSensitivity: this.sensitivity,
      onPlayOrResume: () => this.startOrResumeGame(),
      onRetry: () => {
        this.retryFromStart();
        this.startOrResumeGame();
      },
      onBackToTitle: () => {
        this.retryFromStart();
        this.setGameState('title');
      },
      onToggleMute: () => {
        this.sound.unlock();
        const nextMuted = !this.sound.isMuted();
        this.sound.setMuted(nextMuted);
        return nextMuted;
      },
      onSensitivityChange: (val) => {
        this.sensitivity = val;
      },
      onInstallPWA: () => {
        this.pwa.promptInstall().catch(() => {});
      },
    });

    // 4. PWA Controller 初期化
    this.pwa = new PWAController();
    this.pwa.init((available) => {
      this.titleOverlay.setInstallAvailable(available);
    });

    // 5. リサイズ＆メインループ開始
    window.addEventListener('resize', () => this.handleResize());
    this.setGameState('title');
    requestAnimationFrame((ts) => this.loop(ts));
  }

  private setGameState(next: GameState): void {
    this.gameState = next;
    const playing = next === 'playing';
    this.input.setPlayingActive(playing);
    this.hud.setVisible(playing);

    if (next === 'title') {
      this.titleOverlay.setMode('title');
      this.input.exitPointerLock();
    } else if (next === 'paused') {
      this.titleOverlay.setMode('paused');
      this.sound.updateContinuous(0, false, 'none');
    } else {
      this.titleOverlay.setMode('hidden');
    }
  }

  private startOrResumeGame(): void {
    this.sound.unlock();
    this.setGameState('playing');
    this.input.requestPointerLock();
  }

  private retryFromStart(): void {
    this.physics.reset();
    this.combatSystem.reset(this.worldData.seed);
    this.combatRenderer.syncEnemies(this.combatSystem.enemies);
    this.enemyLock = null;
    this.hitstopTimer = 0;
    this.chaseCamera.reset(this.physics.position);
    this.playerAvatar.resetTrail(this.physics.position);
    this.wireRenderer.update(
      false,
      this.physics.position,
      this.physics.wire.anchorPosition,
      0,
      'none'
    );
    this.sound.playReset();
  }

  private handleResize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setSize(w, h);
    this.chaseCamera.setAspect(w / Math.max(h, 1));
    this.speedLines.resize(w, h);
  }

  private loop(timestamp: number): void {
    const rawDt = (timestamp - this.lastTimestamp) / 1000;
    this.lastTimestamp = timestamp;
    const frameDt = Math.min(Math.max(rawDt, 0), PHYSICS_CONFIG.MAX_FRAME_DT);
    this.totalTime += frameDt;

    if (this.gameState === 'playing') {
      this.updatePlaying(frameDt);
    } else {
      // タイトル画面・ポーズ中は美しいオープンワールドと空飛ぶ敵を背後に描画
      this.chaseCamera.updateDemoOrbit(this.totalTime, this.worldData.spawnPosition);
      this.environment.update(this.totalTime, this.chaseCamera.camera.position);
      this.combatSystem.update(frameDt, false, this.worldData.spawnPosition, null);
      this.combatRenderer.update(
        frameDt,
        this.totalTime,
        this.chaseCamera.camera,
        this.combatSystem.enemies,
        this.combatSystem.projectiles,
        null
      );
      this.worldBuilder.updateVisuals(frameDt, this.totalTime, this.chaseCamera.camera, null, null);
      this.speedLines.update(frameDt, 0, false);
    }

    this.renderer.render(this.scene, this.chaseCamera.camera);
    requestAnimationFrame((ts) => this.loop(ts));
  }

  private updatePlaying(frameDt: number): void {
    const frameInput = this.input.consumeFrame();

    // 視点更新
    if (frameInput.lookDeltaX !== 0 || frameInput.lookDeltaY !== 0) {
      this.chaseCamera.addLookDelta(
        frameInput.lookDeltaX,
        frameInput.lookDeltaY,
        0.0022 * this.sensitivity
      );
    }

    // 即時リトライ
    if (frameInput.retryPressed) {
      this.retryFromStart();
      this.hud.showBanner('RETRY', 'ring');
    }

    const camForward = this.chaseCamera.getForward();

    // バレットタイム照準突入音
    if (frameInput.aimJustPressed && this.combatSystem.canActivateSlowMo()) {
      this.sound.playAimEnter();
    }

    // 照準中は空飛ぶ敵を自動ロックオン、通常時はワイヤーアンカーを探索
    if (frameInput.aimHeld) {
      this.enemyLock = this.combatSystem.findBestEnemyTarget(
        this.physics.position,
        camForward,
        this.enemyLock?.enemy.id ?? null
      );
    } else {
      this.enemyLock = null;
    }

    // ロックオンターゲット探索（空中アンカー＋建物壁面/角アンカー）
    this.lockTarget = findBestAnchor(
      this.physics.position,
      camForward,
      this.physics.velocity,
      this.worldData.anchors,
      this.lockTarget?.anchor.id ?? null,
      this.worldData.collisionGrid
    );

    // 照準中の左クリック攻撃（ホーミングプラズマ弾発射）
    if (frameInput.aimHeld && (frameInput.firePressed || frameInput.fireHeld)) {
      this.playerAvatar.getWireOriginWorldPosition(this.wireStartPos);
      if (
        this.combatSystem.fireShot(
          this.wireStartPos,
          camForward,
          this.enemyLock?.enemy.id ?? null
        )
      ) {
        this.sound.playPlasmaShot();
        this.chaseCamera.triggerBoostKick(0.18);
      }
    }

    // ワイヤー射出・解放処理（Spaceキーでも常時操作可能）
    if (frameInput.swingJustPressed && !this.physics.wire.active && this.lockTarget) {
      if (this.physics.attachWire(this.lockTarget.anchor)) {
        this.sound.playWireAttach();
      }
    }

    if (frameInput.swingJustReleased && this.physics.wire.active) {
      const releaseEvent = this.physics.releaseWire();
      if (releaseEvent) {
        this.sound.playWireRelease(releaseEvent.tier);
        if (releaseEvent.tier === 'perfect') {
          this.chaseCamera.triggerBoostKick(1.0);
          this.playerAvatar.triggerShockwave(this.physics.position, this.physics.velocity, true);
          this.speedLines.triggerFlash('255, 212, 82', 0.5);
          this.hud.showBanner(`PERFECT RELEASE! +${Math.round(releaseEvent.addedKmh)} km/h`, 'perfect');
        } else if (releaseEvent.tier === 'good') {
          this.chaseCamera.triggerBoostKick(0.55);
          this.playerAvatar.triggerShockwave(this.physics.position, this.physics.velocity, false);
          this.speedLines.triggerFlash('53, 255, 159', 0.34);
          this.hud.showBanner(`GOOD RELEASE +${Math.round(releaseEvent.addedKmh)} km/h`, 'good');
        }
      }
    }

    // ヒットストップ減衰
    let worldDt = frameDt;
    if (this.hitstopTimer > 0) {
      this.hitstopTimer = Math.max(0, this.hitstopTimer - frameDt);
      worldDt = 0;
    }

    // バレットタイム・敵巡回・弾道誘導・命中撃破判定
    const combatRes = this.combatSystem.update(
      worldDt > 0 ? frameDt : frameDt * 0.12,
      frameInput.aimHeld,
      this.physics.position,
      this.enemyLock?.enemy.id ?? null
    );

    for (const hitEv of combatRes.hits) {
      this.sound.playEnemyHit();
      this.combatRenderer.spawnHitSpark(hitEv.position);
      this.hitstopTimer = Math.max(this.hitstopTimer, COMBAT_CONFIG.HITSTOP_HIT);
      this.chaseCamera.triggerBoostKick(0.25);
    }

    for (const killEv of combatRes.kills) {
      const afterKmh = this.physics.applyKillBoost(camForward);
      this.sound.playEnemyDestroy(killEv.airCombo);
      this.combatRenderer.spawnExplosion(killEv.position, killEv.archetype === 'scout');
      this.chaseCamera.triggerBoostKick(0.95);
      this.speedLines.triggerFlash('255, 77, 109', 0.48);
      this.hitstopTimer = Math.max(this.hitstopTimer, COMBAT_CONFIG.HITSTOP_KILL);
      const label =
        killEv.airCombo >= 2
          ? `${killEv.airCombo}x AIR COMBO! ${Math.round(afterKmh)} km/h`
          : `DESTROYED! +BOOST`;
      this.hud.showBanner(label, 'kill');
    }

    const simDt = worldDt * combatRes.timeScale;

    // 固定タイムステップ物理ステップ
    this.accumulator += simDt;
    while (this.accumulator >= PHYSICS_CONFIG.FIXED_DT) {
      const ringEvents = this.physics.step(
        PHYSICS_CONFIG.FIXED_DT,
        {
          moveX: frameInput.moveX,
          moveZ: frameInput.moveZ,
          jumpPressed: frameInput.jumpPressed,
          cameraForward: camForward,
        },
        this.worldData.platforms,
        this.worldData.boostRings,
        this.worldData.collisionGrid
      );

      if (this.physics.wallKickedThisStep) {
        this.sound.playWireRelease('good');
        this.hud.showBanner('WALL KICK!', 'good');
      }

      for (const ringEvent of ringEvents) {
        this.sound.playBoostRing();
        this.chaseCamera.triggerBoostKick(0.85);
        this.speedLines.triggerFlash('40, 242, 255', 0.42);
        this.hud.showBanner(`BOOST RING! ${Math.round(ringEvent.speedAfterKmh)} km/h`, 'ring');
      }

      if (this.physics.abyssFallen) {
        this.chaseCamera.reset(this.physics.position);
        this.playerAvatar.resetTrail(this.physics.position);
        this.sound.playReset();
        this.hud.showBanner('OUT OF BOUNDS - RESPAWN', 'warn');
      }

      this.accumulator -= PHYSICS_CONFIG.FIXED_DT;
    }

    // カメラ・機体・ワイヤー・敵・ワールド演出更新
    this.chaseCamera.updatePlay(
      frameDt,
      this.physics.position,
      this.physics.velocity,
      this.physics.lateralAccel,
      this.worldData.collisionGrid,
      frameInput.aimHeld
    );

    this.environment.update(this.totalTime, this.physics.position);

    const visualDt = simDt > 0 ? simDt : frameDt * 0.12;
    this.playerAvatar.update(
      visualDt,
      this.physics.position,
      this.physics.velocity,
      this.chaseCamera.getForward(),
      this.physics.wire.sweetSpot,
      this.physics.wire.active,
      this.physics.lateralAccel
    );

    this.playerAvatar.getWireOriginWorldPosition(this.wireStartPos);
    this.wireRenderer.update(
      this.physics.wire.active,
      this.wireStartPos,
      this.physics.wire.anchorPosition,
      this.physics.wire.swingTime,
      this.physics.wire.sweetSpot,
      this.physics.wire.anchorNormal
    );

    this.combatRenderer.update(
      visualDt,
      this.totalTime,
      this.chaseCamera.camera,
      this.combatSystem.enemies,
      this.combatSystem.projectiles,
      this.enemyLock?.enemy.id ?? null
    );

    this.worldBuilder.updateVisuals(
      visualDt,
      this.totalTime,
      this.chaseCamera.camera,
      this.physics.wire.active || frameInput.aimHeld ? null : this.lockTarget?.anchor ?? null,
      this.physics.wire.active ? this.physics.wire.anchorPosition : null
    );

    // 連続サウンド＆スピードライン＆HUD更新
    const speedKmh = this.physics.getSpeedKmh();
    this.sound.updateContinuous(
      this.physics.velocity.length(),
      this.physics.wire.active,
      this.physics.wire.sweetSpot
    );
    this.speedLines.update(frameDt, speedKmh, true);

    this.hud.update({
      dt: frameDt,
      elapsedTime: this.physics.elapsedTime,
      speedKmh,
      maxSpeedKmh: this.physics.maxSpeedKmh,
      combo: this.physics.combo,
      boostGauge: this.physics.boostGauge,
      wireActive: this.physics.wire.active,
      sweetSpot: this.physics.wire.sweetSpot,
      releaseAngleDeg: this.physics.wire.releaseAngleDeg,
      lockTarget: this.lockTarget,
      kills: this.combatSystem.kills,
      airCombo: this.combatSystem.airCombo,
      aimHeld: frameInput.aimHeld,
      slowMoActive: combatRes.slowMoActive,
      focusGauge: this.combatSystem.focusGauge,
      enemyLock: this.enemyLock,
      camera: this.chaseCamera.camera,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    });
  }
}

window.addEventListener('DOMContentLoaded', () => {
  void (async () => {
    let cityAssets: CityAssetLibrary | null = null;
    try {
      cityAssets = await CityAssetLibrary.load('/models/city_assets.glb');
    } catch (err) {
      console.warn('city_assets.glb の読み込みに失敗したためプロシージャルモデルを使用します:', err);
    }
    new WireSprintApp(cityAssets);
  })();
});
