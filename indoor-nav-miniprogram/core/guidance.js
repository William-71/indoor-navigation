/**
 * core/guidance.js — follow a route: progress, off-route, floor changes, arrival.
 */
const { projectOnLeg, pointAlong } = require("./route.js");
const { angleDiff } = require("./pdr.js");

function createGuidance(route, opts) {
  const o = Object.assign({ offRouteM: 6, offRouteMs: 4000, offRouteWalkM: 4, rerouteGapMs: 8000, arriveM: 4 }, opts);
  let legIndex = 0;
  let along = 0;
  let offSince = null;
  let offFrom = null;
  let offDist = 0;
  let deviation = 0;
  let lastReroute = -1e9;
  let arrived = false;
  let floorAsked = false;
  let askedAt = 0;

  function leg() {
    return route.legs[legIndex];
  }

  function nextStep() {
    const steps = route.steps;
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      if (s.leg < legIndex) continue;
      if (s.leg > legIndex) return i;
      if (s.type === "left" || s.type === "right") {
        if (s.at > along + 1.5) return i;
        continue;
      }
      return i;
    }
    return steps.length - 1;
  }

  function status(pos, extra) {
    const i = nextStep();
    const s = route.steps[i];
    const total = route.legs[route.legs.length - 1];
    const length = total.start + total.length;
    return Object.assign({
      legIndex,
      along,
      stepIndex: i,
      step: s,
      toStep: Math.max(0, s.at - along),
      remaining: Math.max(0, length - along),
      progress: length ? Math.min(1, along / length) : 1,
      arrived,
      offRoute: offSince != null && !arrived,
      drifting: !arrived && deviation > o.offRouteM * 0.6,
      deviation,
      display: pos
    }, extra);
  }

  /** Prefer the stretch of the leg near the current progress. */
  function projectNear(l, x, y) {
    const all = projectOnLeg(l, x, y);
    if (Math.abs(all.along - along) <= 15) return all;
    const near = projectOnLeg(l, x, y, along - 10, along + 25);
    return near.d <= all.d + 2 ? near : all;
  }

  function update(pos, t) {
    if (arrived) return status(pos);
    let l = leg();
    if (pos.floorId !== l.floorId) {
      // The user confirmed another floor on this route.
      const k = route.legs.findIndex((x, i) => i > legIndex && x.floorId === pos.floorId);
      if (k >= 0) {
        legIndex = k;
        l = leg();
        along = l.start;
        floorAsked = false;
      } else {
        return status(pos, { reroute: true, reason: "floor" });
      }
    }

    const pr = projectNear(l, pos.x, pos.y);
    deviation = pr.d;
    const limit = Math.max(o.offRouteM, 1.5 * (pos.accuracyM || 0));
    let display = pos;
    if (pr.d <= limit) {
      offSince = null;
      offFrom = null;
      along = Math.max(along - 3, pr.along);
      if (pr.d < 3) display = Object.assign({}, pos, { x: pr.x, y: pr.y });
    } else if (pos.state !== "low") {
      if (offSince == null) {
        offSince = t;
        offFrom = { x: pos.x, y: pos.y };
        offDist = pr.d;
      }
      const walked = Math.hypot(pos.x - offFrom.x, pos.y - offFrom.y);
      // Walking parallel to the route is more likely drift than a wrong turn.
      const routeDir = pointAlong(l, pr.along + 0.5).headingDeg;
      const parallel = pos.headingDeg != null && Math.abs(angleDiff(pos.headingDeg, routeDir)) < 25 && pr.d < limit * 2;
      const returning = pr.d < offDist - 1;
      const wait = parallel ? o.offRouteMs * 2 : o.offRouteMs;
      if (!returning && t - offSince >= wait && walked >= o.offRouteWalkM && t - lastReroute >= o.rerouteGapMs) {
        lastReroute = t;
        return status(pos, { reroute: true, reason: "offroute" });
      }
    }

    const end = l.points[l.points.length - 1];
    const toEnd = Math.hypot(pos.x - end.x, pos.y - end.y);
    if (l.ride) {
      if (toEnd > 10 || (floorAsked && t - askedAt > 20000)) floorAsked = false;
      if (toEnd < 5 && !floorAsked) {
        floorAsked = true;
        askedAt = t;
        return status(pos, { display, askFloor: l.ride.to });
      }
    } else if (toEnd <= o.arriveM && l.start + l.length - along < 15) {
      arrived = true;
      along = l.start + l.length;
      return status(pos, { display });
    }
    return status(pos, { display });
  }

  /** Move onto the next floor after the user confirms. */
  function confirmFloor(floorId) {
    const l = leg();
    if (l.ride && l.ride.to === floorId) {
      legIndex++;
      const n = leg();
      along = n.start;
      floorAsked = false;
      offSince = null;
      const p = pointAlong(n, n.start);
      return { floorId, x: p.x, y: p.y, headingDeg: p.headingDeg };
    }
    return null;
  }

  /** Manual progress for users who are not walking. */
  function advance() {
    offSince = null;
    offFrom = null;
    deviation = 0;
    const i = nextStep();
    const s = route.steps[i];
    const l = leg();
    if (s.toFloor) {
      const p = confirmFloor(s.toFloor);
      return { pos: p, status: status(p) };
    }
    along = s.at;
    const p = Object.assign({ floorId: l.floorId }, pointAlong(l, s.at));
    if (s.type === "arrive") arrived = true;
    return { pos: p, status: status(p) };
  }

  return { update, confirmFloor, advance, status: (pos) => status(pos), route, legIndex: () => legIndex };
}

module.exports = { createGuidance };
