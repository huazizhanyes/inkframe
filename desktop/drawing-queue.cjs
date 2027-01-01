const { DatabaseSync } = require('node:sqlite');

// Only this installation can enqueue work. Opening a copied project folder must
// not import someone else's pending submissions.
class DrawingQueue {
  constructor(file) {
    this.db = new DatabaseSync(file);
    this.db.exec(`CREATE TABLE IF NOT EXISTS pending (
      folder TEXT, id TEXT, run TEXT, position INTEGER, payload TEXT,
      PRIMARY KEY (folder, id))`);
  }

  add(folder, task, provider) {
    const { id, version, prompt, model, effort, layer, branch, draft, repair, refine } = task.args;
    const payload = JSON.stringify({ provider, continuing: task.continuing,
      args: { id, version, prompt, model, effort, layer, branch, draft, repair, refine } });
    this.db.prepare('INSERT OR REPLACE INTO pending VALUES (?, ?, ?, ?, ?)')
      .run(folder, id, task.runId, task.order, payload);
  }

  list(folder) {
    return this.db.prepare('SELECT id, run, position, payload FROM pending WHERE folder=? ORDER BY position')
      .all(folder).map(row => ({ ...JSON.parse(row.payload), id: row.id, runId: row.run, order: row.position }));
  }

  remove(folder, { id, runId }) {
    this.db.prepare('DELETE FROM pending WHERE folder=? AND id=? AND run=?').run(folder, id, runId);
  }

  reorder(folder, tasks, orders) {
    const update = this.db.prepare('UPDATE pending SET position=? WHERE folder=? AND id=? AND run=?');
    this.db.exec('BEGIN');
    try {
      tasks.forEach(({ id, runId }, i) => update.run(orders[i], folder, id, runId));
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}

module.exports = { DrawingQueue };
