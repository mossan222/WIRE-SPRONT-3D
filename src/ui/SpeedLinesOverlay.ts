interface RadialLine {
  angle: number;
  lengthRatio: number;
  speed: number;
  width: number;
  offset: number;
}

/**
 * 速度連動の放射状スピードライン＆リリース時フラッシュを描画する 2D オーバーレイ
 */
export class SpeedLinesOverlay {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly lines: RadialLine[] = [];

  private width = 1280;
  private height = 720;
  private flashAlpha = 0;
  private flashColor = '255, 212, 82';

  constructor(container: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'speed-lines-canvas';
    container.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');

    for (let i = 0; i < 48; i += 1) {
      this.lines.push({
        angle: (i / 48) * Math.PI * 2 + Math.random() * 0.1,
        lengthRatio: 0.14 + Math.random() * 0.24,
        speed: 1.7 + Math.random() * 2.6,
        width: 1.6 + Math.random() * 2.0,
        offset: Math.random(),
      });
    }

    this.resize(window.innerWidth, window.innerHeight);
  }

  public resize(width: number, height: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = width;
    this.height = height;
    this.canvas.width = Math.floor(width * dpr);
    this.canvas.height = Math.floor(height * dpr);
    if (this.ctx) {
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  /**
   * PERFECT / GOOD / RING 時の周辺フラッシュを発火させる
   */
  public triggerFlash(rgb: string, alpha: number = 0.48): void {
    this.flashColor = rgb;
    this.flashAlpha = Math.max(this.flashAlpha, alpha);
  }

  /**
   * スピードラインと周辺フラッシュを描画更新する
   */
  public update(dt: number, speedKmh: number, active: boolean): void {
    const ctx = this.ctx;
    if (!ctx) return;

    ctx.clearRect(0, 0, this.width, this.height);
    if (!active) {
      this.flashAlpha = 0;
      return;
    }

    const cx = this.width * 0.5;
    const cy = this.height * 0.5;
    const maxR = Math.hypot(cx, cy);

    // 95 km/h 以上で徐々にスピードラインが出現（昼空背景でも映える高コントラスト描画）
    const intensity = Math.min(1, Math.max(0, (speedKmh - 95) / 215));
    if (intensity > 0.01) {
      const visibleCount = Math.floor(12 + intensity * (this.lines.length - 12));
      ctx.save();
      ctx.lineCap = 'round';
      for (let i = 0; i < visibleCount; i += 1) {
        const line = this.lines[i];
        line.offset = (line.offset + dt * line.speed * (0.75 + intensity * 1.9)) % 1;

        const rOuter = maxR * (0.72 + line.offset * 0.36);
        const rInner = rOuter - maxR * line.lengthRatio * (0.55 + intensity * 0.65);

        const cos = Math.cos(line.angle);
        const sin = Math.sin(line.angle);
        const x0 = cx + cos * rInner;
        const y0 = cy + sin * rInner;
        const x1 = cx + cos * rOuter;
        const y1 = cy + sin * rOuter;

        // 青空背景でくっきり浮かせる薄ダーク下地線
        ctx.strokeStyle = `rgba(12, 24, 48, ${0.14 + intensity * 0.24})`;
        ctx.lineWidth = line.width + 1.8;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();

        // 白〜シアン（超高速時はゴールドオレンジ）のメイン風切り線
        ctx.strokeStyle =
          intensity > 0.62
            ? `rgba(255, 214, 72, ${0.38 + intensity * 0.52})`
            : `rgba(240, 251, 255, ${0.34 + intensity * 0.52})`;
        ctx.lineWidth = line.width;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }
      ctx.restore();
    }

    // リリース時周辺グラデーションフラッシュ
    if (this.flashAlpha > 0.005) {
      const grad = ctx.createRadialGradient(cx, cy, maxR * 0.35, cx, cy, maxR);
      grad.addColorStop(0, `rgba(${this.flashColor}, 0)`);
      grad.addColorStop(1, `rgba(${this.flashColor}, ${this.flashAlpha})`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, this.width, this.height);
      this.flashAlpha = Math.max(0, this.flashAlpha - dt * 2.2);
    }
  }
}
