import * as THREE from 'three';
import { PHYSICS_CONFIG } from '../config/physicsConfig';
import { APP_VERSION } from '../config/version';
import type { LockOnTarget } from '../physics/LockOnSystem';
import type { SweetSpotTier } from '../physics/SwingPhysics';

/**
 * プレイ中のHUD・3Dロックオンレティクル・スイートスポットアーク・バージョン表記を管理するクラス
 */
export class HUDManager {
  private readonly root: HTMLElement;
  private readonly timerEl: HTMLElement;
  private readonly bestSpeedEl: HTMLElement;
  private readonly speedNumEl: HTMLElement;
  private readonly speedCardEl: HTMLElement;
  private readonly comboEl: HTMLElement;
  private readonly boostFillEl: HTMLElement;
  private readonly reticleEl: HTMLElement;
  private readonly reticleLabelEl: HTMLElement;
  private readonly reticleDistEl: HTMLElement;
  private readonly sweetArcEl: HTMLElement;
  private readonly sweetNeedleEl: HTMLElement;
  private readonly sweetLabelEl: HTMLElement;
  private readonly bannerEl: HTMLElement;
  private readonly touchControlsEl: HTMLElement;

  private bannerTimer = 0;
  private lastCombo = 0;
  private readonly projected = new THREE.Vector3();

  constructor(
    container: HTMLElement,
    onTouchSwingChange: (held: boolean) => void,
    onTouchRetry: () => void
  ) {
    this.root = document.createElement('div');
    this.root.className = 'hud-root hidden';
    this.root.innerHTML = `
      <div class="hud-top-left">
        <div class="hud-panel">
          <div class="hud-label">FREE ROAM TIME</div>
          <div class="hud-timer" id="hud-timer">00:00.00</div>
          <div class="hud-sub">TOP SPEED: <span id="hud-best-speed">0</span> km/h</div>
        </div>
      </div>

      <div class="hud-top-right">
        <div class="hud-hints">
          <span><b>LMB / SPACE</b> スイング</span>
          <span><b>WASD</b> 空中制御</span>
          <span><b>R</b> 即リトライ</span>
          <span><b>M</b> 音切替</span>
          <span><b>ESC</b> メニュー</span>
        </div>
      </div>

      <div class="hud-crosshair"></div>

      <div class="lockon-reticle hidden" id="lockon-reticle">
        <div class="reticle-lock-label" id="reticle-lock-label">LOCK ON!</div>
        <div class="reticle-ring"></div>
        <div class="reticle-corner tl"></div>
        <div class="reticle-corner tr"></div>
        <div class="reticle-corner bl"></div>
        <div class="reticle-corner br"></div>
        <div class="reticle-dist" id="reticle-dist">48m</div>
      </div>

      <div class="sweet-arc hidden" id="sweet-arc">
        <svg viewBox="0 0 160 90" class="sweet-arc-svg">
          <path d="M 20 80 A 60 60 0 0 1 140 80" class="arc-bg" />
          <path d="M 65 22 A 60 60 0 0 1 118 35" class="arc-perfect" />
        </svg>
        <div class="sweet-needle" id="sweet-needle"></div>
        <div class="sweet-label" id="sweet-label">SWINGING</div>
      </div>

      <div class="hud-banner hidden" id="hud-banner"></div>

      <div class="hud-bottom-left">
        <div class="version-badge">${APP_VERSION}</div>
      </div>

      <div class="hud-bottom-right">
        <div class="combo-badge hidden" id="hud-combo">x1 COMBO</div>
        <div class="speed-card" id="speed-card">
          <div class="speed-row">
            <span class="speed-value" id="hud-speed">0</span>
            <span class="speed-unit">km/h</span>
          </div>
          <div class="boost-bar">
            <div class="boost-fill" id="hud-boost-fill"></div>
          </div>
        </div>
      </div>

      <div class="touch-controls" id="touch-controls">
        <button type="button" class="touch-btn touch-retry" id="touch-retry-btn">RETRY</button>
        <button type="button" class="touch-btn touch-swing" id="touch-swing-btn">HOLD TO SWING</button>
      </div>
    `;
    container.appendChild(this.root);

    this.timerEl = this.root.querySelector('#hud-timer')!;
    this.bestSpeedEl = this.root.querySelector('#hud-best-speed')!;
    this.speedNumEl = this.root.querySelector('#hud-speed')!;
    this.speedCardEl = this.root.querySelector('#speed-card')!;
    this.comboEl = this.root.querySelector('#hud-combo')!;
    this.boostFillEl = this.root.querySelector('#hud-boost-fill')!;
    this.reticleEl = this.root.querySelector('#lockon-reticle')!;
    this.reticleLabelEl = this.root.querySelector('#reticle-lock-label')!;
    this.reticleDistEl = this.root.querySelector('#reticle-dist')!;
    this.sweetArcEl = this.root.querySelector('#sweet-arc')!;
    this.sweetNeedleEl = this.root.querySelector('#sweet-needle')!;
    this.sweetLabelEl = this.root.querySelector('#sweet-label')!;
    this.bannerEl = this.root.querySelector('#hud-banner')!;
    this.touchControlsEl = this.root.querySelector('#touch-controls')!;

    // タッチ操作対応（デスクトップでは自動で非表示のまま、タッチ環境で表示）
    const isTouchDevice = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    if (!isTouchDevice) {
      this.touchControlsEl.classList.add('hidden');
    }

    const swingBtn = this.root.querySelector('#touch-swing-btn')!;
    swingBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onTouchSwingChange(true);
    });
    const endSwing = (e: Event) => {
      e.stopPropagation();
      onTouchSwingChange(false);
    };
    swingBtn.addEventListener('pointerup', endSwing);
    swingBtn.addEventListener('pointercancel', endSwing);
    swingBtn.addEventListener('pointerleave', endSwing);

    const retryBtn = this.root.querySelector('#touch-retry-btn')!;
    retryBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onTouchRetry();
    });
  }

  public setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
  }

  /**
   * 画面中央上部にアクション通知バナーを表示する
   */
  public showBanner(text: string, variant: 'perfect' | 'good' | 'ring' | 'warn'): void {
    this.bannerEl.textContent = text;
    this.bannerEl.className = 'hud-banner hidden';
    void this.bannerEl.offsetWidth;
    this.bannerEl.className = `hud-banner banner-${variant}`;
    this.bannerTimer = 1.25;
  }

  /**
   * 毎フレーム HUD 要素・ロックオン投影・スイートスポット計器を更新する
   */
  public update(params: {
    dt: number;
    elapsedTime: number;
    speedKmh: number;
    maxSpeedKmh: number;
    combo: number;
    boostGauge: number;
    wireActive: boolean;
    sweetSpot: SweetSpotTier;
    releaseAngleDeg: number;
    lockTarget: LockOnTarget | null;
    camera: THREE.Camera;
    viewportWidth: number;
    viewportHeight: number;
  }): void {
    const {
      dt,
      elapsedTime,
      speedKmh,
      maxSpeedKmh,
      combo,
      boostGauge,
      wireActive,
      sweetSpot,
      releaseAngleDeg,
      lockTarget,
      camera,
      viewportWidth,
      viewportHeight,
    } = params;

    // 0.01秒単位のタイマー表示
    this.timerEl.textContent = formatTime(elapsedTime);
    this.bestSpeedEl.textContent = String(Math.round(maxSpeedKmh));

    const roundedSpeed = Math.round(speedKmh);
    this.speedNumEl.textContent = String(roundedSpeed);
    this.speedCardEl.classList.toggle('hyper', roundedSpeed >= 180);
    this.speedCardEl.classList.toggle('boosted', roundedSpeed >= 260);

    // コンボ＆ブーストゲージ
    if (combo > 0) {
      this.comboEl.classList.remove('hidden');
      this.comboEl.textContent = `x${combo} COMBO!`;
      if (combo !== this.lastCombo) {
        this.comboEl.classList.remove('combo-pop');
        void this.comboEl.offsetWidth;
        this.comboEl.classList.add('combo-pop');
      }
    } else {
      this.comboEl.classList.add('hidden');
      this.comboEl.classList.remove('combo-pop');
    }
    this.lastCombo = combo;
    this.boostFillEl.style.width = `${Math.round(THREE.MathUtils.clamp(boostGauge, 0, 1) * 100)}%`;

    // バナーフェード
    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) {
        this.bannerEl.classList.add('hidden');
      }
    }

    // スイートスポット計器
    if (wireActive) {
      this.sweetArcEl.classList.remove('hidden');
      // 角度 [-30°, +65°] をアーク上の回転 [-75°, +75°] にマップ
      const norm = THREE.MathUtils.clamp((releaseAngleDeg + 30) / 95, 0, 1);
      const needleDeg = -75 + norm * 150;
      this.sweetNeedleEl.style.transform = `translateX(-50%) rotate(${needleDeg.toFixed(1)}deg)`;

      this.sweetArcEl.classList.remove('tier-perfect', 'tier-good');
      if (sweetSpot === 'perfect') {
        this.sweetArcEl.classList.add('tier-perfect');
        this.sweetLabelEl.textContent = 'RELEASE NOW!';
      } else if (sweetSpot === 'good') {
        this.sweetArcEl.classList.add('tier-good');
        this.sweetLabelEl.textContent = 'GOOD ANGLE';
      } else {
        this.sweetLabelEl.textContent = `${Math.round(releaseAngleDeg)}°`;
      }
    } else {
      this.sweetArcEl.classList.add('hidden');
    }

    // 3Dロックオンレティクル投影
    if (lockTarget && !wireActive) {
      this.projected.copy(lockTarget.anchor.position).project(camera);
      // カメラ前方にある場合のみ画面表示
      if (this.projected.z < 1) {
        const sx = (this.projected.x * 0.5 + 0.5) * viewportWidth;
        const sy = (-this.projected.y * 0.5 + 0.5) * viewportHeight;
        this.reticleEl.classList.remove('hidden');
        this.reticleEl.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -50%)`;
        this.reticleDistEl.textContent = `${Math.round(lockTarget.distance)}m`;
        const isBuilding = lockTarget.anchor.kind === 'building';
        this.reticleEl.classList.toggle('building', isBuilding);
        this.reticleLabelEl.textContent = isBuilding ? 'WALL LOCK!' : 'LOCK ON!';
        const isIdeal =
          lockTarget.distance <= PHYSICS_CONFIG.LOCKON_MAX_DIST * 0.78;
        this.reticleEl.classList.toggle('ideal', isIdeal);
      } else {
        this.reticleEl.classList.add('hidden');
      }
    } else {
      this.reticleEl.classList.add('hidden');
    }
  }
}

/**
 * 秒数を MM:SS.CC（0.01秒単位）に整形する
 */
export function formatTime(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const mins = Math.floor(clamped / 60);
  const secs = Math.floor(clamped % 60);
  const centis = Math.floor((clamped * 100) % 100);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}
