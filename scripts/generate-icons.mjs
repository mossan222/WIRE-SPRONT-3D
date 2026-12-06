import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/**
 * CRC32 計算テーブルを事前生成する
 */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/**
 * バイト配列に対する CRC32 を計算する
 * @param {Uint8Array} buf 対象バイト配列
 * @returns {number} CRC32 値
 */
function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * PNG チャンクを生成する
 * @param {string} type 4文字チャンク種別
 * @param {Buffer} data チャンク本体
 * @returns {Buffer} エンコード済みチャンク
 */
function createChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);

  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);

  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * RGBA ピクセル配列から正規 PNG バイナリを生成する
 * @param {number} width 画像幅
 * @param {number} height 画像高さ
 * @param {Uint8Array} rgba RGBA バイト配列 (width * height * 4)
 * @returns {Buffer} PNG ファイルバッファ
 */
function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type None
    const srcStart = y * stride;
    raw.set(rgba.subarray(srcStart, srcStart + stride), rowStart + 1);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    createChunk('IHDR', ihdr),
    createChunk('IDAT', compressed),
    createChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * 値を [0, 1] にクランプする
 * @param {number} v 数値
 * @returns {number} クランプ結果
 */
function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * 2D線分への最短距離を計算する
 * @param {number} px 点X
 * @param {number} py 点Y
 * @param {number} ax 始点X
 * @param {number} ay 始点Y
 * @param {number} bx 終点X
 * @param {number} by 終点Y
 * @returns {number} 最短距離
 */
function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const lenSq = vx * vx + vy * vy;
  const t = lenSq > 0 ? clamp01((wx * vx + wy * vy) / lenSq) : 0;
  const dx = px - (ax + t * vx);
  const dy = py - (ay + t * vy);
  return Math.hypot(dx, dy);
}

/**
 * サイバー・ワイヤーアクションをテーマにしたアイコンピクセルを描画する
 * @param {number} size 正方形サイズ (px)
 * @returns {Uint8Array} RGBA ピクセルデータ
 */
function renderCyberIcon(size) {
  const rgba = new Uint8Array(size * size * 4);
  const half = size * 0.5;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      // 正規化座標 [-1, 1]
      const nx = (x + 0.5 - half) / half;
      const ny = (y + 0.5 - half) / half;
      const r = Math.hypot(nx, ny);

      // 背景：深いサイバーネイビーのラジアルグラデーション
      const bgGlow = Math.exp(-r * r * 1.9);
      let red = 5 + bgGlow * 14;
      let green = 10 + bgGlow * 26;
      let blue = 26 + bgGlow * 54;

      // 背景の微細なサイバーグリッド
      const gridScale = 8.0;
      const gx = Math.abs(((nx * gridScale) % 1 + 1) % 1 - 0.5);
      const gy = Math.abs(((ny * gridScale) % 1 + 1) % 1 - 0.5);
      if (gx > 0.47 || gy > 0.47) {
        red += 4;
        green += 14;
        blue += 28;
      }

      // 外周ネオンリング（シアン）
      const outerDist = Math.abs(r - 0.78);
      const outerCore = Math.exp(-Math.pow(outerDist / 0.022, 2));
      const outerAura = Math.exp(-Math.pow(outerDist / 0.09, 2)) * 0.35;
      red += (outerCore + outerAura) * 20;
      green += (outerCore + outerAura) * 235;
      blue += (outerCore + outerAura) * 255;

      // 振り子スイングのエネルギーアーク（下部・マゼンタ〜ゴールド）
      const angle = Math.atan2(ny, nx);
      if (angle > 0.12 && angle < Math.PI - 0.12) {
        const swingDist = Math.abs(r - 0.56);
        const swingCore = Math.exp(-Math.pow(swingDist / 0.024, 2));
        const swingAura = Math.exp(-Math.pow(swingDist / 0.08, 2)) * 0.4;
        const t = clamp01((Math.PI - angle) / Math.PI);
        const w = swingCore + swingAura;
        red += w * (255 * (1 - t) + 255 * t);
        green += w * (55 * (1 - t) + 210 * t);
        blue += w * (185 * (1 - t) + 70 * t);
      }

      // ワイヤー線分：上部のアンカー点(0.32, -0.44)から中心機体へ張る発光ライン
      const anchorX = 0.32;
      const anchorY = -0.46;
      const pivotX = -0.18;
      const pivotY = 0.22;
      const wireDist = distToSegment(nx, ny, anchorX, anchorY, pivotX, pivotY);
      const wireGlow = Math.exp(-Math.pow(wireDist / 0.02, 2)) + Math.exp(-Math.pow(wireDist / 0.07, 2)) * 0.45;
      red += wireGlow * 80;
      green += wireGlow * 245;
      blue += wireGlow * 255;

      // アンカーポイント発光コア
      const dAnchor = Math.hypot(nx - anchorX, ny - anchorY);
      const anchorDot = Math.exp(-Math.pow(dAnchor / 0.055, 2));
      const anchorRing = Math.exp(-Math.pow(Math.abs(dAnchor - 0.12) / 0.018, 2));
      red += anchorDot * 255 + anchorRing * 255;
      green += anchorDot * 230 + anchorRing * 90;
      blue += anchorDot * 140 + anchorRing * 200;

      // 高速スプリント機体（鋭角なサイバーウィング形状）
      const sx = nx - pivotX;
      const sy = ny - pivotY;
      // 左上45度方向へ向かう推進矢印
      const dWing1 = distToSegment(sx, sy, 0.24, -0.02, -0.18, -0.12);
      const dWing2 = distToSegment(sx, sy, 0.24, -0.02, -0.04, 0.22);
      const dSpine = distToSegment(sx, sy, 0.24, -0.02, -0.22, 0.12);
      const craftDist = Math.min(dWing1, dWing2, dSpine);
      const craftGlow = Math.exp(-Math.pow(craftDist / 0.026, 2));
      red += craftGlow * 255;
      green += craftGlow * 255;
      blue += craftGlow * 255;

      // 角丸風のエッジビネット（マスクアイコンにも映えるよう適度に残す）
      const vignette = clamp01(1 - Math.max(0, r - 0.92) * 1.4);
      const idx = (y * size + x) * 4;
      rgba[idx] = Math.min(255, Math.round(red * vignette));
      rgba[idx + 1] = Math.min(255, Math.round(green * vignette));
      rgba[idx + 2] = Math.min(255, Math.round(blue * vignette));
      rgba[idx + 3] = 255;
    }
  }

  return rgba;
}

const outDir = path.resolve(process.cwd(), 'public', 'icons');
fs.mkdirSync(outDir, { recursive: true });

const targets = [
  { name: 'icon-192.png', size: 192 },
  { name: 'icon-512.png', size: 512 },
  { name: 'apple-touch-icon.png', size: 180 },
];

for (const target of targets) {
  const pixels = renderCyberIcon(target.size);
  const pngBuffer = encodePng(target.size, target.size, pixels);
  const filePath = path.join(outDir, target.name);
  fs.writeFileSync(filePath, pngBuffer);
  console.log(`Generated ${target.name} (${target.size}x${target.size}, ${pngBuffer.length} bytes)`);
}
