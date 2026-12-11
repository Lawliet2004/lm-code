// Strictly lazy-loaded Excalidraw freeform whiteboard editor with self-hosted
// offline font assets under /excalidraw-assets/ (zero CDN requests, Tauri CSP safe).

import { useEffect, useRef, useState, type ComponentType } from 'react';
import type { SketchArtifact } from '../artifacts/schema';
import { useKnowledgeTheme } from '../theme';

// Ensure Excalidraw loads bundled fonts locally rather than from an external CDN.
if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).EXCALIDRAW_ASSET_PATH = '/excalidraw-assets/';
}

export interface ExcalidrawArtifactProps {
  artifact: SketchArtifact;
  expanded?: boolean;
  onUpdateArtifact?: (next: SketchArtifact) => void;
}

export function ExcalidrawArtifact({
  artifact,
  expanded = false,
  onUpdateArtifact,
}: ExcalidrawArtifactProps) {
  const palette = useKnowledgeTheme();
  const [ExcalidrawComp, setExcalidrawComp] = useState<ComponentType<Record<string, unknown>> | null>(
    null,
  );
  const [loadError, setLoadError] = useState('');
  const sceneApiRef = useRef<{ updateScene?: (scene: Record<string, unknown>) => void } | null>(null);
  const changeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastSignatureRef = useRef('');

  useEffect(() => () => clearTimeout(changeTimerRef.current), []);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      import('@excalidraw/excalidraw'),
      import('@excalidraw/excalidraw/index.css'),
    ])
      .then(([mod]) => {
        if (!cancelled) {
          setExcalidrawComp(() => mod.Excalidraw as unknown as ComponentType<Record<string, unknown>>);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Excalidraw whiteboard failed to load.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const api = sceneApiRef.current;
    if (!api?.updateScene) return;
    // Excalidraw dark mode applies CSS invert(93%), so default canvas color stays light-space.
    const nextBg =
      typeof artifact.appState?.viewBackgroundColor === 'string'
        ? artifact.appState.viewBackgroundColor
        : palette.dark
          ? '#ffffff'
          : palette.surface;
    api.updateScene({
      appState: {
        theme: palette.dark ? 'dark' : 'light',
        viewBackgroundColor: nextBg,
      },
    });
  }, [palette.dark, palette.surface, artifact.appState?.viewBackgroundColor]);

  if (loadError) {
    return (
      <div className="kw-engine-error" role="alert">
        <p>{loadError}</p>
      </div>
    );
  }

  if (!ExcalidrawComp) {
    return (
      <div className="kw-loading-box" role="status">
        Loading freeform whiteboard…
      </div>
    );
  }

  const initialBg =
    typeof artifact.appState?.viewBackgroundColor === 'string'
      ? artifact.appState.viewBackgroundColor
      : palette.dark
        ? '#ffffff'
        : palette.surface;

  return (
    <div
      className={`kw-excalidraw-canvas ${expanded ? 'is-expanded' : ''}`}
      aria-label={`Freeform sketch: ${artifact.title}`}
    >
      <ExcalidrawComp
        theme={palette.dark ? 'dark' : 'light'}
        excalidrawAPI={(api: { updateScene?: (scene: Record<string, unknown>) => void }) => {
          sceneApiRef.current = api;
        }}
        initialData={{
          elements: artifact.elements,
          appState: {
            viewBackgroundColor: initialBg,
            ...(artifact.appState ?? {}),
          },
        }}
        onChange={(elements: readonly Record<string, unknown>[]) => {
          if (!onUpdateArtifact) return;
          const sig = `${elements.length}:${elements.map((e) => `${String(e.id ?? '')}@${String(e.version ?? '')}`).join(',')}`;
          if (sig === lastSignatureRef.current) return;
          lastSignatureRef.current = sig;
          clearTimeout(changeTimerRef.current);
          changeTimerRef.current = setTimeout(() => {
            onUpdateArtifact({
              ...artifact,
              elements: elements.slice(0, 300).map((el) => ({ ...el })),
            });
          }, 240);
        }}
        UIOptions={{
          canvasActions: {
            loadScene: false,
            export: { saveFileToDisk: true },
          },
        }}
      />
    </div>
  );
}

export default ExcalidrawArtifact;
