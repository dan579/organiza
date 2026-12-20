import { Flag } from 'lucide-react';
import { PRIORITY_META, TagDefinition, TaskPriority } from '../types';

interface PriorityIndicatorProps {
  priority: TaskPriority;
  compact?: boolean;
}

export function PriorityIndicator({ priority, compact = false }: PriorityIndicatorProps) {
  const meta = PRIORITY_META[priority];
  return (
    <span
      className="inline-flex items-center gap-1 text-xs font-medium whitespace-nowrap shrink-0"
      style={{ color: meta.textColor }}
      title={`Prioridade ${meta.label.toLowerCase()}`}
    >
      <Flag className="w-3 h-3 shrink-0" strokeWidth={2.2} />
      {!compact && <span>{meta.label}</span>}
    </span>
  );
}

interface TagTextProps {
  name: string;
  tags: TagDefinition[];
}

export function TagText({ name, tags }: TagTextProps) {
  const def = tags.find((t) => t.name.toLowerCase() === name.toLowerCase());
  const color = def?.color ?? '#64748B';
  return (
    <span className="inline-flex items-center gap-1 text-xs text-app-muted whitespace-nowrap shrink-0">
      <span
        className="w-1.5 h-1.5 rounded-full shrink-0"
        style={{ backgroundColor: color }}
        aria-hidden="true"
      />
      <span>{name}</span>
    </span>
  );
}

interface UserAvatarProps {
  src?: string;
  name: string;
  size?: 'sm' | 'md' | 'lg';
}

export function UserAvatar({ src, name, size = 'md' }: UserAvatarProps) {
  const sizeClass =
    size === 'sm' ? 'w-6 h-6 text-[10px]' : size === 'lg' ? 'w-10 h-10 text-sm' : 'w-8 h-8 text-xs';
  const initials = name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join('');

  if (src) {
    return (
      <img
        src={src}
        alt={name}
        referrerPolicy="no-referrer"
        className={`${sizeClass} rounded-full object-cover shrink-0 border border-app bg-app-subtle`}
      />
    );
  }

  return (
    <span
      className={`${sizeClass} rounded-full bg-app-primary text-white font-semibold inline-flex items-center justify-center shrink-0`}
      aria-hidden="true"
    >
      {initials || 'MC'}
    </span>
  );
}
