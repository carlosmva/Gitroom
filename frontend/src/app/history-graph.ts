import { HistoryCommit } from './repository.service';

export const ROW_HEIGHT = 34;
const LANE_PITCH = 14;
const LANE_START = 12;
/** Shades of the current accent, defined in styles.css; bound as style so var() resolves. */
const LANE_COLORS = ['var(--lane-0)', 'var(--lane-1)', 'var(--lane-2)', 'var(--lane-3)', 'var(--lane-4)', 'var(--lane-5)'];

export interface LaidCommit extends HistoryCommit {
  column: number;
  index: number;
  color: string;
  merge: boolean;
}

export interface GraphEdge {
  d: string;
  color: string;
}

export interface GraphLayout {
  rows: LaidCommit[];
  edges: GraphEdge[];
  width: number;
  height: number;
}

export function laneX(column: number): number {
  return LANE_START + column * LANE_PITCH;
}

export function rowY(index: number): number {
  return ROW_HEIGHT / 2 + index * ROW_HEIGHT;
}

/**
 * Assigns each commit a lane. A lane carries the hash it is waiting for; when a commit appears its
 * first parent takes over its lane and extra parents (merges) claim a free one. A hash waited on by two
 * lanes keeps the leftmost, so every lane change happens right below the child commit.
 */
export function layoutHistory(commits: readonly HistoryCommit[]): GraphLayout {
  const waiting: Array<string | null> = [];
  const rows: LaidCommit[] = [];
  const parentLanes: number[][] = [];
  let widest = 0;

  for (const commit of commits) {
    let column = waiting.indexOf(commit.hash);
    if (column < 0) {
      column = waiting.indexOf(null);
      if (column < 0) column = waiting.push(null) - 1;
    }
    const parents = commit.parents.filter((parent) => parent.length > 0);
    const next = waiting.slice();
    next[column] = parents[0] ?? null;
    for (const parent of parents.slice(1)) {
      if (next.includes(parent)) continue;
      const free = next.indexOf(null);
      if (free < 0) next.push(parent);
      else next[free] = parent;
    }
    const seen = new Set<string>();
    for (let lane = 0; lane < next.length; lane += 1) {
      const hash = next[lane];
      if (!hash) continue;
      if (seen.has(hash)) next[lane] = null;
      else seen.add(hash);
    }
    while (next.length && next[next.length - 1] === null) next.pop();

    const lanes = parents.map((parent) => next.indexOf(parent));
    parentLanes.push(lanes);
    widest = Math.max(widest, column, ...lanes);
    rows.push({
      ...commit,
      column,
      index: rows.length,
      color: LANE_COLORS[column % LANE_COLORS.length],
      merge: parents.length > 1,
    });
    waiting.length = 0;
    waiting.push(...next);
  }

  const height = Math.max(ROW_HEIGHT, rows.length * ROW_HEIGHT);
  const byHash = new Map(rows.map((row) => [row.hash, row]));
  const edges: GraphEdge[] = [];
  rows.forEach((row, rowIndex) => {
    parentLanes[rowIndex].forEach((lane, parentIndex) => {
      const target = byHash.get(row.parents[parentIndex]);
      const x1 = laneX(row.column);
      const y1 = rowY(row.index);
      const x2 = laneX(lane);
      // Parents older than the loaded page continue off the bottom edge.
      const y2 = target ? rowY(target.index) : height;
      const turn = y1 + ROW_HEIGHT;
      const d = x1 === x2
        ? `M ${x1} ${y1} V ${y2}`
        : `M ${x1} ${y1} C ${x1} ${y1 + ROW_HEIGHT * 0.6} ${x2} ${turn - ROW_HEIGHT * 0.6} ${x2} ${turn} V ${y2}`;
      edges.push({ d, color: parentIndex === 0 ? row.color : LANE_COLORS[lane % LANE_COLORS.length] });
    });
  });

  return { rows, edges, width: laneX(widest) + LANE_START, height };
}
