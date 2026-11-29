import { controlBarMargin, currentTheme } from './Theme.ts';
import { UIRichText } from './UIRichText.ts';
import { ViewContext } from './ViewContext.ts';
import { announce } from './accessibility/announce.ts';

import { Bounds2 } from 'scenerystack/dot';
import { Node } from 'scenerystack/scenery';
import { Panel } from 'scenerystack/sun';

/**
 * A short message (e.g. the result of validating the puzzle), shown for a few seconds and announced to screen readers.
 */
export class MessageNode extends Node {
  private readonly text: UIRichText;
  private remainingTime = 0;

  public constructor(viewContext: ViewContext) {
    super({ visible: false, pickable: false });

    const xMargin = 10;
    this.text = new UIRichText('', { lineWrap: 400 });
    this.addChild(
      new Panel(this.text, {
        xMargin: xMargin,
        yMargin: 8,
        cornerRadius: 5,
        fill: currentTheme.uiBackgroundColorProperty,
        stroke: currentTheme.uiForegroundColorProperty,
      }),
    );

    // Fit narrow (phone) screens
    const layoutBoundsListener = (bounds: Bounds2) => {
      const width = Math.max(1, bounds.width - 2 * controlBarMargin);
      this.text.lineWrap = Math.max(150, Math.min(500, width - 2 * xMargin - 2));
      this.maxWidth = width;
    };
    viewContext.layoutBoundsProperty.link(layoutBoundsListener);
    this.disposeEmitter.addListener(() => viewContext.layoutBoundsProperty.unlink(layoutBoundsListener));

    const stepListener = (dt: number) => {
      if (this.visible) {
        this.remainingTime -= dt;
        if (this.remainingTime <= 0) {
          this.hide();
        }
      }
    };
    viewContext.stepEmitter.addListener(stepListener);
    this.disposeEmitter.addListener(() => viewContext.stepEmitter.removeListener(stepListener));
  }

  public show(message: string, duration = 5): void {
    this.text.string = message;
    this.remainingTime = duration;
    this.visible = true;
    announce(message);
  }

  public hide(): void {
    this.visible = false;
  }
}
