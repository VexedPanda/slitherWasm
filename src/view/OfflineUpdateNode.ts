import { UITextPushButton } from './UITextPushButton.ts';

import { DerivedProperty } from 'scenerystack/axon';

import { OfflineUpdateStatus, applyOfflineUpdate, offlineUpdateStatus } from '../offline/registerServiceWorker.ts';

const formatBytes = (bytes: number): string =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const getLabel = (status: OfflineUpdateStatus): string => {
  switch (status.status) {
    case 'available':
      return `Update available (${formatBytes(status.bytes)})`;
    case 'downloading':
      return status.bytes ? `Updating... ${Math.floor((100 * status.done) / status.bytes)}%` : 'Updating...';
    case 'error':
      return 'Update failed, tap to retry';
    case 'ready':
      return 'Updated, reloading...';
    default:
      return '';
  }
};

// Offers a newer build of the app (see src/offline/registerServiceWorker.ts), only visible when there is one. Updates
// are downloaded only when this is tapped, since that may be over cellular data.
export class OfflineUpdateNode extends UITextPushButton {
  public constructor() {
    const labelProperty = new DerivedProperty([offlineUpdateStatus], getLabel);
    super(labelProperty, {
      accessibleName: labelProperty,
      listener: applyOfflineUpdate,
      visibleProperty: new DerivedProperty([offlineUpdateStatus], (status) => status.status !== 'none'),
      enabledProperty: new DerivedProperty(
        [offlineUpdateStatus],
        (status) => status.status === 'available' || status.status === 'error',
      ),
      touchAreaXDilation: 5,
      touchAreaYDilation: 5,
    });
  }
}
