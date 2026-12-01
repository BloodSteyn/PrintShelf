// Decides whether a set of part positions looks like an assembled model. It
// never moves anything: positions come from the files, this only judges them.
// A box is [minX, minY, minZ, maxX, maxY, maxZ] in millimetres, Z up.

const TOUCH = 1; // mm between two boxes that still counts as meeting

const centre = (b, a) => (b[a] + b[a + 3]) / 2;
const extent = (b, a) => b[a + 3] - b[a];

/** Boxes close enough that the parts inside them might touch. */
export function boxesMeet(p, q) {
  for (let a = 0; a < 3; a++) if (p[a] > q[a + 3] + TOUCH || q[a] > p[a + 3] + TOUCH) return false;
  return true;
}

/** Shared volume as a fraction of the combined volume: 1 = the same box. */
function overlap(p, q) {
  let both = 1, vp = 1, vq = 1;
  for (let a = 0; a < 3; a++) {
    both *= Math.max(0, Math.min(p[a + 3], q[a + 3]) - Math.max(p[a], q[a]));
    vp *= extent(p, a);
    vq *= extent(q, a);
  }
  return both > 0 ? both / (vp + vq - both) : 0;
}

/** How much of the smaller box lies inside the other one, 0 to 1. */
function inside(p, q) {
  let both = 1, vp = 1, vq = 1;
  for (let a = 0; a < 3; a++) {
    both *= Math.max(0, Math.min(p[a + 3], q[a + 3]) - Math.max(p[a], q[a]));
    vp *= extent(p, a);
    vq *= extent(q, a);
  }
  return both > 0 ? both / Math.min(vp, vq) : 0;
}

/** Every part sits on the same spot: exported one by one, each centred. */
function allCentred(boxes) {
  const big = Math.max(...boxes.map((b) => Math.max(extent(b, 0), extent(b, 1), extent(b, 2))));
  const tol = Math.max(0.05, big * 0.005);
  const same = (value) => boxes.every((b) => Math.abs(value(b) - value(boxes[0])) <= tol);
  if (!same((b) => centre(b, 0)) || !same((b) => centre(b, 1))) return false;
  return same((b) => centre(b, 2)) || same((b) => b[2]);
}

/**
 * @param {number[][]} boxes one per part
 * @param {[number, number][]} contacts pairs of parts whose surfaces touch
 * @returns {{status: 'assembled'|'partial'|'scattered'|'piled', loose: number[], groups: number, overlapping: number}}
 *   loose = parts fitted to no other part; groups = separate clusters of parts that do
 */
export function assess(boxes, contacts) {
  const n = boxes.length;
  if (n < 2) return { status: 'assembled', loose: [], groups: n, overlapping: 0 };
  const parent = boxes.map((_, i) => i);
  const root = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const joined = new Set();
  let overlapping = 0;
  const join = (i, j) => {
    joined.add(i).add(j);
    parent[root(i)] = root(j);
  };
  for (const [i, j] of contacts) join(i, j);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      // Parts made with clearance never touch, so one set into another counts too.
      if (inside(boxes[i], boxes[j]) > 0.5) join(i, j);
      if (overlap(boxes[i], boxes[j]) > 0.5) overlapping++;
    }
  }
  const loose = boxes.flatMap((_, i) => (joined.has(i) ? [] : [i]));
  const groups = new Set([...joined].map(root)).size;
  if (allCentred(boxes)) return { status: 'piled', loose: [], groups, overlapping };
  if (loose.length === n) return { status: 'scattered', loose, groups, overlapping };
  return { status: loose.length ? 'partial' : 'assembled', loose, groups, overlapping };
}
