import { lazy } from 'react';

/** One lazy component for both places a browser tab is shown. Once loaded, a tab
 * moves between the panel and the floating preview without a loading note. */
export const BrowserPanel = lazy(() => import('./BrowserPanel').then(m => ({ default: m.BrowserPanel })));
