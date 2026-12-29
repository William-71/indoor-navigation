/**
 * services/location.js — phone sensors and beacons feeding the positioner.
 */
const sensors = require("../utils/sensors.js");
const { createStepDetector, createHeading, wrap360 } = require("../core/pdr.js");
const { createBeaconLocator } = require("../core/ble.js");

function describeError(err) {
  const msg = String((err && err.errMsg) || err || "");
  const code = err && err.errno;
  if (code === 112 || /privacy agreement|not declared/i.test(msg)) return "privacy";
  if (code === 104 || /privacy|deny|denied|auth/i.test(msg)) return "denied";
  return "unavailable";
}

function createLocationService(opts) {
  const positioner = opts.positioner;
  const onUpdate = opts.onUpdate || (() => {});
  const onStatus = opts.onStatus || (() => {});
  const beacons = createBeaconLocator(opts.beacons);
  const heading = createHeading();
  const yBearing = opts.yAxisBearingDeg || 0;
  let running = false;
  let gotAccel = false;
  let watchdog = null;
  let pendingHeading = null;
  let steps = 0;
  let session = 0;

  const detector = createStepDetector((len, t) => {
    if (!running) return;
    steps++;
    const p = positioner.step(len, heading.get(), t);
    if (!p) return;
    if (p.headingFix) heading.nudge(p.headingFix);
    onUpdate(p);
  });

  function fail(kind, err) {
    const reason = describeError(err);
    onStatus({ ok: false, sensor: kind, reason });
    if (kind === "accelerometer") stop();
  }

  function start() {
    if (running) return;
    running = true;
    gotAccel = false;
    heading.reset();
    const id = ++session;
    const begin = () => {
      if (!running || id !== session) return;
      sensors.startAccelerometer((r) => {
        if (!gotAccel) {
          gotAccel = true;
          onStatus({ ok: true, sensor: "accelerometer" });
        }
        detector.push(r.x, r.y, r.z, r.timestamp);
      }, "game", (e) => fail("accelerometer", e));
      sensors.startDeviceMotion((r) => heading.motion(r.alpha, r.timestamp), "ui", (e) => fail("motion", e));
      sensors.startCompass((r) => {
        heading.compassReading(r.direction, r.timestamp, r.accuracy);
        if (pendingHeading === "compass") {
          pendingHeading = null;
          setHeading(wrap360(r.direction - yBearing));
        }
      }, (e) => fail("compass", e));
      if (beacons.enabled) {
        sensors.startBeacons(beacons.uuid, (list) => {
          const est = beacons.update(list, Date.now());
          if (est) onUpdate(positioner.beacon(est, Date.now()));
        }, (e) => fail("beacon", e));
      }
      watchdog = setTimeout(() => {
        if (running && !gotAccel) fail("accelerometer", { errMsg: "no data" });
      }, 3000);
    };
    sensors.requirePrivacy(begin, (e) => {
      if (running && id === session) fail("accelerometer", e || { errMsg: "privacy denied" });
    });
  }

  function stop() {
    running = false;
    if (watchdog) clearTimeout(watchdog);
    watchdog = null;
    sensors.stopAll();
  }

  function setHeading(deg) {
    pendingHeading = null;
    heading.set(deg);
    const p = positioner.get();
    if (p) p.headingDeg = heading.get();
  }

  function calibrate(point) {
    const p = positioner.fix(point, point.source || "anchor", Date.now());
    if (!p) return null;
    if (point.headingDeg != null) {
      pendingHeading = null;
      setHeading(point.headingDeg);
    } else if (heading.compass() != null) {
      setHeading(wrap360(heading.compass() - yBearing));
    } else {
      pendingHeading = "compass";
    }
    onUpdate(p);
    return p;
  }

  return {
    start,
    stop,
    calibrate,
    setHeading,
    isRunning: () => running,
    beaconsEnabled: beacons.enabled,
    headingSource: heading.source,
    stepCount: () => steps
  };
}

module.exports = { createLocationService, describeError };
