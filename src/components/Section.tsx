import { Component, Suspense, type ErrorInfo, type ReactNode } from 'react';
import { reportProblem } from '../lib/problems';
import './Section.css';

interface Props {
  name: string; children: ReactNode;
  /** Changes when something else is shown. What was there stays until the next one is ready. */
  shows?: string;
}

/** One settings page or panel tab. It opens with a short note while its code
 * loads, and keeps a render error to itself: without this, a single broken
 * page would replace the whole window, including a chat that is still running.
 * Give it a `key` per page or tab so moving to another one starts clean, or
 * `shows` when the way there is a deferred value. */
export function Section({ name, shows, children }: Props) {
  return <SectionBoundary name={name}>
    <Suspense fallback={<p className="section-loading" role="status">Opening {name}…</p>}>
      <SectionBoundary key={shows} name={name}>{children}</SectionBoundary>
    </Suspense>
  </SectionBoundary>;
}

class SectionBoundary extends Component<Props, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`${this.props.name} render error:`, error, info.componentStack);
    reportProblem(this.props.name, error, info.componentStack ?? '');
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return <div className="section-failure" role="alert">
      <h2>{this.props.name} could not be shown</h2>
      <p>The rest of LM Code still works, and running threads continue.</p>
      <pre>{error.message || 'Unknown error'}</pre>
      <button type="button" className="secondary" onClick={() => this.setState({ error: null })}>Try again</button>
    </div>;
  }
}
