/**
 * core/ble.js — iBeacon position estimate. Inactive until beacons are configured.
 */

function isConfigured(cfg) {
  return !!(cfg && cfg.uuid && Array.isArray(cfg.items) && cfg.items.length);
}

function median(list) {
  const s = list.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function createBeaconLocator(cfg) {
  const enabled = isConfigured(cfg);
  const table = {};
  if (enabled) for (const b of cfg.items) table[b.major + ":" + b.minor] = b;
  const readings = {};
  let floor = null;
  let candidate = null;
  let candidateSince = 0;

  function update(beacons, t) {
    if (!enabled) return null;
    for (const b of beacons || []) {
      if (b.uuid && String(b.uuid).toLowerCase() !== cfg.uuid.toLowerCase()) continue;
      const key = b.major + ":" + b.minor;
      if (!table[key] || !b.rssi || b.rssi >= 0) continue;
      (readings[key] = readings[key] || []).push({ rssi: b.rssi, t });
    }
    const live = [];
    for (const key in readings) {
      readings[key] = readings[key].filter((r) => t - r.t <= 3000);
      if (!readings[key].length) {
        delete readings[key];
        continue;
      }
      live.push({ b: table[key], rssi: median(readings[key].map((r) => r.rssi)) });
    }
    if (!live.length) return null;
    live.sort((a, b) => b.rssi - a.rssi);
    const top = live.slice(0, 5);

    const votes = {};
    for (const r of top) votes[r.b.floorId] = (votes[r.b.floorId] || 0) + Math.max(1, 100 + r.rssi);
    const best = Object.keys(votes).sort((a, b) => votes[b] - votes[a])[0];
    if (!floor) floor = best;
    else if (best !== floor) {
      if (candidate !== best) {
        candidate = best;
        candidateSince = t;
      } else if (t - candidateSince >= 4000) {
        floor = best;
        candidate = null;
      }
    } else candidate = null;

    const here = top.filter((r) => r.b.floorId === floor);
    if (!here.length) return null;
    let sx = 0, sy = 0, sw = 0;
    for (const r of here) {
      const ref = r.b.rssiAt1m || -59;
      const dist = Math.pow(10, (ref - r.rssi) / 25);
      const w = 1 / Math.max(0.5, dist * dist);
      sx += r.b.x * w;
      sy += r.b.y * w;
      sw += w;
    }
    return { floorId: floor, x: sx / sw, y: sy / sw, accuracyM: here.length >= 3 ? 4 : 7, count: here.length };
  }

  return { enabled, uuid: enabled ? cfg.uuid : "", update };
}

module.exports = { createBeaconLocator, isConfigured };
