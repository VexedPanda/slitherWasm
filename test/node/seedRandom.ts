import { dotRandom } from 'scenerystack/dot';

/**
 * Seeds the random numbers a test uses (dotRandom, which generation also uses), and logs the seed so a failure can be
 * reproduced: SEED=<seed> node test/node/run.mjs <test.ts> [args]. Without SEED, a new seed is picked each run.
 */
export const seedRandom = (): number => {
  const seed = process.env.SEED ? Number(process.env.SEED) : Math.floor(Math.random() * 2 ** 31);
  dotRandom.setSeed(seed);
  console.log(`Random seed: ${seed} (reproduce with SEED=${seed})`);
  return seed;
};
