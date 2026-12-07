import * as THREE from 'three';

function makeCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('2D Canvas コンテキストの取得に失敗しました。');
  }
  return [canvas, ctx];
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  repeatX = 1,
  repeatY = 1
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  if (repeatX !== 1 || repeatY !== 1) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
  }
  tex.needsUpdate = true;
  return tex;
}

/**
 * アスファルト舗装・中央白破線・両側車線エッジラインを描画した道路テクスチャを生成する
 */
export function createRoadTexture(repeatLength = 6): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 256);

  // アスファルト下地
  ctx.fillStyle = '#49505c';
  ctx.fillRect(0, 0, 256, 256);

  // 微細な舗装粒状ノイズ
  for (let i = 0; i < 1800; i += 1) {
    const x = (i * 73) % 256;
    const y = (i * 137) % 256;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.07)';
    ctx.fillRect(x, y, 2, 2);
  }

  // 両側路肩ライン
  ctx.fillStyle = '#eef4ff';
  ctx.fillRect(14, 0, 6, 256);
  ctx.fillRect(236, 0, 6, 256);

  // 中央破線
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(123, 20, 10, 96);
  ctx.fillRect(123, 148, 10, 96);

  return finalizeTexture(canvas, 1, repeatLength);
}

/**
 * 四方に白いゼブラ横断歩道と停止線を備えた交差点テクスチャを生成する
 */
export function createIntersectionTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 256);

  ctx.fillStyle = '#474e5a';
  ctx.fillRect(0, 0, 256, 256);

  for (let i = 0; i < 1600; i += 1) {
    const x = (i * 67) % 256;
    const y = (i * 149) % 256;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.06)';
    ctx.fillRect(x, y, 2, 2);
  }

  // 横断歩道（4辺）
  ctx.fillStyle = '#f8fbff';
  const stripeCount = 7;
  const start = 38;
  const step = 27;
  for (let i = 0; i < stripeCount; i += 1) {
    const offset = start + i * step;
    // 上下辺
    ctx.fillRect(offset, 10, 14, 28);
    ctx.fillRect(offset, 218, 14, 28);
    // 左右辺
    ctx.fillRect(10, offset, 28, 14);
    ctx.fillRect(218, offset, 28, 14);
  }

  // 停止線
  ctx.fillStyle = 'rgba(248, 251, 255, 0.85)';
  ctx.fillRect(34, 43, 188, 3);
  ctx.fillRect(34, 210, 188, 3);
  ctx.fillRect(43, 34, 3, 188);
  ctx.fillRect(210, 34, 3, 188);

  return finalizeTexture(canvas, 1, 1);
}

/**
 * 明るいグレーの舗装タイル目地テクスチャ（歩道用）を生成する
 */
export function createSidewalkTexture(repeat = 10): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(128, 128);

  ctx.fillStyle = '#d8dce2';
  ctx.fillRect(0, 0, 128, 128);

  // タイル目地
  ctx.strokeStyle = '#bcc3cd';
  ctx.lineWidth = 2;
  for (let p = 0; p <= 128; p += 32) {
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, 128);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(128, p);
    ctx.stroke();
  }

  // さりげない色差タイル
  ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.fillRect(2, 2, 28, 28);
  ctx.fillRect(66, 66, 28, 28);
  ctx.fillStyle = 'rgba(130, 145, 165, 0.1)';
  ctx.fillRect(34, 66, 28, 28);
  ctx.fillRect(98, 2, 28, 28);

  return finalizeTexture(canvas, repeat, repeat);
}

/**
 * 鮮やかな芝生テクスチャ（公園・自然エリア用）を生成する
 */
export function createGrassTexture(repeat = 8): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(128, 128);

  ctx.fillStyle = '#65bf52';
  ctx.fillRect(0, 0, 128, 128);

  // 芝刈りストライプ＋自然斑点
  ctx.fillStyle = 'rgba(128, 219, 98, 0.25)';
  ctx.fillRect(0, 0, 64, 128);

  for (let i = 0; i < 420; i += 1) {
    const x = (i * 53) % 128;
    const y = (i * 97) % 128;
    ctx.fillStyle = i % 3 === 0 ? '#79d062' : '#53a843';
    ctx.fillRect(x, y, 3, 3);
  }

  return finalizeTexture(canvas, repeat, repeat);
}

/**
 * カラフルな壁面・白枠付きガラス窓・1階店舗風ショーウィンドウ＆ドアを備えた建物外壁テクスチャを生成する
 */
export function createBuildingFacadeTexture(
  wallHex: string,
  trimHex: string,
  shopColorHex: string,
  floors = 6,
  cols = 4
): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 512);

  // 外壁ベース
  ctx.fillStyle = wallHex;
  ctx.fillRect(0, 0, 256, 512);

  // 水平モールディングライン
  const floorHeight = Math.floor(412 / (floors - 1));
  ctx.fillStyle = trimHex;
  for (let f = 0; f < floors - 1; f += 1) {
    const y = f * floorHeight + floorHeight - 4;
    ctx.fillRect(0, y, 256, 3);
  }

  // 上層階の窓グリッド
  const marginX = 20;
  const colSpan = (256 - marginX * 2) / cols;
  const winW = colSpan * 0.62;
  const winH = floorHeight * 0.56;

  for (let f = 0; f < floors - 1; f += 1) {
    const wy = f * floorHeight + floorHeight * 0.2;
    for (let c = 0; c < cols; c += 1) {
      const wx = marginX + c * colSpan + (colSpan - winW) * 0.5;

      // 白枠
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(wx - 3, wy - 3, winW + 6, winH + 6);

      // ガラス面
      ctx.fillStyle = '#5bb5e8';
      ctx.fillRect(wx, wy, winW, winH);

      // 空の反射ハイライト
      ctx.fillStyle = 'rgba(225, 248, 255, 0.55)';
      ctx.beginPath();
      ctx.moveTo(wx, wy);
      ctx.lineTo(wx + winW * 0.68, wy);
      ctx.lineTo(wx, wy + winH * 0.72);
      ctx.closePath();
      ctx.fill();

      // 窓桟
      ctx.fillStyle = '#eef7ff';
      ctx.fillRect(wx + winW * 0.47, wy, 2, winH);
    }
  }

  // 1階店舗エリア（y = 412 .. 512）
  ctx.fillStyle = shopColorHex;
  ctx.fillRect(0, 412, 256, 100);

  // 1階トップ帯
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 410, 256, 6);

  // 左：店舗ショーウィンドウ
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(18, 430, 126, 66);
  ctx.fillStyle = '#7bd3ff';
  ctx.fillRect(23, 435, 116, 56);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.48)';
  ctx.beginPath();
  ctx.moveTo(23, 435);
  ctx.lineTo(86, 435);
  ctx.lineTo(23, 488);
  ctx.closePath();
  ctx.fill();

  // 右：店舗ドア
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(172, 430, 62, 82);
  ctx.fillStyle = '#2d4059';
  ctx.fillRect(177, 435, 52, 77);
  ctx.fillStyle = '#8ad8ff';
  ctx.fillRect(184, 442, 38, 36);
  // ドアノブ
  ctx.fillStyle = '#ffd166';
  ctx.fillRect(218, 482, 5, 10);

  return finalizeTexture(canvas, 1, 1);
}

/**
 * 1階店舗の庇（オーニング）用ストライプテクスチャを生成する
 */
export function createAwningTexture(stripeHex = '#e76f51'): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(128, 64);
  const stripes = 8;
  const w = 128 / stripes;
  for (let i = 0; i < stripes; i += 1) {
    ctx.fillStyle = i % 2 === 0 ? stripeHex : '#ffffff';
    ctx.fillRect(i * w, 0, w + 0.5, 64);
  }
  return finalizeTexture(canvas, 1, 1);
}
