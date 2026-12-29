/**
 * app.js — 微信小程序全局入口
 * 计算状态栏高度与安全区边距，供 iPhone 刘海屏/灵动岛及 Android 机型统一适配。
 */
App({
  globalData: {
    statusBarHeight: 20,
    safeTop: 44,
    safeBottom: 0,
    capsuleTop: 24,
    capsuleBottom: 56,
    windowWidth: 375,
    windowHeight: 812
  },

  onLaunch() {
    this.initSafeArea();
  },

  initSafeArea() {
    try {
      const info = typeof wx.getWindowInfo === "function"
        ? wx.getWindowInfo()
        : wx.getSystemInfoSync();

      const statusBarHeight = info.statusBarHeight || 20;
      const windowHeight = info.windowHeight || 812;
      const windowWidth = info.windowWidth || 375;
      const safeAreaBottom = info.safeArea
        ? Math.max(0, info.screenHeight - info.safeArea.bottom)
        : 0;

      let capsuleTop = statusBarHeight + 6;
      let capsuleBottom = statusBarHeight + 38;
      try {
        if (typeof wx.getMenuButtonBoundingClientRect === "function") {
          const rect = wx.getMenuButtonBoundingClientRect();
          if (rect && rect.bottom) {
            capsuleTop = rect.top;
            capsuleBottom = rect.bottom;
          }
        }
      } catch (e) {
        // 部分桌面端微信或低版本可能无胶囊按钮坐标，保留默认值
      }

      this.globalData = {
        statusBarHeight,
        safeTop: Math.max(capsuleBottom + 8, statusBarHeight + 12),
        safeBottom: safeAreaBottom,
        capsuleTop,
        capsuleBottom,
        windowWidth,
        windowHeight
      };
    } catch (err) {
      // 保持默认安全区参数
    }
  }
});
