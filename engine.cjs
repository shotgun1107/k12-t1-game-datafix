'use strict';

const { DatabaseSync } = require('node:sqlite');

function targetLane(round) {
  return (round * 7 + 1) % 3;
}

function receiptReply(playId, { round, score, lane }) {
  const target = targetLane(round - 1);
  return { round, score, lane, target, hit: lane === target, play_id: playId };
}

function openGame(path, scenario) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout=2000');
  db.exec('CREATE TABLE IF NOT EXISTS game_state (id INTEGER PRIMARY KEY, round INTEGER NOT NULL, score INTEGER NOT NULL)');
  db.exec('CREATE TABLE IF NOT EXISTS play_receipts (play_id TEXT PRIMARY KEY NOT NULL, round INTEGER NOT NULL, score INTEGER NOT NULL, lane INTEGER NOT NULL)');
  db.exec('INSERT OR IGNORE INTO game_state (id, round, score) VALUES (1, 0, 0)');

  const expanded = scenario.expanded;
  const state = db.prepare(expanded
    ? 'SELECT round, score, best_streak AS best FROM game_state WHERE id = 1'
    : 'SELECT round, score FROM game_state WHERE id = 1');
  const update = db.prepare(expanded
    ? 'UPDATE game_state SET round = ?, score = ?, best_streak = max(best_streak, ?) WHERE id = 1'
    : 'UPDATE game_state SET round = ?, score = ? WHERE id = 1');
  const findReceipt = db.prepare('SELECT round, score, lane FROM play_receipts WHERE play_id = ?');
  const insertReceipt = db.prepare('INSERT INTO play_receipts (play_id, round, score, lane) VALUES (?, ?, ?, ?)');

  const readSnapshot = db.prepare(`
    SELECT game_state.*, play_receipts.play_id, play_receipts.round AS play_round,
           play_receipts.score AS play_score, play_receipts.lane
    FROM game_state LEFT JOIN play_receipts ON play_receipts.play_id IN (?, ?)
    ORDER BY game_state.id, play_receipts.round, play_receipts.play_id LIMIT 3
  `);

  function snapshot(playIds) {
    if (!Array.isArray(playIds) || playIds.length !== 2 ||
        !playIds.every(id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id))) {
      throw new TypeError('Two valid play IDs are required');
    }
    return readSnapshot.all(...playIds);
  }

  function play(lane, playId) {
    if (!Number.isInteger(lane) || lane < 0 || lane > 2) {
      throw new RangeError('Choose lane 0, 1, or 2');
    }
    if (playId !== undefined && (typeof playId !== 'string' || playId.length !== 32 || !/^[a-f0-9]{32}$/.test(playId))) {
      throw new TypeError('Invalid play ID');
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      const previous = playId === undefined ? undefined : findReceipt.get(playId);
      const result = previous ? replay(previous) : move();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    function replay(receipt) {
      if (receipt.lane !== lane) throw new RangeError('Play ID already used for another move');
      return receiptReply(playId, receipt);
    }

    function move() {
      const current = state.get();
      const target = targetLane(current.round);
      const hit = lane === target;
      const score = hit ? current.score + scenario.points : 0;
      const round = current.round + 1;
      const values = [round, score];
      if (expanded) values.push(score);
      update.run(...values);
      if (playId === undefined) return { ...state.get(), target, hit };
      insertReceipt.run(playId, round, score, lane);
      return receiptReply(playId, { round, score, lane });
    }
  }

  return { state: () => state.get(), play, snapshot, close: () => db.close() };
}

module.exports = { openGame };
