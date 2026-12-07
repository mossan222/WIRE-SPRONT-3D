import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * city_assets.glb に格納されている 3D アセット名一覧
 */
export const CITY_ASSET_NAMES = [
  'Building_Tower',
  'Building_Tall',
  'Building_Mid',
  'Building_Shop',
  'Prop_Tree',
  'Prop_Lamp',
] as const;

export type CityAssetName = (typeof CITY_ASSET_NAMES)[number];

/**
 * 1つのパーツ（マテリアル単位のサブメッシュ）定義
 */
export interface CityAssetPart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  localMatrix: THREE.Matrix4;
}

/**
 * 底面 y=0・水平中心 (0, 0) に正規化されたアセットテンプレート
 */
export interface CityAssetTemplate {
  name: CityAssetName;
  parts: CityAssetPart[];
  baseBox: THREE.Box3;
  baseSize: THREE.Vector3;
}

/**
 * InstancedMesh バッチ配置用の個別トランスフォーム情報
 */
export interface AssetInstanceTransform {
  position: THREE.Vector3;
  rotationY: number;
  scale: THREE.Vector3;
}

const _yAxis = new THREE.Vector3(0, 1, 0);
const _quat = new THREE.Quaternion();
const _worldMat = new THREE.Matrix4();
const _instanceMat = new THREE.Matrix4();

/**
 * 正規化済みローカルバウンディングボックスへ配置トランスフォームを適用し、
 * ワールド空間の厳密な AABB を算出する純粋関数
 */
export function computeWorldAABBFromBox(
  localBox: THREE.Box3,
  position: THREE.Vector3,
  rotationY: number,
  scale: THREE.Vector3,
  outBox: THREE.Box3 = new THREE.Box3()
): THREE.Box3 {
  _quat.setFromAxisAngle(_yAxis, rotationY);
  _worldMat.compose(position, _quat, scale);
  return outBox.copy(localBox).applyMatrix4(_worldMat);
}

/**
 * GLB ルートオブジェクトから各パーツをオブジェクト名単位で抽出し、
 * GLB 内オフセットを除去（底面 y=0、水平中心 (0,0)）したライブラリを生成する
 */
export function extractCityAssetLibrary(sceneRoot: THREE.Object3D): CityAssetLibrary {
  sceneRoot.updateWorldMatrix(true, true);

  const templates = new Map<CityAssetName, CityAssetTemplate>();
  const adjustedMaterials = new Set<THREE.Material>();

  for (const name of CITY_ASSET_NAMES) {
    const obj = sceneRoot.getObjectByName(name);
    if (!obj) continue;

    obj.updateWorldMatrix(true, true);
    const invRoot = obj.matrixWorld.clone().invert();
    const parts: CityAssetPart[] = [];
    const rawBox = new THREE.Box3();
    const tempBox = new THREE.Box3();

    obj.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      const geo = child.geometry;
      if (!geo) return;

      if (!geo.boundingBox) {
        geo.computeBoundingBox();
      }
      if (!geo.boundingBox) return;

      const rawMat = Array.isArray(child.material) ? child.material[0] : child.material;
      if (!rawMat) return;

      if (!adjustedMaterials.has(rawMat)) {
        adjustedMaterials.add(rawMat);
        // 環境マップ無しの昼間太陽光下でも黒く沈みすぎないよう金属度を調整
        if (rawMat instanceof THREE.MeshStandardMaterial && rawMat.metalness > 0.45) {
          rawMat.metalness = 0.45;
          rawMat.needsUpdate = true;
        }
      }

      const relMatrix = new THREE.Matrix4().multiplyMatrices(invRoot, child.matrixWorld);
      tempBox.copy(geo.boundingBox).applyMatrix4(relMatrix);
      rawBox.union(tempBox);

      parts.push({
        geometry: geo,
        material: rawMat,
        localMatrix: relMatrix,
      });
    });

    if (parts.length === 0 || rawBox.isEmpty()) continue;

    // 水平中心 (0, 0)、底面 min.y = 0 になるようオフセットを正規化
    const offset = new THREE.Vector3(
      -(rawBox.min.x + rawBox.max.x) * 0.5,
      -rawBox.min.y,
      -(rawBox.min.z + rawBox.max.z) * 0.5
    );
    const normMat = new THREE.Matrix4().makeTranslation(offset.x, offset.y, offset.z);

    for (const part of parts) {
      part.localMatrix.premultiply(normMat);
    }

    const baseBox = rawBox.clone().translate(offset);
    const baseSize = baseBox.getSize(new THREE.Vector3());

    templates.set(name, {
      name,
      parts,
      baseBox,
      baseSize,
    });
  }

  return new CityAssetLibrary(templates);
}

/**
 * `public/models/city_assets.glb` から抽出した建物・プロップ 3D アセットの管理クラス
 */
export class CityAssetLibrary {
  private readonly templates: Map<CityAssetName, CityAssetTemplate>;

  constructor(templates: Map<CityAssetName, CityAssetTemplate>) {
    this.templates = templates;
  }

  /**
   * GLB ファイルを非同期読み込みし、パーツ抽出＆正規化済みライブラリを返す
   */
  public static async load(url = '/models/city_assets.glb'): Promise<CityAssetLibrary> {
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(url);
    return extractCityAssetLibrary(gltf.scene);
  }

  public getTemplate(name: CityAssetName): CityAssetTemplate | undefined {
    return this.templates.get(name);
  }

  public hasAsset(name: CityAssetName): boolean {
    return this.templates.has(name);
  }

  public hasAllBuildings(): boolean {
    return (
      this.templates.has('Building_Tower') &&
      this.templates.has('Building_Tall') &&
      this.templates.has('Building_Mid') &&
      this.templates.has('Building_Shop')
    );
  }

  /**
   * 単体または少数配置用に、指定アセットをクローンした Group を生成する
   */
  public cloneAsset(
    name: CityAssetName,
    options?: { castShadow?: boolean; receiveShadow?: boolean }
  ): THREE.Group | null {
    const tpl = this.templates.get(name);
    if (!tpl) return null;

    const group = new THREE.Group();
    group.name = name;
    const castShadow = options?.castShadow ?? true;
    const receiveShadow = options?.receiveShadow ?? true;

    for (const part of tpl.parts) {
      const mesh = new THREE.Mesh(part.geometry, part.material);
      mesh.applyMatrix4(part.localMatrix);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = receiveShadow;
      group.add(mesh);
    }

    return group;
  }

  /**
   * 指定アセットの複数インスタンスをパーツ単位の InstancedMesh グループとして一括構築する
   */
  public buildInstancedGroup(
    name: CityAssetName,
    transforms: readonly AssetInstanceTransform[],
    options?: { castShadow?: boolean; receiveShadow?: boolean }
  ): THREE.Group | null {
    const tpl = this.templates.get(name);
    if (!tpl || transforms.length === 0) return null;

    const group = new THREE.Group();
    group.name = `${name}_Instanced`;
    const castShadow = options?.castShadow ?? true;
    const receiveShadow = options?.receiveShadow ?? true;

    for (const part of tpl.parts) {
      const inst = new THREE.InstancedMesh(part.geometry, part.material, transforms.length);
      inst.castShadow = castShadow;
      inst.receiveShadow = receiveShadow;

      for (let i = 0; i < transforms.length; i += 1) {
        const tr = transforms[i];
        _quat.setFromAxisAngle(_yAxis, tr.rotationY);
        _worldMat.compose(tr.position, _quat, tr.scale);
        _instanceMat.multiplyMatrices(_worldMat, part.localMatrix);
        inst.setMatrixAt(i, _instanceMat);
      }

      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      group.add(inst);
    }

    return group;
  }
}
