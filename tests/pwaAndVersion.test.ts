import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_VERSION, SW_CACHE_NAME } from '../src/config/version';
import { getDailySeed, SeededPRNG } from '../src/core/PRNG';

const ROOT_DIR = path.resolve(__dirname, '..');

describe('シード決定論性・バージョン整合性・PWAアセット検証', () => {
  it('SeededPRNG は同一シードで常に同一の乱数列を返す', () => {
    const a = new SeededPRNG('WIRE-2026');
    const b = new SeededPRNG('WIRE-2026');
    const c = new SeededPRNG('WIRE-OTHER');

    const seqA = [a.next(), a.next(), a.range(10, 50), a.int(1, 100)];
    const seqB = [b.next(), b.next(), b.range(10, 50), b.int(1, 100)];
    const seqC = [c.next(), c.next(), c.range(10, 50), c.int(1, 100)];

    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqC);
  });

  it('getDailySeed が YYYY-MM-DD 形式を返す', () => {
    const seed = getDailySeed(new Date(2026, 11, 6));
    expect(seed).toBe('2026-12-06');
  });

  it('APP_VERSION と package.json および public/sw.js のバージョンが一致している', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
    expect(`v${pkg.version}`).toBe(APP_VERSION);

    const swText = fs.readFileSync(path.join(ROOT_DIR, 'public', 'sw.js'), 'utf8');
    expect(swText).toContain(`const CACHE_VERSION = '${APP_VERSION}'`);
    expect(SW_CACHE_NAME).toBe(`wire-sprint-3d-${APP_VERSION}`);
  });

  it('PWA マニフェストと PNG アイコンファイルが正しく存在する', () => {
    const manifestPath = path.join(ROOT_DIR, 'public', 'manifest.json');
    expect(fs.existsSync(manifestPath)).toBe(true);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(manifest.name).toBe('WIRE SPRINT 3D');
    expect(manifest.display).toBe('standalone');

    const iconFiles = ['icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];
    const pngMagic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

    for (const file of iconFiles) {
      const fullPath = path.join(ROOT_DIR, 'public', 'icons', file);
      expect(fs.existsSync(fullPath)).toBe(true);
      const buf = fs.readFileSync(fullPath);
      expect(buf.subarray(0, 8).equals(pngMagic)).toBe(true);
    }
  });
});
