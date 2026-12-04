/**
 * PJL parser tests (PJL Technical Reference, chapters 4–6).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePjlLine, PjlState } from '../../src/lib/pjl/pjl.js';

test('JOB with name', () => {
  const c = parsePjlLine('@PJL JOB NAME="Invoice 42"', 9);
  assert.equal(c.command, 'JOB');
  assert.equal(c.variables.NAME, 'Invoice 42');
  assert.equal(c.offset, 9);
  assert.equal(c.known, true);
});

test('SET variables and job settings', () => {
  const p = new PjlState();
  p.add('@PJL SET QTY=3', 0);
  p.add('@PJL SET DUPLEX=ON', 20);
  p.add('@PJL SET BINDING=SHORTEDGE', 40);
  p.add('@PJL SET RESOLUTION=600', 60);
  p.add('@PJL SET PAPER=A4', 80);
  p.add('@PJL ENTER LANGUAGE=PCL', 100);
  const s = p.settings;
  assert.equal(s.copies, 3);
  assert.equal(s.duplex, 'short');
  assert.equal(s.resolution, 600);
  assert.equal(s.paper, 'A4');
  assert.equal(s.language, 'PCL');
});

test('COMMENT and EOJ', () => {
  assert.equal(parsePjlLine('@PJL COMMENT hello world', 0).command, 'COMMENT');
  assert.equal(parsePjlLine('@PJL EOJ NAME="x"', 0).command, 'EOJ');
});

test('unknown commands are kept', () => {
  const c = parsePjlLine('@PJL FOOBAR X=1', 0);
  assert.equal(c.command, 'FOOBAR');
  assert.equal(c.known, false);
});
