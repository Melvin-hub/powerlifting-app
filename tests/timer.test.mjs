import test from 'node:test';
import assert from 'node:assert/strict';
import { createTimer } from '../app/js/timer.js';
import { memoryStorage } from '../app/js/store.js';

function clock(t = 1_000_000) { const c = () => t; c.add = (ms) => { t += ms; }; return c; }

test('décompte basé sur l\'heure de fin, survit à une relance', () => {
  const now = clock(), storage = memoryStorage();
  const t = createTimer({ now, storage });
  assert.equal(t.state(), 'idle');
  t.start(90);
  now.add(30_000);
  assert.equal(t.remaining(), 60);
  const t2 = createTimer({ now, storage });
  assert.equal(t2.remaining(), 60);
  assert.equal(t2.state(), 'running');
});

test('pause, reprise, ajout, fin', () => {
  const now = clock();
  const t = createTimer({ now, storage: memoryStorage() });
  t.start(60);
  now.add(10_000);
  t.pause();
  now.add(100_000);
  assert.equal(t.remaining(), 50);
  assert.equal(t.state(), 'paused');
  t.resume();
  t.add(15);
  now.add(5_000);
  assert.equal(t.remaining(), 60);
  now.add(61_000);
  assert.equal(t.remaining(), 0);
  assert.equal(t.state(), 'done');
  t.reset();
  assert.equal(t.state(), 'idle');
});
