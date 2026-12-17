import { createContext, useContext, Fragment, Children, isValidElement, lazy, memo, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { PanelRight, X } from 'lucide-react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import type { PluggableList } from 'unified';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import { citationPlugin } from '../lib/sources';
import { MarkdownBlockBuffer } from '../lib/markdownBlocks';
import { mathMarkdown } from '../lib/mathMarkdown';
import { parseFileHref, parseInlineFileMention, resolveKnownFile } from '../lib/fileLinks';
import { CodeBlock } from './CodeBlock';
import { FileTypeIcon } from './FileTypeIcon';
import { isKnowledgeFence } from '../knowledge/artifacts/parser';

// The OpenUI runtime (~300 kB) only downloads when a message actually
// contains an ```openui block; until then the plain code block shows.
const GenUiBlock = lazy(() => import('./GenUiBlock').then(module => ({ default: module.GenUiBlock })));
// inline visual engines (Mermaid, ECharts, React Flow, Excalidraw,
// quizzes, flashcards, simulations, templates) lazy-load only when rendered.
const KnowledgeArtifactBlock = lazy(() => import('../knowledge/components/KnowledgeArtifactBlock'));

function ImageLightbox({ src, alt }: { src?: string; alt?: string }) {
  const [isOpen, setIsOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (isOpen) dialog.current?.showModal?.();
    else dialog.current?.close?.();
  }, [isOpen]);
  if (!src) return <span className="image-reference">Image: {alt || 'image'}</span>;
  return (
    <>
      <button type="button" className="image-preview-wrapper" onClick={() => setIsOpen(true)} aria-label={`Enlarge ${alt || 'image'}`} title="Enlarge image">
        <img src={src} alt={alt || 'Image preview'} className="image-preview-thumb" />
      </button>
      <dialog ref={dialog} className="image-lightbox-overlay" aria-label={alt || 'Image preview'} onCancel={() => setIsOpen(false)} onClose={() => setIsOpen(false)} onClick={e => { if (e.target === e.currentTarget) setIsOpen(false); }}>
          <div className="image-lightbox-modal" onClick={e => e.stopPropagation()}>
            <img src={src} alt={alt || 'Enlarged image'} className="lightbox-img" />
            <button
              type="button"
              className="lightbox-close-btn"
              onClick={() => setIsOpen(false)}
              aria-label="Close preview"
            >
              <X size={18} />
            </button>
          </div>
      </dialog>
    </>
  );
}

const MarkdownCode = memo(function MarkdownCode({ code, language, streaming, onOpenCanvas }: {
  code: string; language: string; streaming: boolean; onOpenCanvas?: (code: string, language: string) => void;
}) {
  return <CodeBlock code={code} language={language} streaming={streaming} actions={onOpenCanvas ?
    <button type="button" className="code-block-copy-btn" onClick={() => onOpenCanvas(code, language)} aria-label="Open in canvas" title="Open in canvas"><PanelRight size={12} /><span>Canvas</span></button> : undefined} />;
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

function markdownUrlTransform(url: string): string {
  if (/^file:\/\//i.test(url.trim())) return url.trim();
  return defaultUrlTransform(url);
}

const EMPTY_HEADING_MAP = new Map<string, string>();

function extractHeadingTitles(markdown: string): Map<string, string> {
  if (!markdown.includes('```mermaid') && !markdown.includes('```locallm-')) {
    return EMPTY_HEADING_MAP;
  }
  const map = new Map<string, string>();
  const re = /(?:^|\n)#{1,4}\s+([^\n#]+)\n+(?:[^\n]*\n){0,1}```(?:mermaid|locallm-\S+)\n([\s\S]*?)```/g;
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
    const { allowedLinkUrls, onOpenFile, workspacePath, knownFiles } = useContext(MarkdownContext);
    if (!href) return <span>{children}</span>;
    if (onOpenFile && !allowedLinkUrls) {
      const parsed = parseFileHref(href, workspacePath);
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
              onClick={() => onOpenFile(resolved, parsed.line)}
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
    return (
      <InsideLinkContext.Provider value={true}>
        <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
      </InsideLinkContext.Provider>
    );
  },
  img: function Image({ src, alt }) { const { allowImages } = useContext(MarkdownContext); return allowImages ? <ImageLightbox src={src} alt={alt} /> : <span>{alt || 'Image reference'}</span>; },
  table: ({ children }) => <div className="markdown-table-scroll" role="region" aria-label="Table" tabIndex={0}><table>{children}</table></div>,
  pre: function Fence({ children }) {
    const { assistant, allowKnowledgeArtifacts, suppressOpenUi, streaming, getHeadingTitle, onSendPrompt, onOpenCanvas, conversationId, messageId } = useContext(MarkdownContext);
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
      return <MarkdownCode code={code} language={language} streaming={Boolean(streaming)} onOpenCanvas={assistant && !streaming ? onOpenCanvas : undefined} />;
    }
    return <pre>{children}</pre>;
  },
  code: function InlineCode({ className, children, ...rest }) {
    const { assistant, onOpenFile, workspacePath, knownFiles, allowedLinkUrls } = useContext(MarkdownContext);
    const insideLink = useContext(InsideLinkContext);
    if (!insideLink && !className && assistant && onOpenFile && !allowedLinkUrls && typeof children === 'string') {
      const match = parseInlineFileMention(children, knownFiles, workspacePath);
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
            onClick={() => onOpenFile(match.path, match.line)}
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

/**
 * The one markdown renderer for assistant prose, user messages and exposed
 * reasoning. Unclosed fences from a still-streaming block already parse as
 * code, so incomplete markdown stays readable without rewriting the source.
 */
const MarkdownBlockView = memo(function MarkdownBlockView({ content, context, plugins }: {
  content: string;
  context: Omit<MarkdownViewProps, 'content'>;
  plugins: PluggableList;
}) {
  const renderedContent = useMemo(() => mathMarkdown(content), [content]);
  return <MarkdownContext.Provider value={context}><div className="markdown-block">
    <ReactMarkdown remarkPlugins={plugins} rehypePlugins={KATEX_PLUGINS} urlTransform={markdownUrlTransform} components={MARKDOWN_COMPONENTS}>{renderedContent}</ReactMarkdown>
  </div></MarkdownContext.Provider>;
});
const KATEX_PLUGINS: PluggableList = [[rehypeKatex, { trust: false, strict: 'ignore', throwOnError: false, maxSize: 20, maxExpand: 1000 }]];

export const MarkdownView = memo(function MarkdownView({ content, assistant = false, allowKnowledgeArtifacts, suppressOpenUi = false, streaming = false, sourceLinks = '{}', onSendPrompt, onOpenCanvas, onOpenFile, workspacePath, knownFiles, allowedLinkUrls, allowImages = true, conversationId, messageId }: MarkdownViewProps) {
  const buffer = useRef(new MarkdownBlockBuffer());
  const blocks = useMemo(() => buffer.current.update(content), [content]);
  const plugins = useMemo<PluggableList>(() => {
    let links: Record<string, string> = {};
    try {
      const parsed: unknown = JSON.parse(sourceLinks);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        links = Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
      }
    } catch { /* A corrupt citation map must not hide the answer. */ }
    return [remarkGfm, [remarkMath, { singleDollarTextMath: false }], citationPlugin(links)];
  }, [sourceLinks]);
  const headingTitlesRef = useRef<Map<string, string>>(new Map());
  headingTitlesRef.current = useMemo(() => extractHeadingTitles(content), [content]);
  const getHeadingTitle = useMemo(() => (code: string) => headingTitlesRef.current.get(code), []);
  const stableContext = useMemo(() => ({ assistant, allowKnowledgeArtifacts, suppressOpenUi, streaming: false, getHeadingTitle, onSendPrompt, onOpenCanvas, onOpenFile, workspacePath, knownFiles, allowedLinkUrls, allowImages, conversationId, messageId }), [assistant, allowKnowledgeArtifacts, suppressOpenUi, getHeadingTitle, onSendPrompt, onOpenCanvas, onOpenFile, workspacePath, knownFiles, allowedLinkUrls, allowImages, conversationId, messageId]);
  const liveContext = useMemo(() => ({ ...stableContext, streaming }), [stableContext, streaming]);
  return <div className="markdown">
    {blocks.map((block, index) => <Fragment key={block.offset}>{index > 0 ? '\n' : null}<MarkdownBlockView content={block.content} context={block.stable ? stableContext : liveContext} plugins={plugins} /></Fragment>)}
  </div>;
});
