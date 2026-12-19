import './ProjectIconBadge.css';
import {
  BookOpen,
  Code2,
  Cpu,
  Database,
  Folder,
  Globe,
  Layers,
  Rocket,
  Shield,
  Sparkles,
  Terminal,
  Wrench,
} from 'lucide-react';
import {
  isSafeProjectIconDataUrl,
  projectMonogram,
  resolveProjectIconTone,
  type ProjectIconConfig,
  type ProjectIconPreset,
} from '../lib/projectSettings';

export function ProjectPresetGlyph({
  icon,
  size = 14,
}: {
  icon: ProjectIconPreset;
  size?: number;
}) {
  switch (icon) {
    case 'code':
      return <Code2 size={size} strokeWidth={1.9} aria-hidden="true" />;
    case 'terminal':
      return <Terminal size={size} strokeWidth={1.9} aria-hidden="true" />;
    case 'globe':
      return <Globe size={size} strokeWidth={1.9} aria-hidden="true" />;
    case 'database':
      return <Database size={size} strokeWidth={1.9} aria-hidden="true" />;
    case 'cpu':
      return <Cpu size={size} strokeWidth={1.9} aria-hidden="true" />;
    case 'layers':
      return <Layers size={size} strokeWidth={1.9} aria-hidden="true" />;
    case 'sparkles':
      return <Sparkles size={size} strokeWidth={1.9} aria-hidden="true" />;
    case 'wrench':
      return <Wrench size={size} strokeWidth={1.9} aria-hidden="true" />;
    case 'shield':
      return <Shield size={size} strokeWidth={1.9} aria-hidden="true" />;
    case 'book':
      return <BookOpen size={size} strokeWidth={1.9} aria-hidden="true" />;
    case 'rocket':
      return <Rocket size={size} strokeWidth={1.9} aria-hidden="true" />;
    case 'folder':
    default:
      return <Folder size={size} strokeWidth={1.9} aria-hidden="true" />;
  }
}

export function ProjectIconBadge({
  projectId,
  name,
  config,
  size = 'md',
}: {
  projectId: string;
  name: string;
  config?: ProjectIconConfig;
  size?: 'xs' | 'sm' | 'md';
}) {
  const tone = resolveProjectIconTone(projectId, config);
  const pixel = size === 'xs' ? 12 : size === 'sm' ? 13 : 15;

  if (config?.kind === 'image' && isSafeProjectIconDataUrl(config.dataUrl)) {
    return (
      <span className={`project-icon-badge project-icon-badge-${size} is-image`} aria-hidden="true">
        <img src={config.dataUrl} alt="" />
      </span>
    );
  }

  return (
    <span
      className={`project-icon-badge project-icon-badge-${size}`}
      data-tone={tone}
      aria-hidden="true"
    >
      {config?.kind === 'icon' ? (
        <ProjectPresetGlyph icon={config.icon} size={pixel} />
      ) : (
        <span className="project-icon-monogram">{projectMonogram(name)}</span>
      )}
    </span>
  );
}
