import type { RuleGroupLimit } from '../../wasm/compilePatternRules.ts';
import { generalEdgeColorMixedGroup } from '../pattern/collection/generalEdgeColorMixedGroup.ts';
import { generalEdgeMixedGroup } from '../pattern/collection/generalEdgeMixedGroup.ts';
import { generalEdgeSectorMixedGroup } from '../pattern/collection/generalEdgeSectorMixedGroup.ts';

/**
 * The pattern rule groups each difficulty's puzzle generation uses (see CanSolveDifficulty). Kept apart from
 * CanSolveDifficulty so the hint worker can give hints from the same rules without loading the generation code.
 */

// Each difficulty's rules include the easier ones' (see generator.rs)
export const EASY_GROUPS: RuleGroupLimit[] = [{ group: generalEdgeMixedGroup, size: 120 }];
export const MEDIUM_GROUPS: RuleGroupLimit[] = [
  { group: generalEdgeSectorMixedGroup, size: 50 },
  { group: generalEdgeMixedGroup, size: 360 },
];
export const HARD_GROUPS: RuleGroupLimit[] = [
  { group: generalEdgeColorMixedGroup, size: 600 },
  { group: generalEdgeSectorMixedGroup, size: 100 },
  { group: generalEdgeMixedGroup, size: 1000 },
];

// Without the rules that assume uniqueness (subsets of the difficulties' rules), see WasmDifficultyRules.sound
export const withoutHighlander = (groups: RuleGroupLimit[]): RuleGroupLimit[] =>
  groups.map((limit) => ({ ...limit, withoutHighlander: true }));

export type HintRules = {
  // The pattern rules to look for hints with first, or null for all of them
  groups: RuleGroupLimit[] | null;
  // Whether hints can use highlander rules (ones that assume the puzzle has a unique solution)
  allowHighlander: boolean;
};

/**
 * The rules hints should use for a puzzle generated at the named difficulty (a DifficultyLevel name), matching the rules
 * its generation solved it with. EASY and MEDIUM puzzles are minimized only while their rules without highlander rules
 * solve them, so their hints never use highlander rules. Unknown difficulties (e.g. shared or scanned puzzles) use all
 * rules.
 */
export const getHintRules = (difficulty: string | null): HintRules => {
  switch (difficulty) {
    case 'EASY':
      return { groups: withoutHighlander(EASY_GROUPS), allowHighlander: false };
    case 'MEDIUM':
      return { groups: withoutHighlander(MEDIUM_GROUPS), allowHighlander: false };
    case 'HARD':
      return { groups: HARD_GROUPS, allowHighlander: true };
    default:
      return { groups: null, allowHighlander: true };
  }
};
