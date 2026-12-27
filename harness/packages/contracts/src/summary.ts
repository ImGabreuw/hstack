export type Summary = {
  tasks: string[];
  tools: string[];
  files: string[];
  truncated: boolean;
  transcriptBytes: number;
};

export type Prior = {
  session_id: string;
  updated_at: number;
  summary: Summary;
};
