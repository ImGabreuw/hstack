import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import type { Database } from 'bun:sqlite';
import {
  asArr,
  asNum,
  asObj,
  asStr,
  must,
  type Json,
  type TranscriptFile,
} from './read.ts';

// Characters per token. Used only to split the total the API reports between categories.
import { CHARS_PER_TOKEN } from './estimate.ts';

const categoryOf: Record<string, string> = {
  skill_listing: 'skill_listing',
  agent_listing_delta: 'agent_listing',
  mcp_instructions_delta: 'mcp_instructions',
  instructions: 'rule',
  nested_memory: 'rule',
  hook_additional_context: 'hook_context',
  edited_text_file: 'file_attachment',
  file: 'file_attachment',
};

type Pending = {
  category: string;
  chars: number | null;
  componentId: number | null;
  toolUseId: string | null;
  contentHash: string | null;
};

type ThreadState = {
  seq: number;
  inputChars: number;
  prev: { ctx: number; output: number } | null;
  pending: Pending[];
  live: number[];
  seen: Set<string>;
  turn: string | null;
  compacted: boolean;
};

const digest = (text: string) =>
  createHash('sha256').update(text).digest('hex');

const jsonLength = (value: unknown) => JSON.stringify(value).length;

const plain = (category: string, chars: number | null): Pending => ({
  category,
  chars,
  componentId: null,
  toolUseId: null,
  contentHash: null,
});

export function componentId(
  db: Database,
  kind: string,
  name: string,
  at: number,
): number {
  db.query(
    `INSERT INTO usage_component (kind, name, origin, first_seen_at, last_seen_at)
     VALUES (?, ?, 'unknown', ?, ?)
     ON CONFLICT (kind, name, origin) DO UPDATE SET
       first_seen_at = min(first_seen_at, excluded.first_seen_at),
       last_seen_at = max(last_seen_at, excluded.last_seen_at)`,
  ).run(kind, name, at, at);
  return must(
    db
      .query<
        { component_id: number },
        [string, string]
      >("SELECT component_id FROM usage_component WHERE kind = ? AND name = ? AND origin = 'unknown'")
      .get(kind, name),
    'component',
  ).component_id;
}

function resourceId(db: Database, path: string): number {
  db.query(
    `INSERT OR IGNORE INTO usage_resource (kind, locator, extension) VALUES ('file', ?, ?)`,
  ).run(path, extname(path) || null);
  return must(
    db
      .query<
        { resource_id: number },
        [string]
      >("SELECT resource_id FROM usage_resource WHERE kind = 'file' AND locator = ?")
      .get(path),
    'resource',
  ).resource_id;
}

function exists(db: Database, sql: string, value: string): boolean {
  return db.query(sql).get(value) !== null;
}

function promptOrNull(db: Database, promptId: string | null): string | null {
  if (!promptId) return null;
  return exists(db, 'SELECT 1 FROM usage_prompt WHERE prompt_id = ?', promptId)
    ? promptId
    : null;
}

function insertMainThread(
  db: Database,
  sessionId: string,
  file: TranscriptFile,
) {
  db.query(
    `INSERT INTO usage_thread (thread_id, session_id, kind, spawn_depth, started_at, ended_at)
     VALUES (?, ?, 'main', 0, ?, ?)`,
  ).run(sessionId, sessionId, file.firstAt, file.lastAt);
}

function insertSubagentThread(
  db: Database,
  sessionId: string,
  threadId: string,
  file: TranscriptFile,
) {
  const meta = file.meta ?? {};
  db.query(
    `INSERT INTO usage_thread (thread_id, session_id, kind, parent_thread_id, spawn_tool_use_id,
       agent_component_id, spawn_depth, started_at, ended_at)
     VALUES (?, ?, 'subagent', ?, ?, ?, ?, ?, ?)`,
  ).run(
    threadId,
    sessionId,
    sessionId,
    asStr(meta.toolUseId),
    componentId(db, 'agent', asStr(meta.agentType) ?? 'unknown', file.firstAt),
    Math.max(1, asNum(meta.spawnDepth) ?? 1),
    file.firstAt,
    file.lastAt,
  );
}

function insertPrompt(
  db: Database,
  sessionId: string,
  promptId: string,
  d: Json,
  at: number,
) {
  const seq = must(
    db
      .query<
        { n: number },
        [string]
      >('SELECT count(*) AS n FROM usage_prompt WHERE session_id = ?')
      .get(sessionId),
    'prompt count',
  ).n;
  db.query(
    `INSERT INTO usage_prompt (prompt_id, session_id, prompt_seq, prompt_source, permission_mode, git_branch, started_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    promptId,
    sessionId,
    seq + 1,
    asStr(d.promptSource),
    asStr(d.permissionMode),
    asStr(d.gitBranch),
    at,
  );
}

function setToolResult(
  db: Database,
  toolUseId: string,
  chars: number,
  outcome: string,
) {
  db.query(
    'UPDATE usage_tool_call SET result_chars = ?, outcome = ? WHERE tool_use_id = ?',
  ).run(chars, outcome, toolUseId);
}

function resultChars(content: unknown): number {
  if (typeof content === 'string') return content.length;
  return asArr(content).reduce<number>(
    (total, part) => total + (asStr(asObj(part).text)?.length ?? 0),
    0,
  );
}

function onUser(
  db: Database,
  sessionId: string,
  s: ThreadState,
  d: Json,
  at: number,
) {
  const promptId = asStr(d.promptId);
  if (
    promptId &&
    !exists(db, 'SELECT 1 FROM usage_prompt WHERE prompt_id = ?', promptId)
  )
    insertPrompt(db, sessionId, promptId, d, at);
  s.turn = promptId ?? s.turn;

  const message = asObj(d.message);
  const content =
    typeof message.content === 'string'
      ? [{ type: 'text', text: message.content }]
      : asArr(message.content);

  const skill = asStr(asObj(d.invokedSkill).name);
  if (d.isMeta === true && skill) {
    const text = content.map((part) => asStr(asObj(part).text) ?? '').join('');
    s.pending.push({
      category: 'skill_body',
      chars: text.length,
      componentId: componentId(db, 'skill', skill, at),
      toolUseId: null,
      contentHash: digest(text),
    });
    return;
  }

  for (const block of content) {
    const part = asObj(block);
    if (part.type === 'text') {
      const text = asStr(part.text) ?? '';
      s.pending.push(
        plain(
          d.isCompactSummary === true ? 'compact_summary' : 'user_prompt',
          text.length,
        ),
      );
    } else if (part.type === 'tool_result') {
      const toolUseId = asStr(part.tool_use_id);
      const chars = resultChars(part.content);
      s.pending.push({ ...plain('tool_result', chars), toolUseId });
      if (toolUseId)
        setToolResult(
          db,
          toolUseId,
          chars,
          d.toolDenialKind
            ? 'rejected'
            : part.is_error === true
              ? 'failure'
              : 'success',
        );
    }
  }
}

function onCompaction(
  db: Database,
  threadId: string,
  s: ThreadState,
  d: Json,
  at: number,
) {
  s.compacted = true;
  const meta = asObj(d.compactMetadata);
  const trigger =
    meta.trigger === 'auto' || meta.trigger === 'manual'
      ? meta.trigger
      : 'unknown';
  db.query(
    `INSERT OR IGNORE INTO usage_compaction (compaction_id, thread_id, prompt_id, trigger, next_thread_seq,
       pre_tokens, post_tokens, duration_ms, occurred_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    asStr(d.uuid) ?? `${threadId}:${at}`,
    threadId,
    promptOrNull(db, s.turn),
    trigger,
    s.seq + 1,
    asNum(meta.preTokens),
    asNum(meta.postTokens),
    asNum(meta.durationMs),
    at,
  );
}

// The listing has one "- name: description" line per skill. Its length is what that skill costs in every request of the thread.
function listing(
  db: Database,
  threadId: string,
  componentRowId: number,
  listingChars: number | null,
  at: number,
) {
  db.query(
    'INSERT OR IGNORE INTO usage_component_listing (thread_id, component_id, listing_chars, listed_at) VALUES (?, ?, ?, ?)',
  ).run(threadId, componentRowId, listingChars, at);
}

function onAttachment(
  db: Database,
  threadId: string,
  s: ThreadState,
  d: Json,
  at: number,
) {
  const x = asObj(d.attachment);
  const kind = asStr(x.type) ?? '';

  if (kind === 'prompt_snapshot') {
    if (x.systemPrompt)
      s.pending.push(plain('system_prompt', jsonLength(x.systemPrompt)));
    if (x.tools) s.pending.push(plain('tool_schema', jsonLength(x.tools)));
  } else if (kind === 'instructions') {
    for (const entry of asArr(x.files)) {
      const file = asObj(entry);
      const path = asStr(file.path) ?? '';
      const content = asStr(file.content) ?? '';
      const category = path.includes('/memory/') ? 'memory' : 'rule';
      s.pending.push({
        category,
        chars: content.length,
        componentId: componentId(db, category, path, at),
        toolUseId: null,
        contentHash: digest(content),
      });
    }
  } else if (kind === 'nested_memory') {
    const path = asStr(x.path) ?? '';
    const content = asStr(asObj(x.content).content) ?? '';
    s.pending.push({
      category: 'rule',
      chars: content.length,
      componentId: componentId(db, 'rule', path, at),
      toolUseId: null,
      contentHash: digest(content),
    });
  } else if (d.rendered !== undefined && d.rendered !== null) {
    // A hook's injected context belongs to the hook that produced it.
    const hook = kind === 'hook_additional_context' ? asStr(x.hookName) : null;
    s.pending.push({
      ...plain(categoryOf[kind] ?? 'system_reminder', jsonLength(d.rendered)),
      componentId: hook ? componentId(db, 'hook', hook, at) : null,
    });
  }

  if (kind === 'skill_listing') {
    const lines = (asStr(x.content) ?? '').split('\n');
    for (const name of asArr(x.names)) {
      const skill = asStr(name);
      if (!skill) continue;
      const line = lines.find((text) => text.startsWith(`- ${skill}: `));
      listing(
        db,
        threadId,
        componentId(db, 'skill', skill, at),
        line === undefined ? null : line.length + 1,
        at,
      );
    }
  }
}

function setLastSeq(db: Database, itemId: number, seq: number) {
  db.query(
    'UPDATE usage_context_item SET last_thread_seq = max(first_thread_seq, ?) WHERE item_id = ?',
  ).run(seq, itemId);
}

function insertItems(
  db: Database,
  threadId: string,
  s: ThreadState,
  items: Array<Pending & { tokens: number }>,
) {
  for (const item of items) {
    const toolUseId =
      item.toolUseId &&
      exists(
        db,
        'SELECT 1 FROM usage_tool_call WHERE tool_use_id = ?',
        item.toolUseId,
      )
        ? item.toolUseId
        : null;
    const result = db
      .query(
        `INSERT INTO usage_context_item (thread_id, prompt_id, category, component_id, content_hash,
           tool_use_id, chars, attributed_tokens, first_thread_seq, last_thread_seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        threadId,
        promptOrNull(db, s.turn),
        item.category,
        item.componentId,
        item.contentHash,
        toolUseId,
        item.chars,
        item.tokens,
        s.seq,
        s.seq,
      );
    s.live.push(Number(result.lastInsertRowid));
  }
}

function writeRequest(
  db: Database,
  sessionId: string,
  threadId: string,
  s: ThreadState,
  requestId: string,
  d: Json,
  m: Json,
  at: number,
  sub: boolean,
) {
  const usage = asObj(m.usage);
  const input = asNum(usage.input_tokens) ?? 0;
  const output = asNum(usage.output_tokens) ?? 0;
  const read = asNum(usage.cache_read_input_tokens) ?? 0;
  const write = asNum(usage.cache_creation_input_tokens) ?? 0;
  const cache = asObj(usage.cache_creation);
  const ctx = input + write + read;
  const prev = s.prev;
  const reset = prev === null || s.compacted;
  const growth =
    prev === null || s.compacted ? ctx : Math.max(0, ctx - prev.ctx);

  db.query(
    `INSERT INTO usage_request (request_id, session_id, thread_id, prompt_id, thread_seq, message_id, model, effort,
       query_class, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
       cache_write_5m_tokens, cache_write_1h_tokens, context_growth_tokens, stop_reason, occurred_at,
       from_otel, from_transcript)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1)`,
  ).run(
    requestId,
    sessionId,
    threadId,
    promptOrNull(db, s.turn),
    s.seq,
    asStr(m.id),
    asStr(m.model),
    asStr(d.effort),
    sub ? 'subagent' : 'main',
    input,
    output,
    read,
    write,
    asNum(cache.ephemeral_5m_input_tokens),
    asNum(cache.ephemeral_1h_input_tokens),
    growth,
    asStr(m.stop_reason),
    at,
  );

  // Items stay resident until a compaction removes them, or until the thread ends.
  if (s.compacted) {
    for (const itemId of s.live) setLastSeq(db, itemId, s.seq - 1);
    s.live = [];
  }

  let left = growth;
  const items: Array<Pending & { tokens: number }> = [];
  if (!reset && prev) {
    const fromOutput = Math.min(prev.output, left);
    left -= fromOutput;
    const toolInput = Math.min(
      fromOutput,
      Math.round(s.inputChars / CHARS_PER_TOKEN),
    );
    if (toolInput)
      items.push({ ...plain('tool_input', s.inputChars), tokens: toolInput });
    if (fromOutput - toolInput)
      items.push({
        ...plain('model_output', null),
        tokens: fromOutput - toolInput,
      });
  }

  const estimates = s.pending.map((p) =>
    Math.round((p.chars ?? 0) / CHARS_PER_TOKEN),
  );
  const total = estimates.reduce((sum, value) => sum + value, 0);
  const scale = total > 0 ? Math.min(1, left / total) : 0;
  let assigned = 0;
  s.pending.forEach((p, index) => {
    const tokens = Math.trunc((estimates[index] ?? 0) * scale);
    assigned += tokens;
    items.push({ ...p, tokens });
  });
  if (left - assigned > 0)
    items.push({ ...plain('unattributed', null), tokens: left - assigned });

  insertItems(db, threadId, s, items);
  s.pending = [];
  s.prev = { ctx, output };
  s.compacted = false;
  s.inputChars = 0;
}

function writeToolUses(
  db: Database,
  sessionId: string,
  threadId: string,
  s: ThreadState,
  requestId: string,
  m: Json,
  at: number,
) {
  for (const block of asArr(m.content)) {
    const part = asObj(block);
    if (part.type !== 'tool_use') continue;
    const toolUseId = asStr(part.id);
    if (!toolUseId) continue;
    const name = asStr(part.name) ?? 'unknown';
    const input = asObj(part.input);
    const inputChars = JSON.stringify(part.input ?? {}).length;
    s.inputChars += inputChars;

    const toolComponent = componentId(db, 'tool', name, at);
    const head =
      name === 'Bash'
        ? (asStr(input.command)?.trim().split(/\s+/)[0] ?? null)
        : null;
    db.query(
      `INSERT OR IGNORE INTO usage_tool_call (tool_use_id, session_id, thread_id, prompt_id, request_id,
         tool_component_id, command_head, input_chars, outcome, occurred_at)
       VALUES (?, ?, ?, (SELECT prompt_id FROM usage_request WHERE request_id = ?), ?, ?, ?, ?, 'unknown', ?)`,
    ).run(
      toolUseId,
      sessionId,
      threadId,
      requestId,
      requestId,
      toolComponent,
      head,
      inputChars,
      at,
    );

    const filePath = asStr(input.file_path);
    if (filePath)
      db.query(
        `INSERT OR IGNORE INTO usage_tool_call_resource (tool_use_id, resource_id, access, range_start, range_length)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        toolUseId,
        resourceId(db, filePath),
        name === 'Read' ? 'read' : 'write',
        asNum(input.offset),
        asNum(input.limit),
      );

    const invoked =
      name === 'Skill'
        ? asStr(input.skill)
        : name === 'Agent'
          ? (asStr(input.subagent_type) ?? 'general-purpose')
          : null;
    if (invoked) {
      const kind = name === 'Skill' ? 'skill' : 'agent';
      db.query(
        `INSERT OR IGNORE INTO usage_component_invocation (invocation_id, session_id, thread_id, prompt_id,
           component_id, tool_use_id, invoked_by, occurred_at)
         VALUES (?, ?, ?, (SELECT prompt_id FROM usage_request WHERE request_id = ?), ?, ?, 'model', ?)`,
      ).run(
        toolUseId,
        sessionId,
        threadId,
        requestId,
        componentId(db, kind, invoked, at),
        toolUseId,
        at,
      );
    }
  }
}

function onAssistant(
  db: Database,
  sessionId: string,
  threadId: string,
  sub: boolean,
  s: ThreadState,
  owned: Set<string>,
  d: Json,
  at: number,
) {
  const requestId = asStr(d.requestId);
  if (!requestId) return;
  // A request already written by an earlier file of this rebuild belongs to that file.
  if (owned.has(requestId) && !s.seen.has(requestId)) return;

  if (!s.seen.has(requestId)) {
    if (d.forkedFrom) return;
    s.seen.add(requestId);
    owned.add(requestId);
    s.seq += 1;
    writeRequest(
      db,
      sessionId,
      threadId,
      s,
      requestId,
      d,
      asObj(d.message),
      at,
      sub,
    );
  }
  writeToolUses(db, sessionId, threadId, s, requestId, asObj(d.message), at);
}

// Writes the rows derived from one transcript file. Files arrive with the session file first.
export function writeTranscriptFile(
  db: Database,
  sessionId: string,
  file: TranscriptFile,
  owned: Set<string>,
): void {
  const sub = file.kind === 'subagent';
  const threadId = sub && file.agentId ? file.agentId : sessionId;
  if (sub) insertSubagentThread(db, sessionId, threadId, file);
  else insertMainThread(db, sessionId, file);

  const s: ThreadState = {
    seq: 0,
    inputChars: 0,
    prev: null,
    pending: [],
    live: [],
    seen: new Set(),
    turn: null,
    compacted: false,
  };

  for (const line of file.lines) {
    const d = line.value;
    const at = line.at ?? file.firstAt;
    switch (d.type) {
      case 'user':
        onUser(db, sessionId, s, d, at);
        break;
      case 'system':
        if (d.subtype === 'compact_boundary')
          onCompaction(db, threadId, s, d, at);
        break;
      case 'attachment':
        onAttachment(db, threadId, s, d, at);
        break;
      case 'assistant':
        onAssistant(db, sessionId, threadId, sub, s, owned, d, at);
        break;
    }
  }

  for (const itemId of s.live) setLastSeq(db, itemId, s.seq);
}
