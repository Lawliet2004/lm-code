import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../src/tokens.css';
import './console.css';
import { ErrorBoundary } from '../../../src/components/ErrorBoundary';
import { Console } from './Console';
import { applyTheme } from './theme';

applyTheme();
createRoot(document.getElementById('root')!).render(<StrictMode><ErrorBoundary><Console /></ErrorBoundary></StrictMode>);
