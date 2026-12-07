/**
 * 入力フレームスナップショット
 */
export interface InputFrame {
  moveX: number;
  moveZ: number;
  swingHeld: boolean;
  swingJustPressed: boolean;
  swingJustReleased: boolean;
  aimHeld: boolean;
  aimJustPressed: boolean;
  aimJustReleased: boolean;
  firePressed: boolean;
  fireHeld: boolean;
  jumpPressed: boolean;
  retryPressed: boolean;
  lookDeltaX: number;
  lookDeltaY: number;
}

/**
 * Pointer Lock・キーボード・マウス・タッチ操作を統合管理するクラス
 */
export class InputManager {
  private readonly keys = new Set<string>();
  private mouseSwingHeld = false;
  private spaceSwingHeld = false;
  private touchSwingHeld = false;
  private prevSwingHeld = false;

  private rightAimHeld = false;
  private prevAimHeld = false;
  private fireHeld = false;
  private fireQueued = false;

  private retryQueued = false;
  private lookDeltaX = 0;
  private lookDeltaY = 0;
  private pointerLocked = false;
  private playingActive = false;

  // タッチ視点操作用トラッキング
  private lookTouchId: number | null = null;
  private lastTouchX = 0;
  private lastTouchY = 0;

  private readonly canvas: HTMLCanvasElement;
  private readonly onLockChange?: (locked: boolean) => void;
  private readonly onMuteToggle?: () => void;

  constructor(
    canvas: HTMLCanvasElement,
    options?: {
      onLockChange?: (locked: boolean) => void;
      onMuteToggle?: () => void;
    }
  ) {
    this.canvas = canvas;
    this.onLockChange = options?.onLockChange;
    this.onMuteToggle = options?.onMuteToggle;
    this.bindEvents();
  }

  /**
   * プレイ状態フラグを更新する（タイトル画面・ポーズ中は入力を無効化）
   */
  public setPlayingActive(active: boolean): void {
    this.playingActive = active;
    if (!active) {
      this.mouseSwingHeld = false;
      this.spaceSwingHeld = false;
      this.touchSwingHeld = false;
      this.prevSwingHeld = false;
      this.rightAimHeld = false;
      this.prevAimHeld = false;
      this.fireHeld = false;
      this.fireQueued = false;
      this.keys.clear();
      this.lookDeltaX = 0;
      this.lookDeltaY = 0;
    }
  }

  public isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  /**
   * Pointer Lock を要求する（非対応ブラウザや拒否時も安全にフォールバック）
   */
  public requestPointerLock(): void {
    if (document.pointerLockElement === this.canvas) return;
    try {
      const maybePromise = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch(() => {});
      }
    } catch {
      // タッチ端末や非対応環境では無視
    }
  }

  public exitPointerLock(): void {
    if (document.pointerLockElement) {
      document.exitPointerLock();
    }
  }

  /**
   * モバイルUIからの仮想スイングボタン状態を設定する
   */
  public setTouchSwing(held: boolean): void {
    this.touchSwingHeld = held;
  }

  /**
   * モバイルUIやボタンからリトライを発火する
   */
  public triggerRetry(): void {
    this.retryQueued = true;
  }

  /**
   * 現フレームの入力状態を読み取り、エッジフラグとデルタをリセットする
   */
  public consumeFrame(): InputFrame {
    let moveX = 0;
    let moveZ = 0;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) moveX += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) moveX -= 1;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) moveZ += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) moveZ -= 1;

    const swingHeld = this.playingActive && (this.mouseSwingHeld || this.spaceSwingHeld || this.touchSwingHeld);
    const swingJustPressed = swingHeld && !this.prevSwingHeld;
    const swingJustReleased = !swingHeld && this.prevSwingHeld;
    this.prevSwingHeld = swingHeld;

    const aimHeld = this.playingActive && this.rightAimHeld;
    const aimJustPressed = aimHeld && !this.prevAimHeld;
    const aimJustReleased = !aimHeld && this.prevAimHeld;
    this.prevAimHeld = aimHeld;

    const firePressed = this.playingActive && this.fireQueued;
    this.fireQueued = false;
    const fireHeld = this.playingActive && aimHeld && this.fireHeld;

    const jumpPressed = this.playingActive && this.keys.has('Space');
    const retryPressed = this.retryQueued;
    this.retryQueued = false;

    const frame: InputFrame = {
      moveX,
      moveZ,
      swingHeld,
      swingJustPressed,
      swingJustReleased,
      aimHeld,
      aimJustPressed,
      aimJustReleased,
      firePressed,
      fireHeld,
      jumpPressed,
      retryPressed,
      lookDeltaX: this.lookDeltaX,
      lookDeltaY: this.lookDeltaY,
    };

    this.lookDeltaX = 0;
    this.lookDeltaY = 0;
    return frame;
  }

  private bindEvents(): void {
    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyM' && !e.repeat) {
        this.onMuteToggle?.();
      }
      if (!this.playingActive) return;

      if (e.code === 'Space') {
        e.preventDefault();
        this.spaceSwingHeld = true;
      } else if (e.code === 'KeyR' && !e.repeat) {
        this.retryQueued = true;
      }
      this.keys.add(e.code);
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.spaceSwingHeld = false;
      }
      this.keys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouseSwingHeld = false;
      this.spaceSwingHeld = false;
      this.touchSwingHeld = false;
      this.rightAimHeld = false;
      this.fireHeld = false;
      this.fireQueued = false;
    });

    // 右クリックメニュー抑止
    this.canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
    });
    window.addEventListener('contextmenu', (e) => {
      if (this.playingActive) {
        e.preventDefault();
      }
    });

    document.addEventListener('pointerlockchange', () => {
      this.pointerLocked = document.pointerLockElement === this.canvas;
      this.onLockChange?.(this.pointerLocked);
    });

    window.addEventListener('mousedown', (e) => {
      if (!this.playingActive) return;
      const target = e.target as HTMLElement | null;
      if (target && target.closest('button, input, .overlay-card')) return;

      if (e.button === 2) {
        e.preventDefault();
        if (!this.pointerLocked) {
          this.requestPointerLock();
        }
        this.rightAimHeld = true;
        return;
      }

      if (e.button !== 0) return;
      if (!this.pointerLocked) {
        this.requestPointerLock();
      }
      if (this.rightAimHeld) {
        // 照準中の左クリックは攻撃専用（ワイヤー射出と排他）
        this.fireQueued = true;
        this.fireHeld = true;
      } else {
        this.mouseSwingHeld = true;
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 2) {
        this.rightAimHeld = false;
        this.fireHeld = false;
      } else if (e.button === 0) {
        this.mouseSwingHeld = false;
        this.fireHeld = false;
      }
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.playingActive) return;
      if (this.pointerLocked || (e.buttons & 3) !== 0) {
        this.lookDeltaX += e.movementX;
        this.lookDeltaY += e.movementY;
      }
    });

    // タッチデバイス用の視点ドラッグ操作
    this.canvas.addEventListener(
      'touchstart',
      (e) => {
        if (!this.playingActive) return;
        for (let i = 0; i < e.changedTouches.length; i += 1) {
          const touch = e.changedTouches[i];
          if (this.lookTouchId === null) {
            this.lookTouchId = touch.identifier;
            this.lastTouchX = touch.clientX;
            this.lastTouchY = touch.clientY;
            break;
          }
        }
      },
      { passive: true }
    );

    this.canvas.addEventListener(
      'touchmove',
      (e) => {
        if (!this.playingActive || this.lookTouchId === null) return;
        for (let i = 0; i < e.changedTouches.length; i += 1) {
          const touch = e.changedTouches[i];
          if (touch.identifier === this.lookTouchId) {
            this.lookDeltaX += (touch.clientX - this.lastTouchX) * 1.4;
            this.lookDeltaY += (touch.clientY - this.lastTouchY) * 1.4;
            this.lastTouchX = touch.clientX;
            this.lastTouchY = touch.clientY;
            break;
          }
        }
      },
      { passive: true }
    );

    const endTouch = (e: TouchEvent) => {
      if (this.lookTouchId === null) return;
      for (let i = 0; i < e.changedTouches.length; i += 1) {
        if (e.changedTouches[i].identifier === this.lookTouchId) {
          this.lookTouchId = null;
          break;
        }
      }
    };
    this.canvas.addEventListener('touchend', endTouch, { passive: true });
    this.canvas.addEventListener('touchcancel', endTouch, { passive: true });
  }
}
