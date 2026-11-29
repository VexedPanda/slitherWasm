import { TStructure } from '../board/core/TStructure.ts';
import { TCompleteData } from '../data/combined/TCompleteData.ts';
import DifficultyLevel from '../generator/DifficultyLevel.ts';
import { getSolvablePropertyPuzzle } from '../solver/SATSolver.ts';
import { BasicPuzzle } from './BasicPuzzle.ts';
import PuzzleModel, { loadSavedPuzzleDifficulty } from './PuzzleModel.ts';
import { TSolvablePropertyPuzzle } from './TPuzzle.ts';
import { puzzleFromCompressedString } from './puzzleFromCompressedString.ts';

import SlitherQueryParameters from '../../SlitherQueryParameters.ts';

import assert, { assertEnabled } from '../../workarounds/assert.ts';

export const getStartupPuzzleModel = (): PuzzleModel => {
  const puzzleString = SlitherQueryParameters.p || localStorage.getItem('puzzleString');
  const defaultPuzzle = BasicPuzzle.loadDefaultPuzzle();
  let startingSolvablePuzzle: TSolvablePropertyPuzzle<TStructure, TCompleteData> | null = null;
  let initialTimeElapsed = 0;
  let generationDifficulty: DifficultyLevel | null = null;

  // Try to detect issues loading the puzzle, so we can fall back to a default.
  try {
    let startingPuzzle: BasicPuzzle<TCompleteData> = defaultPuzzle;

    if (puzzleString) {
      const savedPuzzle = puzzleFromCompressedString(puzzleString);
      if (savedPuzzle) {
        startingPuzzle = savedPuzzle;

        const initialTimeElapsedString = localStorage.getItem('timeElapsedProperty');
        initialTimeElapsed = initialTimeElapsedString ? JSON.parse(initialTimeElapsedString) : 0;

        // Only known for the saved puzzle (not one from the URL)
        if (!SlitherQueryParameters.p) {
          generationDifficulty = loadSavedPuzzleDifficulty();
        }
      }
    }

    startingSolvablePuzzle = getSolvablePropertyPuzzle(startingPuzzle.board, startingPuzzle.stateProperty.value);
  } catch (e) {
    console.error(e);
  }
  if (!startingSolvablePuzzle) {
    startingSolvablePuzzle = getSolvablePropertyPuzzle(defaultPuzzle.board, defaultPuzzle.stateProperty.value)!;
  }
  assertEnabled() && assert(startingSolvablePuzzle);

  return new PuzzleModel(startingSolvablePuzzle!, {
    initialTimeElapsed: initialTimeElapsed,
    generationDifficulty: generationDifficulty,
  });
};
