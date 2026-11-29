import { controlBarMargin, currentTheme } from './Theme.ts';
import { UIRichText } from './UIRichText.ts';
import { UIText } from './UIText.ts';
import { UITextPushButton } from './UITextPushButton.ts';
import { ViewContext } from './ViewContext.ts';
import { announce } from './accessibility/announce.ts';

import { DerivedProperty, TReadOnlyProperty } from 'scenerystack/axon';
import { Bounds2 } from 'scenerystack/dot';
import { HBox, Node, VBox } from 'scenerystack/scenery';
import { SpinningIndicatorNode } from 'scenerystack/scenery-phet';
import { Panel, PanelOptions } from 'scenerystack/sun';

import { PatternExplanation, patternExplanationToText } from '../model/pattern/explain/explainPatternAnnotation.ts';
import HintState from '../model/puzzle/HintState.ts';

const activeColor = currentTheme.uiForegroundColorProperty;
const inactiveColor = new DerivedProperty([currentTheme.uiForegroundColorProperty], (color) => color.withAlpha(0.15));

export class HintStateNode extends Node {
  public constructor(
    viewContext: ViewContext,
    hintStateProperty: TReadOnlyProperty<HintState>,
    applyHintCallback: () => void,
    clearHintCallback: () => void,
    // The explanation of the hint being shown, for pattern hints (other hints describe themselves on the puzzle)
    explanationProperty: TReadOnlyProperty<PatternExplanation | null>,
  ) {
    super({});

    const spinningIndicatorNode = new SpinningIndicatorNode({
      diameter: 20,
      activeColor: activeColor as any,
      inactiveColor: inactiveColor as any,
    });
    this.disposeEmitter.addListener(() => spinningIndicatorNode.dispose());

    const panelOptions: PanelOptions = {
      xMargin: 5,
      yMargin: 5,
      fill: currentTheme.uiBackgroundColorProperty,
      stroke: currentTheme.uiForegroundColorProperty,
    };

    const loadingNode = new Panel(
      new HBox({
        spacing: 10,
        children: [new Node({ children: [spinningIndicatorNode] }), new UIText('Loading Hint Solver...')],
      }),
      panelOptions,
    );

    const searchingNode = new HBox({
      spacing: 10,
      children: [
        new Panel(
          new HBox({
            spacing: 10,
            children: [new Node({ children: [spinningIndicatorNode] }), new UIText('Searching for Hint...')],
          }),
          panelOptions,
        ),
        new UITextPushButton('Cancel', {
          listener: clearHintCallback,
        }),
      ],
    });

    const explanationText = new UIRichText('', {
      lineWrap: 400,
      // Read by screen readers in full (including what the hint starts from, which the diagram shows visually)
      tagName: 'p',
    });
    const explanationXMargin = 10;
    const explanationPanel = new Panel(explanationText, {
      ...panelOptions,
      // Taps go through to the puzzle
      pickable: false,
      xMargin: explanationXMargin,
      yMargin: 8,
      cornerRadius: 5,
    });
    const explanationListener = (explanation: PatternExplanation | null) => {
      explanationPanel.visible = !!explanation;
      if (explanation) {
        // What changes is highlighted on the puzzle, so only why is shown (screen readers get all of it)
        explanationText.string = explanation.reasoning
          .map((text, i) => `${i === 0 ? '<b>Why:</b> ' : ''}${escapeHTML(text)}`)
          .join('<br>');
        explanationText.innerContent = patternExplanationToText(explanation);
      }
    };
    explanationProperty.link(explanationListener);
    this.disposeEmitter.addListener(() => explanationProperty.unlink(explanationListener));

    const foundNode = new VBox({
      spacing: 5,
      children: [
        new HBox({
          spacing: 10,
          children: [
            new UITextPushButton('Apply Hint', {
              listener: applyHintCallback,
            }),
            new UITextPushButton('Hide Hint', {
              listener: clearHintCallback,
            }),
          ],
        }),
        explanationPanel,
      ],
    });

    const notFoundNode = new Panel(new UIText('No Hint Found'), panelOptions);

    notFoundNode.pickable = false;

    const hintStateListener = (hintState: HintState) => {
      this.children = [
        ...(hintState === HintState.LOADING ? [loadingNode] : []),
        ...(hintState === HintState.SEARCHING ? [searchingNode] : []),
        ...(hintState === HintState.FOUND ? [foundNode] : []),
        ...(hintState === HintState.NOT_FOUND ? [notFoundNode] : []),
      ];

      // The hint itself is announced when it's shown on the puzzle
      if (hintState === HintState.LOADING) {
        announce('Loading hint solver.');
      } else if (hintState === HintState.SEARCHING) {
        announce('Searching for a hint.');
      } else if (hintState === HintState.NOT_FOUND) {
        announce('No hint found.');
      }
    };
    hintStateProperty.link(hintStateListener);
    this.disposeEmitter.addListener(() => hintStateProperty.unlink(hintStateListener));

    // Fit the hint controls and text to narrow (phone) screens
    const layoutBoundsListener = (bounds: Bounds2) => {
      const width = Math.max(1, bounds.width - 2 * controlBarMargin);
      explanationText.lineWrap = Math.max(150, Math.min(600, width - 2 * explanationXMargin - 2));
      this.maxWidth = width;
    };
    viewContext.layoutBoundsProperty.link(layoutBoundsListener);
    this.disposeEmitter.addListener(() => viewContext.layoutBoundsProperty.unlink(layoutBoundsListener));

    const stepListener = (dt: number) => {
      spinningIndicatorNode.step(dt);
    };
    viewContext.stepEmitter.addListener(stepListener);
    this.disposeEmitter.addListener(() => viewContext.stepEmitter.removeListener(stepListener));
  }
}

const escapeHTML = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
