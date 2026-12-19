import type { CapacitorConfig } from '@capacitor/cli'

// V书桌 VDesk Android 壳配置
// - appId：com.vdesk.app（APK 包名，必须与 android/app/build.gradle 的 applicationId 一致）
// - webDir：Capacitor 6.x 在 cap copy 时把该目录内容同步到 android/app/src/main/assets/public
// - androidScheme: https：WebView 以 https://localhost 加载，hash 路由与 IndexedDB 的 secure context 均可用
// - backgroundColor：#E7DED0 与桌面木色一致，避免启动白屏闪烁
const config: CapacitorConfig = {
  appId: 'com.vdesk.app',
  appName: 'V书桌 VDesk',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
  android: {
    backgroundColor: '#E7DED0',
    allowMixedContent: false,
  },
  ios: {
    backgroundColor: '#E7DED0',
  },
}

export default config
