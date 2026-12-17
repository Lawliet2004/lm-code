import type { ProjectView } from './ProjectViewMenu';
import { ThinkingIndicator } from './ActivityIndicator';
import './SessionRunIndicator.css';

export function SessionRunIndicator({ style }: { style: ProjectView['Running Indicator'] }) {
  if (style === 'Off') return null;
  if (style === 'Match Chat') {
    return <span className="session-run-indicator session-run-chat" data-running-indicator="chat" aria-hidden="true">
      <ThinkingIndicator />
    </span>;
  }
  if (style === 'Orbit') {
    return (
      <svg className="session-run-indicator session-run-orbit" data-running-indicator="orbit"
        viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <circle cx="8" cy="8" r="1.45" opacity=".6" />
        <g className="orbit-satellites">
          {[0, 90, 180, 270].map(angle => (
            <g key={angle} transform={`rotate(${angle} 8 8)`}>
              <circle cx="8" cy="8" r="1.45" />
            </g>
          ))}
        </g>
      </svg>
    );
  }
  if (style === 'Four Dots') {
    return (
      <span className="session-run-indicator session-run-dots" data-running-indicator="four-dots" aria-hidden="true">
        <i /><i /><i /><i />
      </span>
    );
  }
  return (
    <svg className="session-run-indicator session-run-spinner" data-running-indicator="spinner"
      viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <circle cx="8" cy="8" r="6" opacity=".16" />
      <circle cx="8" cy="8" r="6" strokeLinecap="round" strokeDasharray="14 24" />
    </svg>
  );
}
