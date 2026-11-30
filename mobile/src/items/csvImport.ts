/**
 * Inventory CSV import — Slovak inventúra format and English aliases.
 * Keep in sync with src/items/csvImport.ts
 *
 * Expected header (flexible): jedlo/food, koľko/qty, miesto/location, dátum/date
 */

export interface CsvImportRow {
  name: string;
  quantity?: number;
  unit?: string;
  notes: string;
  placement?: string;
  expiryDate?: string;
  /** Pack size stripped from the name when an explicit quantity replaced it. */
  packSize?: string;
}

export interface CsvImportResult {
  rows: CsvImportRow[];
  skipped: number;
}

const HEADER_NAME = /^(jedlo|food|name|item|produkt)$/i;
const HEADER_QTY = /^(koľko|kolko|qty|quantity|amount|množstvo|mnozstvo)$/i;
const HEADER_PLACE = /^(miesto|location|placement|place|uloženie|ulozenie)$/i;
const HEADER_DATE = /^(dátum|datum|date|expiry|exp|best.?before|spotreba)$/i;

const PLACEMENT_MAP: Record<string, string> = {
  pantry: 'pantry',
  spajza: 'pantry',
  'špajza': 'pantry',
  'spižírňa': 'pantry',
  fridge: 'fridge',
  chladnicka: 'fridge',
  'chladnička': 'fridge',
  refrigerator: 'fridge',
  freezer: 'freezer',
  mraznicka: 'freezer',
  'mraznička': 'freezer',
  counter: 'counter',
  linka: 'counter',
};

/** Split full CSV text into records; quoted fields may contain newlines. */
export function splitCsvRecords(text: string): string[] {
  const src = text.replace(/^\uFEFF/, '');
  const records: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (inQuotes) {
      cur += ch;
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      cur += ch;
      continue;
    }
    if (ch === '\n') {
      records.push(cur);
      cur = '';
      continue;
    }
    if (ch === '\r') {
      records.push(cur);
      cur = '';
      if (src[i + 1] === '\n') i++;
      continue;
    }
    cur += ch;
  }
  if (cur.length) records.push(cur);
  return records;
}

export function parseInventoryCsv(text: string): CsvImportResult {
  const records = splitCsvRecords(text);
  if (!records.length) return { rows: [], skipped: 0 };

  let start = 0;
  let idxName = 0;
  let idxQty = 1;
  let idxPlace = 2;
  let idxDate = 3;

  const first = parseCsvLine(records[0] ?? '');
  if (first.some(cell => HEADER_NAME.test(cell.trim()) || HEADER_DATE.test(cell.trim()))) {
    first.forEach((cell, i) => {
      const t = cell.trim();
      if (HEADER_NAME.test(t)) idxName = i;
      else if (HEADER_QTY.test(t)) idxQty = i;
      else if (HEADER_PLACE.test(t)) idxPlace = i;
      else if (HEADER_DATE.test(t)) idxDate = i;
    });
    start = 1;
  }

  const rows: CsvImportRow[] = [];
  let skipped = 0;

  for (let i = start; i < records.length; i++) {
    const line = records[i]?.trim() ?? '';
    if (!line || /^,+$/.test(line)) {
      skipped++;
      continue;
    }
    const cols = parseCsvLine(line);
    const rawName = (cols[idxName] ?? '').trim();
    if (!rawName) {
      skipped++;
      continue;
    }

    const parsedName = parseLeadingQuantity(rawName);
    if (parsedName.quantity === 0) {
      skipped++;
      continue;
    }
    const measure = parseTrailingMeasure(parsedName.name);

    const qtyCell = (cols[idxQty] ?? '').trim();
    const placeCell = (cols[idxPlace] ?? '').trim();
    const dateCell = (cols[idxDate] ?? '').trim();

    const noteParts: string[] = [];
    if (qtyCell) noteParts.push(qtyCell);

    let expiryDate: string | undefined = parseFlexibleDate(dateCell) ?? undefined;
    if (!expiryDate && dateCell) {
      noteParts.push(dateCell);
      // Reject day-first salvage from ISO shapes (incl. suffixes of invalid YYYY-MM-DD).
      if (!/\d{4}-\d{2}-\d{2}/.test(dateCell)) {
        const embedded = dateCell.match(/(\d{1,2})[.\-/ ](\d{1,2})[.\-/ ](\d{2,4})/);
        if (embedded) {
          expiryDate = parseFlexibleDate(`${embedded[1]}.${embedded[2]}.${embedded[3]}`) ?? undefined;
        }
      }
    }

    const unitFromQty = qtyCell.match(
      /^([\d.,]+)\s*(g|kg|ml|l|ks|cloves|clove)?$/i,
    );
    const explicitQty = parsedName.quantity
      ?? (unitFromQty ? Number(unitFromQty[1]!.replace(',', '.')) : undefined);
    const quantity = explicitQty ?? measure.quantity;
    // The name measure's unit only counts when the measure is the quantity —
    // "2x jogurt 250g" is 2 packs of 250 g, not 2 g, so it lands in notes.
    const unit = unitFromQty?.[2]?.toLowerCase()
      ?? (explicitQty === undefined ? measure.unit : undefined);
    // An explicit quantity replaces the name measure — keep the pack size in
    // notes even when units match ("2x oatly 1l" is 2 packs of 1 l), and on
    // the row itself so dedupe keys stay distinct per pack size.
    const packSize =
      explicitQty !== undefined && measure.raw ? measure.raw : undefined;
    if (packSize) {
      noteParts.push(packSize);
    }

    let placement = normalizePlacement(placeCell);
    if (!placement) {
      placement = inferPlacementFromName(measure.name);
    }

    rows.push({
      name: measure.name,
      quantity: Number.isFinite(quantity as number) ? quantity : undefined,
      unit: unit || undefined,
      notes: noteParts.join(' · '),
      placement,
      packSize,
      expiryDate: expiryDate ?? undefined,
    });
  }

  return { rows, skipped };
}

export function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === ',') {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out;
}

export function parseLeadingQuantity(raw: string): { name: string; quantity?: number } {
  const m = /^(\d+)\s*x\s+(.+)$/i.exec(raw.trim());
  if (!m) return { name: raw.trim() };
  return { name: m[2]!.trim(), quantity: Number(m[1]) };
}

/**
 * Trailing pack size glued to the name: "múka hladká 1 kg", "oatly 1l" →
 * name + measure. `raw` is the matched text so the caller can keep it in notes
 * when the qty cell supplies a different unit.
 */
export function parseTrailingMeasure(raw: string): {
  name: string;
  quantity?: number;
  unit?: string;
  raw?: string;
} {
  const m = /^(.*?)[\s,]+(\d+(?:[.,]\d+)?)\s*(g|kg|ml|l|ks|cloves|clove)$/i.exec(raw.trim());
  if (!m || !m[1]!.trim()) return { name: raw.trim() };
  return {
    name: m[1]!.trim(),
    quantity: Number(m[2]!.replace(',', '.')),
    unit: m[3]!.toLowerCase(),
    raw: m[0].slice(m[1]!.length).trim(),
  };
}

function isValidYmd(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

export function parseFlexibleDate(raw: string): string | null {
  const t = raw.trim();
  if (!t) return null;

  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    if (!isValidYmd(year, month, day)) return null;
    return `${iso[1]}-${iso[2]}-${iso[3]}`;
  }

  const dmy = /^(\d{1,2})[.\-/](\d{1,2})[.\-/ ]+(\d{2,4})$/.exec(t);
  if (dmy) {
    let year = Number(dmy[3]);
    if (year < 100) year += 2000;
    const month = Number(dmy[2]);
    const day = Number(dmy[1]);
    if (!isValidYmd(year, month, day)) return null;
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  return null;
}

function normalizePlacement(raw: string): string | undefined {
  if (!raw) return undefined;
  const key = raw.trim().toLowerCase();
  return PLACEMENT_MAP[key];
}

function inferPlacementFromName(name: string): string | undefined {
  const n = name.toLowerCase();
  if (/(^|\s)mrazen|freezer|zmrzlin|gyoza|paratha|pizza ham|salami pizza/.test(n)) {
    return 'freezer';
  }
  if (/(^|\s)syr|cottage|lučina|mliek|oatly|džem/.test(n)) {
    return 'fridge';
  }
  return undefined;
}

/** Dedup key: name + placement + expiryDate + pack size (case-insensitive name/placement). */
export function csvImportDedupeKey(row: {
  name: string;
  placement?: string;
  expiryDate?: string;
  quantity?: number;
  unit?: string;
  packSize?: string;
}): string {
  return [
    row.name.trim().toLowerCase(),
    (row.placement ?? '').trim().toLowerCase(),
    row.expiryDate ?? '',
    row.quantity ?? '',
    (row.unit ?? '').trim().toLowerCase(),
    (row.packSize ?? '').replace(/\s+/g, '').toLowerCase(),
  ].join('|');
}

/**
 * Dedupe key for an item already in inventory. Runs the stored name through
 * the same leading/trailing measure stripping the parser applies, so a legacy
 * import that kept the pack size in the name ("rice 500g") matches a re-import
 * parsed as "rice" 500 g. Explicit quantity/unit on the item win over the name
 * measure, matching the parser's precedence.
 */
export function csvImportStoredItemKey(item: {
  name: string;
  placement?: string;
  expiryDate?: string;
  quantity?: number;
  unit?: string;
  packSize?: string;
}): string {
  const leading = parseLeadingQuantity(item.name);
  const measure = parseTrailingMeasure(leading.name);
  const explicitQty = leading.quantity ?? item.quantity;
  // An explicit quantity pushes the name measure into pack-size territory,
  // same precedence as the parser; the stored packSize field wins when set.
  const packSize =
    item.packSize ?? (explicitQty !== undefined ? measure.raw : undefined);
  return csvImportDedupeKey({
    name: measure.name,
    placement: item.placement,
    expiryDate: item.expiryDate,
    quantity: explicitQty ?? measure.quantity,
    unit: explicitQty !== undefined ? item.unit : (item.unit ?? measure.unit),
    packSize,
  });
}
