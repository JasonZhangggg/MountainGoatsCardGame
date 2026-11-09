import { newGame, applyAction, chooseAiAction } from '../public/game.js';

const N = Number(process.argv[2] ?? 600);
function match(a, b) {
  let x = 7;
  const rand = () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  let aWins = 0;
  const t0 = performance.now();
  for (let seed = 0; seed < N; seed++) {
    let s = newGame(seed);
    const aSeat = seed % 2;
    while (s.winner === null) s = applyAction(s, chooseAiAction(s, s.turn === aSeat ? a : b, rand));
    if (s.winner === aSeat) aWins++;
  }
  const ms = (performance.now() - t0) / N;
  console.log(`${a} vs ${b}: ${a} wins ${(100 * aWins / N).toFixed(1)}% of ${N} (seats alternate, ${ms.toFixed(0)} ms/game)`);
}
match('normal', 'easy');
match('hard', 'normal');
match('hard', 'easy');
