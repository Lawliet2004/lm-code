import { createContext, useContext } from 'react';
import type { CanvasKind } from './canvas';
import type { ExternalLinkKind } from './sidebarLinks';

export type SidebarDocumentPayload =
  | {
      kind: 'pdf';
      title: string;
      /** data:application/pdf;base64,... for in-memory/attached PDFs */
      mediaUrl?: string;
      /** Workspace file location when loading a PDF from disk */
      root?: string;
      path?: string;
      mimeType?: string;
      bytes?: number;
    }
  | {
      kind: 'image';
      title: string;
      /** data:image/...;base64,... for in-memory/attached images */
      mediaUrl?: string;
      /** Workspace file location when loading an image from disk */
      root?: string;
      path?: string;
      mimeType?: string;
      bytes?: number;
    }
  | {
      kind: 'document';
      title: string;
      content: string;
      path?: string;
      language?: string | null;
      mimeType?: string;
      bytes?: number;
      line?: number;
      /** Optional metadata when opened from a versioned chat canvas block. */
      canvas?: {
        artifactId?: string;
        groupKey: string;
        canvasKind: CanvasKind;
        version: number;
        versionCount?: number;
        conversationId?: string;
        messageId?: string;
        versions?: {
          id: string;
          title: string;
          kind: CanvasKind;
          language: string;
          code: string;
          version: number;
          messageId: string;
        }[];
      };
    };

export interface SidebarOpenLinkOptions {
  title?: string;
  linkKind?: ExternalLinkKind;
  reuse?: boolean;
}

export interface SidebarRouter {
  openFile: (path: string, line?: number) => void;
  openLink: (url: string, options?: SidebarOpenLinkOptions) => void;
  openDocument: (doc: SidebarDocumentPayload) => void;
  openImage: (image: { src: string; alt?: string }) => void;
  openWorkspaceImage: (root: string, path: string) => void;
  openReview: () => void;
  workspacePath?: string;
}

const SidebarRouterContext = createContext<SidebarRouter | null>(null);

export const SidebarRouterProvider = SidebarRouterContext.Provider;

export function useSidebarRouter(): SidebarRouter | null {
  return useContext(SidebarRouterContext);
}
