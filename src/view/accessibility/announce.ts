/**
 * Announces text to screen readers through a visually hidden ARIA live region (e.g. hints and their status, which are
 * otherwise only drawn on the canvas).
 */
let liveRegion: HTMLElement | null = null;
let pendingTimeout: ReturnType<typeof setTimeout> | null = null;

const getLiveRegion = (): HTMLElement => {
  if (!liveRegion) {
    liveRegion = document.createElement('div');
    liveRegion.id = 'slither-announcements';
    liveRegion.setAttribute('role', 'status');
    liveRegion.setAttribute('aria-live', 'polite');
    liveRegion.setAttribute('aria-atomic', 'true');
    // Visually hidden, but still read by screen readers
    Object.assign(liveRegion.style, {
      position: 'absolute',
      width: '1px',
      height: '1px',
      margin: '-1px',
      padding: '0',
      overflow: 'hidden',
      clip: 'rect(0 0 0 0)',
      whiteSpace: 'nowrap',
      border: '0',
    });
    document.body.appendChild(liveRegion);
  }
  return liveRegion;
};

export const announce = (text: string): void => {
  const region = getLiveRegion();

  // Clear first, so repeating the same text is announced again
  region.textContent = '';
  if (pendingTimeout) {
    clearTimeout(pendingTimeout);
  }
  pendingTimeout = setTimeout(() => {
    pendingTimeout = null;
    region.textContent = text;
  }, 100);
};
