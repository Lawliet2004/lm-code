import { useState } from 'react';
import { CircleDot, GitPullRequest, Globe, Loader2 } from 'lucide-react';
import type { ExternalLinkKind } from '../lib/sidebarLinks';
import { fileUrlLeafName, safeFaviconDataUrl } from '../lib/tabLabels';
import { FileTypeIcon } from './FileTypeIcon';

export function browserIconForKind(linkKind?: ExternalLinkKind) {
  if (linkKind === 'pr') return GitPullRequest;
  if (linkKind === 'issue') return CircleDot;
  return Globe;
}

/** The page's own icon, else one for the kind of link it is. */
export function BrowserTabIcon({
  url,
  linkKind,
  favicon,
  loading,
  size = 13,
  className = 'workspace-tab-icon',
  faviconClassName = 'workspace-tab-favicon',
}: {
  url?: string;
  linkKind?: ExternalLinkKind;
  favicon?: string | null;
  loading?: boolean;
  size?: number;
  className?: string;
  faviconClassName?: string;
}) {
  const safeIcon = safeFaviconDataUrl(favicon);
  const [failedIcon, setFailedIcon] = useState<string | null>(null);
  if (loading) {
    return <Loader2 size={size} className={`${className} is-spinning`} aria-hidden="true" />;
  }
  if (safeIcon && failedIcon !== safeIcon) {
    return (
      <img
        src={safeIcon}
        alt=""
        width={size + 1}
        height={size + 1}
        className={faviconClassName}
        draggable={false}
        aria-hidden="true"
        onError={() => setFailedIcon(safeIcon)}
      />
    );
  }
  const fileLeaf = fileUrlLeafName(url);
  if (fileLeaf) {
    return <FileTypeIcon path={fileLeaf} size={size + 1} className={className} />;
  }
  const Icon = browserIconForKind(linkKind);
  return <Icon size={size} className={className} aria-hidden="true" />;
}
