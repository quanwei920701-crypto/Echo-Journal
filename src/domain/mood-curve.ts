export interface CurvePoint {
  x: number;
  y: number;
}

export interface CurveSegment {
  start: CurvePoint;
  control1: CurvePoint;
  control2: CurvePoint;
  end: CurvePoint;
  path: string;
}

export interface CurveGeometry {
  path: string;
  areaPath: string;
  segments: CurveSegment[];
}

function number(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

function point(value: CurvePoint): string {
  return `${number(value.x)},${number(value.y)}`;
}

function monotoneTangents(points: readonly CurvePoint[]): number[] {
  if (points.length < 2) return [0];
  const slopes = points.slice(0, -1).map((item, index) => {
    const next = points[index + 1]!;
    return (next.y - item.y) / (next.x - item.x);
  });
  const tangents = new Array<number>(points.length).fill(0);
  tangents[0] = slopes[0]!;
  tangents[tangents.length - 1] = slopes[slopes.length - 1]!;
  for (let index = 1; index < tangents.length - 1; index += 1) {
    const before = slopes[index - 1]!;
    const after = slopes[index]!;
    tangents[index] = before * after <= 0 ? 0 : 2 / ((1 / before) + (1 / after));
  }
  for (let index = 0; index < slopes.length; index += 1) {
    const slope = slopes[index]!;
    if (slope === 0) {
      tangents[index] = 0;
      tangents[index + 1] = 0;
      continue;
    }
    const alpha = tangents[index]! / slope;
    const beta = tangents[index + 1]! / slope;
    const magnitude = Math.hypot(alpha, beta);
    if (magnitude > 3) {
      const scale = 3 / magnitude;
      tangents[index] = scale * alpha * slope;
      tangents[index + 1] = scale * beta * slope;
    }
  }
  return tangents;
}

export function buildMonotoneCurve(points: readonly CurvePoint[], zeroY: number): CurveGeometry {
  if (!points.length) return { path: "", areaPath: "", segments: [] };
  if (points.length === 1) {
    const path = `M ${point(points[0]!)}`;
    return { path, areaPath: `${path} L ${number(points[0]!.x)},${number(zeroY)} Z`, segments: [] };
  }
  const tangents = monotoneTangents(points);
  const segments = points.slice(0, -1).map((start, index) => {
    const end = points[index + 1]!;
    const width = end.x - start.x;
    const control1 = { x: start.x + width / 3, y: start.y + tangents[index]! * width / 3 };
    const control2 = { x: end.x - width / 3, y: end.y - tangents[index + 1]! * width / 3 };
    return {
      start,
      control1,
      control2,
      end,
      path: `M ${point(start)} C ${point(control1)} ${point(control2)} ${point(end)}`,
    };
  });
  const path = `M ${point(points[0]!)}${segments.map((segment) => ` C ${point(segment.control1)} ${point(segment.control2)} ${point(segment.end)}`).join("")}`;
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const areaPath = `${path} L ${number(last.x)},${number(zeroY)} L ${number(first.x)},${number(zeroY)} Z`;
  return { path, areaPath, segments };
}
