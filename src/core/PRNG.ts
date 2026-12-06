/**
 * 文字列または数値シードから 32bit 符号なし整数ハッシュを生成する (FNV-1a)
 * @param seed シード値
 * @returns 32bit 符号なし整数
 */
export function hashSeed(seed: string | number): number {
  const str = String(seed);
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * 決定論的疑似乱数生成器 (Mulberry32)
 * 同一シードから常に同一のコース・オープンワールド配置を生成する。
 */
export class SeededPRNG {
  private state: number;

  constructor(seed: string | number) {
    const hashed = hashSeed(seed);
    this.state = hashed === 0 ? 0x6d2b79f5 : hashed;
  }

  /**
   * [0, 1) の疑似乱数を返す
   */
  public next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /**
   * [min, max) の範囲で浮動小数点乱数を返す
   */
  public range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }

  /**
   * [min, max] の範囲で整数乱数を返す
   */
  public int(min: number, max: number): number {
    return Math.floor(this.range(min, max + 1));
  }

  /**
   * 配列から1要素を決定論的に選ぶ
   */
  public pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)];
  }
}

/**
 * YYYY-MM-DD 形式の日替わりシード文字列を返す
 * @param date 基準日時（省略時は現在日時）
 * @returns 例: "2026-12-06"
 */
export function getDailySeed(date: Date = new Date()): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}
