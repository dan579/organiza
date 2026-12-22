import { createEntityId } from './id';

export function toISODate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysISO(days: number): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return toISODate(d);
}

export function getTodayISO(): string {
  return addDaysISO(0);
}

export function parseLocalDate(isoDate: string): Date {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 0, 0, 0, 0);
}

export function isTaskOverdue(dueDate: string | null, isCompleted: boolean): boolean {
  if (!dueDate || isCompleted) return false;
  const today = parseLocalDate(getTodayISO());
  const due = parseLocalDate(dueDate);
  return due.getTime() < today.getTime();
}

export function isDueToday(dueDate: string | null): boolean {
  if (!dueDate) return false;
  return dueDate === getTodayISO();
}

export function isDueWithinDays(dueDate: string | null, days: number): boolean {
  if (!dueDate) return false;
  const today = parseLocalDate(getTodayISO());
  const due = parseLocalDate(dueDate);
  const diff = (due.getTime() - today.getTime()) / (1000 * 60 * 60 * 24);
  return diff >= 0 && diff <= days;
}

export function formatShortDate(isoDate: string): string {
  const due = parseLocalDate(isoDate);
  const today = parseLocalDate(getTodayISO());
  const diffDays = Math.round((due.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

  if (diffDays === 0) return 'Hoje';
  if (diffDays === 1) return 'Amanhã';
  if (diffDays === -1) return 'Ontem';

  const day = due.getDate();
  const month = due.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '');
  const sameYear = due.getFullYear() === today.getFullYear();
  return sameYear ? `${day} de ${month}` : `${day} de ${month} ${due.getFullYear()}`;
}

export function formatFullDate(isoDate: string): string {
  const d = parseLocalDate(isoDate);
  return d.toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });
}

export function formatDateTime(isoDateTime: string, now: Date = new Date()): string {
  const d = new Date(isoDateTime);
  if (Number.isNaN(d.getTime())) return isoDateTime;
  const diffMs = now.getTime() - d.getTime();
  const absDiffMs = Math.abs(diffMs);

  if (absDiffMs < 60_000) return 'agora mesmo';

  const sameDay = d.toDateString() === now.toDateString();
  const timeLabel = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

  if (diffMs < 0) {
    const futureMin = Math.floor(absDiffMs / 60_000);
    if (futureMin < 60) return `em ${futureMin} min`;
    const futureHours = Math.floor(futureMin / 60);
    if (futureHours < 24 && sameDay) {
      return `hoje às ${timeLabel}`;
    }
    return d.toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 60) return `há ${diffMin} min`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24 && sameDay) {
    return `hoje às ${timeLabel}`;
  }
  return d.toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function createId(prefix = 'id'): string {
  return createEntityId(prefix);
}
