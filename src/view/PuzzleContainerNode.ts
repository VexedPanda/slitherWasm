import PuzzleModelNode from './PuzzleModelNode.ts';
import TopologicalPuzzleNode from './TopologicalPuzzleNode.ts';
import { TPuzzleStyle } from './puzzle/TPuzzleStyle.ts';
import { hookPuzzleBackgroundListeners } from './puzzle/hookPuzzleBackgroundListeners.ts';
import { currentPuzzleStyle } from './puzzle/puzzleStyles.ts';
import { PuzzleView, getPuzzleViewIdentifier, loadPuzzleView, savePuzzleView } from './savedPuzzleView.ts';

import { Multilink, TReadOnlyProperty } from 'scenerystack/axon';
import { Bounds2, Matrix3, Vector2 } from 'scenerystack/dot';
import { Shape } from 'scenerystack/kite';
import { optionize } from 'scenerystack/phet-core';
import {
  AnimatedPanZoomListener,
  LinearGradient,
  Node,
  NodeOptions,
  RadialGradient,
  Rectangle,
  Sizable,
  SizableOptions,
} from 'scenerystack/scenery';

import { TBoard } from '../model/board/core/TBoard.ts';
import { showLayoutTestProperty } from '../model/board/layout/layout.ts';
import { isFaceColorOutsideAvailableEditModeProperty } from '../model/puzzle/EditMode.ts';
import PuzzleModel from '../model/puzzle/PuzzleModel.ts';

type SelfOptions = {
  topological?: boolean;
};

type ParentOptions = SizableOptions & NodeOptions;

export type PuzzleContainerNodeOptions = SelfOptions & ParentOptions;

const PUZZLE_PADDING = 20;

// By default, zoom in so the play area shows half of (the puzzle's height + this many cells) vertically
const DEFAULT_ZOOM_EXTRA_CELLS = 6;

// The size of a cell (average distance between neighbouring cell centers), and the puzzle's height in cells
const getBoardCellMetrics = (board: TBoard): { cellSize: number; heightInCells: number } => {
  let total = 0;
  let count = 0;
  for (const edge of board.edges) {
    if (edge.forwardFace && edge.reversedFace) {
      total += edge.forwardFace.viewCoordinates.distance(edge.reversedFace.viewCoordinates);
      count++;
    }
  }
  const cellSize = count ? total / count : 1;

  const ys = board.vertices.map((vertex) => vertex.viewCoordinates.y);
  const height = ys.length ? Math.max(...ys) - Math.min(...ys) : 0;

  return { cellSize: cellSize, heightInCells: height / cellSize };
};

class PuzzlePanZoomListener extends AnimatedPanZoomListener {
  // Immediately (without animating) scales the target, and moves its local point to a point in its parent's coordinate
  // frame (as closely as the scale limits and pan bounds allow)
  public jumpTo(scale: number, localPoint: Vector2, parentPoint: Vector2): void {
    this.matrixProperty.value = Matrix3.translationFromVector(parentPoint)
      .timesMatrix(Matrix3.scaling(this.limitScale(scale)))
      .timesMatrix(Matrix3.translationFromVector(localPoint.negated()));
    this.correctReposition();

    // Private in the type declarations, but needed so the animation doesn't pull us back to the previous scale
    (this as unknown as { stopInProgressAnimation(): void }).stopInProgressAnimation();
  }
}

export default class PuzzleContainerNode extends Sizable(Node) {
  private backgroundRect: Rectangle;
  private facePressRect: Rectangle;
  private rectangularGradientRect: Rectangle;
  private circularGradientRect: Rectangle;
  private puzzleWrapper: Node;
  private puzzleNode: PuzzleModelNode | null = null;
  private zoomListener: PuzzlePanZoomListener;

  // Where the user has zoomed/scrolled to, or null if they haven't changed it from the default zoom
  private view: PuzzleView | null = null;
  private isViewSaved = true;
  private readonly persistView: boolean;

  // The transform and play area size from the last time we applied the view (or default zoom). null if we need to apply
  // it (e.g. a new puzzle).
  private appliedMatrix: Matrix3 | null = null;
  private appliedSize: Vector2 | null = null;

  // Whether we're changing the transform (instead of the user)
  private isAdjustingTransform = false;

  public constructor(
    public readonly puzzleModelProperty: TReadOnlyProperty<PuzzleModel | null>,
    public readonly style: TPuzzleStyle = currentPuzzleStyle,
    providedOptions?: PuzzleContainerNodeOptions,
  ) {
    const options = optionize<PuzzleContainerNodeOptions, SelfOptions, ParentOptions>()(
      {
        topological: false,
      },
      providedOptions,
    );

    // TODO: isolate out these options
    super(options);

    // The topological view is only for testing, and would overwrite the main one
    this.persistView = !options.topological;

    this.backgroundRect = new Rectangle({
      fill: style.theme.playAreaBackgroundColorProperty,
      pickable: true,
    });

    // Invisible rectangle for face press events
    this.facePressRect = new Rectangle({
      fill: null,
      pickableProperty: isFaceColorOutsideAvailableEditModeProperty,
    });

    // TODO: adjust pickable based on edit mode

    hookPuzzleBackgroundListeners(
      this.facePressRect,
      (button) => {
        puzzleModelProperty.value?.onUserFacePress(null, button);
      },
      (event) => {
        this.puzzleNode?.puzzleNode.onFaceBackgroundDragStart(event);
      },
    );

    this.rectangularGradientRect = new Rectangle({
      pickable: false,
    });
    this.circularGradientRect = new Rectangle({
      pickable: false,
    });

    this.puzzleWrapper = new Node({
      children: [this.backgroundRect, this.facePressRect, this.rectangularGradientRect, this.circularGradientRect],
    });
    this.zoomListener = new PuzzlePanZoomListener(this.puzzleWrapper, {
      maxScale: 10,
    });
    this.zoomListener.matrixProperty.lazyLink(() => this.onTransformChanged());
    // display.addInputListener( this.zoomListener );
    this.addInputListener(this.zoomListener);

    this.addChild(this.puzzleWrapper);

    const layoutListener = this.updateLayout.bind(this);
    this.localPreferredWidthProperty.lazyLink(layoutListener);
    this.localPreferredHeightProperty.lazyLink(layoutListener);

    if (options.topological) {
      // TODO: layout still not working great?
      this.puzzleWrapper.localBoundsProperty.lazyLink(layoutListener);
    }

    // TODO: generalize this just as a container node, without this specialization for creating the type?
    Multilink.multilink(
      [
        puzzleModelProperty,
        showLayoutTestProperty, // TODO: rename?
      ],
      (puzzleModel, showLayout) => {
        if (this.puzzleNode) {
          this.puzzleNode.dispose();
          this.puzzleNode = null;
        }

        if (puzzleModel) {
          if (options.topological) {
            if (showLayout) {
              // TODO: omg this hackery! We are... relying on STRUCTURAL typing of these two types to be equivalent?
              this.puzzleNode = new TopologicalPuzzleNode(puzzleModel);
            }
          } else {
            this.puzzleNode = new PuzzleModelNode(puzzleModel, {
              focusNodeCallback: (node: Node) => {
                this.zoomListener.panToNode(node, true);
              },
            });
          }

          if (this.puzzleNode) {
            // Update before children, so we don't mess with layout
            this.updatePuzzleNodeLayout(this.puzzleNode);
            this.puzzleWrapper.children = [
              this.backgroundRect,
              this.facePressRect,
              this.rectangularGradientRect,
              this.circularGradientRect,
              this.puzzleNode,
            ];
          }
        }

        this.isAdjustingTransform = true;
        this.zoomListener.resetTransform();
        this.isAdjustingTransform = false;

        this.view = puzzleModel && this.persistView ? loadPuzzleView(getPuzzleViewIdentifier(puzzleModel)) : null;
        this.isViewSaved = true;
        this.appliedMatrix = null;
        this.appliedSize = null;

        this.updateLayout();
      },
    );
  }

  public step(dt: number): void {
    this.zoomListener.step(2 * dt);

    // At most once per frame. Not delayed further, since the app can be closed at any time.
    if (!this.isViewSaved && this.view && this.puzzleNode) {
      this.isViewSaved = true;
      savePuzzleView(getPuzzleViewIdentifier(this.puzzleNode.puzzleModel), this.view);
    }
  }

  private onTransformChanged(): void {
    // A press without any movement also sets the (same) transform
    if (
      this.isAdjustingTransform ||
      !this.puzzleNode ||
      !this.appliedMatrix ||
      !this.appliedSize ||
      this.appliedMatrix.equalsEpsilon(this.puzzleWrapper.matrix, 1e-8)
    ) {
      return;
    }

    this.appliedMatrix = this.puzzleWrapper.matrix.copy();
    const matrix = this.puzzleWrapper.matrix.timesMatrix(this.puzzleNode.matrix);
    this.view = {
      center: matrix.inverted().timesVector2(this.appliedSize.timesScalar(0.5)),
      scale: matrix.getScaleVector().y,
    };
    this.isViewSaved = !this.persistView;
  }

  private updateLayout(): void {
    this.isAdjustingTransform = true;
    this.layoutContents();
    this.isAdjustingTransform = false;
  }

  private layoutContents(): void {
    const width = this.localPreferredWidth;
    const height = this.localPreferredHeight;

    if (width !== null) {
      this.backgroundRect.rectWidth = width;
      this.facePressRect.rectWidth = width;
      this.rectangularGradientRect.rectWidth = width;
      this.circularGradientRect.rectWidth = width;
    }
    if (height !== null) {
      this.backgroundRect.rectHeight = height;
      this.facePressRect.rectHeight = height;
      this.rectangularGradientRect.rectHeight = height;
      this.circularGradientRect.rectHeight = height;
    }

    if (this.puzzleNode) {
      this.updatePuzzleNodeLayout(this.puzzleNode);
    }

    if (width !== null && height !== null && width > 0 && height > 0) {
      const bounds = new Bounds2(0, 0, width, height);

      const center = bounds.center;
      const distanceToCorner = center.getMagnitude();

      this.rectangularGradientRect.fill = new LinearGradient(0, 0, 0, height)
        .addColorStop(0, this.style.theme.playAreaLinearTopColorProperty)
        .addColorStop(0.5, this.style.theme.playAreaLinearMiddleColorProperty)
        .addColorStop(1, this.style.theme.playAreaLinearBottomColorProperty);

      this.circularGradientRect.fill = new RadialGradient(center.x, center.y, distanceToCorner, center.x, center.y, 0)
        .addColorStop(0, this.style.theme.playAreaRadialOutsideColorProperty)
        .addColorStop(1, this.style.theme.playAreaRadialInsideColorProperty);

      this.clipArea = Shape.bounds(bounds);

      // zoomListener.setTargetScale( scale );
      // TODO: we're getting weird oscillation with this, but figure it out
      // this.zoomListener.setTargetBounds( this.puzzleNode ? this.puzzleNode.bounds : bounds );
      this.zoomListener.setTargetBounds(bounds);
      this.zoomListener.setPanBounds(bounds);

      this.applyView(width, height);
    } else {
      const workaroundBounds = new Bounds2(0, 0, 5, 5);
      this.zoomListener.setTargetBounds(workaroundBounds);
      this.zoomListener.setPanBounds(workaroundBounds);
    }
  }

  // Shows what the user was last looking at (at the same size), or the default zoom if they haven't changed it
  private applyView(width: number, height: number): void {
    if (!this.puzzleNode || !this.puzzleNode.bounds.isValid() || this.puzzleNode.bounds.height <= 0) {
      return;
    }

    const size = new Vector2(width, height);
    if (this.view && this.appliedSize?.equals(size)) {
      // Already applied, don't interrupt the user
      return;
    }

    const scale = this.view ? this.view.scale / this.puzzleNode.getScaleVector().y : this.getDefaultZoom(height);
    if (scale === null) {
      return;
    }

    const viewCenter = size.timesScalar(0.5);
    const center = this.view ? this.puzzleNode.matrix.timesVector2(this.view.center) : viewCenter;
    this.zoomListener.jumpTo(scale, center, viewCenter);
    this.appliedMatrix = this.puzzleWrapper.matrix.copy();
    this.appliedSize = size;
  }

  private getDefaultZoom(height: number): number | null {
    if (!this.puzzleNode) {
      return null;
    }

    const usableHeight = height - PUZZLE_PADDING * 2;
    if (usableHeight <= 0) {
      return null;
    }

    // Show half of (the puzzle's height + a few cells), but never zoom out past the whole puzzle
    const { cellSize, heightInCells } = getBoardCellMetrics(this.puzzleNode.puzzleModel.puzzle.board);
    const visibleHeight = ((heightInCells + DEFAULT_ZOOM_EXTRA_CELLS) / 2) * cellSize;
    // The puzzle's scale when not zoomed (it's scaled to fit the play area)
    const unzoomedScale = this.puzzleNode.getScaleVector().y;
    return Math.max(1, usableHeight / (visibleHeight * unzoomedScale));
  }

  private updatePuzzleNodeLayout(puzzleNode: PuzzleModelNode): void {
    const width = this.localPreferredWidth;
    const height = this.localPreferredHeight;

    if (width !== null && height !== null && width > 0 && height > 0) {
      const availableWidth = width - PUZZLE_PADDING * 2;
      const availableHeight = height - PUZZLE_PADDING * 2;

      if (puzzleNode.localBounds.isValid()) {
        const puzzleWidth = puzzleNode.localBounds.width;
        const puzzleHeight = puzzleNode.localBounds.height;

        const scale = Math.min(availableWidth / puzzleWidth, availableHeight / puzzleHeight);

        puzzleNode.setScaleMagnitude(scale);
        puzzleNode.center = new Vector2(width / 2, height / 2);
      }
    }
  }
}
