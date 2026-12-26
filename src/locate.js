/** Snap a browser or demo coordinate onto the venue plane. Floor is never inferred from GPS. */

export function lonLatToLocal(venue, lon, lat) {
  const geo = venue.geo;
  return {
    x: (lon - geo.lon0) * geo.metersPerDegLon,
    y: (lat - geo.lat0) * geo.metersPerDegLat,
  };
}

export function localToLonLat(venue, x, y) {
  const geo = venue.geo;
  return {
    lon: geo.lon0 + x / geo.metersPerDegLon,
    lat: geo.lat0 + y / geo.metersPerDegLat,
  };
}

export function snapToVenue(venue, lon, lat, accuracyM = null) {
  const point = lonLatToLocal(venue, lon, lat);
  const bounds = venue.bounds;
  const dx = point.x < bounds.minX ? bounds.minX - point.x : point.x > bounds.maxX ? point.x - bounds.maxX : 0;
  const dy = point.y < bounds.minY ? bounds.minY - point.y : point.y > bounds.maxY ? point.y - bounds.maxY : 0;
  const outsideM = Math.hypot(dx, dy);
  const radius = venue.geo?.snapRadiusM ?? 180;
  const clamped = {
    x: Math.min(bounds.maxX, Math.max(bounds.minX, point.x)),
    y: Math.min(bounds.maxY, Math.max(bounds.minY, point.y)),
  };
  const accuracy = Number.isFinite(accuracyM) ? accuracyM : null;
  const accurateEnough = accuracy == null || accuracy <= 120;
  return {
    ...point,
    clamped,
    outsideM,
    accuracyM: accuracy,
    accurateEnough,
    inside: outsideM === 0,
    near: outsideM <= radius && accurateEnough,
  };
}

export function venueCenter(venue) {
  return {
    x: (venue.bounds.minX + venue.bounds.maxX) / 2,
    y: (venue.bounds.minY + venue.bounds.maxY) / 2,
  };
}
