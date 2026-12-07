import * as THREE from 'three';
import type { SweetSpotTier } from '../physics/SwingPhysics';

const WIRE_SEGMENTS = 20;
const SEG_COUNT = WIRE_SEGMENTS - 1;

/**
 * プレイヤーとアンカーを結ぶ太さのある発光シアンブルー・エネルギーラインを描画するクラス
 * 射出直後のしなりと、スイートスポット帯に応じたカラー変化を演出する。
 */
export class WireRenderer {
  private readonly points: THREE.Vector3[] = [];
  private readonly coreInst: THREE.InstancedMesh;
  private readonly glowInst: THREE.InstancedMesh;
  private readonly coreMat: THREE.MeshBasicMaterial;
  private readonly glowMat: THREE.MeshBasicMaterial;

  private readonly glowSpark: THREE.Mesh;
  private readonly sparkMat: THREE.MeshBasicMaterial;
  private readonly sparkRing: THREE.Mesh;
  private readonly sparkRingMat: THREE.MeshBasicMaterial;
  private readonly impactRing: THREE.Mesh;
  private readonly impactRingMat: THREE.MeshBasicMaterial;

  private readonly dir = new THREE.Vector3();
  private readonly side = new THREE.Vector3();
  private readonly segDir = new THREE.Vector3();
  private readonly mid = new THREE.Vector3();
  private readonly impactLook = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly quat = new THREE.Quaternion();
  private readonly dummy = new THREE.Object3D();

  constructor(scene: THREE.Scene) {
    for (let i = 0; i < WIRE_SEGMENTS; i += 1) {
      this.points.push(new THREE.Vector3());
    }

    // 1. 高輝度コアシリンダー（InstancedMesh）
    const coreGeo = new THREE.CylinderGeometry(0.11, 0.11, 1, 6);
    this.coreMat = new THREE.MeshBasicMaterial({
      color: 0xd9fcff,
    });
    this.coreInst = new THREE.InstancedMesh(coreGeo, this.coreMat, SEG_COUNT);
    this.coreInst.frustumCulled = false;
    this.coreInst.visible = false;
    scene.add(this.coreInst);

    // 2. アウターグローシリンダー（InstancedMesh）
    const glowGeo = new THREE.CylinderGeometry(0.28, 0.28, 1, 6);
    this.glowMat = new THREE.MeshBasicMaterial({
      color: 0x00d4ff,
      transparent: true,
      opacity: 0.56,
      depthWrite: false,
    });
    this.glowInst = new THREE.InstancedMesh(glowGeo, this.glowMat, SEG_COUNT);
    this.glowInst.frustumCulled = false;
    this.glowInst.visible = false;
    scene.add(this.glowInst);

    // 3. アンカー接続点のスパーク球＆回転スパークリング
    const sparkGeo = new THREE.SphereGeometry(1.05, 10, 10);
    this.sparkMat = new THREE.MeshBasicMaterial({
      color: 0x00d4ff,
      transparent: true,
      opacity: 0.92,
    });
    this.glowSpark = new THREE.Mesh(sparkGeo, this.sparkMat);
    this.glowSpark.visible = false;
    scene.add(this.glowSpark);

    const sparkRingGeo = new THREE.TorusGeometry(1.65, 0.16, 6, 18);
    this.sparkRingMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.9,
    });
    this.sparkRing = new THREE.Mesh(sparkRingGeo, this.sparkRingMat);
    this.sparkRing.visible = false;
    scene.add(this.sparkRing);

    // 4. 吸着直後に壁面／アンカーで広がるインパクト衝撃波リング
    const impactGeo = new THREE.RingGeometry(0.65, 1.15, 24);
    this.impactRingMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    this.impactRing = new THREE.Mesh(impactGeo, this.impactRingMat);
    this.impactRing.visible = false;
    scene.add(this.impactRing);
  }

  /**
   * ワイヤー頂点・しなり・太さ・色・吸着インパクトリングを更新する
   */
  public update(
    active: boolean,
    playerPos: THREE.Vector3,
    anchorPos: THREE.Vector3,
    swingTime: number,
    sweetSpot: SweetSpotTier,
    anchorNormal?: THREE.Vector3
  ): void {
    if (!active) {
      this.coreInst.visible = false;
      this.glowInst.visible = false;
      this.glowSpark.visible = false;
      this.sparkRing.visible = false;
      this.impactRing.visible = false;
      return;
    }

    this.coreInst.visible = true;
    this.glowInst.visible = true;
    this.glowSpark.visible = true;
    this.sparkRing.visible = true;

    this.glowSpark.position.copy(anchorPos);
    this.sparkRing.position.copy(anchorPos);
    this.sparkRing.rotation.set(swingTime * 6, swingTime * 4.5, 0);

    // 吸着直後 0.32秒間の衝撃波リング演出
    if (swingTime < 0.32) {
      const progress = swingTime / 0.32;
      this.impactRing.visible = true;
      if (anchorNormal && anchorNormal.lengthSq() > 0.01) {
        this.impactRing.position.copy(anchorPos).addScaledVector(anchorNormal, 0.18);
        this.impactLook.copy(this.impactRing.position).add(anchorNormal);
        this.impactRing.lookAt(this.impactLook);
        this.impactRingMat.color.setHex(0xffb703);
      } else {
        this.impactRing.position.copy(anchorPos);
        this.impactRing.lookAt(playerPos);
        this.impactRingMat.color.setHex(0x38e8ff);
      }
      this.impactRing.scale.setScalar(0.8 + progress * 3.8);
      this.impactRingMat.opacity = (1 - progress) * 0.9;
    } else {
      this.impactRing.visible = false;
    }

    // スイートスポット帯に応じてエネルギーワイヤー色を変化
    if (sweetSpot === 'perfect') {
      this.coreMat.color.setHex(0xfff5c0);
      this.glowMat.color.setHex(0xffc82c);
      this.sparkMat.color.setHex(0xffc82c);
      this.sparkRingMat.color.setHex(0xfff5c0);
      this.glowSpark.scale.setScalar(1.38 + Math.sin(swingTime * 28) * 0.22);
    } else if (sweetSpot === 'good') {
      this.coreMat.color.setHex(0xd8ffec);
      this.glowMat.color.setHex(0x10e888);
      this.sparkMat.color.setHex(0x10e888);
      this.sparkRingMat.color.setHex(0xffffff);
      this.glowSpark.scale.setScalar(1.18);
    } else {
      this.coreMat.color.setHex(0xd9fcff);
      this.glowMat.color.setHex(0x00d4ff);
      this.sparkMat.color.setHex(0x00d4ff);
      this.sparkRingMat.color.setHex(0xffffff);
      this.glowSpark.scale.setScalar(1.0);
    }

    this.dir.subVectors(anchorPos, playerPos).normalize();
    this.side.crossVectors(this.dir, this.up);
    if (this.side.lengthSq() < 1e-4) {
      this.side.set(1, 0, 0);
    } else {
      this.side.normalize();
    }

    // 射出直後 0.12秒間の高周波しなり
    const whipDecay = Math.max(0, 1 - swingTime / 0.12);
    const whipAmp = whipDecay * 1.65;

    for (let i = 0; i < WIRE_SEGMENTS; i += 1) {
      const t = i / (WIRE_SEGMENTS - 1);
      const pt = this.points[i];
      pt.lerpVectors(playerPos, anchorPos, t);

      if (whipAmp > 0.01) {
        const wave =
          Math.sin(t * Math.PI * 3 - swingTime * 55) * Math.sin(t * Math.PI) * whipAmp;
        pt.addScaledVector(this.side, wave);
      }
    }

    // 各セグメントを中点・長さ・クォータニオンで InstancedMesh にセット
    for (let i = 0; i < SEG_COUNT; i += 1) {
      const a = this.points[i];
      const b = this.points[i + 1];
      this.segDir.subVectors(b, a);
      const len = this.segDir.length();
      if (len < 1e-5) {
        this.dummy.scale.setScalar(0);
      } else {
        this.segDir.divideScalar(len);
        this.mid.addVectors(a, b).multiplyScalar(0.5);
        this.quat.setFromUnitVectors(this.up, this.segDir);

        this.dummy.position.copy(this.mid);
        this.dummy.quaternion.copy(this.quat);
        this.dummy.scale.set(1, len * 1.03, 1);
      }
      this.dummy.updateMatrix();
      this.coreInst.setMatrixAt(i, this.dummy.matrix);
      this.glowInst.setMatrixAt(i, this.dummy.matrix);
    }
    this.coreInst.instanceMatrix.needsUpdate = true;
    this.glowInst.instanceMatrix.needsUpdate = true;
  }
}
