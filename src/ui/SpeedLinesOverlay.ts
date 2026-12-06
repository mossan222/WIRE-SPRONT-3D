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

    for (let i = 0; i < 42; i += 1) {
      this.lines.push({
        angle: (i / 42) * Math.PI * 2 + Math.random() * 0.12,
        lengthRatio: 0.14 + Math.random() * 0.24,
        speed: 1.5 + Math.random() * 2.5,
        width: 1 + Math.random() * 1.8,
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

    // 105 km/h 以上で徐々にスピードラインが出現
    const intensity = Math.min(1, Math.max(0, (speedKmh - 105) / 220));
    if (intensity > 0.01) {
      const visibleCount = Math.floor(10 + intensity * (this.lines.length - 10));
      ctx.save();
      for (let i = 0; i < visibleCount; i += 1) {
        const line = this.lines[i];
        line.offset = (line.offset + dt * line.speed * (0.7 + intensity * 1.8)) % 1;

        const rOuter = maxR * (0.72 + line.offset * 0.36);
        const rInner = rOuter - maxR * line.lengthRatio * (0.55 + intensity * 0.65);

        const cos = Math.cos(line.angle);
        const sin = Math.sin(line.angle);

        ctx.strokeStyle =
          intensity > 0.62
            ? `rgba(255, 220, 120, ${0.14 + intensity * 0.35})`
            : `rgba(80, 244, 255, ${0.12 + intensity * 0.32})`;
        ctx.lineWidth = line.width;
        ctx.beginPath();
        ctx.moveTo(cx + cos * rInner, cy + sin * rInner);
        ctx.lineTo(cx + cos * rOuter, cy + sin * rOuter);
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
