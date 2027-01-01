import { test, expect } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SourceStore } from '@hstack/storage/bun';
import { syncTranscripts } from '../src/transcripts.ts';

const line = (value: Record<string, unknown>) => JSON.stringify(value) + '\n';

function withProjects(run: (projects: string, source: SourceStore) => void) {
  return () => {
    const dir = mkdtempSync(join(tmpdir(), 'collector-transcripts-'));
    const projects = join(dir, 'projects');
    const source = new SourceStore(dir);
    try {
      run(projects, source);
    } finally {
      source.close();
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

function sessionFile(projects: string) {
  const project = join(projects, '-home-user-app');
  mkdirSync(project, { recursive: true });
  return join(project, 'sess-1.jsonl');
}

test(
  'reads complete lines only and records the position',
  withProjects((projects, source) => {
    const file = sessionFile(projects);
    writeFileSync(
      file,
      line({ type: 'user', uuid: 'u1', timestamp: '2026-12-30T10:00:00.000Z', accountUuid: 'acc-1' }) +
        line({ type: 'assistant', uuid: 'u2', timestamp: '2026-12-30T10:00:01.000Z' }) +
        '{"type":"assistant","uuid":"u3"', // still being written
    );

    expect(syncTranscripts(source.db, projects)).toBe(2);

    const rows = source.db
      .query<{ line_type: string; entry_uuid: string; byte_offset: number }, []>(
        'SELECT line_type, entry_uuid, byte_offset FROM source_transcript_line ORDER BY byte_offset',
      )
      .all();
    expect(rows.map((row) => row.line_type)).toEqual(['user', 'assistant']);
    expect(rows.map((row) => row.entry_uuid)).toEqual(['u1', 'u2']);

    const queued = source.db
      .query<{ session_id: string }, []>('SELECT session_id FROM processing_queue')
      .all();
    expect(queued).toEqual([{ session_id: 'sess-1' }]);
  }),
);

test(
  'a later sync reads only what was appended',
  withProjects((projects, source) => {
    const file = sessionFile(projects);
    writeFileSync(file, line({ type: 'user', uuid: 'u1' }));
    syncTranscripts(source.db, projects);

    appendFileSync(file, line({ type: 'assistant', uuid: 'u2' }));
    expect(syncTranscripts(source.db, projects)).toBe(1);
    expect(syncTranscripts(source.db, projects)).toBe(0);

    const count = source.db
      .query<{ n: number }, []>('SELECT count(*) AS n FROM source_transcript_line')
      .get();
    expect(count?.n).toBe(2);
  }),
);

test(
  'a rewritten file starts a new generation and is read again',
  withProjects((projects, source) => {
    const file = sessionFile(projects);
    writeFileSync(file, line({ type: 'user', uuid: 'old-1' }) + line({ type: 'user', uuid: 'old-2' }));
    syncTranscripts(source.db, projects);

    writeFileSync(file, line({ type: 'user', uuid: 'new-1' }));
    expect(syncTranscripts(source.db, projects)).toBe(1);

    const generations = source.db
      .query<{ generation: number }, []>(
        'SELECT generation FROM source_transcript_file ORDER BY generation',
      )
      .all();
    expect(generations.map((row) => row.generation)).toEqual([1, 2]);
  }),
);

test(
  'stores the line without account keys and keeps unparseable lines',
  withProjects((projects, source) => {
    const file = sessionFile(projects);
    writeFileSync(
      file,
      line({
        type: 'user',
        uuid: 'u1',
        organizationUuid: 'org-1',
        attachment: { type: 'credential_org', organizationUuid: 'org-2' },
        prompt: 'keep me',
      }) +
        'not json at all\n',
    );
    syncTranscripts(source.db, projects);

    const rows = source.db
      .query<{ line_type: string; payload: Uint8Array }, []>(
        'SELECT line_type, payload FROM source_transcript_line ORDER BY byte_offset',
      )
      .all();
    expect(rows.map((row) => row.line_type)).toEqual(['user', 'unparsed']);

    const payload = new TextDecoder().decode(Bun.gunzipSync(rows[0].payload));
    expect(payload).toContain('keep me');
    expect(payload).not.toContain('org-1');
    expect(payload).not.toContain('org-2');
  }),
);

test(
  'discovers subagent transcripts and their metadata',
  withProjects((projects, source) => {
    const sessionDir = join(projects, '-home-user-app', 'sess-1', 'subagents');
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(join(sessionDir, 'agent-a1.jsonl'), line({ type: 'user', uuid: 's1' }));
    writeFileSync(join(sessionDir, 'agent-a1.meta.json'), JSON.stringify({ agentType: 'explorer' }));

    syncTranscripts(source.db, projects);

    const files = source.db
      .query<{ kind: string; session_id: string; agent_id: string }, []>(
        'SELECT kind, session_id, agent_id FROM source_transcript_file ORDER BY kind',
      )
      .all();
    expect(files).toEqual([
      { kind: 'subagent', session_id: 'sess-1', agent_id: 'agent-a1' },
      { kind: 'subagent_meta', session_id: 'sess-1', agent_id: 'agent-a1' },
    ]);
  }),
);
