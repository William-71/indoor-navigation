/**
 * utils/sensors.js — 微信小程序原生传感器与触觉反馈封装
 *
 * 已对接微信官方 API（真机生效）：
 *   - 加速度计：wx.startAccelerometer / wx.onAccelerometerChange / wx.stopAccelerometer
 *   - 陀螺仪：  wx.startGyroscope / wx.onGyroscopeChange / wx.stopGyroscope
 *   - 罗盘朝向：wx.startCompass / wx.onCompassChange / wx.stopCompass
 *   - 短震动：  wx.vibrateShort
 *   - 相机 VPS：预留 wx.createCameraContext 接入说明
 *
 * 供未来 PDR / RoNIN 步态推算与 VPS 视觉定位模块直接调用。
 */

let accelListener = null;
let gyroListener = null;
let compassListener = null;

/**
 * 启动加速度计监听
 * @param {Function} callback 回调参数 { x, y, z }
 * @param {"game"|"ui"|"normal"} [interval="game"] 采样频率
 */
function startAccelerometer(callback, interval) {
  stopAccelerometer();
  accelListener = (res) => {
    if (typeof callback === "function") {
      callback({ x: res.x, y: res.y, z: res.z, timestamp: Date.now() });
    }
  };
  wx.onAccelerometerChange(accelListener);
  wx.startAccelerometer({
    interval: interval || "game",
    fail() {
      // 开发者工具模拟器或无硬件设备可能返回 fail，静默降级
    }
  });
}

function stopAccelerometer() {
  if (accelListener && typeof wx.offAccelerometerChange === "function") {
    wx.offAccelerometerChange(accelListener);
  }
  accelListener = null;
  if (typeof wx.stopAccelerometer === "function") {
    wx.stopAccelerometer({ fail() {} });
  }
}

/**
 * 启动陀螺仪监听
 * @param {Function} callback 回调参数 { x, y, z }
 * @param {"game"|"ui"|"normal"} [interval="game"] 采样频率
 */
function startGyroscope(callback, interval) {
  stopGyroscope();
  gyroListener = (res) => {
    if (typeof callback === "function") {
      callback({ x: res.x, y: res.y, z: res.z, timestamp: Date.now() });
    }
  };
  wx.onGyroscopeChange(gyroListener);
  wx.startGyroscope({
    interval: interval || "game",
    fail() {}
  });
}

function stopGyroscope() {
  if (gyroListener && typeof wx.offGyroscopeChange === "function") {
    wx.offGyroscopeChange(gyroListener);
  }
  gyroListener = null;
  if (typeof wx.stopGyroscope === "function") {
    wx.stopGyroscope({ fail() {} });
  }
}

/**
 * 启动电子罗盘监听
 * @param {Function} callback 回调参数 { direction, accuracy }
 */
function startCompass(callback) {
  stopCompass();
  compassListener = (res) => {
    if (typeof callback === "function") {
      callback({
        direction: res.direction,
        accuracy: res.accuracy,
        timestamp: Date.now()
      });
    }
  };
  wx.onCompassChange(compassListener);
  wx.startCompass({ fail() {} });
}

function stopCompass() {
  if (compassListener && typeof wx.offCompassChange === "function") {
    wx.offCompassChange(compassListener);
  }
  compassListener = null;
  if (typeof wx.stopCompass === "function") {
    wx.stopCompass({ fail() {} });
  }
}

/**
 * 轻量短震动反馈（按键 / 切换状态）
 * @param {"heavy"|"medium"|"light"} [type="light"]
 */
function vibrateShort(type) {
  if (typeof wx.vibrateShort === "function") {
    wx.vibrateShort({
      type: type || "light",
      fail() {}
    });
  }
}

/**
 * 偏航 / 错转提醒双短震
 */
function vibrateWrongTurn() {
  vibrateShort("heavy");
  setTimeout(() => vibrateShort("heavy"), 160);
}

/**
 * 到达目的地提醒震动
 */
function vibrateArrived() {
  vibrateShort("medium");
  setTimeout(() => vibrateShort("light"), 140);
}

/**
 * 相机 VPS 预留桩函数
 * 后续若在 WXML 中加入 <camera device-position="back" /> 组件，
 * 可直接调用 wx.createCameraContext() 实现 takePhoto 或 onCameraFrame 视觉重定位。
 */
function createCameraHelper() {
  if (typeof wx.createCameraContext !== "function") {
    return null;
  }
  return wx.createCameraContext();
}

function stopAll() {
  stopAccelerometer();
  stopGyroscope();
  stopCompass();
}

module.exports = {
  startAccelerometer,
  stopAccelerometer,
  startGyroscope,
  stopGyroscope,
  startCompass,
  stopCompass,
  vibrateShort,
  vibrateWrongTurn,
  vibrateArrived,
  createCameraHelper,
  stopAll
};
