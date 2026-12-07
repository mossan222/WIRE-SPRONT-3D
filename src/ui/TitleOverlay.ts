import { APP_NAME, APP_VERSION } from '../config/version';

export type OverlayMode = 'title' | 'paused' | 'hidden';

/**
 * タイトル画面・ポーズメニュー・操作ガイド・PWAインストール導線を管理するオーバーレイ
 */
export class TitleOverlay {
  private readonly root: HTMLElement;
  private readonly titleHeadingEl: HTMLElement;
  private readonly subtitleEl: HTMLElement;
  private readonly playBtn: HTMLButtonElement;
  private readonly retryBtn: HTMLButtonElement;
  private readonly backTitleBtn: HTMLButtonElement;
  private readonly installBtn: HTMLButtonElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly sensitivityInput: HTMLInputElement;
  private readonly sensitivityValEl: HTMLElement;

  constructor(
    container: HTMLElement,
    handlers: {
      onPlayOrResume: () => void;
      onRetry: () => void;
      onBackToTitle: () => void;
      onToggleMute: () => boolean;
      onSensitivityChange: (value: number) => void;
      onInstallPWA: () => void;
      initialSensitivity: number;
    }
  ) {
    this.root = document.createElement('div');
    this.root.className = 'title-overlay';
    this.root.innerHTML = `
      <div class="overlay-card">
        <div class="overlay-header">
          <span class="version-pill">${APP_VERSION}</span>
          <span class="phase-pill">LOW-POLY CITY // FREE ROAM</span>
        </div>

        <h1 class="game-logo" id="overlay-title">${APP_NAME}</h1>
        <p class="game-subtitle" id="overlay-subtitle">
          遠心力とスイートスポット解放で空を駆け抜ける、3D振り子慣性アクション
        </p>

        <div class="guide-grid">
          <div class="guide-item">
            <span class="guide-key">左クリック / SPACE</span>
            <span class="guide-desc">長押しで自動ロックオン＆スイング</span>
          </div>
          <div class="guide-item">
            <span class="guide-key">斜め上（12°〜42°）で離す</span>
            <span class="guide-desc">PERFECT RELEASE 超加速！</span>
          </div>
          <div class="guide-item">
            <span class="guide-key">右クリック長押し</span>
            <span class="guide-desc">空飛ぶ敵を自動照準＆空中スロー</span>
          </div>
          <div class="guide-item">
            <span class="guide-key">照準中に左クリック</span>
            <span class="guide-desc">プラズマ弾で敵を撃墜＆加速！</span>
          </div>
          <div class="guide-item">
            <span class="guide-key">WASD / マウス</span>
            <span class="guide-desc">空中微調整 / 3D視点操作</span>
          </div>
          <div class="guide-item">
            <span class="guide-key">R / M</span>
            <span class="guide-desc">即リトライ / サウンド切替</span>
          </div>
        </div>

        <div class="overlay-actions">
          <button type="button" class="btn-primary" id="btn-play">FREE ROAM 開始</button>
          <button type="button" class="btn-secondary hidden" id="btn-retry">スタート地点へリトライ</button>
          <button type="button" class="btn-ghost hidden" id="btn-back-title">タイトルへ戻る</button>
        </div>

        <div class="settings-row">
          <label class="sens-label">
            <span>視点感度 <b id="sens-val">${handlers.initialSensitivity.toFixed(1)}</b></span>
            <input
              type="range"
              id="sens-slider"
              min="0.4"
              max="2.5"
              step="0.1"
              value="${handlers.initialSensitivity}"
            />
          </label>
          <button type="button" class="btn-chip" id="btn-mute">SOUND: ON</button>
        </div>

        <div class="pwa-install-row">
          <button type="button" class="btn-install hidden" id="btn-install">
            アプリとしてインストール
          </button>
        </div>
      </div>

      <div class="overlay-corner-version">${APP_NAME} ${APP_VERSION}</div>
    `;
    container.appendChild(this.root);

    this.titleHeadingEl = this.root.querySelector('#overlay-title')!;
    this.subtitleEl = this.root.querySelector('#overlay-subtitle')!;
    this.playBtn = this.root.querySelector('#btn-play')!;
    this.retryBtn = this.root.querySelector('#btn-retry')!;
    this.backTitleBtn = this.root.querySelector('#btn-back-title')!;
    this.installBtn = this.root.querySelector('#btn-install')!;
    this.muteBtn = this.root.querySelector('#btn-mute')!;
    this.sensitivityInput = this.root.querySelector('#sens-slider')!;
    this.sensitivityValEl = this.root.querySelector('#sens-val')!;

    this.playBtn.addEventListener('click', () => handlers.onPlayOrResume());
    this.retryBtn.addEventListener('click', () => handlers.onRetry());
    this.backTitleBtn.addEventListener('click', () => handlers.onBackToTitle());
    this.installBtn.addEventListener('click', () => handlers.onInstallPWA());

    this.muteBtn.addEventListener('click', () => {
      const muted = handlers.onToggleMute();
      this.syncMuteLabel(muted);
    });

    this.sensitivityInput.addEventListener('input', () => {
      const val = Number.parseFloat(this.sensitivityInput.value);
      this.sensitivityValEl.textContent = val.toFixed(1);
      handlers.onSensitivityChange(val);
    });
  }

  public setMode(mode: OverlayMode): void {
    if (mode === 'hidden') {
      this.root.classList.add('hidden');
      return;
    }

    this.root.classList.remove('hidden');
    if (mode === 'title') {
      this.titleHeadingEl.textContent = APP_NAME;
      this.subtitleEl.textContent =
        '遠心力とスイートスポット解放で空を駆け抜ける、3D振り子慣性アクション';
      this.playBtn.textContent = 'FREE ROAM 開始';
      this.retryBtn.classList.add('hidden');
      this.backTitleBtn.classList.add('hidden');
    } else {
      this.titleHeadingEl.textContent = 'PAUSED';
      this.subtitleEl.textContent = 'クリックまたはボタンでプレイを再開します';
      this.playBtn.textContent = 'プレイ再開';
      this.retryBtn.classList.remove('hidden');
      this.backTitleBtn.classList.remove('hidden');
    }
  }

  public setInstallAvailable(available: boolean): void {
    this.installBtn.classList.toggle('hidden', !available);
  }

  public syncMuteLabel(muted: boolean): void {
    this.muteBtn.textContent = muted ? 'SOUND: OFF' : 'SOUND: ON';
    this.muteBtn.classList.toggle('muted', muted);
  }
}
