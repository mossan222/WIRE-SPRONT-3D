import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/world/CityTextures', () => ({
  createRoadTexture: () => new THREE.Texture(),
  createIntersectionTexture: () => new THREE.Texture(),
  createSidewalkTexture: () => new THREE.Texture(),
  createGrassTexture: () => new THREE.Texture(),
  createBuildingFacadeTexture: () => new THREE.Texture(),
  createAwningTexture: () => new THREE.Texture(),
}));

import {
  CITY_ASSET_NAMES,
  type CityAssetName,
  computeWorldAABBFromBox,
  extractCityAssetLibrary,
} from '../src/world/CityAssetLibrary';
import { WorldBuilder } from '../src/world/WorldBuilder';

const ROOT_DIR = path.resolve(__dirname, '..');

/**
 * テスト用のオフセット付きマルチマテリアル GLB シーン構造をメモリ上で生成する
 */
function createMockGLBScene(): THREE.Group {
  const root = new THREE.Group();

  const specs: Array<{ name: CityAssetName; offset: [number, number, number]; w: number; h: number; d: number }> = [
    { name: 'Building_Tower', offset: [18, 0, 0], w: 16, h: 65, d: 16 },
    { name: 'Building_Tall', offset: [-36, 0, 0], w: 14, h: 45, d: 14 },
    { name: 'Building_Mid', offset: [-18, 0, 0], w: 12, h: 28, d: 12 },
    { name: 'Building_Shop', offset: [-1, 0, 0], w: 12, h: 14, d: 10 },
    { name: 'Prop_Tree', offset: [33, 0, 0], w: 3.4, h: 6, d: 3.0 },
    { name: 'Prop_Lamp', offset: [40, 0, 0], w: 0.5, h: 5, d: 1.6 },
  ];

  for (const s of specs) {
    const group = new THREE.Group();
    group.name = s.name;
    group.position.set(...s.offset);

    const bodyGeo = new THREE.BoxGeometry(s.w, s.h, s.d);
    bodyGeo.translate(0, s.h * 0.5, 0);
    const bodyMesh = new THREE.Mesh(
      bodyGeo,
      new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.9 })
    );

    const topGeo = new THREE.BoxGeometry(s.w * 0.5, 1, s.d * 0.5);
    topGeo.translate(0, s.h - 0.5, 0);
    const topMesh = new THREE.Mesh(topGeo, new THREE.MeshStandardMaterial({ color: 0xffaa00 }));

    group.add(bodyMesh, topMesh);
    root.add(group);
  }

  return root;
}

describe('CityAssetLibrary と GLB モデル連動バウンディングボックス検証', () => {
  it('public/models/city_assets.glb が存在し、必要な 6 オブジェクト名がすべて含まれている', () => {
    const glbPath = path.join(ROOT_DIR, 'public', 'models', 'city_assets.glb');
    expect(fs.existsSync(glbPath)).toBe(true);

    const buf = fs.readFileSync(glbPath);
    const jsonLen = buf.readUInt32LE(12);
    const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8')) as {
      nodes: Array<{ name?: string }>;
    };
    const nodeNames = new Set(gltf.nodes.map((n) => n.name).filter(Boolean));

    for (const name of CITY_ASSET_NAMES) {
      expect(nodeNames.has(name)).toBe(true);
    }
  });

  it('extractCityAssetLibrary が GLB 内オフセットを除去して底面 y=0・水平中心 (0,0) に正規化する', () => {
    const mockScene = createMockGLBScene();
    const lib = extractCityAssetLibrary(mockScene);

    expect(lib.hasAllBuildings()).toBe(true);
    expect(lib.hasAsset('Prop_Tree')).toBe(true);
    expect(lib.hasAsset('Prop_Lamp')).toBe(true);

    const tallTpl = lib.getTemplate('Building_Tall')!;
    expect(tallTpl.parts.length).toBe(2);
    expect(tallTpl.baseBox.min.y).toBeCloseTo(0, 4);
    expect(tallTpl.baseBox.max.y).toBeCloseTo(45, 4);
    expect((tallTpl.baseBox.min.x + tallTpl.baseBox.max.x) * 0.5).toBeCloseTo(0, 4);
    expect((tallTpl.baseBox.min.z + tallTpl.baseBox.max.z) * 0.5).toBeCloseTo(0, 4);

    // 過度な metalness が 0.45 以下に調整されていること
    const firstMat = tallTpl.parts[0].material as THREE.MeshStandardMaterial;
    expect(firstMat.metalness).toBeLessThanOrEqual(0.45);

    // InstancedMesh グループ生成が動作すること
    const instGroup = lib.buildInstancedGroup('Building_Tall', [
      {
        position: new THREE.Vector3(10, -45, 20),
        rotationY: Math.PI * 0.5,
        scale: new THREE.Vector3(1, 2, 1),
      },
    ]);
    expect(instGroup).not.toBeNull();
    expect(instGroup!.children.length).toBe(2);
    expect(instGroup!.children[0]).toBeInstanceOf(THREE.InstancedMesh);
  });

  it('computeWorldAABBFromBox が 90 度回転・不均等スケール後のワールド AABB を正確に算出する', () => {
    const localBox = new THREE.Box3(
      new THREE.Vector3(-6, 0, -5),
      new THREE.Vector3(6, 14, 5)
    );
    const pos = new THREE.Vector3(100, -45, -200);
    const scale = new THREE.Vector3(2, 1.5, 3);

    // Y軸周り 90度回転で X幅(12*2=24) と Z奥行(10*3=30) が入れ替わる
    const worldBox = computeWorldAABBFromBox(localBox, pos, Math.PI * 0.5, scale);

    expect(worldBox.min.x).toBeCloseTo(100 - 15, 3);
    expect(worldBox.max.x).toBeCloseTo(100 + 15, 3);
    expect(worldBox.min.y).toBeCloseTo(-45, 3);
    expect(worldBox.max.y).toBeCloseTo(-45 + 21, 3);
    expect(worldBox.min.z).toBeCloseTo(-200 - 12, 3);
    expect(worldBox.max.z).toBeCloseTo(-200 + 12, 3);
  });

  it('WorldBuilder.buildOpenWorld にアセットを渡すと実モデルバウンディングボックス基準でコライダーが構築される', () => {
    const scene = new THREE.Scene();
    const builder = new WorldBuilder(scene);
    const lib = extractCityAssetLibrary(createMockGLBScene());

    const world = builder.buildOpenWorld('OPEN-CITY-01', lib);
    const buildings = world.colliders.filter((c) => c.kind === 'building');
    const towers = world.colliders.filter((c) => c.kind === 'tower');

    expect(buildings.length).toBeGreaterThan(20);
    expect(towers.length).toBeGreaterThan(20);

    // どの建物・タワーコライダーも有効な正の体積を持つこと
    for (const c of [...buildings, ...towers]) {
      expect(c.maxX).toBeGreaterThan(c.minX);
      expect(c.maxY).toBeGreaterThan(c.minY);
      expect(c.maxZ).toBeGreaterThan(c.minZ);
      expect(c.grappleable).toBe(true);
    }

    // タワー用アンカーがタワーコライダーの内部に埋まっていないこと
    const towerAnchors = world.anchors.filter((a) => a.kind === 'tower');
    expect(towerAnchors.length).toBeGreaterThan(0);
    for (const a of towerAnchors) {
      const insideTower = towers.some(
        (t) =>
          a.position.x > t.minX + 0.5 &&
          a.position.x < t.maxX - 0.5 &&
          a.position.y > t.minY + 0.5 &&
          a.position.y < t.maxY - 0.5 &&
          a.position.z > t.minZ + 0.5 &&
          a.position.z < t.maxZ - 0.5
      );
      expect(insideTower).toBe(false);
    }
  });
});
