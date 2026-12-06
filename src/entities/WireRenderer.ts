import * as THREE from 'three';
import type { SweetSpotTier } from '../physics/SwingPhysics';

const WIRE_SEGMENTS = 24;

/**
 * プレイヤーとアンカーを結ぶ発光エネルギーワイヤーを描画するクラス
 * 射出直後のしなりと、スイートスポット帯に応じたカラー変化を演出する。
 */
export class WireRenderer {
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.LineBasicMaterial;
  private readonly line: THREE.Line;
  private readonly glowSpark: THREE.Mesh;
  private readonly sparkMat: THREE.MeshBasicMaterial;

  private readonly dir = new THREE.Vector3();
  private readonly side = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly point = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    const positions = new Float32Array(WIRE_SEGMENTS * 3);
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    this.material = new THREE.LineBasicMaterial({
      color: 0x28f2ff,
      transparent: true,
      opacity: 0.95,
    });

    this.line = new THREE.Line(this.geometry, this.material);
    this.line.frustumCulled = false;
    this.line.visible = false;
    scene.add(this.line);

    // アンカー接続点のスパーク球
    const sparkGeo = new THREE.SphereGeometry(0.95, 10, 10);
    this.sparkMat = new THREE.MeshBasicMaterial({
      color: 0x28f2ff,
      transparent: true,
      opacity: 0.9,
    });
    this.glowSpark = new THREE.Mesh(sparkGeo, this.sparkMat);
    this.glowSpark.visible = false;
    scene.add(this.glowSpark);
  }

  /**
   * ワイヤー頂点・しなり・色を更新する
   */
  public update(
    active: boolean,
    playerPos: THREE.Vector3,
    anchorPos: THREE.Vector3,
    swingTime: number,
    sweetSpot: SweetSpotTier
  ): void {
    if (!active) {
      this.line.visible = false;
      this.glowSpark.visible = false;
      return;
    }

    this.line.visible = true;
    this.glowSpark.visible = true;
    this.glowSpark.position.copy(anchorPos);

    // スイートスポット帯に応じてワイヤー色を即時変更
    if (sweetSpot === 'perfect') {
      this.material.color.setHex(0xffd452);
      this.sparkMat.color.setHex(0xffd452);
      this.glowSpark.scale.setScalar(1.35 + Math.sin(swingTime * 28) * 0.2);
    } else if (sweetSpot === 'good') {
      this.material.color.setHex(0x35ff9f);
      this.sparkMat.color.setHex(0x35ff9f);
      this.glowSpark.scale.setScalar(1.15);
    } else {
      this.material.color.setHex(0x28f2ff);
      this.sparkMat.color.setHex(0x28f2ff);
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
    const whipAmp = whipDecay * 1.6;

    const attr = this.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < WIRE_SEGMENTS; i += 1) {
      const t = i / (WIRE_SEGMENTS - 1);
      this.point.lerpVectors(playerPos, anchorPos, t);

      if (whipAmp > 0.01) {
        const wave = Math.sin(t * Math.PI * 3 - swingTime * 55) * Math.sin(t * Math.PI) * whipAmp;
        this.point.addScaledVector(this.side, wave);
      }
      attr.setXYZ(i, this.point.x, this.point.y, this.point.z);
    }
    attr.needsUpdate = true;
  }
}
