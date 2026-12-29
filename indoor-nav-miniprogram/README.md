# 室内导航微信小程序（空壳工程）

这是一个参考 **Google Maps（Material Design 3）** 风格搭建的**原生微信小程序空壳工程**，适配 **iOS（含刘海屏/灵动岛）**、**Android** 以及 macOS/Windows 桌面端微信。

工程不包含任何模拟商场数据或假 3D 地图，已预留空白 `<canvas type="2d" id="map-canvas">` 与清晰钩子函数，方便团队直接接入自研地图渲染器、室内寻路引擎、AI 消歧与传感器融合模块。

---

## 一、快速导入与真机预览

1. **下载安装工具**：前往微信官方文档下载并安装 **微信开发者工具**。
2. **导入工程**：打开工具 → 点击 **「导入项目」** → 选择本文件夹 `indoor-nav-miniprogram/`。
3. **AppID 配置**：
   - `project.config.json` 已默认填入 `"appid": "touristappid"`，可直接以**游客模式 / 测试号**导入预览。
   - 若需长期真机调试或调用完整权限，可在微信公众平台注册小程序后，将 `project.config.json` 中的 `appid` 替换为你自己的 AppID。
4. **扫码预览**：点击开发者工具顶部 **「预览」** → 用任意 **iPhone 或 Android 微信** 扫描二维码即可立即在手机上打开体验。

---

## 二、目录结构

```text
indoor-nav-miniprogram/
├── app.json                  # 全局页面配置与自定义导航栏
├── app.js                    # 安全区与微信胶囊按钮高度适配
├── app.wxss                  # Material Design 3 全局样式变量
├── project.config.json       # 默认 touristappid 游客模式配置
├── sitemap.json              # 小程序搜索索引配置
├── README.md                 # 导入与接入说明（本文件）
├── pages/index/
│   ├── index.json            # 禁用页面整体滚动
│   ├── index.wxml            # 空白画布、起终点卡片、底抽屉与悬浮按钮
│   ├── index.wxss            # Google Maps 风格视觉样式
│   └── index.js              # 业务接入钩子与状态控制
└── utils/
    └── sensors.js            # 微信原生传感器（IMU/罗盘/震动/相机桩）
```

---

## 三、业务模块接入位置

在 `pages/index/index.js` 中直接补充以下方法即可：

- **地图渲染挂载**：`mountMapCanvas()`（已获取 `<canvas type="2d" id="map-canvas">` 节点并按 `pixelRatio` 缩放；渲染完成后将 `mapMounted` 设为 `true` 即可隐藏提示文字）。
- **搜索 / AI 消歧**：`onSearch(query, field)` → 调用 `this.setSearchResults(items, field)` 渲染联想结果。
- **路径规划引擎**：`onPlanRoute(start, end, mode)`（`mode` 为 `"shortest"` 或 `"accessible"`）→ 成功后分别调用：
  - `this.setRouteSummary({ distance, duration, floors, note })`
  - `this.setSteps([{ instruction, floor, detail, icon }])`
  - `this.setFloor(activeFloor, floorList)`
- **传感器与触觉反馈**：直接调用 `utils/sensors.js`（已引入 `pages/index/index.js`）：
  - `startAccelerometer` / `stopAccelerometer`
  - `startGyroscope` / `stopGyroscope`
  - `startCompass` / `stopCompass`
  - `vibrateShort` / `vibrateWrongTurn` / `vibrateArrived`
  - `createCameraHelper()`（未来配合 WXML `<camera>` 组件接入 VPS 视觉重定位）

---

## 四、apm 导航版说明

- 数据：`data/apm.js`（地图和路网）、`data/apm-nav.js`（搜索别名、校准点、信标配置）。
- 校准二维码内容：`apm:A1` 到 `apm:A8`，或 `apm:楼层:x:y[:朝向]`，例如 `apm:C:60:50:90`。
- 蓝牙信标：在 `data/apm-nav.js` 的 `beacons` 中填写 `uuid` 和 `items`（`major`、`minor`、`floorId`、`x`、`y`、`rssiAt1m`）后自动启用。
- 隐私：在微信公众平台的《用户隐私保护指引》中声明加速度计、罗盘和设备方向。
- 地点：公开地图数据中有 7 个地点没有连通到公共走廊，搜索结果不列出它们，点地图上的这些地点会显示说明。
- 定位：导航时位置会向路线靠拢并缓慢校正朝向；明显偏离路线时会重新规划。
- 测试：在仓库根目录运行 `npm test`，或用 `node tools/build_apm_harness.mjs` 生成浏览器预览页。
- 导航视角：开始导航后地图放大并跟随朝向旋转，可用“北向”和“全览”切换；拖动地图后点“回到我的位置”恢复跟随。
- 偏航：偏离路线时显示红色警告并重新规划。开始导航时默认开启语音，可在底栏关闭。
