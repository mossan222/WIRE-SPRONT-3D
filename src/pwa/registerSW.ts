/**
 * beforeinstallprompt イベントの拡張型定義
 */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

/**
 * PWA Service Worker の登録とインストールプロンプトを制御するマネージャー
 */
export class PWAController {
  private deferredPrompt: BeforeInstallPromptEvent | null = null;
  private installAvailableCallback: ((available: boolean) => void) | null = null;
  private reloading = false;

  /**
   * 初期化し、Service Worker 登録およびインストールイベント監視を開始する
   * @param onInstallAvailable インストール可能状態が変化した際のコールバック
   */
  public init(onInstallAvailable?: (available: boolean) => void): void {
    this.installAvailableCallback = onInstallAvailable ?? null;

    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      this.deferredPrompt = event as BeforeInstallPromptEvent;
      this.installAvailableCallback?.(true);
    });

    window.addEventListener('appinstalled', () => {
      this.deferredPrompt = null;
      this.installAvailableCallback?.(false);
    });

    if ('serviceWorker' in navigator && import.meta.env.PROD) {
      this.registerServiceWorker();
    }
  }

  /**
   * Service Worker を登録し、更新検知時に最新状態へ追従する
   */
  private async registerServiceWorker(): Promise<void> {
    try {
      const registration = await navigator.serviceWorker.register('/sw.js', {
        scope: '/',
        updateViaCache: 'none',
      });

      // バックグラウンドで更新チェックを実行
      registration.update().catch(() => {});

      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (this.reloading) return;
        this.reloading = true;
      });
    } catch {
      // 非HTTPS環境や対応外ブラウザでは静かにスキップ
    }
  }

  /**
   * インストールプロンプトを表示する
   * @returns ユーザーがインストールを承認した場合 true
   */
  public async promptInstall(): Promise<boolean> {
    if (!this.deferredPrompt) return false;
    await this.deferredPrompt.prompt();
    const { outcome } = await this.deferredPrompt.userChoice;
    this.deferredPrompt = null;
    this.installAvailableCallback?.(false);
    return outcome === 'accepted';
  }
}
