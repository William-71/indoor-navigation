/**
 * pages/index/index.js — 微信小程序室内导航首页空壳
 *
 * 所有地图渲染、搜索联想、AI 消歧与路径规划逻辑均预留为清晰方法，
 * 团队可直接在此接入自研引擎，或调用 utils/sensors.js 接入原生传感器。
 */
const sensors = require("../../utils/sensors.js");
const mapPage = require("../../render/map-page.js");

Page({
  data: {
    safeTop: 48,
    safeBottom: 0,
    controlsBottom: 88,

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
  },

  onLoad() {
    const app = getApp();
    const g = (app && app.globalData) || {};
    const safeTop = g.safeTop || 48;
    const safeBottom = g.safeBottom || 0;

    this.setData({
      safeTop,
      safeBottom,
      controlsBottom: 78 + safeBottom
    });
    mapPage.load(this);
  },

  onReady() {
    this.mountMapCanvas();
  },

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
    // TODO: 接入室内地点搜索或 AI 语义消歧接口
    // 返回结果后调用 this.setSearchResults(items, field)
    // 示例 item 格式：{ label: "名称", sublabel: "楼层 / 区域" }
    void query;
    void field;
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
    if (field === "start") {
      this.setData({ startQuery: "", searchResults: [] });
    } else {
      this.setData({ endQuery: "", searchResults: [] });
    }
    this.onSearch("", field);
  },

  onSelectSearchResult(e) {
    const index = e.currentTarget.dataset.index;
    const item = this.data.searchResults[index];
    if (!item) return;

    sensors.vibrateShort("light");
    if (this.data.activeSearchField === "start") {
      this.setData({ startQuery: item.label || "", searchResults: [] });
    } else {
      this.setData({ endQuery: item.label || "", searchResults: [] });
    }
    this.onPlanRoute(this.data.startQuery, this.data.endQuery, this.data.routeMode);
  },

  onConfirmSearch() {
    this.onPlanRoute(this.data.startQuery, this.data.endQuery, this.data.routeMode);
  },

  onSwap() {
    sensors.vibrateShort("light");
    const nextStart = this.data.endQuery;
    const nextEnd = this.data.startQuery;
    this.setData({
      startQuery: nextStart,
      endQuery: nextEnd
    });
    this.onPlanRoute(nextStart, nextEnd, this.data.routeMode);
    this.showTip("已交换起终点");
  },

  onSelectMode(e) {
    const mode = e.currentTarget.dataset.mode || "shortest";
    sensors.vibrateShort("light");
    this.setData({ routeMode: mode });
    this.onPlanRoute(this.data.startQuery, this.data.endQuery, mode);
    this.showTip(mode === "accessible" ? "无障碍 · 避开楼梯" : "最短路径");
  },

  /* -------------------------------------------------------------------
   * 3. 路径规划与导航核心钩子
   * ------------------------------------------------------------------- */
  onPlanRoute(start, end, mode) {
    // TODO: 接入室内路径规划引擎，成功后调用：
    //   this.setRouteSummary({ distance: "120m", duration: "2分钟", floors: "1次" });
    //   this.setSteps([{ instruction: "...", floor: "1F", detail: "..." }]);
    //   this.setFloor("1F", ["B1", "1F", "2F"]);
    void start;
    void end;
    void mode;
  },

  onStartNavigation() {
    sensors.vibrateShort("light");
    this.onPlanRoute(this.data.startQuery, this.data.endQuery, this.data.routeMode);
    this.setData({ sheetExpanded: true });
    this.showTip("已触发导航占位回调");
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
    this.setFloor(floor);
  },

  onToggleVoice() {
    const next = !this.data.voiceEnabled;
    sensors.vibrateShort("light");
    this.setData({ voiceEnabled: next });
    this.showTip(next ? "语音播报：已开启（占位）" : "语音播报：已关闭");
  },

  onToggleFollow() {
    const next = !this.data.followEnabled;
    sensors.vibrateShort("light");
    this.setData({ followEnabled: next });
    this.showTip(next ? "视角跟随：已开启（占位）" : "视角跟随：已关闭");
  },

  onToggle3D() {
    const next = !this.data.is3D;
    sensors.vibrateShort("light");
    this.setData({ is3D: next });
    this.showTip(next ? "视角：3D（占位）" : "视角：2D（占位）");
  },

  onLocate() {
    sensors.vibrateShort("light");
    this.showTip("定位回调（占位）");
  },

  onZoomIn() {
    sensors.vibrateShort("light");
    mapPage.zoom(this, 1);
  },

  onZoomOut() {
    sensors.vibrateShort("light");
    mapPage.zoom(this, -1);
  },

  showTip(title) {
    wx.showToast({
      title: String(title || ""),
      icon: "none",
      duration: 1400
    });
  }
});
