import { Database } from 'bun:sqlite';
import { telemetrySchema } from './schema.ts';
import {
  chmodSync,
  closeSync,
  constants,
  lstatSync,
  openSync,
  fstatSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { Prior, Summary } from '@harness/contracts/summary';
import type { EventName as HookEventName } from '@harness/contracts/protocol';
import { digest, privateDir } from '@harness/utils/filesystem';
import { emptySummary, mergeSummary } from '@harness/utils/memory';
import { stateDatabasePath } from './path.ts';
export type Observation = {
  project: string;
  session: string;
  event: HookEventName;
  invocation?: string;
  tool: string;
  paths: string[];
};
type SummaryRow = {
  summary: string;
  session_id: string;
  updated_at: number;
};
const schema = `
CREATE TABLE IF NOT EXISTS sessions(project_id TEXT NOT NULL, session_id TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, ended_at INTEGER, PRIMARY KEY(project_id, session_id));
CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, session_id TEXT NOT NULL, event TEXT NOT NULL, tool TEXT NOT NULL, paths TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS events_session ON events(project_id, session_id, created_at);
CREATE TABLE IF NOT EXISTS summaries(project_id TEXT NOT NULL, session_id TEXT NOT NULL, summary TEXT NOT NULL, fingerprint TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(project_id, session_id));
CREATE INDEX IF NOT EXISTS summaries_recent ON summaries(project_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS checkpoints(project_id TEXT NOT NULL, session_id TEXT NOT NULL, kind TEXT NOT NULL, fingerprint TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(project_id, session_id, kind, fingerprint));
CREATE TABLE IF NOT EXISTS memories(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS session_titles(session_id TEXT PRIMARY KEY, title TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS memories_recent ON memories(project_id, created_at DESC);
`;
export class Store {
  readonly db: Database;
  constructor(directory: string) {
    privateDir(directory);
    const path = stateDatabasePath(directory);
    const fd = openSync(
      path,
      constants.O_CREAT |
        constants.O_RDWR |
        constants.O_NOFOLLOW |
        constants.O_NONBLOCK,
      0o600,
    );
    try {
      const stat = fstatSync(fd);
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        (process.getuid && stat.uid !== process.getuid())
      )
        throw new Error('unsafe database');
    } finally {
      closeSync(fd);
    }
    if (lstatSync(path).isSymbolicLink()) throw new Error('unsafe database');
    if ((lstatSync(path).mode & 0o777) !== 0o600) chmodSync(path, 0o600);
    this.db = new Database(path);
    try {
      this.db.exec('PRAGMA busy_timeout=350; PRAGMA synchronous=NORMAL;');
      this.db.exec('PRAGMA journal_mode=WAL;');
      this.db.transaction(() => {
        this.db.exec(schema);
        this.db.exec(telemetrySchema);
      })();
    } catch (e) {
      this.db.close();
      throw e;
    }
  }
  close(): void {
    this.db.close();
  }
  touch(project: string, session: string, now = Date.now()): void {
    this.db
      .query(
        'INSERT INTO sessions(project_id,session_id,created_at,last_seen) VALUES(?,?,?,?) ON CONFLICT(project_id,session_id) DO UPDATE SET last_seen=max(last_seen,excluded.last_seen)',
      )
      .run(project, session, now, now);
  }
  observe(o: Observation, now = Date.now()): boolean {
    const id = o.invocation
      ? digest(JSON.stringify([o.project, o.session, o.event, o.invocation]))
      : randomUUID();
    return this.db
      .transaction(() => {
        this.touch(o.project, o.session, now);
        const result = this.db
          .query('INSERT OR IGNORE INTO events VALUES(?,?,?,?,?,?,?)')
          .run(
            id,
            o.project,
            o.session,
            o.event,
            o.tool,
            JSON.stringify(o.paths),
            now,
          );
        return result.changes > 0;
      })
      .immediate();
  }
  title(session: string, title: string, now = Date.now()): void {
    this.db
      .query(
        'INSERT INTO session_titles VALUES(?,?,?) ON CONFLICT(session_id) DO UPDATE SET title=excluded.title, updated_at=excluded.updated_at',
      )
      .run(session, title, now);
  }
  checkpoint(
    project: string,
    session: string,
    kind: string,
    summary: Summary,
    now = Date.now(),
  ): Summary {
    return this.db
      .transaction(() => {
        this.touch(project, session, now);
        const row = this.db
          .query<
            SummaryRow,
            [string, string]
          >('SELECT summary,session_id,updated_at FROM summaries WHERE project_id=? AND session_id=?')
          .get(project, session);
        const prev = row
          ? (JSON.parse(row.summary) as Summary)
          : emptySummary();
        const events = this.db
          .query<
            {
              tool: string;
              paths: string;
            },
            [string, string]
          >(
            'SELECT tool,paths FROM events WHERE project_id=? AND session_id=? ORDER BY created_at DESC LIMIT 200',
          )
          .all(project, session);
        const observed = {
          ...emptySummary(),
          tools: events.map((e) => e.tool).reverse(),
          files: events
            .flatMap((e) => JSON.parse(e.paths) as string[])
            .reverse(),
        };
        const merged = mergeSummary(mergeSummary(prev, summary), observed);
        const body = JSON.stringify(merged);
        const fingerprint = digest(body);
        if (merged.files.length || merged.tools.length || merged.tasks.length)
          this.db
            .query(
              'INSERT INTO summaries VALUES(?,?,?,?,?) ON CONFLICT(project_id,session_id) DO UPDATE SET summary=excluded.summary,fingerprint=excluded.fingerprint,updated_at=excluded.updated_at WHERE summaries.fingerprint<>excluded.fingerprint',
            )
            .run(project, session, body, fingerprint, now);
        this.db
          .query('INSERT OR IGNORE INTO checkpoints VALUES(?,?,?,?,?)')
          .run(project, session, kind, fingerprint, now);
        if (kind === 'SessionEnd')
          this.db
            .query(
              'UPDATE sessions SET ended_at=? WHERE project_id=? AND session_id=? AND ended_at IS NULL',
            )
            .run(now, project, session);
        return merged;
      })
      .immediate();
  }
  recent(
    project: string,
    session: string,
    includeCurrent: boolean,
    days: number,
  ): Prior[] {
    return this.db
      .query<SummaryRow, [string, number, number, string]>(
        'SELECT summary,session_id,updated_at FROM summaries WHERE project_id=? AND updated_at>=? AND (?=1 OR session_id<>?) ORDER BY updated_at DESC LIMIT 3',
      )
      .all(
        project,
        Date.now() - days * 86400000,
        includeCurrent ? 1 : 0,
        session,
      )
      .map((row) => ({ ...row, summary: JSON.parse(row.summary) as Summary }));
  }
  addMemory(project: string, text: string): void {
    this.db
      .query('INSERT OR IGNORE INTO memories VALUES(?,?,?,?)')
      .run(digest(JSON.stringify([project, text])), project, text, Date.now());
  }
  notes(project: string): string[] {
    return this.db
      .query<
        {
          content: string;
        },
        [string]
      >(
        'SELECT content FROM memories WHERE project_id=? ORDER BY created_at DESC LIMIT 10',
      )
      .all(project)
      .map((row) => row.content);
  }
  prune(days: number): void {
    const cutoff = Date.now() - days * 86400000;
    this.db
      .transaction(() => {
        for (const table of ['events', 'summaries', 'checkpoints'])
          this.db
            .query(
              'DELETE FROM ' +
                table +
                ' WHERE EXISTS (SELECT 1 FROM sessions s WHERE s.project_id=' +
                table +
                '.project_id AND s.session_id=' +
                table +
                '.session_id AND s.last_seen < ?)',
            )
            .run(cutoff);
        this.db.query('DELETE FROM sessions WHERE last_seen < ?').run(cutoff);
      })
      .immediate();
  }
}
