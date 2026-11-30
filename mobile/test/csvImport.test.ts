import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import {
  csvImportDedupeKey,
  csvImportStoredItemKey,
  parseFlexibleDate,
  parseInventoryCsv,
  parseLeadingQuantity,
  parseTrailingMeasure,
  splitCsvRecords,
} from '../src/items/csvImport.ts';

const fixturePath = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/inventura-sample.csv');

describe('parseFlexibleDate', () => {
  it('parses D.M.YYYY and spaced variants', () => {
    assert.equal(parseFlexibleDate('6.6.2027'), '2027-06-06');
    assert.equal(parseFlexibleDate('31.12.2027'), '2027-12-31');
    assert.equal(parseFlexibleDate('28.6 2027'), '2027-06-28');
    assert.equal(parseFlexibleDate('1.4.2028'), '2028-04-01');
  });

  it('rejects impossible calendar dates', () => {
    assert.equal(parseFlexibleDate('2027-02-30'), null);
    assert.equal(parseFlexibleDate('31.2.2027'), null);
    assert.equal(parseFlexibleDate('2027-13-01'), null);
  });
});

describe('parseLeadingQuantity', () => {
  it('extracts Nx prefixes and keeps bare names', () => {
    assert.deepEqual(parseLeadingQuantity('2x oatly'), { name: 'oatly', quantity: 2 });
    assert.deepEqual(parseLeadingQuantity('0x slaný popcorn'), { name: 'slaný popcorn', quantity: 0 });
    assert.deepEqual(parseLeadingQuantity('soľ'), { name: 'soľ' });
  });
});

describe('parseTrailingMeasure', () => {
  it('extracts a trailing pack size from the name', () => {
    assert.deepEqual(parseTrailingMeasure('múka hladká 1 kg'), {
      name: 'múka hladká', quantity: 1, unit: 'kg', raw: '1 kg',
    });
    assert.deepEqual(parseTrailingMeasure('oatly 1l'), {
      name: 'oatly', quantity: 1, unit: 'l', raw: '1l',
    });
    assert.deepEqual(parseTrailingMeasure('syr 250g'), {
      name: 'syr', quantity: 250, unit: 'g', raw: '250g',
    });
  });

  it('leaves names without a unit alone', () => {
    assert.deepEqual(parseTrailingMeasure('pizza 4'), { name: 'pizza 4' });
    assert.deepEqual(parseTrailingMeasure('1l'), { name: '1l' });
  });
});

describe('parseInventoryCsv', () => {
  it('parses inventúra sample rows', () => {
    const csv = [
      'jedlo,koľko,miesto,dátum',
      '2x oatly,1 l,pantry,6.6.2027',
      '0x bezlaktózové mlieko,1 l,pantry,',
      'zavarané uhorky,,pantry,31.12.2027',
      ',,,',
      'starkin džem,,,otvorený 20.9.2026',
      'mrazený hrášok,,,20.10.2027',
      'unknownloc item,,cellar,1.1.2028',
    ].join('\n');

    const { rows, skipped } = parseInventoryCsv(csv);
    assert.equal(skipped >= 2, true); // empty + 0x
    const oatly = rows.find(r => r.name === 'oatly');
    assert.ok(oatly);
    assert.equal(oatly!.quantity, 2);
    assert.equal(oatly!.placement, 'pantry');
    assert.equal(oatly!.expiryDate, '2027-06-06');

    const pickles = rows.find(r => r.name === 'zavarané uhorky');
    assert.equal(pickles?.expiryDate, '2027-12-31');

    const jam = rows.find(r => r.name === 'starkin džem');
    assert.equal(jam?.expiryDate, '2026-09-20');
    assert.match(jam?.notes ?? '', /otvorený/);

    const peas = rows.find(r => r.name === 'mrazený hrášok');
    assert.equal(peas?.placement, 'freezer');

    const cellar = rows.find(r => r.name === 'unknownloc item');
    assert.equal(cellar?.placement, undefined);
  });

  it('parses pack sizes glued into the name column', () => {
    const csv = [
      'jedlo,koľko,miesto,dátum',
      'múka hladká 1 kg,,pantry,',
      '2x jogurt 250g,,fridge,',
      'syr 200g,2 ks,fridge,',
    ].join('\n');
    const { rows } = parseInventoryCsv(csv);

    const flour = rows.find(r => r.name === 'múka hladká');
    assert.equal(flour?.quantity, 1);
    assert.equal(flour?.unit, 'kg');

    // "2x jogurt 250g" = 2 packs of 250 g — per-pack size goes to notes.
    const yogurt = rows.find(r => r.name === 'jogurt');
    assert.equal(yogurt?.quantity, 2);
    assert.equal(yogurt?.unit, undefined);
    assert.match(yogurt?.notes ?? '', /250g/);

    // Qty cell wins the unit; the name measure lands in notes.
    const cheese = rows.find(r => r.name === 'syr');
    assert.equal(cheese?.quantity, 2);
    assert.equal(cheese?.unit, 'ks');
    assert.match(cheese?.notes ?? '', /200g/);
  });

  it('keeps different pack sizes distinct in the dedupe key', () => {
    assert.notEqual(
      csvImportDedupeKey({ name: 'oatly', quantity: 1, unit: 'l' }),
      csvImportDedupeKey({ name: 'oatly', quantity: 2, unit: 'l' }),
    );
    assert.equal(
      csvImportDedupeKey({ name: 'oatly', quantity: 1, unit: 'l' }),
      csvImportDedupeKey({ name: 'Oatly', quantity: 1, unit: 'L' }),
    );
  });

  it('keeps quoted fields that contain newlines as one record', () => {
    const csv = 'jedlo,koľko,miesto,dátum\n"line1\nline2",,pantry,1.2.2028\n';
    assert.equal(splitCsvRecords(csv).length, 2);
    const { rows } = parseInventoryCsv(csv);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.name, 'line1\nline2');
    assert.equal(rows[0]!.expiryDate, '2028-02-01');
  });

  it('treats bare CR as a record boundary and keeps CR inside quotes', () => {
    const csv = 'jedlo,koľko,miesto,dátum\r"a\rb",,pantry,1.2.2028\rc,\r\n';
    const records = splitCsvRecords(csv);
    assert.equal(records.length, 3);
    assert.equal(records[1], '"a\rb",,pantry,1.2.2028');
    const { rows } = parseInventoryCsv(csv);
    assert.equal(rows[0]!.name, 'a\rb');
  });

  it('keeps invalid ISO dates in notes without day-first salvage', () => {
    const csv = [
      'jedlo,koľko,miesto,dátum',
      'badiso,,,2027-02-30',
      'isosuffix,,,expires 2027-02-30',
      'noteonly,,,otvorený 20.9.2026',
    ].join('\n');
    const { rows } = parseInventoryCsv(csv);
    const bad = rows.find(r => r.name === 'badiso');
    assert.equal(bad?.expiryDate, undefined);
    assert.match(bad?.notes ?? '', /2027-02-30/);
    const suffix = rows.find(r => r.name === 'isosuffix');
    assert.equal(suffix?.expiryDate, undefined);
    assert.match(suffix?.notes ?? '', /2027-02-30/);
    const note = rows.find(r => r.name === 'noteonly');
    assert.equal(note?.expiryDate, '2026-09-20');
  });

  it('stored-item key matches a re-import of a legacy measure-in-name row', () => {
    // Legacy import left the pack size in the name; the re-import strips it.
    const stored = csvImportStoredItemKey({ name: 'rice 500g' });
    const reimport = csvImportDedupeKey({
      name: 'rice',
      quantity: 500,
      unit: 'g',
    });
    assert.equal(stored, reimport);
    // Different pack sizes stay distinct.
    const other = csvImportDedupeKey({
      name: 'rice',
      quantity: 250,
      unit: 'g',
    });
    assert.notEqual(stored, other);
    // Explicit quantity on the stored item wins over the name measure.
    const explicit = csvImportStoredItemKey({
      name: 'syr 200g',
      quantity: 2,
      unit: 'ks',
    });
    assert.equal(
      explicit,
      csvImportDedupeKey({
        name: 'syr',
        quantity: 2,
        unit: 'ks',
        packSize: '200g',
      }),
    );
  });

  it('keeps counted rows with different pack sizes distinct', () => {
    const csv = 'jedlo,koľko\n"2x oatly 1l",\n"2x oatly 2l",\n';
    const { rows } = parseInventoryCsv(csv);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.packSize, '1l');
    assert.equal(rows[1]?.packSize, '2l');
    assert.notEqual(
      csvImportDedupeKey(rows[0]!),
      csvImportDedupeKey(rows[1]!),
    );
    // The item saved from a row keys identically on re-import.
    assert.equal(
      csvImportStoredItemKey({
        name: rows[0]!.name,
        placement: rows[0]!.placement,
        quantity: rows[0]!.quantity,
        unit: rows[0]!.unit,
        packSize: rows[0]!.packSize,
      }),
      csvImportDedupeKey(rows[0]!),
    );
  });

  it('imports the repository inventúra fixture', () => {
    const text = readFileSync(fixturePath, 'utf8');
    const { rows } = parseInventoryCsv(text);
    assert.ok(rows.length >= 5);
    assert.ok(rows.some(r => r.name.toLowerCase().includes('oatly')));
    assert.ok(rows.some(r => r.name.includes('multiline')));
    assert.ok(rows.every(r => r.name.trim().length > 0));
  });
});
