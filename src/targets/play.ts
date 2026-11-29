import '../main.css';

import { enableAssert } from 'scenerystack/assert';
import {
  DerivedProperty,
  DynamicProperty,
  Multilink,
  Property,
  TReadOnlyProperty,
  TinyEmitter,
  TinyProperty,
} from 'scenerystack/axon';
import { Bounds2 } from 'scenerystack/dot';
import { platform } from 'scenerystack/phet-core';
import { AlignBox, Display, HBox, ManualConstraint, Node, VBox, globalKeyStateTracker } from 'scenerystack/scenery';

import SlitherQueryParameters from '../SlitherQueryParameters.ts';

import { TStructure } from '../model/board/core/TStructure.ts';
import { showLayoutTestProperty } from '../model/board/layout/layout.ts';
import { TCompleteData } from '../model/data/combined/TCompleteData.ts';
import { TAnnotation } from '../model/data/core/TAnnotation.ts';
import DifficultyLevel from '../model/generator/DifficultyLevel.ts';
import { explainPatternAnnotation } from '../model/pattern/explain/explainPatternAnnotation.ts';
import EditMode, { eraserEnabledProperty, tryToSetEditMode } from '../model/puzzle/EditMode.ts';
import HintState from '../model/puzzle/HintState.ts';
import PuzzleModel, { ValidationResult } from '../model/puzzle/PuzzleModel.ts';
import { TPropertyPuzzle } from '../model/puzzle/TPuzzle.ts';
import { getStartupPuzzleModel } from '../model/puzzle/getStartupPuzzleModel.ts';
import { getSolvablePropertyPuzzle } from '../model/solver/SATSolver.ts';

import { registerServiceWorker } from '../offline/registerServiceWorker.ts';

import { workaroundResolveStep } from '../util/sleep.ts';

import ControlBarNode from '../view/ControlBarNode.ts';
import EditModeBarNode from '../view/EditModeBarNode.ts';
import { HintStateNode } from '../view/HintStateNode.ts';
import { MessageNode } from '../view/MessageNode.ts';
import { OfflineUpdateNode } from '../view/OfflineUpdateNode.ts';
import PanDragMode, { panDragModeProperty } from '../view/PanDragMode.ts';
import PuzzleContainerNode from '../view/PuzzleContainerNode.ts';
import { controlBarMargin, currentTheme } from '../view/Theme.ts';
import { ViewContext } from '../view/ViewContext.ts';
import ViewStyleBarNode from '../view/ViewStyleBarNode.ts';
import { announce } from '../view/accessibility/announce.ts';
import { glassPane } from '../view/glassPane.ts';
import { currentPuzzleStyle, showPuzzleStyleProperty } from '../view/puzzle/puzzleStyles.ts';
import { scene } from '../view/scene.ts';

import { resumePreGeneration } from '../workers/nextPuzzlePreGenerator.ts';

// Works offline once loaded (in builds)
registerServiceWorker();

// TODO: also see web worker cases where this is used
// TODO: factor out
if (!import.meta.env.PROD) {
  // TODO: We should actually... have stripped these, something is going wrong
  console.log('enabling assertions');
  enableAssert();
}

const rootNode = new Node({
  renderer: 'svg',
  children: [scene],
});

// Isolated for ease of refactoring
// TODO: We could move this to a single outside export, so things can add debugging popups
export const getRootNode = () => rootNode;

const display = new Display(rootNode, {
  allowWebGL: true,
  allowBackingScaleAntialiasing: true,
  allowSceneOverflow: false,
  accessibility: true,
  backgroundColor: '#eee',

  assumeFullWindow: true,
  listenToOnlyElement: SlitherQueryParameters.debugColors,
});
document.body.appendChild(display.domElement);

display.setPointerAreaDisplayVisible(SlitherQueryParameters.showPointerAreas);

window.oncontextmenu = (e) => e.preventDefault();

export const layoutBoundsProperty = new Property(new Bounds2(0, 0, window.innerWidth, window.innerHeight));

// TODO: properly support null (it isn't right now)
const puzzleModelProperty = new TinyProperty<PuzzleModel | null>(getStartupPuzzleModel());

// Restore (or continue generating) the next puzzle, so one is ready no matter when the page was closed. Deferred until
// after the first frame, since starting generation builds the board on the main thread.
requestAnimationFrame(() => setTimeout(resumePreGeneration, 0));

const puzzleContainerNode = new PuzzleContainerNode(puzzleModelProperty, currentPuzzleStyle, {
  layoutOptions: {
    stretch: true,
    grow: 1,
  },
});

const topologicalContainerNode = new PuzzleContainerNode(puzzleModelProperty, currentPuzzleStyle, {
  layoutOptions: {
    stretch: true,
    grow: 1,
  },
  topological: true,
  visibleProperty: showLayoutTestProperty,
});

const hintStateProperty = new DynamicProperty(puzzleModelProperty, {
  derive: (puzzleModel: PuzzleModel | null): TReadOnlyProperty<HintState> => {
    return puzzleModel ? puzzleModel.hintStateProperty : new TinyProperty(HintState.DEFAULT);
  },
}) as TReadOnlyProperty<HintState>; // Why, TS?

// TODO: better place to handle this type of logic...
Multilink.multilink([currentTheme.navbarBackgroundColorProperty], (color) => {
  display.backgroundColor = color;
});

const stepEmitter = new TinyEmitter<[number]>();
const viewContext = new ViewContext(layoutBoundsProperty, glassPane, stepEmitter);

const messageNode = new MessageNode(viewContext);

const controlBarNode = new ControlBarNode(puzzleModelProperty, viewContext, {
  // Require the complete data for now
  loadPuzzle: (puzzle: TPropertyPuzzle<TStructure, TCompleteData>, generationDifficulty?: DifficultyLevel): void => {
    const solvablePropertyPuzzle = getSolvablePropertyPuzzle(puzzle.board, puzzle.stateProperty.value);
    if (solvablePropertyPuzzle) {
      puzzleModelProperty.value = new PuzzleModel(solvablePropertyPuzzle, {
        generationDifficulty: generationDifficulty ?? null,
      });
    }
  },
  onValidated: (result: ValidationResult): void => {
    if (result.type === 'solved') {
      messageNode.show('The puzzle is solved!');
    } else if (result.type === 'correct') {
      messageNode.show('No mistakes so far.');
    } else {
      const moves = result.movesUndone === 1 ? 'one move' : `${result.movesUndone} moves`;
      messageNode.show(
        `Found a mistake, so the puzzle couldn't be solved from there. Undid ${moves} to get back to the last point without mistakes (Redo brings ${result.movesUndone === 1 ? 'it' : 'them'} back).`,
      );
    }
  },
});

const editModeBarNode = new EditModeBarNode(viewContext);

const viewStyleBarNode = new ViewStyleBarNode(viewContext);

// Only shown when a newer version is available (it's only downloaded when tapped)
const offlineUpdateNode = new OfflineUpdateNode();

const displayedAnnotationProperty = new DynamicProperty(puzzleModelProperty, {
  derive: (puzzleModel: PuzzleModel | null): TReadOnlyProperty<TAnnotation | null> => {
    return puzzleModel ? puzzleModel.displayedAnnotationProperty : new TinyProperty(null);
  },
}) as TReadOnlyProperty<TAnnotation | null>;

const hintStatusNode = new HintStateNode(
  viewContext,
  hintStateProperty,
  () => {
    puzzleModelProperty.value?.onUserApplyHint();
    announce('Hint applied.');
  },
  () => {
    puzzleModelProperty.value?.onUserClearHint();
  },
  new DerivedProperty([displayedAnnotationProperty], (annotation) =>
    annotation?.type === 'Pattern' ? explainPatternAnnotation(annotation) : null,
  ),
);

const mainBox = new VBox({
  stretch: true,
  children: [
    new AlignBox(controlBarNode, {
      margin: controlBarMargin,
    }),
    new HBox({
      grow: 1,
      stretch: true,
      layoutOptions: {
        grow: 1,
      },
      children: [puzzleContainerNode, topologicalContainerNode],
    }),
    new AlignBox(offlineUpdateNode, {
      margin: controlBarMargin,
      visibleProperty: offlineUpdateNode.visibleProperty,
    }),
    new AlignBox(viewStyleBarNode, {
      margin: controlBarMargin,
      visibleProperty: showPuzzleStyleProperty,
    }),
    new AlignBox(editModeBarNode, {
      margin: controlBarMargin,
    }),
  ],
});
layoutBoundsProperty.lazyLink((bounds) => {
  mainBox.preferredWidth = bounds.width;
  mainBox.preferredHeight = bounds.height;
  mainBox.x = bounds.left;
  mainBox.y = bounds.top;
});
scene.addChild(mainBox);
scene.addChild(hintStatusNode);
scene.addChild(messageNode);
scene.addChild(glassPane);

ManualConstraint.create(scene, [controlBarNode, hintStatusNode], (controlBarProxy, hintTipProxy) => {
  hintTipProxy.centerTop = controlBarProxy.centerBottom.plusXY(0, 5);
});
ManualConstraint.create(scene, [controlBarNode, messageNode], (controlBarProxy, messageProxy) => {
  messageProxy.centerTop = controlBarProxy.centerBottom.plusXY(0, 5);
});

// Hints take the message's place
hintStateProperty.lazyLink((hintState) => {
  if (hintState !== HintState.DEFAULT) {
    messageNode.hide();
  }
});

display.initializeEvents();

// The page covers the whole screen (viewport-fit=cover), including under an iPhone's status bar and home indicator,
// where iOS draws over it (e.g. darkening the top edge in a home-screen app). Keep the controls inside the safe area:
// measured from the CSS safe-area insets, while the display (in the toolbar's background color) still fills the screen.
const safeAreaProbe = document.createElement('div');
safeAreaProbe.id = 'safe-area-probe';
Object.assign(safeAreaProbe.style, {
  position: 'fixed',
  top: '0',
  left: '0',
  width: '0',
  height: '0',
  visibility: 'hidden',
  pointerEvents: 'none',
  padding: 'env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)',
});
document.body.appendChild(safeAreaProbe);
const getSafeAreaInsets = () => {
  const style = window.getComputedStyle(safeAreaProbe);
  const inset = (value: string) => parseFloat(value) || 0;
  return {
    top: inset(style.paddingTop),
    right: inset(style.paddingRight),
    bottom: inset(style.paddingBottom),
    left: inset(style.paddingLeft),
  };
};

let resizePending = true;
const resize = () => {
  resizePending = false;

  const insets = getSafeAreaInsets();
  display.setWidthHeight(window.innerWidth, window.innerHeight);
  layoutBoundsProperty.value = new Bounds2(
    insets.left,
    insets.top,
    window.innerWidth - insets.right,
    window.innerHeight - insets.bottom,
  );

  if (platform.mobileSafari) {
    window.scrollTo(0, 0);
  }
};

const resizeListener = () => {
  resizePending = true;
};
window.addEventListener('resize', resizeListener);
window.addEventListener('orientationchange', resizeListener);
window.visualViewport && window.visualViewport.addEventListener('resize', resizeListener);
resize();

display.updateOnRequestAnimationFrame((dt) => {
  // Work around iOS Safari... just not really calling setTimeout. Fun times. Hook into the animation frame if it hasn't yet.
  workaroundResolveStep();

  if (resizePending) {
    resize();
  }

  mainBox.validateBounds();

  // TODO: use ViewContext step? or not.
  puzzleContainerNode.step(dt);
  topologicalContainerNode.step(dt);
  puzzleModelProperty.value?.step(dt);

  stepEmitter.emit(dt);
});

document.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey) {
    if (event.key === 'z') {
      if (event.shiftKey) {
        // meta-shift-z REDO
        puzzleModelProperty.value?.onUserRedo();
      } else {
        // meta-z UNDO
        puzzleModelProperty.value?.onUserUndo();
      }
    }
    if (event.key === 'y') {
      puzzleModelProperty.value?.onUserRedo();
    }
  } else if (['1', '2', '3', '4', '5', '6', '7', '8', '9'].includes(event.key)) {
    const index = Number.parseInt(event.key, 10) - 1;

    const enabledEditModes = EditMode.enumeration.values.filter((mode) => mode.isEnabledProperty.value);

    if (index < enabledEditModes.length) {
      tryToSetEditMode(enabledEditModes[index]);
    }
  } else if (event.key === 'Escape') {
    puzzleModelProperty.value?.onUserEscape();
  } else if (event.key === 'h') {
    puzzleModelProperty.value?.onUserHintKey();
  }
});

globalKeyStateTracker.keydownEmitter.addListener((keyboardEvent) => {
  if (keyboardEvent.key === 'e') {
    eraserEnabledProperty.value = true;
  }
});

globalKeyStateTracker.keyupEmitter.addListener((keyboardEvent) => {
  if (keyboardEvent.key === 'e') {
    eraserEnabledProperty.value = false;
  }
});

let wasSpacePressed = false;
globalKeyStateTracker.keyDownStateChangedEmitter.addListener(() => {
  const spacePressed = globalKeyStateTracker.isEnglishKeyDown('space');

  if (spacePressed !== wasSpacePressed) {
    wasSpacePressed = spacePressed;
    panDragModeProperty.value =
      panDragModeProperty.value === PanDragMode.PAN_ONLY ? PanDragMode.DRAG_ONLY : PanDragMode.PAN_ONLY;
  }
});

// Clean up old puzzle models
puzzleModelProperty.lazyLink((puzzleModel, oldPuzzleModel) => {
  if (oldPuzzleModel) {
    oldPuzzleModel.dispose();
  }
});
