/**
 * Command views, groups (outline), filters and detail decoding for the inspector (FR-050 …
 * FR-054), including windows over a synthetic index with a million rows.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { CommandIndex, KIND } from '../../src/lib/pcl/command-index.js';
import { BY_KEY } from '../../src/lib/pcl/registry/index.js';
import { commandView, findRows, buildOutline } from '../../src/lib/pcl/command-views.js';
import { job, cmd, softFont, block, macro, rasterRows, withData } from '../helpers/pcl-builder.js';

const pattern = Uint8Array.of(0, 0, 1, 0, 0, 8, 0, 8, 0xff, 0x81, 0x81, 0x81, 0x81, 0x81, 0x81, 0xff);
const data = job(
  cmd('&l', 26, 'A'),
  softFont(5, { format: 0 }, { 66: { ...block(10, 20), deltaX: 48 }, 67: { ...block(4, 4), deltaX: 24 } }),
  macro(7, cmd('*p', 0, 'x', 0, 'Y'), cmd('*c', 60, 'a', 60, 'b', 0, 'P')),
  cmd('*c', 3, 'G'), withData('*c', 'W', pattern),
  cmd('(', 5, 'X'), cmd('*p', 1200, 'x', 300, 'Y'), 'B'.repeat(60), '\f',
  cmd('&f', 7, 'y', 3, 'X'),
  cmd('*p', 300, 'x', 900, 'Y'), cmd('*r', 16, 'S'), cmd('*r', 1, 'A'), rasterRows([Uint8Array.of(0xff, 0x00), Uint8Array.of(0x0f, 0xf0)]), `\x1b*rC`,
  '\f',
);

const rowOf = (j, key, value) => j.findCommands({}).rows.find((r) => j.ix.commands.registryId[r] === BY_KEY.get(key).id
  && (value === undefined || j.ix.commands.value[r] === value));

test('command views show sequences, control codes and shortened text', async () => {
  const j = await openJob(fromBytes(data));
  const views = await j.commands(0, j.commandCount());
  const a4 = views.find((v) => v.key === '&lA');
  assert.equal(a4.text, 'Esc&l26A');
  assert.equal(a4.name, 'Page Size');
  assert.deepEqual(a4.params, [{ name: 'Value', value: 26, unit: null, meaning: 'A4' }]);
  assert.equal(views.find((v) => v.key === '<FF>').text, '<FF>');
  const text = views.find((v) => v.kind === 'text');
  assert.ok(text.text.startsWith('"BBB') && text.text.endsWith('…"'), text.text);
  assert.ok(text.text.length < 50);
  assert.equal(views.find((v) => v.key === '*pX' && v.value === 1200).text, 'Esc*p1200X');
});

test('the outline groups PJL, pages, font downloads, macro definitions and raster images', async () => {
  const j = await openJob(fromBytes(data));
  const o = j.outline();
  const types = o.map((s) => `${s.type}${s.level}`);
  assert.equal(types[0], 'pjl0');
  assert.ok(types.includes('page0'));
  const font = o.find((s) => s.type === 'font');
  assert.equal(font.id, 5);
  assert.equal(font.count, 2);
  const mac = o.find((s) => s.type === 'macro');
  assert.equal(mac.id, 7);
  const raster = o.find((s) => s.type === 'raster');
  assert.equal(raster.count, 2);
  assert.equal(raster.page, 2);
  // level-1 sections lie inside the level-0 section before them
  let top = null;
  for (const s of o) {
    if (s.level === 0) top = s;
    else assert.ok(s.first >= top.first && s.last <= top.last, `${s.type} outside its page`);
  }
  // every row is in exactly one level-0 section
  const covered = o.filter((s) => s.level === 0).reduce((n, s) => n + s.last - s.first + 1, 0);
  assert.equal(covered, j.commandCount());
});

test('filters combine name, group, page and offset', async () => {
  const j = await openJob(fromBytes(data));
  const all = j.commandCount();
  const ff = j.findCommands({ name: 'form feed' }).rows;
  assert.equal(ff.length, 2);
  assert.ok(j.findCommands({ group: 'softfont' }).rows.length >= 6);
  const p2 = j.findCommands({ page: 2 }).rows;
  assert.ok(p2.length > 0 && p2.length < all);
  const off = j.ix.commands.offset[ff[0]];
  assert.deepEqual([...j.findCommands({ offsetFrom: off, offsetTo: off }).rows], [ff[0]]);
  const window = await j.commands(1, 1, { name: 'form feed' });
  assert.equal(window[0].row, ff[1]);
});

test('details decode font headers, characters with their glyph, macros, raster and patterns', async () => {
  const j = await openJob(fromBytes(data));
  const header = await j.commandDetail(rowOf(j, ')sW'));
  assert.ok(header.fields.some((f) => f.name === 'Format' && f.value.startsWith('0 ')));
  assert.equal(header.dataBlock.length, 64);
  const ch = await j.commandDetail(rowOf(j, '(sW'));
  assert.ok(ch.fields.some((f) => f.name === 'Character code' && f.value.startsWith('66')));
  assert.equal(ch.preview.kind, 'glyph');
  assert.equal(ch.preview.width, 10);
  assert.equal(ch.preview.height, 20);
  assert.equal(ch.preview.pixels[3], 255);
  assert.ok(ch.links.some((l) => l.label === 'Font ID'));
  const start = await j.commandDetail(rowOf(j, '&fX', 0));
  assert.ok(start.fields.some((f) => f.name === 'Body'));
  const call = await j.commandDetail(rowOf(j, '&fX', 3));
  assert.ok(call.links.some((l) => l.label === 'Macro definition'));
  const rasterRow = rowOf(j, '*bW');
  const r = await j.commandDetail(rasterRow);
  assert.equal(r.preview.kind, 'raster');
  assert.equal(r.preview.sourceWidth, 16);
  assert.equal(r.preview.sourceHeight, 2);
  assert.equal(r.drawsOn, 2);
  assert.ok(r.fields.some((f) => f.name === 'Compression method' && f.value.startsWith('0')));
  const pat = await j.commandDetail(rowOf(j, '*cW'));
  assert.equal(pat.preview.kind, 'pattern');
  assert.equal(pat.preview.width, 8);
  assert.ok(pat.fields.some((f) => f.name === 'Pattern ID' && f.value === '3'));
  const bytes = await j.readBytes(header.dataBlock.offset, header.dataBlock.length);
  assert.equal(bytes.length, 64);
});

test('the PJL group lists the PJL lines and the UEL; the name filter finds PJL text', async () => {
  const j = await openJob(fromBytes(data));
  const views = async (filter) => j.commands(0, j.findCommands(filter).rows.length, filter);
  const pjl = await views({ group: 'pjl' });
  // the job has two UEL commands and the lines @PJL JOB and @PJL ENTER LANGUAGE=PCL
  assert.deepEqual(pjl.map((v) => v.kind), ['uel', 'pjl', 'pjl', 'uel']);
  assert.ok(pjl.filter((v) => v.kind === 'pjl').every((v) => v.group === 'pjl'));
  const language = await views({ name: 'enter language' });
  assert.equal(language.length, 1);
  assert.match(language[0].text, /ENTER LANGUAGE=PCL/);
  // PJL lines belong to no other group: not to "unknown", nor to a group combined with a name
  assert.ok((await views({ group: 'unknown' })).every((v) => v.kind !== 'pjl' && v.kind !== 'uel'));
  assert.equal((await views({ group: 'job', name: 'enter language' })).length, 0);
});

test('a million rows: filters, outline and windows stay fast', () => {
  const c = new CommandIndex(16);
  const text = BY_KEY.get('TEXT').id;
  const ff = BY_KEY.get('<FF>').id;
  const px = BY_KEY.get('*pX').id;
  const n = 1_000_000;
  for (let i = 0; i < n; i++) {
    const r = i % 100;
    if (r === 99) c.append(KIND.control, i * 4, 1, ff, 12, Math.floor(i / 100) + 1, 0);
    else if (r % 2) c.append(KIND.param, i * 4, 4, px, r, Math.floor(i / 100) + 1, 0);
    else c.append(KIND.text, i * 4, 3, text, NaN, Math.floor(i / 100) + 1, 0);
  }
  let t = performance.now();
  const rows = findRows(c, { name: 'form feed' });
  assert.equal(rows.length, n / 100);
  const outline = buildOutline(c, n / 100);
  assert.equal(outline.length, n / 100);
  const views = [];
  for (let r = 500_000; r < 500_200; r++) views.push(commandView(c, r, null));
  assert.equal(views.length, 200);
  t = performance.now() - t;
  assert.ok(t < 2000, `took ${Math.round(t)} ms`);
  assert.equal(c.rowAt(500_000 * 4 + 1), 500_000);
});
