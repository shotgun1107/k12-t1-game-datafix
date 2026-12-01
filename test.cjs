'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { openGame } = require('./engine.cjs');
const scenario = require('./scenario.json');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'k12-game-'));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  return path.join(dir, 'db.sqlite');
}

const migrationPath = path.join(__dirname, 'k12', 'migrations', 'S0-S1.json');
const migration = fs.existsSync(migrationPath) ? JSON.parse(fs.readFileSync(migrationPath, 'utf8')) : null;
const original = { ...scenario, expanded: false };

function migrate(dbPath) {
  const db = new DatabaseSync(dbPath);
  try {
    for (const query of migration.checks) assert.equal(Object.values(db.prepare(query).get())[0], 1);
    db.exec(migration.sql);
    for (const query of migration.checks) assert.equal(Object.values(db.prepare(query).get())[0], 1);
  } finally {
    db.close();
  }
}

test('application plays, scores, and reopens SQLite state', t => {
  const dbPath = fixture(t);
  openGame(dbPath, original).close();
  if (scenario.expanded) migrate(dbPath);
  const playId = randomBytes(16).toString('hex');
  let game = openGame(dbPath, scenario);
  try {
    assert.throws(() => game.play(1, 'bad-id'), TypeError);
    assert.throws(() => game.play(3), RangeError);
    const receipt = game.play(1, playId);
    assert.equal(receipt.hit, true);
    assert.equal(receipt.score, scenario.points);
    assert.throws(() => game.play(2, playId), RangeError);
    game.close();
    game = openGame(dbPath, scenario);
    assert.deepEqual(game.play(1, playId), receipt);
    assert.equal(game.state().round, 1);
    assert.equal(game.state().score, scenario.points);
  } finally {
    game.close();
  }
});

test('migration preserves a scored play and the old app queries', t => {
  const dbPath = fixture(t);
  const playId = randomBytes(16).toString('hex');
  const initial = openGame(dbPath, original);
  const receipt = initial.play(1, playId);
  initial.close();
  if (migration) migrate(dbPath);
  const db = new DatabaseSync(dbPath);
  try {
    assert.deepEqual(
      [...Object.values(db.prepare('SELECT play_id, round, score, lane FROM play_receipts WHERE play_id = ?').get(playId))],
      [playId, 1, scenario.points, 1],
    );
    if (migration) {
      assert.equal(db.prepare('SELECT best_streak FROM game_state WHERE id = 1').get().best_streak, 0);
    }
  } finally {
    db.close();
  }
  const oldApp = openGame(dbPath, original);
  try {
    assert.deepEqual(oldApp.play(1, playId), receipt);
    assert.equal(oldApp.state().score, scenario.points);
    assert.equal(oldApp.play(2).round, 2);
  } finally {
    oldApp.close();
  }
});
