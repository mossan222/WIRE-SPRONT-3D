import { PHYSICS_CONFIG } from '../config/physicsConfig';
import type { SweetSpotTier } from '../physics/SwingPhysics';

/**
 * Web Audio API のみで完結するプロシージャル合成効果音＆風切り音エンジン
 * 外部音声ファイルに依存せず、速度・スイング状態にリアルタイム連動する。
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private swingOsc: OscillatorNode | null = null;
  private swingGain: GainNode | null = null;

  private muted = false;
  private initialized = false;
  private prevSweetSpot: SweetSpotTier = 'none';

  /**
   * ユーザー操作イベント内で AudioContext を安全に初期化する
   */
  public unlock(): void {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.72;
      master.connect(ctx.destination);
      this.masterGain = master;

      // 連続風切り音用ホワイトノイズ生成
      const bufferSize = ctx.sampleRate * 2;
      const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i += 1) {
        data[i] = Math.random() * 2 - 1;
      }

      const noiseSrc = ctx.createBufferSource();
      noiseSrc.buffer = noiseBuffer;
      noiseSrc.loop = true;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 260;
      filter.Q.value = 1.1;

      const windGain = ctx.createGain();
      windGain.gain.value = 0;

      noiseSrc.connect(filter);
      filter.connect(windGain);
      windGain.connect(master);
      noiseSrc.start();

      this.windFilter = filter;
      this.windGain = windGain;

      // スイング張力ハム用オシレーター
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = 120;
      const sGain = ctx.createGain();
      sGain.gain.value = 0;
      osc.connect(sGain);
      sGain.connect(master);
      osc.start();

      this.swingOsc = osc;
      this.swingGain = sGain;
      this.initialized = true;
    } catch {
      // オーディオ非対応環境は無視
    }
  }

  /**
   * ミュート状態の切り替え
   */
  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.72, this.ctx.currentTime, 0.03);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  /**
   * 毎フレームの速度・スイング状態に合わせて風切り音と張力音を連続更新する
   */
  public updateContinuous(speedMs: number, wireActive: boolean, sweetSpot: SweetSpotTier): void {
    if (!this.initialized || !this.ctx || !this.windGain || !this.windFilter) return;

    const now = this.ctx.currentTime;
    const speedRatio = Math.min(1, Math.max(0, (speedMs - 10) / (PHYSICS_CONFIG.MAX_SPEED * 0.75)));

    // 風切り音
    const targetWindGain = speedRatio * speedRatio * 0.24;
    const targetFilterFreq = 220 + speedRatio * 1850;
    this.windGain.gain.setTargetAtTime(targetWindGain, now, 0.06);
    this.windFilter.frequency.setTargetAtTime(targetFilterFreq, now, 0.06);

    // スイング張力ハム
    if (this.swingGain && this.swingOsc) {
      if (wireActive) {
        const baseFreq = sweetSpot === 'perfect' ? 280 : sweetSpot === 'good' ? 220 : 150;
        this.swingOsc.frequency.setTargetAtTime(baseFreq + speedRatio * 140, now, 0.05);
        this.swingGain.gain.setTargetAtTime(0.055 + speedRatio * 0.04, now, 0.05);
      } else {
        this.swingGain.gain.setTargetAtTime(0, now, 0.04);
      }
    }

    // スイートスポット帯へ入った瞬間の合図音
    if (wireActive && sweetSpot === 'perfect' && this.prevSweetSpot !== 'perfect') {
      this.playSweetSpotEnter();
    }
    this.prevSweetSpot = wireActive ? sweetSpot : 'none';
  }

  /**
   * ワイヤー射出＆接続音
   */
  public playWireAttach(): void {
    if (!this.initialized || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(160, now + 0.09);

    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.12);

    // 高音の金属キャッチクリック
    const ping = this.ctx.createOscillator();
    const pingGain = this.ctx.createGain();
    ping.type = 'sine';
    ping.frequency.setValueAtTime(1320, now + 0.02);
    ping.frequency.exponentialRampToValueAtTime(880, now + 0.09);
    pingGain.gain.setValueAtTime(0.12, now + 0.02);
    pingGain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    ping.connect(pingGain);
    pingGain.connect(this.masterGain);
    ping.start(now + 0.02);
    ping.stop(now + 0.11);
  }

  /**
   * ワイヤー解放音（通常 / GOOD / PERFECT）
   */
  public playWireRelease(tier: 'normal' | 'good' | 'perfect'): void {
    if (!this.initialized || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;

    if (tier === 'perfect') {
      // 強烈なサブベースキック＋爽快上昇コード
      const sub = this.ctx.createOscillator();
      const subGain = this.ctx.createGain();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(150, now);
      sub.frequency.exponentialRampToValueAtTime(42, now + 0.28);
      subGain.gain.setValueAtTime(0.4, now);
      subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
      sub.connect(subGain);
      subGain.connect(this.masterGain);
      sub.start(now);
      sub.stop(now + 0.31);

      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((freq, idx) => {
        if (!this.ctx || !this.masterGain) return;
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = 'triangle';
        const t0 = now + idx * 0.028;
        osc.frequency.setValueAtTime(freq, t0);
        osc.frequency.exponentialRampToValueAtTime(freq * 1.12, t0 + 0.24);
        g.gain.setValueAtTime(0.13, t0);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.28);
        osc.connect(g);
        g.connect(this.masterGain);
        osc.start(t0);
        osc.stop(t0 + 0.3);
      });
      return;
    }

    if (tier === 'good') {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(360, now);
      osc.frequency.exponentialRampToValueAtTime(680, now + 0.16);
      g.gain.setValueAtTime(0.16, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.19);
      return;
    }

    // 通常リリース
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(280, now);
    osc.frequency.exponentialRampToValueAtTime(140, now + 0.08);
    g.gain.setValueAtTime(0.08, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  /**
   * 加速リング通過時のアルペジオ音
   */
  public playBoostRing(): void {
    if (!this.initialized || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const notes = [587.33, 880, 1174.66];
    notes.forEach((freq, idx) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      const t0 = now + idx * 0.035;
      osc.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(0.14, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.22);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(t0);
      osc.stop(t0 + 0.24);
    });
  }

  /**
   * 右クリック照準・バレットタイム突入音
   */
  public playAimEnter(): void {
    if (!this.initialized || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(480, now);
    osc.frequency.exponentialRampToValueAtTime(140, now + 0.16);
    g.gain.setValueAtTime(0.15, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.19);
  }

  /**
   * プラズマショット発射音
   */
  public playPlasmaShot(): void {
    if (!this.initialized || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(1180, now);
    osc.frequency.exponentialRampToValueAtTime(240, now + 0.11);
    g.gain.setValueAtTime(0.14, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.13);
  }

  /**
   * 敵への命中ヒット音
   */
  public playEnemyHit(): void {
    if (!this.initialized || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(640, now);
    osc.frequency.exponentialRampToValueAtTime(220, now + 0.08);
    g.gain.setValueAtTime(0.2, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  /**
   * 敵撃破時の爆発＋爽快コンボチャイム音
   */
  public playEnemyDestroy(combo: number): void {
    if (!this.initialized || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;

    // 低音爆発キック
    const sub = this.ctx.createOscillator();
    const subGain = this.ctx.createGain();
    sub.type = 'sawtooth';
    sub.frequency.setValueAtTime(175, now);
    sub.frequency.exponentialRampToValueAtTime(38, now + 0.32);
    subGain.gain.setValueAtTime(0.28, now);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
    sub.connect(subGain);
    subGain.connect(this.masterGain);
    sub.start(now);
    sub.stop(now + 0.35);

    // コンボ数に応じた上昇チャイム
    const pitchBoost = Math.min(1.5, 1 + Math.max(0, combo - 1) * 0.07);
    const notes = [587.33, 880, 1174.66];
    notes.forEach((freq, idx) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      const t0 = now + idx * 0.032;
      osc.frequency.setValueAtTime(freq * pitchBoost, t0);
      g.gain.setValueAtTime(0.14, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.24);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(t0);
      osc.stop(t0 + 0.25);
    });
  }

  /**
   * リトライ時のリセット音
   */
  public playReset(): void {
    if (!this.initialized || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(440, now);
    osc.frequency.exponentialRampToValueAtTime(220, now + 0.12);
    g.gain.setValueAtTime(0.12, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.15);
  }

  private playSweetSpotEnter(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(987.77, now);
    osc.frequency.exponentialRampToValueAtTime(1318.5, now + 0.07);
    g.gain.setValueAtTime(0.09, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.1);
  }
}
