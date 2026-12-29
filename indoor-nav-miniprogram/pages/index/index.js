/**
 * pages/index/index.js — 微信小程序室内导航首页空壳
 *
 * 所有地图渲染、搜索联想、AI 消歧与路径规划逻辑均预留为清晰方法，
 * 团队可直接在此接入自研引擎，或调用 utils/sensors.js 接入原生传感器。
 */
const sensors = require("../../utils/sensors.js");
const mapPage = require("../../render/map-page.js");
const navPage = require("../../render/nav-page.js");

Page({
  data: Object.assign({}, navPage.data, {
    safeTop: 48,
    safeBottom: 0,
    controlsBottom: 88,
    compact: false,
    showZoom: true,
    navBarHeight: 120,

    // 地图挂载状态（false 时显示极淡 #map-canvas 提示）
    mapMounted: false,

    // 输入与搜索插槽
    startQuery: "",
    endQuery: "",
    startFocus: false,
    endFocus: false,
    activeSearchField: "end",
    searchResults: [],

    // 导航模式："shortest" | "accessible"
    routeMode: "shortest",

    // 底部抽屉与辅助控制状态
    sheetExpanded: false,
    voiceEnabled: false,
    followEnabled: false,
    is3D: false,

    // 楼层切换插槽（初始为空）
    floors: [],
    activeFloor: "",
    floorListHeight: 0,
    floorScrollTop: 0,

    // 路线概览插槽（初始为空）
    routeSummary: {
      distance: "",
      duration: "",
      floors: "",
      note: ""
    },

    // 分步导航指引插槽（初始为空）
    steps: []
  }),

  onLoad() {
    const app = getApp();
    const g = (app && app.globalData) || {};
    const safeTop = g.safeTop || 48;
    const safeBottom = g.safeBottom || 0;

    const compact = (g.windowHeight || 812) < 700 || (g.windowWidth || 375) < 360;
    this.setData({
      safeTop,
      safeBottom,
      compact,
      controlsBottom: (compact ? 62 : 78) + safeBottom,
      navBarHeight: 100 + safeBottom
    });
    mapPage.load(this);
  },

  onReady() {
    this.mountMapCanvas();
  },

  onHide() { navPage.hide(this); },

  onShow() { navPage.show(this); },

  onUnload() {
    // 离开页面时释放可能已开启的传感器监听
    sensors.stopAll();
    mapPage.destroy(this);
  },

  /* -------------------------------------------------------------------
   * 1. 地图画布挂载入口（#map-canvas）
   *    在此处初始化 Canvas 2D 渲染器 / 自研矢量地图 / 路线图层
   * ------------------------------------------------------------------- */
  mountMapCanvas() {
    const query = wx.createSelectorQuery();
    query
      .select("#map-canvas")
      .fields({ node: true, size: true })
      .exec((res) => {
        if (!res || !res[0] || !res[0].node) return;
        const canvas = res[0].node;
        const info = typeof wx.getWindowInfo === "function"
          ? wx.getWindowInfo()
          : wx.getSystemInfoSync();
        const dpr = mapPage.pixelRatio(info.pixelRatio || 2);
        canvas.width = res[0].width * dpr;
        canvas.height = res[0].height * dpr;

        const ctx = canvas.getContext("2d");
        ctx.scale(dpr, dpr);

        // 将 canvas 实例挂载到页面对象，供后续渲染方法复用
        this.mapCanvas = canvas;
        this.mapCtx = ctx;

        mapPage.mount(this, canvas, ctx, res[0].width, res[0].height, dpr);
      });
  },

  onMapTouchStart(e) { mapPage.touch(this, "start", e); },
  onMapTouchMove(e) { mapPage.touch(this, "move", e); },
  onMapTouchEnd(e) { mapPage.touch(this, "end", e); },
  onMapTouchCancel(e) { mapPage.touch(this, "cancel", e); },

  /* -------------------------------------------------------------------
   * 2. 搜索 / AI 消歧接入钩子
   * ------------------------------------------------------------------- */
  onSearch(query, field) {
    navPage.search(this, query, field);
  },

  setSearchResults(items, field) {
    this.setData({
      searchResults: Array.isArray(items) ? items : [],
      activeSearchField: field || this.data.activeSearchField
    });
  },

  onStartInput(e) {
    const val = (e.detail && e.detail.value) || "";
    this.setData({ startQuery: val, activeSearchField: "start" });
    this.onSearch(val.trim(), "start");
  },

  onEndInput(e) {
    const val = (e.detail && e.detail.value) || "";
    this.setData({ endQuery: val, activeSearchField: "end" });
    this.onSearch(val.trim(), "end");
  },

  onStartFocus() {
    this.setData({ startFocus: true, activeSearchField: "start" });
    if (!this.data.startQuery && this.data.hasPosition) {
      this.setSearchResults([{ id: -1, label: "我的位置", sublabel: this.nav.positioner.get().floorId }], "start");
    }
  },

  onStartBlur() {
    this.setData({ startFocus: false });
  },

  onEndFocus() {
    this.setData({ endFocus: true, activeSearchField: "end" });
  },

  onEndBlur() {
    this.setData({ endFocus: false });
  },

  onClearField(e) {
    const field = e.currentTarget.dataset.field;
    sensors.vibrateShort("light");
    navPage.clearField(this, field);
    this.setData(field === "start" ? { startQuery: "", searchResults: [] } : { endQuery: "", searchResults: [] });
  },

  onSelectSearchResult(e) {
    sensors.vibrateShort("light");
    navPage.selectResult(this, e.currentTarget.dataset.index);
  },

  onConfirmSearch() {
    navPage.confirmSearch(this);
  },

  onSwap() {
    sensors.vibrateShort("light");
    this.setData({ startQuery: this.data.endQuery, endQuery: this.data.startQuery, searchResults: [] });
    navPage.swap(this);
  },

  onSelectMode(e) {
    const mode = e.currentTarget.dataset.mode || "shortest";
    sensors.vibrateShort("light");
    this.setData({ routeMode: mode });
    this.onPlanRoute();
  },

  /* -------------------------------------------------------------------
   * 3. 路径规划与导航核心钩子
   * ------------------------------------------------------------------- */
  onPlanRoute(start, end, mode) {
    navPage.plan(this);
  },

  onStartNavigation() {
    sensors.vibrateShort("light");
    navPage.startNavigation(this, false);
  },

  setRouteSummary(summary) {
    if (!summary) {
      this.setData({
        routeSummary: { distance: "", duration: "", floors: "", note: "" }
      });
      return;
    }
    this.setData({
      routeSummary: {
        distance: summary.distance || "",
        duration: summary.duration || "",
        floors: summary.floors || "",
        note: summary.note || ""
      }
    });
  },

  setSteps(steps) {
    this.setData({
      steps: Array.isArray(steps) ? steps : []
    });
  },

  setFloor(floorLabel, floorList) {
    const patch = {
      activeFloor: floorLabel != null ? String(floorLabel) : ""
    };
    if (Array.isArray(floorList)) {
      patch.floors = floorList;
    }
    this.setData(patch);
    mapPage.setFloor(this, patch.activeFloor);
  },

  /* -------------------------------------------------------------------
   * 4. 底部抽屉与地图悬浮控制桩函数
   * ------------------------------------------------------------------- */
  onToggleSheet() {
    sensors.vibrateShort("light");
    this.setData({ sheetExpanded: !this.data.sheetExpanded });
  },

  onSelectFloor(e) {
    const floor = e.currentTarget.dataset.floor;
    sensors.vibrateShort("light");
    this.setData({ followEnabled: false });
    if (this.data.navigating) navPage.setCamera(this, "free");
    this.setFloor(floor);
  },

  onToggleVoice() {
    navPage.toggleVoice(this);
  },

  onToggleFollow() {
    navPage.toggleFollow(this);
  },

  onToggle3D() {
    const next = !this.data.is3D;
    sensors.vibrateShort("light");
    this.setData({ is3D: next });
    this.showTip(next ? "视角：3D（占位）" : "视角：2D（占位）");
  },

  onLocate() {
    sensors.vibrateShort("light");
    navPage.openLocate(this);
  },

  onZoomIn() {
    sensors.vibrateShort("light");
    mapPage.zoom(this, 1);
  },

  onZoomOut() {
    sensors.vibrateShort("light");
    mapPage.zoom(this, -1);
  },

  onRouteState() { if (this.data.guide && this.data.guide.low) this.setData({ locatePanel: true }); },
  onCycleCamera() { navPage.cycleCamera(this); },
  onToggleOverview() { navPage.toggleOverview(this); },
  onRecenter() { navPage.setCamera(this, this.nav.followMode || "heading"); },
  onStartDemo() { navPage.startNavigation(this, true); },
  onDemoOffRoute() { navPage.demoOffRoute(this); },
  onNextStep() { navPage.nextStep(this); },
  onEndNavigation() { navPage.endNavigation(this); },
  onCardAction(e) { navPage.cardAction(this, e.currentTarget.dataset.action); },
  onCloseCard() { navPage.onSelectPlace(this, null); if (this.map) this.map.selectPlace(null); },
  onShowStep(e) { navPage.showStep(this, e.currentTarget.dataset.index); },
  onPickLocation() { navPage.startPickPlace(this); },
  onCancelPick() { this.setData({ locateMode: "" }); },
  onScanLocation() { navPage.scan(this); },
  onLocateAtStart() { navPage.calibrateAtStart(this); },
  onAlignHeading() { navPage.alignHeading(this); },
  onStopLocate() { navPage.stopLocate(this); },
  onCloseLocate() { this.setData({ locatePanel: false }); },
  onConfirmFloor(e) { navPage.confirmFloor(this, e.currentTarget.dataset.floor || ""); },

  showTip(title) {
    wx.showToast({
      title: String(title || ""),
      icon: "none",
      duration: 1400
    });
  }
});
