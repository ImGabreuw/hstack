const maxTitleLength = 200;

// Claude Code appends an "ai-title" record to the transcript as the session is named. The last one is current.
export function lastAiTitle(transcript: string): string | null {
  let title: string | null = null;
  for (const line of transcript.split('\n')) {
    if (!line.includes('"ai-title"')) continue;
    try {
      const record = JSON.parse(line) as { type?: unknown; aiTitle?: unknown };
      if (record.type !== 'ai-title' || typeof record.aiTitle !== 'string')
        continue;
      const trimmed = record.aiTitle.trim();
      if (trimmed) title = trimmed.slice(0, maxTitleLength);
    } catch {}
  }
  return title;
}
