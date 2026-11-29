import type { RuleGroupLimit } from '../wasm/compilePatternRules.ts';

import { enableAssert } from 'scenerystack/assert';

import { CompleteValidator } from '../model/data/combined/CompleteValidator.ts';
import { TCompleteData } from '../model/data/combined/TCompleteData.ts';
import { TAnnotatedAction } from '../model/data/core/TAnnotatedAction.ts';
import { getHintRules } from '../model/generator/difficultyRuleGroups.ts';
import { deserializeSolvablePuzzle } from '../model/puzzle/deserializeSolvablePuzzle.ts';
import { DifficultySolver } from '../model/solver/DifficultySolver.ts';
import { InvalidStateError } from '../model/solver/errors/InvalidStateError.ts';

import { isAnnotationDisplayed } from '../view/isAnnotationDisplayed.ts';

// TODO: also see web worker cases where this is used
// TODO: factor out
if (!import.meta.env.PROD) {
  // TODO: We should actually... have stripped these, something is going wrong
  console.log('enabling hintWorker assertions');
  enableAssert();
}

self.postMessage({
  type: 'hint-worker-loaded',
});

self.addEventListener('message', (event) => {
  const data = event.data;

  if (data.type === 'hint-request') {
    const serializedSolvablePuzzle = data.serializedSolvablePuzzle;
    const solveEdges = data.solveEdges;
    const solveColors = data.solveColors;
    const solveSectors = data.solveSectors;
    const solveVertexState = data.solveVertexState;
    const solveFaceState = data.solveFaceState;
    const id = data.id;

    const puzzle = deserializeSolvablePuzzle(serializedSolvablePuzzle)!;

    const board = puzzle.board;

    // The rules of the difficulty the puzzle was generated at (if known), so hints match them
    const hintRules = getHintRules(data.difficulty ?? null);

    const findHint = (ruleGroups: RuleGroupLimit[] | null): TAnnotatedAction<TCompleteData> | null => {
      const state = puzzle.stateProperty.value.clone();

      try {
        while (true) {
          const solver = new DifficultySolver(board, state, {
            solveEdges: solveEdges,
            solveFaceColors: solveColors,
            solveSectors: solveSectors,
            solveVertexState: solveVertexState,
            solveFaceState: solveFaceState,
            cutoffDifficulty: Number.POSITIVE_INFINITY,
            ruleGroups: ruleGroups,
            allowHighlander: hintRules.allowHighlander,
          });
          const action = solver.nextAction();
          solver.dispose();

          if (!action) {
            return null;
          }

          const validator = new CompleteValidator(board, state, puzzle.solution.solvedState);
          try {
            action.apply(validator);
          } catch (e) {
            if (e instanceof InvalidStateError) {
              console.error('invalid action', action);
            } else {
              throw e;
            }
          }

          if (
            isAnnotationDisplayed(
              action.annotation,
              solveEdges,
              solveColors,
              solveSectors,
              solveVertexState,
              solveFaceState,
            )
          ) {
            return action;
          }

          // Not displayed, so apply it and search again
          action.apply(state);
        }
      } catch (e) {
        if (e instanceof InvalidStateError) {
          console.error(e);
          return null;
        } else {
          throw e;
        }
      }
    };

    // If the generation rules find nothing (e.g. their sector rules are excluded by the display settings), fall back to
    // all rules (still without highlander rules if the difficulty excludes them)
    const action = findHint(hintRules.groups) ?? (hintRules.groups ? findHint(null) : null);

    if (action) {
      self.postMessage({
        type: 'hint-response',
        id: id,
        action: action.serializeAction(),
      });
      return;
    }

    console.log('no action');
    self.postMessage({
      type: 'hint-response',
      id: id,
      action: null,
    });
  }
});
