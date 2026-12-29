import { Vector2 } from 'scenerystack/dot';

import PuzzleModel from '../model/puzzle/PuzzleModel.ts';

// Where the user has zoomed/scrolled to, independent of the size of the play area
export type PuzzleView = {
  // The point of the puzzle (in its local coordinate frame) at the center of the play area
  center: Vector2;

  // On-screen size of one unit of the puzzle's local coordinate frame
  scale: number;
};

const PUZZLE_VIEW_KEY = 'puzzleView';

// Identifies a puzzle regardless of the progress made on it, so we don't apply a view to a different puzzle
export const getPuzzleViewIdentifier = (puzzleModel: PuzzleModel): string => {
  const { board, stateProperty } = puzzleModel.puzzle;
  const state = stateProperty.value;
  const faceValues = board.faces.map((face) => state.getFaceValue(face) ?? '.').join('');
  return `${board.vertices.length},${board.edges.length},${faceValues}`;
};

export const savePuzzleView = (identifier: string, view: PuzzleView): void => {
  localStorage.setItem(
    PUZZLE_VIEW_KEY,
    JSON.stringify({ puzzle: identifier, x: view.center.x, y: view.center.y, scale: view.scale }),
  );
};

// The saved view, or null if there isn't one for this puzzle
export const loadPuzzleView = (identifier: string): PuzzleView | null => {
  try {
    const saved = JSON.parse(localStorage.getItem(PUZZLE_VIEW_KEY) ?? 'null');
    if (
      saved?.puzzle === identifier &&
      Number.isFinite(saved.x) &&
      Number.isFinite(saved.y) &&
      Number.isFinite(saved.scale) &&
      saved.scale > 0
    ) {
      return { center: new Vector2(saved.x, saved.y), scale: saved.scale };
    }
  } catch (e) {
    console.error(e);
  }
  return null;
};
