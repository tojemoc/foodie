import type { Item } from '../items/types';
import { daysUntilExpiry, formatEuDate } from '../items/types';

const SHOWN_ITEMS = 8;

interface DigestRow {
  days: number;
  expiryDate: string;
  name: string;
}

function dayLabel(row: DigestRow): string {
  if (row.days === 0) return 'Today';
  if (row.days === 1) return 'Tomorrow';
  return formatEuDate(row.expiryDate);
}

export function buildExpiryDigestBody(items: Item[], ref: Date = new Date()): string {
  const week: DigestRow[] = [];
  for (const item of items) {
    const days = daysUntilExpiry(item.expiryDate, ref);
    if (days === null || days < 0 || days > 6) continue;
    week.push({
      days,
      expiryDate: item.expiryDate!,
      name: item.productName || item.name,
    });
  }
  week.sort((a, b) => a.days - b.days || a.name.localeCompare(b.name));
  if (!week.length) return '';

  const shown = week.slice(0, SHOWN_ITEMS);
  const groups: string[] = [];
  let group = '';
  let groupDay = -1;
  for (const row of shown) {
    if (row.days !== groupDay) {
      if (group) groups.push(group);
      groupDay = row.days;
      group = `${dayLabel(row)}: ${row.name}`;
    } else {
      group += `, ${row.name}`;
    }
  }
  if (group) groups.push(group);

  const hidden = week.length - shown.length;
  return `${groups.join(' · ')}${hidden ? ` (+${hidden} more)` : ''}`;
}
