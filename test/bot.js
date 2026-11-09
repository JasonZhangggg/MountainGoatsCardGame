import { MOUNTAINS, DICE, groupTarget } from '../src/rules.js';

function partitions(items) {
  if (items.length === 0) return [[]];
  const [first, ...rest] = items;
  const out = [];
  for (const p of partitions(rest)) {
    out.push([[first], ...p]);
    p.forEach((_, i) => out.push(p.map((g, j) => (j === i ? [first, ...g] : g))));
  }
  return out;
}

const ALL = partitions([...Array(DICE).keys()]);

export function botMove(state) {
  const me = state.players[state.turn];
  const ones = state.dice.flatMap((d, i) => (d === 1 ? [i] : []));
  const faceOptions = [state.dice];
  if (ones.length >= 2) {
    for (const f of [4, 5, 6]) faceOptions.push(state.dice.map((d, i) => (ones.slice(1).includes(i) ? f : d)));
  }
  let best = { score: -1, faces: state.dice, groups: [] };
  for (const faces of faceOptions) {
    for (const p of ALL) {
      const groups = p.filter((g) => groupTarget(faces, g) !== -1);
      const score = groups.reduce((sum, g) => {
        const m = groupTarget(faces, g);
        return sum + MOUNTAINS[m].n / MOUNTAINS[m].height + (me.pos[m] + 1 >= MOUNTAINS[m].height ? MOUNTAINS[m].n : 0);
      }, 0);
      if (score > best.score) best = { score, faces, groups };
    }
  }
  return { type: 'move', faces: best.faces, groups: best.groups };
}
