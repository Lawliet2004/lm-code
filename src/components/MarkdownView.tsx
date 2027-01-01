import { createContext, useContext, Fragment, Children, isValidElement, lazy, memo, Suspense, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { PanelRight } from 'lucide-react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import type { PluggableList } from 'unified';
import remarkGfm from 'remark-gfm';
import { citationPlugin } from '../lib/sources';
import { MarkdownBlockBuffer } from '../lib/markdownBlocks';
import { settleMarkdown } from '../lib/liveMarkdown';
import { mathMarkdown } from '../lib/mathMarkdown';
import { parseFileHref, parseInlineFileMention, resolveKnownFile } from '../lib/fileLinks';
import { classifyExternalLink, isPlainPrimaryClick } from '../lib/sidebarLinks';
import { nativeAvailable } from '../lib/api';
import { loadAppearance, watchAppearance } from '../lib/appearance';
import { localMediaPath } from '../lib/media';
import { useSidebarRouter, type SidebarOpenLinkOptions } from '../lib/sidebarContext';
import { CodeBlock } from './CodeBlock';
import { FileTypeIcon } from './FileTypeIcon';
import { ImageLightbox } from './ImageLightbox';
import { isKnowledgeFence } from '../knowledge/artifacts/fence';

// The OpenUI runtime (~300 kB) only downloads when a message actually
// contains an ```openui block; until then the plain code block shows.
const GenUiBlock = lazy(() => import('./GenUiBlock').then(module => ({ default: module.GenUiBlock })));
// inline visual engines (Mermaid, ECharts, React Flow, Excalidraw,
// quizzes, flashcards, simulations, templates) lazy-load only when rendered.
const KnowledgeArtifactBlock = lazy(() => import('../knowledge/components/KnowledgeArtifactBlock'));

const MarkdownCode = memo(function MarkdownCode({ code, language, streaming, onOpenCanvas, onOpenSidebar }: {
  code: string;
  language: string;
  streaming: boolean;
  onOpenCanvas?: (code: string, language: string) => void;
  onOpenSidebar?: (code: string, language: string) => void;
}) {
  const action = onOpenCanvas
    ? <button type="button" className="code-block-copy-btn" onClick={() => onOpenCanvas(code, language)} aria-label="Open in canvas" title="Open in right sidebar"><PanelRight size={12} /><span>Canvas</span></button>
    : onOpenSidebar
      ? <button type="button" className="code-block-copy-btn" onClick={() => onOpenSidebar(code, language)} aria-label="Open in sidebar" title="Open in right sidebar"><PanelRight size={12} /><span>Sidebar</span></button>
      : undefined;
  return <CodeBlock code={code} language={language} streaming={streaming} actions={action} />;
});

export interface MarkdownViewProps {
  content: string;
  /** Assistant messages may render interactive blocks (OpenUI, Canvas). */
  assistant?: boolean;
  /** True while content may still be growing. */
  streaming?: boolean;
  /** Serialized citation map: citation id -> URL. */
  sourceLinks?: string;
  onSendPrompt?: (text: string) => void;
  onOpenCanvas?: (code: string, language: string) => void;
  /** Open a workspace file in the right-side inspector/editor panel. */
  onOpenFile?: (path: string, line?: number) => void;
  /** Open an external http(s) link, PR, or issue in the right-side browser panel. */
  onOpenLink?: (url: string, options?: SidebarOpenLinkOptions) => void;
  /** Open a code block directly in the right sidebar. */
  onOpenCodeSidebar?: (code: string, language: string) => void;
  /** Active workspace root used to resolve absolute file:// links to relative paths. */
  workspacePath?: string;
  /** Known workspace-relative files from tool calls in the conversation/turn. */
  knownFiles?: ReadonlyMap<string, string>;
  /** Visual answers only permit links already grounded in their evidence. */
  allowedLinkUrls?: readonly string[];
  allowImages?: boolean;
  /** Optional ownership metadata for persisting interactive artifact state. */
  conversationId?: string;
  messageId?: string;
  /** Enable inline visuals (Mermaid, ECharts, Flow, Quiz, Flashcards, Templates, Simulations). Defaults to `assistant`. */
  allowKnowledgeArtifacts?: boolean;
  /** Keep plain markdown presentation for OpenUI while preserving other assistant affordances (Canvas, Knowledge blocks). */
  suppressOpenUi?: boolean;
}

// Component identities are module-stable, including the live → complete transition.
interface MarkdownRenderContext extends Omit<MarkdownViewProps, 'content'> {
  getHeadingTitle?: (code: string) => string | undefined;
}

const MarkdownContext = createContext<MarkdownRenderContext>({});
const InsideLinkContext = createContext(false);

const WorkspaceMedia = lazy(() => import('./media/WorkspaceMedia').then(m => ({ default: m.WorkspaceMedia })));

function markdownUrlTransform(url: string): string {
  if (/^file:\/\//i.test(url.trim())) return url.trim();
  return defaultUrlTransform(url);
}

const EMPTY_HEADING_MAP = new Map<string, string>();

function extractHeadingTitles(markdown: string): Map<string, string> {
  if (!markdown.includes('```mermaid') && !markdown.includes('```lmcode-')) {
    return EMPTY_HEADING_MAP;
  }
  const map = new Map<string, string>();
  const re = /(?:^|\n)#{1,4}\s+([^\n#]+)\n+(?:[^\n]*\n){0,1}```(?:mermaid|lmcode-\S+)\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(markdown)) !== null) {
    const heading = match[1].trim().replace(/[*_`]+/g, '');
    const body = match[2].replace(/\n$/, '');
    if (heading && body && !map.has(body)) {
      map.set(body, heading);
    }
  }
  return map;
}
const MARKDOWN_COMPONENTS: Components = {
  a: function Link({ children, href }) {
    const { allowedLinkUrls, onOpenFile, onOpenLink, workspacePath, knownFiles } = useContext(MarkdownContext);
    const sidebar = useSidebarRouter();
    const effectiveOpenFile = onOpenFile ?? sidebar?.openFile;
    const effectiveWorkspace = workspacePath ?? sidebar?.workspacePath;
    const effectiveOpenLink = onOpenLink ?? sidebar?.openLink;
    if (!href) return <span>{children}</span>;
    if (effectiveOpenFile && !allowedLinkUrls) {
      const parsed = parseFileHref(href, effectiveWorkspace);
      if (parsed) {
        const resolved = resolveKnownFile(parsed.path, knownFiles);
        const title = parsed.line
          ? parsed.endLine
            ? `${resolved}:${parsed.line}-${parsed.endLine}`
            : `${resolved}:${parsed.line}`
          : resolved;
        return (
          <InsideLinkContext.Provider value={true}>
            <button
              type="button"
              className="file-ref-link"
              title={`Open ${title}`}
              onClick={() => effectiveOpenFile(resolved, parsed.line)}
            >
              <FileTypeIcon path={resolved} size={14} className="file-ref-icon" />
              <span className="file-ref-name">{children}</span>
            </button>
          </InsideLinkContext.Provider>
        );
      }
    }
    if (/^file:\/\//i.test(href) || (allowedLinkUrls && !allowedLinkUrls.includes(href))) {
      return <span>{children}</span>;
    }
    const classified = classifyExternalLink(href);
    return (
      <InsideLinkContext.Provider value={true}>
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={effectiveOpenLink && classified ? event => {
            if (!isPlainPrimaryClick(event)) return;
            event.preventDefault();
            effectiveOpenLink(classified.url, { title: classified.title, linkKind: classified.kind });
          } : undefined}
        >
          {children}
        </a>
      </InsideLinkContext.Provider>
    );
  },
  img: function Image({ src, alt }) {
    const { allowImages, assistant, onOpenFile, workspacePath } = useContext(MarkdownContext);
    const sidebar = useSidebarRouter();
    const root = workspacePath ?? sidebar?.workspacePath;
    if (!allowImages) return <span>{alt || 'Image reference'}</span>;
    const path = assistant && root && nativeAvailable ? localMediaPath(src) : null;
    return path && root
      ? <Suspense fallback={<span>{alt || path}</span>}><WorkspaceMedia root={root} path={path} alt={alt} onOpenFile={onOpenFile ?? sidebar?.openFile} /></Suspense>
      : <ImageLightbox src={src} alt={alt} />;
  },
  table: ({ children }) => <div className="markdown-table-scroll" role="region" aria-label="Table" tabIndex={0}><table>{children}</table></div>,
  pre: function Fence({ children }) {
    const { assistant, allowKnowledgeArtifacts, suppressOpenUi, streaming, getHeadingTitle, onSendPrompt, onOpenCanvas, onOpenCodeSidebar, conversationId, messageId } = useContext(MarkdownContext);
    const sidebar = useSidebarRouter();
    const openCodeSidebar = onOpenCodeSidebar ?? (sidebar ? (snippet: string, lang: string) => {
      const label = lang ? `${lang} snippet` : 'Code snippet';
      sidebar.openDocument({ kind: 'document', title: label, content: snippet, language: lang || null });
    } : undefined);
    const child = Children.toArray(children)[0];
    if (isValidElement<{ className?: string; children?: ReactNode }>(child)) {
      const language = /language-(\S+)/.exec(child.props.className || '')?.[1] ?? '';
      const code = String(child.props.children ?? '').replace(/\n$/, '');
      if (assistant && !streaming && !suppressOpenUi && (language === 'openui' || language === 'openui-lang')) {
        return (
          <Suspense fallback={<div className="genui-block"><div className="genui-block-header"><span>Generative UI</span></div><p className="genui-block-note">Rendering UI…</p></div>}>
            <GenUiBlock code={code} streaming={streaming} onFollowUp={onSendPrompt} onOpenCanvas={onOpenCanvas ? () => onOpenCanvas(code, language) : undefined} />
          </Suspense>
        );
      }
      if ((allowKnowledgeArtifacts ?? assistant) && isKnowledgeFence(language)) {
        return (
          <Suspense fallback={<div className="genui-block"><div className="genui-block-header"><span>Visual artifact</span></div><p className="genui-block-note">Loading interactive view…</p></div>}>
            <KnowledgeArtifactBlock
              language={language}
              code={code}
              title={getHeadingTitle?.(code)}
              streaming={streaming}
              conversationId={conversationId}
              messageId={messageId}
              onFollowUp={onSendPrompt}
              onOpenCanvas={!streaming && onOpenCanvas ? () => onOpenCanvas(code, language) : undefined}
            />
          </Suspense>
        );
      }
      return <MarkdownCode code={code} language={language} streaming={Boolean(streaming)} onOpenCanvas={assistant && !streaming ? onOpenCanvas : undefined} onOpenSidebar={!streaming && (!assistant || !onOpenCanvas) ? openCodeSidebar : undefined} />;
    }
    return <pre>{children}</pre>;
  },
  code: function InlineCode({ className, children, ...rest }) {
    const { assistant, onOpenFile, workspacePath, knownFiles, allowedLinkUrls } = useContext(MarkdownContext);
    const sidebar = useSidebarRouter();
    const effectiveOpenFile = onOpenFile ?? sidebar?.openFile;
    const effectiveWorkspace = workspacePath ?? sidebar?.workspacePath;
    const insideLink = useContext(InsideLinkContext);
    if (!insideLink && !className && assistant && effectiveOpenFile && !allowedLinkUrls && typeof children === 'string') {
      const match = parseInlineFileMention(children, knownFiles, effectiveWorkspace);
      if (match) {
        const title = match.line
          ? match.endLine
            ? `${match.path}:${match.line}-${match.endLine}`
            : `${match.path}:${match.line}`
          : match.path;
        return (
          <button
            type="button"
            className="file-ref-link"
            title={`Open ${title}`}
            onClick={() => effectiveOpenFile(match.path, match.line)}
          >
            <FileTypeIcon path={match.path} size={14} className="file-ref-icon" />
            <span className="file-ref-name">{match.display}</span>
          </button>
        );
      }
    }
    return <code className={className} {...rest}>{children}</code>;
  },
};

const MathMarkdown = lazy(() => import('./MathMarkdown'));

const readsMath = () => loadAppearance().math;
function mightContainMath(text: string): boolean {
  return text.includes('$') || text.includes('\\(') || text.includes('\\[') || text.includes('\\begin{');
}

/**
 * The one markdown renderer for assistant prose, user messages and exposed
 * reasoning. Unclosed fences from a still-streaming block already parse as
 * code, so incomplete markdown stays readable without rewriting the source.
 */
const MarkdownBlockView = memo(function MarkdownBlockView({ content, context, plainPlugins }: {
  content: string;
  context: Omit<MarkdownViewProps, 'content'>;
  plainPlugins: PluggableList;
}) {
  const math = useSyncExternalStore(watchAppearance, readsMath);
  const hasMath = math && mightContainMath(content);
  const renderedContent = useMemo(() => (hasMath ? mathMarkdown(content) : content), [content, hasMath]);
  return <MarkdownContext.Provider value={context}><div className="markdown-block">
    {hasMath ? <Suspense fallback={<ReactMarkdown remarkPlugins={plainPlugins} urlTransform={markdownUrlTransform} components={MARKDOWN_COMPONENTS}>{content}</ReactMarkdown>}>
      <MathMarkdown remarkPlugins={plainPlugins} urlTransform={markdownUrlTransform} components={MARKDOWN_COMPONENTS}>{renderedContent}</MathMarkdown>
    </Suspense> : <ReactMarkdown remarkPlugins={plainPlugins} urlTransform={markdownUrlTransform} components={MARKDOWN_COMPONENTS}>{content}</ReactMarkdown>}
  </div></MarkdownContext.Provider>;
});

const DEFAULT_PLAIN_PLUGINS: PluggableList = [remarkGfm];

export const MarkdownView = memo(function MarkdownView({ content, assistant = false, allowKnowledgeArtifacts, suppressOpenUi = false, streaming = false, sourceLinks = '{}', onSendPrompt, onOpenCanvas, onOpenFile, onOpenLink, onOpenCodeSidebar, workspacePath, knownFiles, allowedLinkUrls, allowImages = true, conversationId, messageId }: MarkdownViewProps) {
  const buffer = useRef<MarkdownBlockBuffer | null>(null);
  if (!buffer.current) buffer.current = new MarkdownBlockBuffer();
  const blocks = useMemo(() => buffer.current!.update(content), [content]);
  const plainPlugins = useMemo<PluggableList>(() => {
    if (!sourceLinks || sourceLinks === '{}') return DEFAULT_PLAIN_PLUGINS;
    let links: Record<string, string> = {};
    try {
      const parsed: unknown = JSON.parse(sourceLinks);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        links = Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
      }
    } catch { /* A corrupt citation map must not hide the answer. */ }
    if (Object.keys(links).length === 0) return DEFAULT_PLAIN_PLUGINS;
    return [remarkGfm, citationPlugin(links)];
  }, [sourceLinks]);
  const headingTitlesRef = useRef<Map<string, string>>(new Map());
  headingTitlesRef.current = useMemo(() => (streaming ? headingTitlesRef.current : extractHeadingTitles(content)), [content, streaming]);
  const getHeadingTitle = useMemo(() => (code: string) => headingTitlesRef.current.get(code), []);
  const stableContext = useMemo(() => ({ assistant, allowKnowledgeArtifacts, suppressOpenUi, streaming: false, getHeadingTitle, onSendPrompt, onOpenCanvas, onOpenFile, onOpenLink, onOpenCodeSidebar, workspacePath, knownFiles, allowedLinkUrls, allowImages, conversationId, messageId }), [assistant, allowKnowledgeArtifacts, suppressOpenUi, getHeadingTitle, onSendPrompt, onOpenCanvas, onOpenFile, onOpenLink, onOpenCodeSidebar, workspacePath, knownFiles, allowedLinkUrls, allowImages, conversationId, messageId]);
  const liveContext = useMemo(() => ({ ...stableContext, streaming }), [stableContext, streaming]);
  return <div className="markdown">
    {blocks.map((block, index) => {
      const content = streaming && index === blocks.length - 1 ? settleMarkdown(block.content) : block.content;
      return <Fragment key={block.offset}>{index > 0 ? '\n' : null}{(content || !streaming) && <MarkdownBlockView content={content} context={block.stable ? stableContext : liveContext} plainPlugins={plainPlugins} />}</Fragment>;
    })}
  </div>;
});
