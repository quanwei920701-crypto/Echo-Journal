export type RadarDisplayMax = 25 | 50 | 75 | 100;

export function radarDisplayMax(currentValues: readonly number[], previousValues: readonly number[] = []): RadarDisplayMax {
  const maximum = Math.max(0, ...currentValues, ...previousValues);
  if (maximum === 0) return 100;
  if (maximum <= 25) return 25;
  if (maximum <= 50) return 50;
  if (maximum <= 75) return 75;
  return 100;
}

export function radarRadius(value: number, radius: number, displayMax: RadarDisplayMax): number {
  return radius * Math.min(Math.max(value, 0), displayMax) / displayMax;
}

export function radarPoint(index: number, value: number, center: number, radius: number, displayMax: RadarDisplayMax): [number, number] {
  const angle = -Math.PI / 2 + index * Math.PI / 4;
  const scaled = radarRadius(value, radius, displayMax);
  return [center + Math.cos(angle) * scaled, center + Math.sin(angle) * scaled];
}

export function radarPolygonPoints(values: readonly number[], center: number, radius: number, displayMax: RadarDisplayMax): string {
  return values.map((value, index) => radarPoint(index, value, center, radius, displayMax).join(",")).join(" ");
}
