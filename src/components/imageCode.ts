import { onDemand } from '../lib/onDemand';

/** The picture viewer with its editor. Nobody needs it to start. */
export const imageCode = onDemand(() => import('./ImageLightbox'));
export const ImagePreviewDialog = imageCode.component('ImagePreviewDialog');
