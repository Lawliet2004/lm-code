import { Component, type ErrorInfo, type ReactNode } from 'react';
import { reportProblem } from '../lib/problems';

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Unhandled application render error:', error, info.componentStack);
    reportProblem('The window', error, info.componentStack ?? '');
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="app-fatal-error" role="alert">
        <div className="app-fatal-card">
          <h1>Something went wrong</h1>
          <p>
            LM Code encountered an unexpected interface error. Your saved threads and settings
            remain on this device.
          </p>
          <pre>{this.state.error.message || 'Unknown error'}</pre>
          <div className="app-fatal-actions">
            <button
              type="button"
              className="primary"
              onClick={() => this.setState({ error: null })}
            >
              Try again
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => window.location.reload()}
            >
              Reload window
            </button>
          </div>
        </div>
      </div>
    );
  }
}
