import { createHash } from "node:crypto";
import {
  localDateKey,
  normalizeTimeZone
} from "./learning/family-time.js";

const BASELINE_KNOWLEDGE_POINTS = [
  "分数乘除法",
  "比和比例",
  "百分数",
  "圆",
  "圆柱与圆锥",
  "负数",
  "统计与扇形统计图",
  "比例与图形",
  "综合应用"
];

const BASELINE_STUDENT = {
  name: "六年级同学",
  grade: 6
};

export const BASELINE_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS students (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    grade INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS knowledge_points (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    position INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS mistakes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL,
    question TEXT NOT NULL,
    student_answer TEXT NOT NULL DEFAULT '',
    correct_answer TEXT NOT NULL,
    analysis TEXT NOT NULL DEFAULT '',
    knowledge_point TEXT NOT NULL,
    error_type TEXT NOT NULL,
    hint TEXT NOT NULL,
    method_steps TEXT NOT NULL DEFAULT '[]',
    common_errors TEXT NOT NULL DEFAULT '[]',
    diagnosis TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'new',
    consecutive_correct INTEGER NOT NULL DEFAULT 0,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    due_at TEXT,
    last_reviewed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(student_id) REFERENCES students(id)
  );

  CREATE TABLE IF NOT EXISTS attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mistake_id INTEGER NOT NULL,
    answer TEXT NOT NULL,
    is_correct INTEGER NOT NULL,
    feedback TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY(mistake_id) REFERENCES mistakes(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_mistakes_due
  ON mistakes(status, due_at);

  CREATE INDEX IF NOT EXISTS idx_attempts_mistake_id
  ON attempts(mistake_id, created_at);
`;

const BASELINE_REQUIRED_COLUMNS = {
  students: ["id", "name", "grade", "created_at"],
  knowledge_points: ["id", "name", "position"],
  mistakes: [
    "id",
    "student_id",
    "question",
    "student_answer",
    "correct_answer",
    "analysis",
    "knowledge_point",
    "error_type",
    "hint",
    "method_steps",
    "common_errors",
    "diagnosis",
    "status",
    "consecutive_correct",
    "attempt_count",
    "due_at",
    "last_reviewed_at",
    "created_at",
    "updated_at"
  ],
  attempts: [
    "id",
    "mistake_id",
    "answer",
    "is_correct",
    "feedback",
    "created_at"
  ]
};

export const AGENT_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS agent_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_type TEXT NOT NULL,
    goal TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'created'
      CHECK (status IN ('created', 'in_progress', 'awaiting_user', 'completed', 'failed')),
    started_at TEXT NOT NULL,
    finished_at TEXT,
    error_message TEXT
  );

  CREATE TABLE IF NOT EXISTS diagnoses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mistake_id INTEGER NOT NULL,
    agent_run_id INTEGER,
    knowledge_point TEXT,
    error_type TEXT,
    error_step TEXT NOT NULL DEFAULT '',
    missing_concept TEXT NOT NULL DEFAULT '',
    initial_hint TEXT NOT NULL DEFAULT '',
    confidence REAL,
    evidence TEXT NOT NULL DEFAULT '',
    knowledge_sources TEXT NOT NULL DEFAULT '[]',
    raw_output TEXT NOT NULL DEFAULT '{}',
    provider TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    prompt_version TEXT NOT NULL DEFAULT '',
    accepted_by_user INTEGER NOT NULL DEFAULT 0
      CHECK (accepted_by_user IN (0, 1)),
    accepted_at TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY(mistake_id) REFERENCES mistakes(id) ON DELETE CASCADE,
    FOREIGN KEY(agent_run_id) REFERENCES agent_runs(id) ON DELETE SET NULL
  );

  ALTER TABLE attempts ADD COLUMN outcome TEXT
    CHECK (outcome IN ('correct', 'partial', 'incorrect', 'ungraded'));
  ALTER TABLE attempts ADD COLUMN hint_level INTEGER;
  ALTER TABLE attempts ADD COLUMN independent INTEGER
    CHECK (independent IN (0, 1) OR independent IS NULL);
  ALTER TABLE attempts ADD COLUMN evaluation_source TEXT NOT NULL DEFAULT 'legacy_rule';
  ALTER TABLE attempts ADD COLUMN agent_run_id INTEGER
    REFERENCES agent_runs(id) ON DELETE SET NULL;

  UPDATE attempts
  SET outcome = CASE WHEN is_correct = 1 THEN 'correct' ELSE 'incorrect' END
  WHERE outcome IS NULL;

  CREATE TABLE IF NOT EXISTS hint_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mistake_id INTEGER NOT NULL,
    attempt_id INTEGER,
    agent_run_id INTEGER,
    hint_level INTEGER NOT NULL,
    content TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    FOREIGN KEY(mistake_id) REFERENCES mistakes(id) ON DELETE CASCADE,
    FOREIGN KEY(attempt_id) REFERENCES attempts(id) ON DELETE SET NULL,
    FOREIGN KEY(agent_run_id) REFERENCES agent_runs(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS review_schedule (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mistake_id INTEGER NOT NULL,
    next_review_at TEXT NOT NULL,
    interval_days INTEGER NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    rule_version TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL,
    superseded_at TEXT,
    FOREIGN KEY(mistake_id) REFERENCES mistakes(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS mastery_evidence (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mistake_id INTEGER NOT NULL,
    attempt_id INTEGER NOT NULL UNIQUE,
    evidence_type TEXT NOT NULL,
    rule_version TEXT NOT NULL,
    independent INTEGER NOT NULL CHECK (independent IN (0, 1)),
    created_at TEXT NOT NULL,
    FOREIGN KEY(mistake_id) REFERENCES mistakes(id) ON DELETE CASCADE,
    FOREIGN KEY(attempt_id) REFERENCES attempts(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS tool_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id INTEGER NOT NULL,
    tool_name TEXT NOT NULL,
    arguments_json TEXT NOT NULL DEFAULT '{}',
    result_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL,
    latency_ms INTEGER,
    error_message TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY(run_id) REFERENCES agent_runs(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS llm_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id INTEGER NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    prompt_version TEXT NOT NULL DEFAULT '',
    input_summary TEXT NOT NULL DEFAULT '',
    output_summary TEXT NOT NULL DEFAULT '',
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    latency_ms INTEGER,
    status TEXT NOT NULL,
    error_message TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY(run_id) REFERENCES agent_runs(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_diagnoses_mistake
  ON diagnoses(mistake_id, created_at);

  CREATE INDEX IF NOT EXISTS idx_hint_events_mistake
  ON hint_events(mistake_id, created_at);

  CREATE INDEX IF NOT EXISTS idx_review_schedule_due
  ON review_schedule(active, next_review_at);

  CREATE UNIQUE INDEX IF NOT EXISTS idx_review_schedule_one_active
  ON review_schedule(mistake_id) WHERE active = 1;

  CREATE INDEX IF NOT EXISTS idx_mastery_evidence_mistake
  ON mastery_evidence(mistake_id, created_at);

  CREATE INDEX IF NOT EXISTS idx_agent_runs_status
  ON agent_runs(status, started_at);

  CREATE INDEX IF NOT EXISTS idx_tool_calls_run
  ON tool_calls(run_id, created_at);

  CREATE INDEX IF NOT EXISTS idx_llm_calls_run
  ON llm_calls(run_id, created_at);
`;

const AGENT_SCHEMA_REQUIRED_COLUMNS = {
  agent_runs: [
    "id",
    "task_type",
    "goal",
    "status",
    "started_at",
    "finished_at",
    "error_message"
  ],
  diagnoses: [
    "id",
    "mistake_id",
    "agent_run_id",
    "knowledge_point",
    "error_type",
    "error_step",
    "missing_concept",
    "initial_hint",
    "confidence",
    "evidence",
    "knowledge_sources",
    "raw_output",
    "provider",
    "model",
    "prompt_version",
    "accepted_by_user",
    "accepted_at",
    "created_at"
  ],
  attempts: [
    "outcome",
    "hint_level",
    "independent",
    "evaluation_source",
    "agent_run_id"
  ],
  hint_events: [
    "id",
    "mistake_id",
    "attempt_id",
    "agent_run_id",
    "hint_level",
    "content",
    "source",
    "created_at"
  ],
  review_schedule: [
    "id",
    "mistake_id",
    "next_review_at",
    "interval_days",
    "reason",
    "rule_version",
    "active",
    "created_at",
    "superseded_at"
  ],
  mastery_evidence: [
    "id",
    "mistake_id",
    "attempt_id",
    "evidence_type",
    "rule_version",
    "independent",
    "created_at"
  ],
  tool_calls: [
    "id",
    "run_id",
    "tool_name",
    "arguments_json",
    "result_json",
    "status",
    "latency_ms",
    "error_message",
    "created_at"
  ],
  llm_calls: [
    "id",
    "run_id",
    "provider",
    "model",
    "prompt_version",
    "input_summary",
    "output_summary",
    "input_tokens",
    "output_tokens",
    "latency_ms",
    "status",
    "error_message",
    "created_at"
  ]
};

export const TOOLING_SCHEMA_SQL = `
  ALTER TABLE tool_calls ADD COLUMN idempotency_key TEXT;
  ALTER TABLE tool_calls ADD COLUMN updated_at TEXT;

  CREATE UNIQUE INDEX IF NOT EXISTS idx_tool_calls_idempotency
  ON tool_calls(tool_name, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

  CREATE TABLE IF NOT EXISTS mistake_drafts (
    id TEXT PRIMARY KEY,
    student_id INTEGER NOT NULL,
    question TEXT NOT NULL,
    student_answer TEXT NOT NULL DEFAULT '',
    correct_answer TEXT NOT NULL,
    analysis TEXT NOT NULL DEFAULT '',
    knowledge_point TEXT NOT NULL,
    error_type TEXT NOT NULL,
    diagnosis_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'draft'
      CHECK (status IN ('draft', 'saved', 'expired')),
    saved_mistake_id INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    FOREIGN KEY(student_id) REFERENCES students(id),
    FOREIGN KEY(saved_mistake_id) REFERENCES mistakes(id) ON DELETE SET NULL
  );

  CREATE INDEX IF NOT EXISTS idx_mistake_drafts_status
  ON mistake_drafts(status, expires_at);
`;

const TOOLING_SCHEMA_REQUIRED_COLUMNS = {
  tool_calls: ["idempotency_key", "updated_at"],
  mistake_drafts: [
    "id",
    "student_id",
    "question",
    "student_answer",
    "correct_answer",
    "analysis",
    "knowledge_point",
    "error_type",
    "diagnosis_json",
    "status",
    "saved_mistake_id",
    "created_at",
    "updated_at",
    "expires_at"
  ]
};

export const MISTAKE_EDITING_SCHEMA_SQL = `
  ALTER TABLE mistakes ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;

  CREATE TABLE IF NOT EXISTS mistake_edits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mistake_id INTEGER NOT NULL,
    revision_before INTEGER NOT NULL,
    revision_after INTEGER NOT NULL,
    changed_fields_json TEXT NOT NULL DEFAULT '[]',
    before_json TEXT NOT NULL DEFAULT '{}',
    after_json TEXT NOT NULL DEFAULT '{}',
    reset_learning INTEGER NOT NULL DEFAULT 0
      CHECK (reset_learning IN (0, 1)),
    edited_at TEXT NOT NULL,
    FOREIGN KEY(mistake_id) REFERENCES mistakes(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_mistake_edits_mistake
  ON mistake_edits(mistake_id, edited_at);
`;

const MISTAKE_EDITING_SCHEMA_REQUIRED_COLUMNS = {
  mistakes: ["revision"],
  mistake_edits: [
    "id",
    "mistake_id",
    "revision_before",
    "revision_after",
    "changed_fields_json",
    "before_json",
    "after_json",
    "reset_learning",
    "edited_at"
  ]
};

export const MULTI_PART_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS mistake_parts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mistake_id INTEGER NOT NULL,
    part_no INTEGER NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    prompt TEXT NOT NULL DEFAULT '',
    student_answer TEXT NOT NULL DEFAULT '',
    answer_type TEXT NOT NULL DEFAULT 'auto',
    comparison_rule TEXT NOT NULL DEFAULT 'auto',
    knowledge_point TEXT NOT NULL,
    hint TEXT NOT NULL DEFAULT '',
    explanation TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(mistake_id) REFERENCES mistakes(id) ON DELETE CASCADE
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_mistake_parts_active_no
  ON mistake_parts(mistake_id, part_no)
  WHERE active = 1;

  CREATE TABLE IF NOT EXISTS accepted_answers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    part_id INTEGER NOT NULL,
    position INTEGER NOT NULL,
    answer TEXT NOT NULL,
    variant_type TEXT NOT NULL DEFAULT 'expected',
    created_at TEXT NOT NULL,
    FOREIGN KEY(part_id) REFERENCES mistake_parts(id) ON DELETE CASCADE,
    UNIQUE(part_id, position)
  );

  CREATE TABLE IF NOT EXISTS attempt_part_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    attempt_id INTEGER NOT NULL,
    part_id INTEGER NOT NULL,
    raw_answer TEXT NOT NULL DEFAULT '',
    outcome TEXT NOT NULL
      CHECK (outcome IN ('correct', 'partial', 'incorrect', 'ungraded')),
    feedback TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    FOREIGN KEY(attempt_id) REFERENCES attempts(id) ON DELETE CASCADE,
    FOREIGN KEY(part_id) REFERENCES mistake_parts(id) ON DELETE CASCADE,
    UNIQUE(attempt_id, part_id)
  );

  ALTER TABLE mistake_drafts
  ADD COLUMN parts_json TEXT NOT NULL DEFAULT '[]';

  ALTER TABLE hint_events
  ADD COLUMN part_id INTEGER REFERENCES mistake_parts(id) ON DELETE SET NULL;

  INSERT INTO mistake_parts (
    mistake_id, part_no, label, prompt, student_answer, answer_type,
    comparison_rule, knowledge_point, hint, explanation, active,
    created_at, updated_at
  )
  SELECT
    m.id, 1, '', '', m.student_answer, 'auto', 'auto',
    m.knowledge_point, m.hint, m.diagnosis, 1, m.created_at, m.updated_at
  FROM mistakes m
  WHERE NOT EXISTS (
    SELECT 1 FROM mistake_parts p WHERE p.mistake_id = m.id
  );

  INSERT INTO accepted_answers (
    part_id, position, answer, variant_type, created_at
  )
  SELECT
    p.id, 1, m.correct_answer, 'legacy', m.created_at
  FROM mistake_parts p
  JOIN mistakes m ON m.id = p.mistake_id
  WHERE p.part_no = 1
    AND NOT EXISTS (
      SELECT 1 FROM accepted_answers a WHERE a.part_id = p.id
    );

  INSERT INTO attempt_part_results (
    attempt_id, part_id, raw_answer, outcome, feedback, created_at
  )
  SELECT
    a.id, p.id, a.answer,
    CASE WHEN a.is_correct = 1 THEN 'correct' ELSE 'incorrect' END,
    a.feedback, a.created_at
  FROM attempts a
  JOIN mistake_parts p ON p.mistake_id = a.mistake_id AND p.part_no = 1
  WHERE NOT EXISTS (
    SELECT 1 FROM attempt_part_results r
    WHERE r.attempt_id = a.id AND r.part_id = p.id
  );

  CREATE INDEX IF NOT EXISTS idx_accepted_answers_part
  ON accepted_answers(part_id, position);

  CREATE INDEX IF NOT EXISTS idx_attempt_part_results_attempt
  ON attempt_part_results(attempt_id);
`;

const MULTI_PART_SCHEMA_REQUIRED_COLUMNS = {
  mistake_parts: [
    "id",
    "mistake_id",
    "part_no",
    "label",
    "prompt",
    "student_answer",
    "answer_type",
    "comparison_rule",
    "knowledge_point",
    "hint",
    "explanation",
    "active",
    "created_at",
    "updated_at"
  ],
  accepted_answers: [
    "id",
    "part_id",
    "position",
    "answer",
    "variant_type",
    "created_at"
  ],
  attempt_part_results: [
    "id",
    "attempt_id",
    "part_id",
    "raw_answer",
    "outcome",
    "feedback",
    "created_at"
  ],
  mistake_drafts: ["parts_json"],
  hint_events: ["part_id"]
};

export const ATTEMPT_EVALUATION_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS attempt_evaluations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    attempt_id INTEGER NOT NULL UNIQUE,
    outcome TEXT NOT NULL
      CHECK (outcome IN ('correct', 'partial', 'incorrect', 'ungraded')),
    final_answer_assessment TEXT NOT NULL DEFAULT '',
    step_assessment_json TEXT NOT NULL DEFAULT '[]',
    first_error TEXT NOT NULL DEFAULT '',
    feedback TEXT NOT NULL DEFAULT '',
    next_hint_level INTEGER NOT NULL DEFAULT 0,
    mastery_evidence_json TEXT NOT NULL DEFAULT '[]',
    sources_json TEXT NOT NULL DEFAULT '[]',
    provider TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    prompt_version TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    FOREIGN KEY(attempt_id) REFERENCES attempts(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_attempt_evaluations_attempt
  ON attempt_evaluations(attempt_id);
`;

const ATTEMPT_EVALUATION_REQUIRED_COLUMNS = {
  attempt_evaluations: [
    "id",
    "attempt_id",
    "outcome",
    "final_answer_assessment",
    "step_assessment_json",
    "first_error",
    "feedback",
    "next_hint_level",
    "mastery_evidence_json",
    "sources_json",
    "provider",
    "model",
    "prompt_version",
    "created_at"
  ]
};

export const KNOWLEDGE_BASE_SCHEMA_SQL = `
  ALTER TABLE knowledge_points ADD COLUMN slug TEXT;
  ALTER TABLE knowledge_points ADD COLUMN aliases_json TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE knowledge_points ADD COLUMN unit TEXT NOT NULL DEFAULT '';
  ALTER TABLE knowledge_points ADD COLUMN textbook_version TEXT NOT NULL DEFAULT '';
  ALTER TABLE knowledge_points ADD COLUMN prerequisites_json TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE knowledge_points ADD COLUMN keywords_json TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE knowledge_points ADD COLUMN summary TEXT NOT NULL DEFAULT '';
  ALTER TABLE knowledge_points ADD COLUMN hint TEXT NOT NULL DEFAULT '';
  ALTER TABLE knowledge_points ADD COLUMN method_steps_json TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE knowledge_points ADD COLUMN common_errors_json TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE knowledge_points ADD COLUMN content_version TEXT NOT NULL DEFAULT '';
  ALTER TABLE knowledge_points
    ADD COLUMN review_status TEXT NOT NULL DEFAULT 'unreviewed'
      CHECK (review_status IN ('unreviewed', 'self_reviewed', 'teacher_reviewed'));
  ALTER TABLE knowledge_points ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';

  CREATE UNIQUE INDEX IF NOT EXISTS idx_knowledge_points_slug
  ON knowledge_points(slug)
  WHERE slug IS NOT NULL;

  CREATE TABLE IF NOT EXISTS knowledge_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_key TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL
      CHECK (kind IN ('self_authored_summary', 'textbook_outline', 'teacher_note')),
    title TEXT NOT NULL,
    publisher TEXT NOT NULL DEFAULT '',
    edition TEXT NOT NULL DEFAULT '',
    locator TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    verified_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS knowledge_chunks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    knowledge_point_id INTEGER NOT NULL,
    chunk_key TEXT NOT NULL,
    kind TEXT NOT NULL
      CHECK (kind IN ('concept', 'method', 'condition', 'common_error', 'example')),
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    citation TEXT NOT NULL,
    source_id INTEGER NOT NULL,
    position INTEGER NOT NULL,
    content_version TEXT NOT NULL,
    review_status TEXT NOT NULL DEFAULT 'self_reviewed'
      CHECK (review_status IN ('unreviewed', 'self_reviewed', 'teacher_reviewed')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(knowledge_point_id) REFERENCES knowledge_points(id) ON DELETE CASCADE,
    FOREIGN KEY(source_id) REFERENCES knowledge_sources(id) ON DELETE RESTRICT,
    UNIQUE(knowledge_point_id, chunk_key)
  );

  CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_point
  ON knowledge_chunks(knowledge_point_id, position);

  CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_kind
  ON knowledge_chunks(kind);

  CREATE TABLE IF NOT EXISTS knowledge_reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    knowledge_point_id INTEGER NOT NULL,
    content_version TEXT NOT NULL,
    checklist_version TEXT NOT NULL,
    status TEXT NOT NULL
      CHECK (status IN ('self_reviewed', 'teacher_reviewed', 'rejected')),
    reviewer TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    reviewed_at TEXT NOT NULL,
    FOREIGN KEY(knowledge_point_id) REFERENCES knowledge_points(id) ON DELETE CASCADE,
    UNIQUE(knowledge_point_id, content_version)
  );

  CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_chunks_fts USING fts5(
    chunk_id UNINDEXED,
    document,
    tokenize = 'unicode61'
  );
`;

const KNOWLEDGE_BASE_REQUIRED_COLUMNS = {
  knowledge_points: [
    "slug",
    "aliases_json",
    "unit",
    "textbook_version",
    "prerequisites_json",
    "keywords_json",
    "summary",
    "hint",
    "method_steps_json",
    "common_errors_json",
    "content_version",
    "review_status",
    "updated_at"
  ],
  knowledge_sources: [
    "id",
    "source_key",
    "kind",
    "title",
    "publisher",
    "edition",
    "locator",
    "note",
    "verified_at",
    "created_at",
    "updated_at"
  ],
  knowledge_chunks: [
    "id",
    "knowledge_point_id",
    "chunk_key",
    "kind",
    "title",
    "content",
    "citation",
    "source_id",
    "position",
    "content_version",
    "review_status",
    "created_at",
    "updated_at"
  ],
  knowledge_reviews: [
    "id",
    "knowledge_point_id",
    "content_version",
    "checklist_version",
    "status",
    "reviewer",
    "notes",
    "reviewed_at"
  ]
};

export const M6_LEARNING_EVIDENCE_SCHEMA_SQL = `
  DROP INDEX IF EXISTS idx_mastery_evidence_mistake;

  ALTER TABLE mastery_evidence RENAME TO mastery_evidence_v7;

  CREATE TABLE mastery_evidence (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mistake_id INTEGER NOT NULL,
    attempt_id INTEGER UNIQUE,
    evidence_type TEXT NOT NULL,
    rule_version TEXT NOT NULL,
    independent INTEGER CHECK (independent IN (0, 1) OR independent IS NULL),
    previous_status TEXT NOT NULL DEFAULT '',
    next_status TEXT NOT NULL DEFAULT '',
    outcome TEXT NOT NULL DEFAULT '',
    consecutive_independent_correct INTEGER NOT NULL DEFAULT 0,
    review_schedule_id INTEGER,
    reason TEXT NOT NULL DEFAULT '',
    detail_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    FOREIGN KEY(mistake_id) REFERENCES mistakes(id) ON DELETE CASCADE,
    FOREIGN KEY(attempt_id) REFERENCES attempts(id) ON DELETE CASCADE,
    FOREIGN KEY(review_schedule_id) REFERENCES review_schedule(id) ON DELETE SET NULL
  );

  INSERT INTO mastery_evidence (
    id, mistake_id, attempt_id, evidence_type, rule_version, independent,
    previous_status, next_status, outcome,
    consecutive_independent_correct, review_schedule_id, reason, detail_json,
    created_at
  )
  SELECT
    id, mistake_id, attempt_id, evidence_type, rule_version, independent,
    '', '', '', 0, NULL, 'legacy', '{}', created_at
  FROM mastery_evidence_v7;

  DROP TABLE mastery_evidence_v7;

  CREATE INDEX idx_mastery_evidence_mistake
  ON mastery_evidence(mistake_id, created_at);

  CREATE INDEX idx_mastery_evidence_schedule
  ON mastery_evidence(review_schedule_id);

  INSERT INTO review_schedule (
    mistake_id, next_review_at, interval_days, reason, rule_version, active,
    created_at, superseded_at
  )
  SELECT
    m.id,
    COALESCE(m.due_at, m.created_at),
    CASE WHEN m.status = 'mastered' THEN 7 ELSE 0 END,
    'migration_backfill',
    'm6-v1',
    1,
    COALESCE(m.created_at, datetime('now')),
    NULL
  FROM mistakes m
  WHERE NOT EXISTS (
    SELECT 1 FROM review_schedule rs
    WHERE rs.mistake_id = m.id AND rs.active = 1
  );

  UPDATE mistakes
  SET due_at = (
    SELECT rs.next_review_at FROM review_schedule rs
    WHERE rs.mistake_id = mistakes.id AND rs.active = 1
  )
  WHERE due_at IS NULL
    AND EXISTS (
      SELECT 1 FROM review_schedule rs
      WHERE rs.mistake_id = mistakes.id AND rs.active = 1
    );

  INSERT INTO mastery_evidence (
    mistake_id, attempt_id, evidence_type, rule_version, independent,
    previous_status, next_status, outcome,
    consecutive_independent_correct, review_schedule_id, reason, detail_json,
    created_at
  )
  SELECT
    a.mistake_id,
    a.id,
    'legacy_backfill',
    'legacy',
    a.independent,
    '',
    m.status,
    COALESCE(a.outcome, CASE WHEN a.is_correct = 1 THEN 'correct' ELSE 'incorrect' END),
    m.consecutive_correct,
    (
      SELECT rs.id FROM review_schedule rs
      WHERE rs.mistake_id = m.id AND rs.active = 1
      LIMIT 1
    ),
    'legacy_attempt',
    '{"source":"migration_v8"}',
    a.created_at
  FROM attempts a
  JOIN mistakes m ON m.id = a.mistake_id
  WHERE a.id = (
    SELECT MAX(a2.id) FROM attempts a2 WHERE a2.mistake_id = a.mistake_id
  )
    AND NOT EXISTS (
      SELECT 1 FROM mastery_evidence e WHERE e.attempt_id = a.id
    );
`;

const M6_LEARNING_EVIDENCE_REQUIRED_COLUMNS = {
  mastery_evidence: [
    "id",
    "mistake_id",
    "attempt_id",
    "evidence_type",
    "rule_version",
    "independent",
    "previous_status",
    "next_status",
    "outcome",
    "consecutive_independent_correct",
    "review_schedule_id",
    "reason",
    "detail_json",
    "created_at"
  ],
  review_schedule: [
    "id",
    "mistake_id",
    "next_review_at",
    "interval_days",
    "reason",
    "rule_version",
    "active",
    "created_at",
    "superseded_at"
  ]
};

const LEGACY_MASTERY_EVIDENCE_BACKFILL_SCHEMA_SQL = `
  INSERT INTO mastery_evidence (
    mistake_id, attempt_id, evidence_type, rule_version, independent,
    previous_status, next_status, outcome,
    consecutive_independent_correct, review_schedule_id, reason, detail_json,
    created_at
  )
  SELECT
    m.id,
    NULL,
    'legacy_seed',
    'legacy',
    NULL,
    '',
    m.status,
    '',
    m.consecutive_correct,
    (
      SELECT rs.id FROM review_schedule rs
      WHERE rs.mistake_id = m.id AND rs.active = 1
      LIMIT 1
    ),
    'legacy_seed_no_attempts',
    '{"source":"migration_v9"}',
    COALESCE(m.created_at, datetime('now'))
  FROM mistakes m
  WHERE NOT EXISTS (
    SELECT 1 FROM mastery_evidence e WHERE e.mistake_id = m.id
  );
`;

const LEGACY_MASTERY_EVIDENCE_BACKFILL_REQUIRED_COLUMNS = {
  mastery_evidence: M6_LEARNING_EVIDENCE_REQUIRED_COLUMNS.mastery_evidence,
  review_schedule: M6_LEARNING_EVIDENCE_REQUIRED_COLUMNS.review_schedule
};

const IMAGE_ATTACHMENTS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mistake_id INTEGER REFERENCES mistakes(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('question', 'part', 'draft', 'answer')),
    storage_key TEXT NOT NULL UNIQUE,
    mime_type TEXT NOT NULL,
    byte_size INTEGER NOT NULL CHECK (byte_size > 0),
    width INTEGER NOT NULL CHECK (width > 0),
    height INTEGER NOT NULL CHECK (height > 0),
    sha256 TEXT NOT NULL,
    original_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS attachments_mistake_id_idx
    ON attachments (mistake_id, created_at);
  CREATE INDEX IF NOT EXISTS attachments_created_at_idx
    ON attachments (created_at);

  CREATE TABLE IF NOT EXISTS attachment_extractions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    attachment_id INTEGER NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
    raw_output TEXT NOT NULL DEFAULT '',
    normalized_text TEXT NOT NULL DEFAULT '',
    confidence REAL,
    provider TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    prompt_version TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS attachment_extractions_attachment_idx
    ON attachment_extractions (attachment_id, created_at);
`;

const IMAGE_ATTACHMENTS_REQUIRED_COLUMNS = {
  attachments: [
    "id",
    "mistake_id",
    "kind",
    "storage_key",
    "mime_type",
    "byte_size",
    "width",
    "height",
    "sha256",
    "original_name",
    "created_at"
  ],
  attachment_extractions: [
    "id",
    "attachment_id",
    "raw_output",
    "normalized_text",
    "confidence",
    "provider",
    "model",
    "prompt_version",
    "created_at"
  ]
};

const IMAGE_CROPS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS attachment_crops (
    attachment_id INTEGER PRIMARY KEY REFERENCES attachments(id) ON DELETE CASCADE,
    storage_key TEXT NOT NULL UNIQUE,
    mime_type TEXT NOT NULL,
    byte_size INTEGER NOT NULL CHECK (byte_size > 0),
    width INTEGER NOT NULL CHECK (width > 0),
    height INTEGER NOT NULL CHECK (height > 0),
    sha256 TEXT NOT NULL,
    crop_x INTEGER NOT NULL CHECK (crop_x >= 0),
    crop_y INTEGER NOT NULL CHECK (crop_y >= 0),
    crop_width INTEGER NOT NULL CHECK (crop_width > 0),
    crop_height INTEGER NOT NULL CHECK (crop_height > 0),
    rotation INTEGER NOT NULL CHECK (rotation IN (0, 90, 180, 270)),
    source_width INTEGER NOT NULL CHECK (source_width > 0),
    source_height INTEGER NOT NULL CHECK (source_height > 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`;

const IMAGE_CROPS_REQUIRED_COLUMNS = {
  attachment_crops: [
    "attachment_id",
    "storage_key",
    "mime_type",
    "byte_size",
    "width",
    "height",
    "sha256",
    "crop_x",
    "crop_y",
    "crop_width",
    "crop_height",
    "rotation",
    "source_width",
    "source_height",
    "created_at",
    "updated_at"
  ]
};

const TEXTBOOK_SWITCHING_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS textbooks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    textbook_key TEXT NOT NULL UNIQUE,
    edition_key TEXT NOT NULL,
    publisher TEXT NOT NULL,
    edition TEXT NOT NULL,
    grade INTEGER NOT NULL,
    semester TEXT NOT NULL CHECK (semester IN ('full', 'upper', 'lower')),
    display_name TEXT NOT NULL,
    selectable INTEGER NOT NULL DEFAULT 1 CHECK (selectable IN (0, 1)),
    review_status TEXT NOT NULL DEFAULT 'unreviewed'
      CHECK (review_status IN ('unreviewed', 'self_reviewed', 'teacher_reviewed')),
    source_key TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(edition_key, grade, semester)
  );

  CREATE TABLE IF NOT EXISTS textbook_units (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    textbook_id INTEGER NOT NULL,
    unit_no INTEGER NOT NULL,
    title TEXT NOT NULL,
    position INTEGER NOT NULL,
    review_status TEXT NOT NULL DEFAULT 'unreviewed'
      CHECK (review_status IN ('unreviewed', 'self_reviewed', 'teacher_reviewed')),
    source_key TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(textbook_id) REFERENCES textbooks(id) ON DELETE CASCADE,
    UNIQUE(textbook_id, unit_no)
  );

  CREATE TABLE IF NOT EXISTS curriculum_points (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    textbook_id INTEGER NOT NULL,
    unit_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    aliases_json TEXT NOT NULL DEFAULT '[]',
    semantic_keys_json TEXT NOT NULL DEFAULT '[]',
    source_knowledge_slug TEXT,
    position INTEGER NOT NULL,
    review_status TEXT NOT NULL DEFAULT 'unreviewed'
      CHECK (review_status IN ('unreviewed', 'self_reviewed', 'teacher_reviewed')),
    source_key TEXT NOT NULL DEFAULT '',
    content_version TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(textbook_id) REFERENCES textbooks(id) ON DELETE CASCADE,
    FOREIGN KEY(unit_id) REFERENCES textbook_units(id) ON DELETE CASCADE,
    UNIQUE(textbook_id, name),
    UNIQUE(textbook_id, slug)
  );

  CREATE INDEX IF NOT EXISTS idx_curriculum_points_textbook
  ON curriculum_points(textbook_id, position, id);

  CREATE TABLE IF NOT EXISTS curriculum_mappings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mapping_version TEXT NOT NULL,
    source_textbook_id INTEGER NOT NULL,
    target_textbook_id INTEGER NOT NULL,
    source_point_id INTEGER NOT NULL,
    target_point_id INTEGER,
    status TEXT NOT NULL
      CHECK (status IN ('exact', 'renamed', 'merged', 'split', 'uncovered')),
    requires_confirmation INTEGER NOT NULL DEFAULT 0
      CHECK (requires_confirmation IN (0, 1)),
    confidence REAL,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    FOREIGN KEY(source_textbook_id) REFERENCES textbooks(id) ON DELETE CASCADE,
    FOREIGN KEY(target_textbook_id) REFERENCES textbooks(id) ON DELETE CASCADE,
    FOREIGN KEY(source_point_id) REFERENCES curriculum_points(id) ON DELETE CASCADE,
    FOREIGN KEY(target_point_id) REFERENCES curriculum_points(id) ON DELETE SET NULL
  );

  CREATE INDEX IF NOT EXISTS idx_curriculum_mappings_lookup
  ON curriculum_mappings(
    mapping_version, source_textbook_id, target_textbook_id, source_point_id
  );

  CREATE TABLE IF NOT EXISTS curriculum_switch_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL,
    operation TEXT NOT NULL DEFAULT 'switch'
      CHECK (operation IN ('switch', 'manual_resolve')),
    from_textbook_id INTEGER,
    to_textbook_id INTEGER NOT NULL,
    from_grade INTEGER,
    from_semester TEXT,
    to_grade INTEGER NOT NULL,
    to_semester TEXT NOT NULL,
    mapping_version TEXT NOT NULL,
    preview_hash TEXT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    actor TEXT NOT NULL DEFAULT '',
    confirmer TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL
      CHECK (status IN ('confirmed', 'failed', 'rolled_back')),
    affected_count INTEGER NOT NULL DEFAULT 0,
    auto_count INTEGER NOT NULL DEFAULT 0,
    manual_count INTEGER NOT NULL DEFAULT 0,
    unmapped_count INTEGER NOT NULL DEFAULT 0,
    conflict_count INTEGER NOT NULL DEFAULT 0,
    result_json TEXT NOT NULL DEFAULT '{}',
    rollback_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE,
    FOREIGN KEY(from_textbook_id) REFERENCES textbooks(id),
    FOREIGN KEY(to_textbook_id) REFERENCES textbooks(id)
  );

  CREATE INDEX IF NOT EXISTS idx_curriculum_switch_logs_student
  ON curriculum_switch_logs(student_id, created_at, id);

  CREATE TABLE IF NOT EXISTS curriculum_switch_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    switch_log_id INTEGER NOT NULL,
    mistake_id INTEGER NOT NULL,
    before_textbook_id INTEGER,
    after_textbook_id INTEGER NOT NULL,
    before_curriculum_point_id INTEGER,
    after_curriculum_point_id INTEGER,
    before_knowledge_point TEXT NOT NULL DEFAULT '',
    after_knowledge_point TEXT NOT NULL DEFAULT '',
    mapping_status TEXT NOT NULL,
    resolution_mode TEXT NOT NULL
      CHECK (resolution_mode IN ('automatic', 'manual', 'unmapped', 'restored')),
    conflict INTEGER NOT NULL DEFAULT 0 CHECK (conflict IN (0, 1)),
    unmapped INTEGER NOT NULL DEFAULT 0 CHECK (unmapped IN (0, 1)),
    detail_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    FOREIGN KEY(switch_log_id) REFERENCES curriculum_switch_logs(id) ON DELETE CASCADE,
    FOREIGN KEY(before_textbook_id) REFERENCES textbooks(id),
    FOREIGN KEY(after_textbook_id) REFERENCES textbooks(id),
    FOREIGN KEY(before_curriculum_point_id) REFERENCES curriculum_points(id),
    FOREIGN KEY(after_curriculum_point_id) REFERENCES curriculum_points(id)
  );

  CREATE INDEX IF NOT EXISTS idx_curriculum_switch_items_log
  ON curriculum_switch_items(switch_log_id, id);

  CREATE INDEX IF NOT EXISTS idx_curriculum_switch_items_mistake
  ON curriculum_switch_items(mistake_id, id);

  CREATE TABLE IF NOT EXISTS report_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL,
    report_type TEXT NOT NULL CHECK (report_type IN ('daily', 'weekly')),
    period_key TEXT NOT NULL,
    textbook_id INTEGER,
    textbook_label TEXT NOT NULL DEFAULT '',
    payload_json TEXT NOT NULL,
    switch_log_id INTEGER,
    created_at TEXT NOT NULL,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE,
    FOREIGN KEY(textbook_id) REFERENCES textbooks(id),
    FOREIGN KEY(switch_log_id) REFERENCES curriculum_switch_logs(id) ON DELETE SET NULL,
    UNIQUE(student_id, report_type, period_key)
  );

  CREATE TRIGGER IF NOT EXISTS curriculum_switch_logs_immutable_update
  BEFORE UPDATE ON curriculum_switch_logs
  BEGIN
    SELECT RAISE(ABORT, '教材切换审计日志不可修改');
  END;

  CREATE TRIGGER IF NOT EXISTS curriculum_switch_items_immutable_update
  BEFORE UPDATE ON curriculum_switch_items
  BEGIN
    SELECT RAISE(ABORT, '教材切换明细不可修改');
  END;

  CREATE TRIGGER IF NOT EXISTS curriculum_switch_logs_immutable_delete
  BEFORE DELETE ON curriculum_switch_logs
  BEGIN
    SELECT RAISE(ABORT, '教材切换审计日志不可删除');
  END;

  CREATE TRIGGER IF NOT EXISTS curriculum_switch_items_immutable_delete
  BEFORE DELETE ON curriculum_switch_items
  BEGIN
    SELECT RAISE(ABORT, '教材切换明细不可删除');
  END;

  ALTER TABLE students ADD COLUMN textbook_id INTEGER
    REFERENCES textbooks(id);
  ALTER TABLE students ADD COLUMN textbook_selected_at TEXT;

  ALTER TABLE mistakes ADD COLUMN textbook_id INTEGER
    REFERENCES textbooks(id);
  ALTER TABLE mistakes ADD COLUMN curriculum_point_id INTEGER
    REFERENCES curriculum_points(id);
  ALTER TABLE mistakes ADD COLUMN curriculum_status TEXT NOT NULL DEFAULT 'legacy'
    CHECK (curriculum_status IN ('legacy', 'mapped', 'unmapped', 'needs_confirmation'));

  CREATE INDEX IF NOT EXISTS idx_mistakes_curriculum
  ON mistakes(student_id, textbook_id, curriculum_point_id);
`;

const TEXTBOOK_SWITCHING_REQUIRED_COLUMNS = {
  textbooks: [
    "id",
    "textbook_key",
    "edition_key",
    "publisher",
    "edition",
    "grade",
    "semester",
    "display_name",
    "selectable",
    "review_status",
    "source_key",
    "created_at",
    "updated_at"
  ],
  textbook_units: [
    "id",
    "textbook_id",
    "unit_no",
    "title",
    "position",
    "review_status",
    "source_key",
    "created_at",
    "updated_at"
  ],
  curriculum_points: [
    "id",
    "textbook_id",
    "unit_id",
    "name",
    "slug",
    "aliases_json",
    "semantic_keys_json",
    "source_knowledge_slug",
    "position",
    "review_status",
    "source_key",
    "content_version",
    "created_at",
    "updated_at"
  ],
  curriculum_mappings: [
    "id",
    "mapping_version",
    "source_textbook_id",
    "target_textbook_id",
    "source_point_id",
    "target_point_id",
    "status",
    "requires_confirmation",
    "confidence",
    "note",
    "created_at"
  ],
  curriculum_switch_logs: [
    "id",
    "student_id",
    "operation",
    "from_textbook_id",
    "to_textbook_id",
    "from_grade",
    "from_semester",
    "to_grade",
    "to_semester",
    "mapping_version",
    "preview_hash",
    "idempotency_key",
    "actor",
    "confirmer",
    "status",
    "affected_count",
    "auto_count",
    "manual_count",
    "unmapped_count",
    "conflict_count",
    "result_json",
    "rollback_json",
    "created_at"
  ],
  curriculum_switch_items: [
    "id",
    "switch_log_id",
    "mistake_id",
    "before_textbook_id",
    "after_textbook_id",
    "before_curriculum_point_id",
    "after_curriculum_point_id",
    "before_knowledge_point",
    "after_knowledge_point",
    "mapping_status",
    "resolution_mode",
    "conflict",
    "unmapped",
    "detail_json",
    "created_at"
  ],
  report_snapshots: [
    "id",
    "student_id",
    "report_type",
    "period_key",
    "textbook_id",
    "textbook_label",
    "payload_json",
    "switch_log_id",
    "created_at"
  ],
  students: ["textbook_id", "textbook_selected_at"],
  mistakes: ["textbook_id", "curriculum_point_id", "curriculum_status"]
};

function assertRequiredColumns(db, table, requiredColumns) {
  const rows = db.prepare(`PRAGMA table_info("${table}")`).all();
  if (!rows.length) {
    throw new Error(`数据库迁移失败：缺少 ${table} 表`);
  }

  const actualColumns = new Set(rows.map((row) => row.name));
  const missingColumns = requiredColumns.filter(
    (column) => !actualColumns.has(column)
  );
  if (missingColumns.length) {
    throw new Error(
      `数据库迁移失败：${table} 表缺少字段 ${missingColumns.join(", ")}`
    );
  }
}

function assertRequiredColumnWithoutDefault(db, table, column) {
  assertRequiredColumns(db, table, [column]);
  const found = db
    .prepare(`PRAGMA table_info("${table}")`)
    .all()
    .find((row) => row.name === column);
  if (Number(found.notnull) !== 1 || found.dflt_value !== null) {
    throw new Error(
      `数据库迁移失败：${table}.${column} 必须为 NOT NULL 且无默认值`
    );
  }
}

function seedBaselineData(db) {
  const studentCount = db
    .prepare("SELECT COUNT(*) AS count FROM students")
    .get().count;
  if (!studentCount) {
    db.prepare(
      "INSERT INTO students (name, grade, created_at) VALUES (?, ?, ?)"
    ).run(
      BASELINE_STUDENT.name,
      BASELINE_STUDENT.grade,
      new Date().toISOString()
    );
  }

  const insertPoint = db.prepare(
    "INSERT OR IGNORE INTO knowledge_points (name, position) VALUES (?, ?)"
  );
  BASELINE_KNOWLEDGE_POINTS.forEach((name, index) => {
    insertPoint.run(name, index);
  });
}

const BASELINE_MIGRATION_CHECKSUM_SOURCE = JSON.stringify({
  schema: BASELINE_SCHEMA_SQL,
  knowledgePoints: BASELINE_KNOWLEDGE_POINTS,
  student: BASELINE_STUDENT
});

const AGENT_MIGRATION_CHECKSUM_SOURCE = JSON.stringify({
  schema: AGENT_SCHEMA_SQL
});

const TOOLING_MIGRATION_CHECKSUM_SOURCE = JSON.stringify({
  schema: TOOLING_SCHEMA_SQL
});

const MISTAKE_EDITING_MIGRATION_CHECKSUM_SOURCE = JSON.stringify({
  schema: MISTAKE_EDITING_SCHEMA_SQL
});

const MULTI_PART_MIGRATION_CHECKSUM_SOURCE = JSON.stringify({
  schema: MULTI_PART_SCHEMA_SQL
});

const ATTEMPT_EVALUATION_MIGRATION_CHECKSUM_SOURCE = JSON.stringify({
  schema: ATTEMPT_EVALUATION_SCHEMA_SQL
});

const KNOWLEDGE_BASE_MIGRATION_CHECKSUM_SOURCE = JSON.stringify({
  schema: KNOWLEDGE_BASE_SCHEMA_SQL
});

const M6_LEARNING_EVIDENCE_MIGRATION_CHECKSUM_SOURCE = JSON.stringify({
  schema: M6_LEARNING_EVIDENCE_SCHEMA_SQL
});

const LEGACY_MASTERY_EVIDENCE_BACKFILL_CHECKSUM_SOURCE = JSON.stringify({
  schema: LEGACY_MASTERY_EVIDENCE_BACKFILL_SCHEMA_SQL
});

const IMAGE_ATTACHMENTS_MIGRATION_CHECKSUM_SOURCE = JSON.stringify({
  schema: IMAGE_ATTACHMENTS_SCHEMA_SQL
});

const IMAGE_CROPS_MIGRATION_CHECKSUM_SOURCE = JSON.stringify({
  schema: IMAGE_CROPS_SCHEMA_SQL
});

const TEXTBOOK_SWITCHING_MIGRATION_CHECKSUM_SOURCE = JSON.stringify({
  schema: TEXTBOOK_SWITCHING_SCHEMA_SQL
});

const CURRICULUM_UNIT_NUMBERING_SCHEMA_SQL = `
  ALTER TABLE textbook_units ADD COLUMN teaching_unit_no INTEGER;
`;

const CURRICULUM_UNIT_NUMBERING_REQUIRED_COLUMNS = {
  textbook_units: ["teaching_unit_no"]
};

const CURRICULUM_UNIT_NUMBERING_MIGRATION_CHECKSUM_SOURCE = JSON.stringify({
  schema: CURRICULUM_UNIT_NUMBERING_SCHEMA_SQL
});

const QUESTION_BANK_COMPAT_SCHEMA_SQL = `
  ALTER TABLE mistakes ADD COLUMN question_type TEXT NOT NULL DEFAULT 'general'
    CHECK (question_type IN (
      'general', 'single_choice', 'multiple_choice', 'true_false',
      'fill_blank', 'short_answer', 'proof', 'drawing', 'composite'
    ));
  ALTER TABLE mistakes ADD COLUMN completeness_status TEXT NOT NULL DEFAULT 'confirmed'
    CHECK (completeness_status IN ('confirmed', 'incomplete', 'unknown'));
  ALTER TABLE mistakes ADD COLUMN source_status TEXT NOT NULL DEFAULT 'legacy'
    CHECK (source_status IN ('legacy', 'none', 'pending', 'confirmed'));
  ALTER TABLE mistakes ADD COLUMN answer_review_status TEXT NOT NULL DEFAULT 'confirmed'
    CHECK (answer_review_status IN ('confirmed', 'pending', 'conflict'));
  ALTER TABLE mistakes ADD COLUMN eink_fit_status TEXT NOT NULL DEFAULT 'unchecked'
    CHECK (eink_fit_status IN ('unchecked', 'fit', 'unfit'));

  CREATE TABLE IF NOT EXISTS question_categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id INTEGER NOT NULL,
    category TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'user',
    created_at TEXT NOT NULL,
    FOREIGN KEY(question_id) REFERENCES mistakes(id) ON DELETE CASCADE,
    UNIQUE(question_id, category)
  );

  CREATE TABLE IF NOT EXISTS question_tags (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id INTEGER NOT NULL,
    tag TEXT NOT NULL,
    normalized_tag TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY(question_id) REFERENCES mistakes(id) ON DELETE CASCADE,
    UNIQUE(question_id, normalized_tag)
  );

  CREATE TABLE IF NOT EXISTS question_content_units (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id INTEGER NOT NULL,
    position INTEGER NOT NULL CHECK (position > 0),
    unit_type TEXT NOT NULL
      CHECK (unit_type IN ('text', 'image', 'formula', 'table')),
    text_content TEXT NOT NULL DEFAULT '',
    attachment_id INTEGER,
    region_json TEXT NOT NULL DEFAULT '{}',
    source TEXT NOT NULL DEFAULT 'user',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(question_id) REFERENCES mistakes(id) ON DELETE CASCADE,
    FOREIGN KEY(attachment_id) REFERENCES attachments(id) ON DELETE SET NULL,
    UNIQUE(question_id, position)
  );

  CREATE TABLE IF NOT EXISTS question_options (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id INTEGER NOT NULL,
    part_id INTEGER,
    position INTEGER NOT NULL CHECK (position > 0),
    label TEXT NOT NULL DEFAULT '',
    text_content TEXT NOT NULL DEFAULT '',
    image_attachment_id INTEGER,
    is_correct INTEGER NOT NULL DEFAULT 0 CHECK (is_correct IN (0, 1)),
    created_at TEXT NOT NULL,
    FOREIGN KEY(question_id) REFERENCES mistakes(id) ON DELETE CASCADE,
    FOREIGN KEY(part_id) REFERENCES mistake_parts(id) ON DELETE CASCADE,
    FOREIGN KEY(image_attachment_id) REFERENCES attachments(id) ON DELETE SET NULL,
    UNIQUE(question_id, part_id, position)
  );

  CREATE TABLE IF NOT EXISTS question_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id INTEGER NOT NULL,
    status TEXT NOT NULL
      CHECK (status IN ('none', 'pending', 'confirmed')),
    source_type TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL DEFAULT '',
    locator_json TEXT NOT NULL DEFAULT '{}',
    confidence REAL,
    confirmed_at TEXT,
    confirmed_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(question_id) REFERENCES mistakes(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS question_image_derivations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id INTEGER NOT NULL,
    attachment_id INTEGER NOT NULL,
    derivation_type TEXT NOT NULL
      CHECK (derivation_type IN (
        'original', 'manual_crop', 'question_region', 'optimized'
      )),
    storage_key TEXT,
    region_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    FOREIGN KEY(question_id) REFERENCES mistakes(id) ON DELETE CASCADE,
    FOREIGN KEY(attachment_id) REFERENCES attachments(id) ON DELETE CASCADE,
    UNIQUE(attachment_id, derivation_type, storage_key)
  );

  CREATE TABLE IF NOT EXISTS question_scan_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'ready'
      CHECK (status IN ('ready', 'failed', 'expired')),
    error_message TEXT NOT NULL DEFAULT '',
    candidate_count INTEGER NOT NULL DEFAULT 0 CHECK (candidate_count >= 0),
    scanner_provider TEXT NOT NULL DEFAULT '',
    scanner_model TEXT NOT NULL DEFAULT '',
    prompt_version TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS question_scan_images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scan_task_id INTEGER NOT NULL,
    attachment_id INTEGER NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('primary', 'supplement')),
    position INTEGER NOT NULL CHECK (position > 0),
    created_at TEXT NOT NULL,
    FOREIGN KEY(scan_task_id) REFERENCES question_scan_tasks(id) ON DELETE CASCADE,
    FOREIGN KEY(attachment_id) REFERENCES attachments(id) ON DELETE CASCADE,
    UNIQUE(scan_task_id, attachment_id),
    UNIQUE(scan_task_id, position)
  );

  CREATE TABLE IF NOT EXISTS question_scan_candidates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scan_task_id INTEGER NOT NULL,
    candidate_no INTEGER NOT NULL CHECK (candidate_no > 0),
    status TEXT NOT NULL DEFAULT 'ready'
      CHECK (status IN ('ready', 'failed', 'excluded')),
    completeness_status TEXT NOT NULL DEFAULT 'complete'
      CHECK (completeness_status IN ('complete', 'incomplete', 'unknown')),
    suspected_wrong INTEGER NOT NULL DEFAULT 0 CHECK (suspected_wrong IN (0, 1)),
    answer_pending INTEGER NOT NULL DEFAULT 0 CHECK (answer_pending IN (0, 1)),
    selected INTEGER NOT NULL DEFAULT 0 CHECK (selected IN (0, 1)),
    manually_selected INTEGER NOT NULL DEFAULT 0
      CHECK (manually_selected IN (0, 1)),
    recognized_text TEXT NOT NULL DEFAULT '',
    confidence REAL,
    region_json TEXT NOT NULL DEFAULT '{}',
    recognition_error TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(scan_task_id) REFERENCES question_scan_tasks(id) ON DELETE CASCADE,
    UNIQUE(scan_task_id, candidate_no)
  );

  CREATE INDEX IF NOT EXISTS idx_question_categories_question
  ON question_categories(question_id, category);

  CREATE INDEX IF NOT EXISTS idx_question_content_units_question
  ON question_content_units(question_id, position);

  CREATE INDEX IF NOT EXISTS idx_question_scan_tasks_student
  ON question_scan_tasks(student_id, created_at, id);

  CREATE INDEX IF NOT EXISTS idx_question_scan_candidates_task
  ON question_scan_candidates(scan_task_id, candidate_no);

  INSERT INTO question_categories (question_id, category, source, created_at)
  SELECT id, 'mistake', 'legacy', created_at FROM mistakes;

  INSERT INTO question_content_units (
    question_id, position, unit_type, text_content, attachment_id,
    region_json, source, created_at, updated_at
  )
  SELECT id, 1, 'text', question, NULL, '{}', 'legacy', created_at, updated_at
  FROM mistakes
  WHERE TRIM(question) <> '';

  INSERT INTO question_content_units (
    question_id, position, unit_type, text_content, attachment_id,
    region_json, source, created_at, updated_at
  )
  SELECT a.mistake_id,
         ROW_NUMBER() OVER (PARTITION BY a.mistake_id ORDER BY a.id),
         'image', '', a.id, '{}', 'legacy', a.created_at, a.created_at
  FROM attachments a
  JOIN mistakes m ON m.id = a.mistake_id
  WHERE TRIM(m.question) = '';

  INSERT INTO question_image_derivations (
    question_id, attachment_id, derivation_type, storage_key,
    region_json, created_at
  )
  SELECT a.mistake_id, a.id, 'original', a.storage_key,
         '{}', a.created_at
  FROM attachments a
  WHERE a.mistake_id IS NOT NULL;

  INSERT INTO question_image_derivations (
    question_id, attachment_id, derivation_type, storage_key,
    region_json, created_at
  )
  SELECT a.mistake_id, a.id, 'manual_crop', c.storage_key,
         json_object(
           'x', c.crop_x, 'y', c.crop_y,
           'width', c.crop_width, 'height', c.crop_height,
           'rotation', c.rotation
         ),
         c.created_at
  FROM attachment_crops c
  JOIN attachments a ON a.id = c.attachment_id
  WHERE a.mistake_id IS NOT NULL;
`;

const QUESTION_BANK_COMPAT_REQUIRED_COLUMNS = {
  mistakes: [
    "question_type",
    "completeness_status",
    "source_status",
    "answer_review_status",
    "eink_fit_status"
  ],
  question_categories: ["question_id", "category", "source", "created_at"],
  question_tags: ["question_id", "tag", "normalized_tag", "created_at"],
  question_content_units: [
    "question_id",
    "position",
    "unit_type",
    "text_content",
    "attachment_id",
    "region_json",
    "source",
    "created_at",
    "updated_at"
  ],
  question_options: [
    "question_id",
    "part_id",
    "position",
    "label",
    "text_content",
    "image_attachment_id",
    "is_correct",
    "created_at"
  ],
  question_sources: [
    "question_id",
    "status",
    "source_type",
    "name",
    "locator_json",
    "confidence",
    "confirmed_at",
    "confirmed_by",
    "created_at",
    "updated_at"
  ],
  question_image_derivations: [
    "question_id",
    "attachment_id",
    "derivation_type",
    "storage_key",
    "region_json",
    "created_at"
  ],
  question_scan_tasks: [
    "student_id",
    "status",
    "candidate_count",
    "created_at",
    "updated_at",
    "expires_at"
  ],
  question_scan_images: [
    "scan_task_id",
    "attachment_id",
    "role",
    "position",
    "created_at"
  ],
  question_scan_candidates: [
    "scan_task_id",
    "candidate_no",
    "status",
    "completeness_status",
    "suspected_wrong",
    "answer_pending",
    "selected",
    "manually_selected",
    "recognized_text",
    "confidence",
    "region_json",
    "recognition_error",
    "created_at",
    "updated_at"
  ]
};

const QUESTION_BANK_COMPAT_MIGRATION_CHECKSUM_SOURCE = JSON.stringify({
  schema: QUESTION_BANK_COMPAT_SCHEMA_SQL
});

const OCR_SCAN_MIGRATION_SCHEMA_SQL = `
  ALTER TABLE question_scan_tasks
    ADD COLUMN ocr_provider TEXT NOT NULL DEFAULT '';
  ALTER TABLE question_scan_tasks
    ADD COLUMN ocr_model TEXT NOT NULL DEFAULT '';
  ALTER TABLE question_scan_tasks
    ADD COLUMN ocr_blocks_json TEXT NOT NULL DEFAULT '[]';

  ALTER TABLE question_scan_candidates
    ADD COLUMN analysis_json TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE question_scan_candidates
    ADD COLUMN imported_question_id INTEGER;
`;

const OCR_SCAN_MIGRATION_REQUIRED_COLUMNS = {
  question_scan_tasks: ["ocr_provider", "ocr_model", "ocr_blocks_json"],
  question_scan_candidates: ["analysis_json", "imported_question_id"]
};

const OCR_SCAN_MIGRATION_CHECKSUM_SOURCE = JSON.stringify({
  schema: OCR_SCAN_MIGRATION_SCHEMA_SQL
});

const MULTI_QUESTION_SCAN_MIGRATION_SCHEMA_SQL = `
  ALTER TABLE question_scan_tasks
    ADD COLUMN scan_mode TEXT NOT NULL DEFAULT 'single'
      CHECK (scan_mode IN ('single', 'multi'));
`;

const MULTI_QUESTION_SCAN_MIGRATION_REQUIRED_COLUMNS = {
  question_scan_tasks: ["scan_mode"]
};

const MULTI_QUESTION_SCAN_MIGRATION_CHECKSUM_SOURCE = JSON.stringify({
  schema: MULTI_QUESTION_SCAN_MIGRATION_SCHEMA_SQL
});

const VOCAB_SCHEMA_SQL = `
  ALTER TABLE textbooks ADD COLUMN subject TEXT NOT NULL DEFAULT 'math'
    CHECK (subject IN ('math', 'chinese', 'english'));

  CREATE INDEX IF NOT EXISTS idx_textbooks_subject
  ON textbooks(subject, grade, semester);

  CREATE TABLE IF NOT EXISTS textbook_lessons (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    textbook_id INTEGER NOT NULL,
    unit_id INTEGER NOT NULL,
    lesson_no INTEGER NOT NULL,
    title TEXT NOT NULL,
    position INTEGER NOT NULL,
    review_status TEXT NOT NULL DEFAULT 'unreviewed'
      CHECK (review_status IN ('unreviewed', 'self_reviewed', 'teacher_reviewed')),
    source_key TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(textbook_id) REFERENCES textbooks(id) ON DELETE CASCADE,
    FOREIGN KEY(unit_id) REFERENCES textbook_units(id) ON DELETE CASCADE,
    UNIQUE(unit_id, lesson_no)
  );

  CREATE INDEX IF NOT EXISTS idx_textbook_lessons_textbook
  ON textbook_lessons(textbook_id, position, id);

  CREATE TABLE IF NOT EXISTS zh_terms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    word TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK (kind IN ('char', 'word')),
    pinyin_primary TEXT NOT NULL DEFAULT '',
    meaning TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS zh_occurrences (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    term_id INTEGER NOT NULL,
    textbook_id INTEGER NOT NULL,
    unit_id INTEGER NOT NULL,
    lesson_id INTEGER,
    list_type TEXT NOT NULL CHECK (list_type IN ('会认', '会写', '词语')),
    pinyin_in_book TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0,
    review_status TEXT NOT NULL DEFAULT 'unreviewed'
      CHECK (review_status IN ('unreviewed', 'self_reviewed', 'teacher_reviewed')),
    source_key TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(term_id) REFERENCES zh_terms(id) ON DELETE CASCADE,
    FOREIGN KEY(textbook_id) REFERENCES textbooks(id) ON DELETE CASCADE,
    FOREIGN KEY(unit_id) REFERENCES textbook_units(id) ON DELETE CASCADE,
    FOREIGN KEY(lesson_id) REFERENCES textbook_lessons(id) ON DELETE SET NULL
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_zh_occurrences_unique
  ON zh_occurrences(
    term_id, textbook_id, unit_id, COALESCE(lesson_id, 0), list_type
  );

  CREATE INDEX IF NOT EXISTS idx_zh_occurrences_lesson
  ON zh_occurrences(textbook_id, unit_id, lesson_id, position);

  CREATE TABLE IF NOT EXISTS en_terms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    term TEXT NOT NULL UNIQUE,
    phonetic TEXT NOT NULL DEFAULT '',
    pos TEXT NOT NULL DEFAULT '',
    meaning_zh TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS en_occurrences (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    term_id INTEGER NOT NULL,
    textbook_id INTEGER NOT NULL,
    unit_id INTEGER NOT NULL,
    lesson_id INTEGER,
    list_type TEXT NOT NULL CHECK (list_type IN ('单词', '短语')),
    position INTEGER NOT NULL DEFAULT 0,
    review_status TEXT NOT NULL DEFAULT 'unreviewed'
      CHECK (review_status IN ('unreviewed', 'self_reviewed', 'teacher_reviewed')),
    source_key TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(term_id) REFERENCES en_terms(id) ON DELETE CASCADE,
    FOREIGN KEY(textbook_id) REFERENCES textbooks(id) ON DELETE CASCADE,
    FOREIGN KEY(unit_id) REFERENCES textbook_units(id) ON DELETE CASCADE,
    FOREIGN KEY(lesson_id) REFERENCES textbook_lessons(id) ON DELETE SET NULL
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_en_occurrences_unique
  ON en_occurrences(
    term_id, textbook_id, unit_id, COALESCE(lesson_id, 0), list_type
  );

  CREATE INDEX IF NOT EXISTS idx_en_occurrences_lesson
  ON en_occurrences(textbook_id, unit_id, lesson_id, position);

  CREATE TABLE IF NOT EXISTS vocab_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL,
    subject TEXT NOT NULL CHECK (subject IN ('chinese', 'english')),
    term_id INTEGER NOT NULL,
    interval_index INTEGER NOT NULL DEFAULT 0
      CHECK (interval_index BETWEEN 0 AND 4),
    due_at TEXT,
    status TEXT NOT NULL DEFAULT 'active'
      CHECK (status IN ('active', 'mastered')),
    consecutive_correct INTEGER NOT NULL DEFAULT 0,
    lapses INTEGER NOT NULL DEFAULT 0,
    source_occurrence_id INTEGER,
    last_reviewed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE,
    UNIQUE(student_id, subject, term_id)
  );

  CREATE INDEX IF NOT EXISTS idx_vocab_items_due
  ON vocab_items(student_id, status, due_at);

  CREATE TABLE IF NOT EXISTS vocab_review_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL,
    result TEXT NOT NULL CHECK (result IN ('correct', 'incorrect')),
    surface TEXT NOT NULL DEFAULT 'web'
      CHECK (surface IN ('web', 'eink')),
    reviewed_at TEXT NOT NULL,
    interval_before INTEGER NOT NULL,
    interval_after INTEGER NOT NULL,
    FOREIGN KEY(item_id) REFERENCES vocab_items(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_vocab_review_events_item
  ON vocab_review_events(item_id, reviewed_at, id);

  CREATE TABLE IF NOT EXISTS vocab_settings (
    student_id INTEGER PRIMARY KEY,
    daily_limit INTEGER NOT NULL DEFAULT 25
      CHECK (daily_limit BETWEEN 5 AND 100),
    english_mode TEXT NOT NULL DEFAULT 'zh_to_en'
      CHECK (english_mode IN ('zh_to_en', 'en_to_zh')),
    updated_at TEXT NOT NULL,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
  );
`;

const VOCAB_REQUIRED_COLUMNS = {
  textbooks: ["subject"],
  textbook_lessons: [
    "id",
    "textbook_id",
    "unit_id",
    "lesson_no",
    "title",
    "position",
    "review_status",
    "source_key",
    "note",
    "created_at",
    "updated_at"
  ],
  zh_terms: [
    "id",
    "word",
    "kind",
    "pinyin_primary",
    "meaning",
    "created_at",
    "updated_at"
  ],
  zh_occurrences: [
    "id",
    "term_id",
    "textbook_id",
    "unit_id",
    "lesson_id",
    "list_type",
    "pinyin_in_book",
    "position",
    "review_status",
    "source_key",
    "created_at",
    "updated_at"
  ],
  en_terms: [
    "id",
    "term",
    "phonetic",
    "pos",
    "meaning_zh",
    "created_at",
    "updated_at"
  ],
  en_occurrences: [
    "id",
    "term_id",
    "textbook_id",
    "unit_id",
    "lesson_id",
    "list_type",
    "position",
    "review_status",
    "source_key",
    "created_at",
    "updated_at"
  ],
  vocab_items: [
    "id",
    "student_id",
    "subject",
    "term_id",
    "interval_index",
    "due_at",
    "status",
    "consecutive_correct",
    "lapses",
    "source_occurrence_id",
    "last_reviewed_at",
    "created_at",
    "updated_at"
  ],
  vocab_review_events: [
    "id",
    "item_id",
    "result",
    "surface",
    "reviewed_at",
    "interval_before",
    "interval_after"
  ],
  vocab_settings: ["student_id", "daily_limit", "english_mode", "updated_at"]
};

const VOCAB_MIGRATION_CHECKSUM_SOURCE = JSON.stringify({
  schema: VOCAB_SCHEMA_SQL
});

const VOCAB_TEXTBOOK_SETTINGS_SCHEMA_SQL = `
  ALTER TABLE vocab_settings
  ADD COLUMN chinese_textbook_id INTEGER
    REFERENCES textbooks(id) ON DELETE SET NULL;

  ALTER TABLE vocab_settings
  ADD COLUMN english_textbook_id INTEGER
    REFERENCES textbooks(id) ON DELETE SET NULL;
`;

const VOCAB_TEXTBOOK_SETTINGS_REQUIRED_COLUMNS = {
  vocab_settings: [
    "student_id",
    "daily_limit",
    "english_mode",
    "chinese_textbook_id",
    "english_textbook_id",
    "updated_at"
  ]
};

const VOCAB_TEXTBOOK_SETTINGS_CHECKSUM_SOURCE = JSON.stringify({
  schema: VOCAB_TEXTBOOK_SETTINGS_SCHEMA_SQL
});

const VOCAB_WORDBOOK_IMPORT_SCHEMA_SQL = `
  ALTER TABLE en_terms ADD COLUMN example_en TEXT NOT NULL DEFAULT '';
  ALTER TABLE en_terms ADD COLUMN example_zh TEXT NOT NULL DEFAULT '';

  ALTER TABLE en_occurrences ADD COLUMN meaning_zh TEXT NOT NULL DEFAULT '';
  ALTER TABLE en_occurrences ADD COLUMN phonetic_in_book TEXT NOT NULL DEFAULT '';
  ALTER TABLE en_occurrences ADD COLUMN pos_in_book TEXT NOT NULL DEFAULT '';
  ALTER TABLE en_occurrences ADD COLUMN example_en_in_book TEXT NOT NULL DEFAULT '';
  ALTER TABLE en_occurrences ADD COLUMN example_zh_in_book TEXT NOT NULL DEFAULT '';
`;

const VOCAB_WORDBOOK_IMPORT_REQUIRED_COLUMNS = {
  en_terms: [
    "id",
    "term",
    "phonetic",
    "pos",
    "meaning_zh",
    "example_en",
    "example_zh",
    "created_at",
    "updated_at"
  ],
  en_occurrences: [
    "id",
    "term_id",
    "textbook_id",
    "unit_id",
    "lesson_id",
    "list_type",
    "position",
    "meaning_zh",
    "phonetic_in_book",
    "pos_in_book",
    "example_en_in_book",
    "example_zh_in_book",
    "review_status",
    "source_key",
    "created_at",
    "updated_at"
  ]
};

const VOCAB_WORDBOOK_IMPORT_CHECKSUM_SOURCE = JSON.stringify({
  schema: VOCAB_WORDBOOK_IMPORT_SCHEMA_SQL
});

const VOCAB_TRAINING_PLAN_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS vocab_training_plans (
    student_id INTEGER NOT NULL,
    textbook_id INTEGER NOT NULL,
    started_on TEXT NOT NULL,
    duration_days INTEGER NOT NULL CHECK (duration_days BETWEEN 1 AND 3650),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (student_id, textbook_id),
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE,
    FOREIGN KEY(textbook_id) REFERENCES textbooks(id) ON DELETE CASCADE
  );
`;

const VOCAB_TRAINING_PLAN_REQUIRED_COLUMNS = {
  vocab_training_plans: [
    "student_id",
    "textbook_id",
    "started_on",
    "duration_days",
    "created_at",
    "updated_at"
  ]
};

const VOCAB_TRAINING_PLAN_CHECKSUM_SOURCE = JSON.stringify({
  schema: VOCAB_TRAINING_PLAN_SCHEMA_SQL
});

const VOCAB_UNKNOWN_STATUS_SCHEMA_SQL = `
  CREATE TABLE vocab_review_events_v21_backup AS
  SELECT * FROM vocab_review_events;

  DROP TABLE vocab_review_events;

  CREATE TABLE vocab_items_v21 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL,
    subject TEXT NOT NULL CHECK (subject IN ('chinese', 'english')),
    term_id INTEGER NOT NULL,
    interval_index INTEGER NOT NULL DEFAULT 0
      CHECK (interval_index BETWEEN 0 AND 4),
    due_at TEXT,
    status TEXT NOT NULL DEFAULT 'active'
      CHECK (status IN ('active', 'mastered', 'unknown')),
    consecutive_correct INTEGER NOT NULL DEFAULT 0,
    lapses INTEGER NOT NULL DEFAULT 0,
    source_occurrence_id INTEGER,
    last_reviewed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE,
    UNIQUE(student_id, subject, term_id)
  );

  INSERT INTO vocab_items_v21 (
    id, student_id, subject, term_id, interval_index, due_at, status,
    consecutive_correct, lapses, source_occurrence_id, last_reviewed_at,
    created_at, updated_at
  )
  SELECT
    id, student_id, subject, term_id, interval_index, due_at, status,
    consecutive_correct, lapses, source_occurrence_id, last_reviewed_at,
    created_at, updated_at
  FROM vocab_items;

  DROP TABLE vocab_items;
  ALTER TABLE vocab_items_v21 RENAME TO vocab_items;

  CREATE INDEX idx_vocab_items_due
  ON vocab_items(student_id, status, due_at);

  CREATE TABLE vocab_review_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL,
    result TEXT NOT NULL CHECK (result IN ('correct', 'incorrect')),
    surface TEXT NOT NULL DEFAULT 'web'
      CHECK (surface IN ('web', 'eink')),
    reviewed_at TEXT NOT NULL,
    interval_before INTEGER NOT NULL,
    interval_after INTEGER NOT NULL,
    FOREIGN KEY(item_id) REFERENCES vocab_items(id) ON DELETE CASCADE
  );

  CREATE INDEX idx_vocab_review_events_item
  ON vocab_review_events(item_id, reviewed_at, id);

  INSERT INTO vocab_review_events (
    id, item_id, result, surface, reviewed_at, interval_before, interval_after
  )
  SELECT
    id, item_id, result, surface, reviewed_at, interval_before, interval_after
  FROM vocab_review_events_v21_backup;

  DROP TABLE vocab_review_events_v21_backup;
`;

const VOCAB_UNKNOWN_STATUS_REQUIRED_COLUMNS = {
  vocab_items: [
    "id",
    "student_id",
    "subject",
    "term_id",
    "interval_index",
    "due_at",
    "status",
    "consecutive_correct",
    "lapses",
    "source_occurrence_id",
    "last_reviewed_at",
    "created_at",
    "updated_at"
  ],
  vocab_review_events: [
    "id",
    "item_id",
    "result",
    "surface",
    "reviewed_at",
    "interval_before",
    "interval_after"
  ]
};

const VOCAB_UNKNOWN_STATUS_CHECKSUM_SOURCE = JSON.stringify({
  schema: VOCAB_UNKNOWN_STATUS_SCHEMA_SQL
});

const QUESTION_TAGS_NORMALIZED_INDEX_SCHEMA_SQL = `
  CREATE INDEX IF NOT EXISTS idx_question_tags_normalized
  ON question_tags(normalized_tag, question_id);
`;

const QUESTION_TAGS_NORMALIZED_INDEX_CHECKSUM_SOURCE = JSON.stringify({
  schema: QUESTION_TAGS_NORMALIZED_INDEX_SCHEMA_SQL
});

const QUESTION_MULTISUBJECT_SCHEMA_SQL = `
  PRAGMA defer_foreign_keys = ON;

  CREATE TABLE mistakes_v23 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL,
    subject TEXT NOT NULL
      CHECK (subject IN ('math', 'chinese', 'english')),
    question TEXT NOT NULL,
    student_answer TEXT NOT NULL DEFAULT '',
    correct_answer TEXT NOT NULL,
    analysis TEXT NOT NULL DEFAULT '',
    knowledge_point TEXT NOT NULL,
    error_type TEXT NOT NULL,
    hint TEXT NOT NULL,
    method_steps TEXT NOT NULL DEFAULT '[]',
    common_errors TEXT NOT NULL DEFAULT '[]',
    diagnosis TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'new',
    consecutive_correct INTEGER NOT NULL DEFAULT 0,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    due_at TEXT,
    last_reviewed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    textbook_id INTEGER REFERENCES textbooks(id),
    curriculum_point_id INTEGER REFERENCES curriculum_points(id),
    curriculum_status TEXT NOT NULL DEFAULT 'legacy'
      CHECK (curriculum_status IN (
        'legacy', 'mapped', 'unmapped', 'needs_confirmation'
      )),
    question_type TEXT NOT NULL DEFAULT 'general'
      CHECK (question_type IN (
        'general', 'single_choice', 'multiple_choice', 'true_false',
        'fill_blank', 'short_answer', 'proof', 'drawing', 'composite'
      )),
    completeness_status TEXT NOT NULL DEFAULT 'confirmed'
      CHECK (completeness_status IN ('confirmed', 'incomplete', 'unknown')),
    source_status TEXT NOT NULL DEFAULT 'legacy'
      CHECK (source_status IN ('legacy', 'none', 'pending', 'confirmed')),
    answer_review_status TEXT NOT NULL DEFAULT 'confirmed'
      CHECK (answer_review_status IN ('confirmed', 'pending', 'conflict')),
    eink_fit_status TEXT NOT NULL DEFAULT 'unchecked'
      CHECK (eink_fit_status IN ('unchecked', 'fit', 'unfit')),
    FOREIGN KEY(student_id) REFERENCES students(id)
  );

  INSERT INTO mistakes_v23 (
    id, student_id, subject, question, student_answer, correct_answer,
    analysis, knowledge_point, error_type, hint, method_steps, common_errors,
    diagnosis, status, consecutive_correct, attempt_count, due_at,
    last_reviewed_at, created_at, updated_at, revision, textbook_id,
    curriculum_point_id, curriculum_status, question_type,
    completeness_status, source_status, answer_review_status, eink_fit_status
  )
  SELECT
    id, student_id, 'math', question, student_answer, correct_answer,
    analysis, knowledge_point, error_type, hint, method_steps, common_errors,
    diagnosis, status, consecutive_correct, attempt_count, due_at,
    last_reviewed_at, created_at, updated_at, revision, textbook_id,
    curriculum_point_id, curriculum_status, question_type,
    completeness_status, source_status, answer_review_status, eink_fit_status
  FROM mistakes;

  DROP TABLE mistakes;
  ALTER TABLE mistakes_v23 RENAME TO mistakes;

  CREATE INDEX idx_mistakes_curriculum
  ON mistakes(student_id, textbook_id, curriculum_point_id);

  CREATE INDEX idx_mistakes_due
  ON mistakes(status, due_at);

  CREATE INDEX idx_mistakes_student_subject_status_due
  ON mistakes(student_id, subject, status, due_at);

  CREATE TABLE question_scan_tasks_v23 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL,
    subject TEXT NOT NULL
      CHECK (subject IN ('math', 'chinese', 'english')),
    status TEXT NOT NULL DEFAULT 'ready'
      CHECK (status IN ('ready', 'failed', 'expired')),
    error_message TEXT NOT NULL DEFAULT '',
    candidate_count INTEGER NOT NULL DEFAULT 0 CHECK (candidate_count >= 0),
    scanner_provider TEXT NOT NULL DEFAULT '',
    scanner_model TEXT NOT NULL DEFAULT '',
    prompt_version TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    ocr_provider TEXT NOT NULL DEFAULT '',
    ocr_model TEXT NOT NULL DEFAULT '',
    ocr_blocks_json TEXT NOT NULL DEFAULT '[]',
    scan_mode TEXT NOT NULL DEFAULT 'single'
      CHECK (scan_mode IN ('single', 'multi')),
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
  );

  INSERT INTO question_scan_tasks_v23 (
    id, student_id, subject, status, error_message, candidate_count,
    scanner_provider, scanner_model, prompt_version, created_at,
    updated_at, expires_at, ocr_provider, ocr_model, ocr_blocks_json, scan_mode
  )
  SELECT
    id, student_id, 'math', status, error_message, candidate_count,
    scanner_provider, scanner_model, prompt_version, created_at,
    updated_at, expires_at, ocr_provider, ocr_model, ocr_blocks_json, scan_mode
  FROM question_scan_tasks;

  DROP TABLE question_scan_tasks;
  ALTER TABLE question_scan_tasks_v23 RENAME TO question_scan_tasks;

  CREATE INDEX idx_question_scan_tasks_student
  ON question_scan_tasks(student_id, created_at, id);

  CREATE INDEX idx_question_scan_tasks_student_subject
  ON question_scan_tasks(student_id, subject, created_at, id);
`;

const QUESTION_MULTISUBJECT_CHECKSUM_SOURCE = JSON.stringify({
  schema: QUESTION_MULTISUBJECT_SCHEMA_SQL
});

const QUESTION_INTAKE_OCR_AGENT_SCHEMA_SQL = `
  ALTER TABLE question_scan_tasks
    ADD COLUMN ocr_run_id TEXT NOT NULL DEFAULT '';
  ALTER TABLE question_scan_tasks
    ADD COLUMN ocr_service_version TEXT NOT NULL DEFAULT '';
  ALTER TABLE question_scan_tasks
    ADD COLUMN progress_json TEXT NOT NULL DEFAULT '{}';

  ALTER TABLE question_scan_candidates
    ADD COLUMN analysis_status TEXT NOT NULL DEFAULT 'pending'
      CHECK (analysis_status IN ('pending', 'running', 'succeeded', 'failed'));
  ALTER TABLE question_scan_candidates
    ADD COLUMN review_status TEXT NOT NULL DEFAULT 'pending'
      CHECK (review_status IN ('pending', 'confirmed', 'excluded'));
  ALTER TABLE question_scan_candidates
    ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0);
  ALTER TABLE question_scan_candidates
    ADD COLUMN analysis_raw_json TEXT NOT NULL DEFAULT '';
  ALTER TABLE question_scan_candidates
    ADD COLUMN analysis_version TEXT NOT NULL DEFAULT '';
  ALTER TABLE question_scan_candidates
    ADD COLUMN prompt_version TEXT NOT NULL DEFAULT '';
  ALTER TABLE question_scan_candidates
    ADD COLUMN ocr_run_id TEXT NOT NULL DEFAULT '';
  ALTER TABLE question_scan_candidates
    ADD COLUMN page_no INTEGER NOT NULL DEFAULT 1 CHECK (page_no > 0);
  ALTER TABLE question_scan_candidates
    ADD COLUMN reviewed_by TEXT NOT NULL DEFAULT '';
  ALTER TABLE question_scan_candidates
    ADD COLUMN reviewed_at TEXT;
  ALTER TABLE question_scan_candidates
    ADD COLUMN imported_at TEXT;
  ALTER TABLE question_scan_candidates
    ADD COLUMN import_batch_id INTEGER;

  UPDATE question_scan_candidates
  SET analysis_status = CASE
        WHEN status = 'failed' THEN 'failed'
        WHEN json_extract(analysis_json, '$.analysisStage') = 'discovered'
          THEN 'pending'
        ELSE 'succeeded'
      END,
      review_status = CASE
        WHEN imported_question_id IS NOT NULL THEN 'confirmed'
        WHEN status = 'excluded' THEN 'excluded'
        ELSE 'pending'
      END,
      imported_at = CASE
        WHEN imported_question_id IS NOT NULL THEN updated_at
        ELSE NULL
      END;

  CREATE TABLE candidate_failures (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    candidate_id INTEGER NOT NULL,
    code TEXT NOT NULL,
    severity TEXT NOT NULL CHECK (severity IN ('blocker', 'warning')),
    retryable INTEGER NOT NULL DEFAULT 0 CHECK (retryable IN (0, 1)),
    target_json TEXT NOT NULL DEFAULT '{}',
    resolution TEXT NOT NULL DEFAULT 'user_override',
    resolved_by TEXT NOT NULL DEFAULT '',
    resolved_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(candidate_id)
      REFERENCES question_scan_candidates(id) ON DELETE CASCADE,
    UNIQUE(candidate_id, code)
  );

  CREATE INDEX idx_candidate_failures_unresolved
  ON candidate_failures(candidate_id, severity, resolved_at);

  CREATE TABLE question_source_regions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id INTEGER NOT NULL,
    attachment_id INTEGER NOT NULL,
    page_no INTEGER NOT NULL DEFAULT 1 CHECK (page_no > 0),
    region_json TEXT NOT NULL DEFAULT '{}',
    candidate_id INTEGER,
    created_at TEXT NOT NULL,
    FOREIGN KEY(question_id) REFERENCES mistakes(id) ON DELETE CASCADE,
    FOREIGN KEY(attachment_id) REFERENCES attachments(id) ON DELETE CASCADE,
    FOREIGN KEY(candidate_id)
      REFERENCES question_scan_candidates(id) ON DELETE SET NULL,
    UNIQUE(question_id, candidate_id)
  );

  CREATE INDEX idx_question_source_regions_question
  ON question_source_regions(question_id, page_no, id);

  CREATE TABLE question_scan_import_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scan_task_id INTEGER NOT NULL,
    idempotency_key TEXT NOT NULL,
    request_json TEXT NOT NULL DEFAULT '{}',
    response_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'in_progress'
      CHECK (status IN ('in_progress', 'completed', 'failed')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT,
    FOREIGN KEY(scan_task_id)
      REFERENCES question_scan_tasks(id) ON DELETE CASCADE,
    UNIQUE(idempotency_key)
  );

  CREATE TABLE question_scan_import_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER NOT NULL,
    candidate_id INTEGER NOT NULL,
    status TEXT NOT NULL,
    question_id INTEGER,
    error_code TEXT NOT NULL DEFAULT '',
    error_message TEXT NOT NULL DEFAULT '',
    tags_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    FOREIGN KEY(batch_id)
      REFERENCES question_scan_import_batches(id) ON DELETE CASCADE,
    FOREIGN KEY(candidate_id)
      REFERENCES question_scan_candidates(id) ON DELETE CASCADE,
    UNIQUE(batch_id, candidate_id)
  );
`;

const QUESTION_INTAKE_OCR_AGENT_REQUIRED_COLUMNS = {
  question_scan_tasks: [
    "ocr_run_id",
    "ocr_service_version",
    "progress_json"
  ],
  question_scan_candidates: [
    "analysis_status",
    "review_status",
    "version",
    "analysis_raw_json",
    "analysis_version",
    "prompt_version",
    "ocr_run_id",
    "page_no",
    "reviewed_by",
    "reviewed_at",
    "imported_at",
    "import_batch_id"
  ],
  candidate_failures: [
    "candidate_id",
    "code",
    "severity",
    "retryable",
    "target_json",
    "resolution",
    "resolved_by",
    "resolved_at",
    "created_at",
    "updated_at"
  ],
  question_source_regions: [
    "question_id",
    "attachment_id",
    "page_no",
    "region_json",
    "candidate_id",
    "created_at"
  ],
  question_scan_import_batches: [
    "scan_task_id",
    "idempotency_key",
    "request_json",
    "response_json",
    "status",
    "created_at",
    "updated_at",
    "completed_at"
  ],
  question_scan_import_items: [
    "batch_id",
    "candidate_id",
    "status",
    "question_id",
    "error_code",
    "error_message",
    "tags_json",
    "created_at"
  ]
};

const QUESTION_INTAKE_OCR_AGENT_CHECKSUM_SOURCE = JSON.stringify({
  schema: QUESTION_INTAKE_OCR_AGENT_SCHEMA_SQL
});

const QUESTION_SCAN_ASYNC_SCHEMA_SQL = `
  CREATE TABLE question_scan_tasks_v25 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL,
    subject TEXT NOT NULL
      CHECK (subject IN ('math', 'chinese', 'english')),
    status TEXT NOT NULL DEFAULT 'ready'
      CHECK (status IN (
        'queued', 'processing', 'ready', 'partial', 'failed',
        'cancelled', 'expired'
      )),
    stage TEXT NOT NULL DEFAULT 'complete'
      CHECK (stage IN (
        'queued', 'ocr', 'grouping', 'question_analysis',
        'evidence_validation', 'content_validation', 'complete'
      )),
    error_code TEXT NOT NULL DEFAULT '',
    error_message TEXT NOT NULL DEFAULT '',
    candidate_count INTEGER NOT NULL DEFAULT 0 CHECK (candidate_count >= 0),
    scanner_provider TEXT NOT NULL DEFAULT '',
    scanner_model TEXT NOT NULL DEFAULT '',
    prompt_version TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    ocr_provider TEXT NOT NULL DEFAULT '',
    ocr_model TEXT NOT NULL DEFAULT '',
    ocr_blocks_json TEXT NOT NULL DEFAULT '[]',
    scan_mode TEXT NOT NULL DEFAULT 'single'
      CHECK (scan_mode IN ('single', 'multi')),
    ocr_run_id TEXT NOT NULL DEFAULT '',
    ocr_service_version TEXT NOT NULL DEFAULT '',
    progress_json TEXT NOT NULL DEFAULT '{}',
    idempotency_key TEXT NOT NULL DEFAULT '',
    request_fingerprint TEXT NOT NULL DEFAULT '',
    started_at TEXT,
    completed_at TEXT,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
  );

  INSERT INTO question_scan_tasks_v25 (
    id, student_id, subject, status, stage, error_code, error_message,
    candidate_count, scanner_provider, scanner_model, prompt_version,
    created_at, updated_at, expires_at, ocr_provider, ocr_model,
    ocr_blocks_json, scan_mode, ocr_run_id, ocr_service_version,
    progress_json, idempotency_key, request_fingerprint, started_at,
    completed_at
  )
  SELECT
    id, student_id, subject, status,
    CASE
      WHEN status IN ('ready', 'failed', 'expired') THEN 'complete'
      ELSE 'queued'
    END,
    '', error_message, candidate_count, scanner_provider, scanner_model,
    prompt_version, created_at, updated_at, expires_at, ocr_provider,
    ocr_model, ocr_blocks_json, scan_mode, ocr_run_id,
    ocr_service_version, progress_json, '', '', NULL,
    CASE
      WHEN status IN ('ready', 'failed', 'expired') THEN updated_at
      ELSE NULL
    END
  FROM question_scan_tasks;

  DROP TABLE question_scan_tasks;
  ALTER TABLE question_scan_tasks_v25 RENAME TO question_scan_tasks;

  CREATE INDEX idx_question_scan_tasks_student
  ON question_scan_tasks(student_id, created_at, id);

  CREATE INDEX idx_question_scan_tasks_student_subject
  ON question_scan_tasks(student_id, subject, created_at, id);

  CREATE INDEX idx_question_scan_tasks_status
  ON question_scan_tasks(status, created_at, id);

  CREATE UNIQUE INDEX idx_question_scan_tasks_idempotency
  ON question_scan_tasks(idempotency_key)
  WHERE idempotency_key <> '';
`;

const QUESTION_SCAN_ASYNC_REQUIRED_COLUMNS = {
  question_scan_tasks: [
    "stage",
    "error_code",
    "idempotency_key",
    "request_fingerprint",
    "started_at",
    "completed_at"
  ]
};

const QUESTION_SCAN_ASYNC_CHECKSUM_SOURCE = JSON.stringify({
  schema: QUESTION_SCAN_ASYNC_SCHEMA_SQL
});

const QUESTION_BASIC_TYPES_SCHEMA_SQL = `
  PRAGMA defer_foreign_keys = ON;

  CREATE TABLE mistakes_v26 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL,
    subject TEXT NOT NULL
      CHECK (subject IN ('math', 'chinese', 'english')),
    question TEXT NOT NULL,
    student_answer TEXT NOT NULL DEFAULT '',
    correct_answer TEXT NOT NULL,
    analysis TEXT NOT NULL DEFAULT '',
    knowledge_point TEXT NOT NULL,
    error_type TEXT NOT NULL,
    hint TEXT NOT NULL,
    method_steps TEXT NOT NULL DEFAULT '[]',
    common_errors TEXT NOT NULL DEFAULT '[]',
    diagnosis TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'new',
    consecutive_correct INTEGER NOT NULL DEFAULT 0,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    due_at TEXT,
    last_reviewed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    textbook_id INTEGER REFERENCES textbooks(id),
    curriculum_point_id INTEGER REFERENCES curriculum_points(id),
    curriculum_status TEXT NOT NULL DEFAULT 'legacy'
      CHECK (curriculum_status IN (
        'legacy', 'mapped', 'unmapped', 'needs_confirmation'
      )),
    question_type TEXT NOT NULL DEFAULT 'general'
      CHECK (question_type IN (
        'general', 'calculation', 'word_problem', 'single_choice',
        'multiple_choice', 'true_false', 'fill_blank', 'short_answer',
        'proof', 'drawing', 'composite'
      )),
    calculation_layout TEXT
      CHECK (
        calculation_layout IS NULL OR (
          question_type = 'calculation' AND
          calculation_layout IN ('horizontal', 'vertical', 'stepwise')
        )
      ),
    completeness_status TEXT NOT NULL DEFAULT 'confirmed'
      CHECK (completeness_status IN ('confirmed', 'incomplete', 'unknown')),
    source_status TEXT NOT NULL DEFAULT 'legacy'
      CHECK (source_status IN ('legacy', 'none', 'pending', 'confirmed')),
    answer_review_status TEXT NOT NULL DEFAULT 'confirmed'
      CHECK (answer_review_status IN ('confirmed', 'pending', 'conflict')),
    eink_fit_status TEXT NOT NULL DEFAULT 'unchecked'
      CHECK (eink_fit_status IN ('unchecked', 'fit', 'unfit')),
    FOREIGN KEY(student_id) REFERENCES students(id)
  );

  INSERT INTO mistakes_v26 (
    id, student_id, subject, question, student_answer, correct_answer,
    analysis, knowledge_point, error_type, hint, method_steps, common_errors,
    diagnosis, status, consecutive_correct, attempt_count, due_at,
    last_reviewed_at, created_at, updated_at, revision, textbook_id,
    curriculum_point_id, curriculum_status, question_type, calculation_layout,
    completeness_status, source_status, answer_review_status, eink_fit_status
  )
  SELECT
    id, student_id, subject, question, student_answer, correct_answer,
    analysis, knowledge_point, error_type, hint, method_steps, common_errors,
    diagnosis, status, consecutive_correct, attempt_count, due_at,
    last_reviewed_at, created_at, updated_at, revision, textbook_id,
    curriculum_point_id, curriculum_status, question_type, NULL,
    completeness_status, source_status, answer_review_status, eink_fit_status
  FROM mistakes;

  DROP TABLE mistakes;
  ALTER TABLE mistakes_v26 RENAME TO mistakes;

  CREATE INDEX idx_mistakes_curriculum
  ON mistakes(student_id, textbook_id, curriculum_point_id);

  CREATE INDEX idx_mistakes_due
  ON mistakes(status, due_at);

  CREATE INDEX idx_mistakes_student_subject_status_due
  ON mistakes(student_id, subject, status, due_at);

  CREATE TABLE question_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL,
    subject TEXT NOT NULL
      CHECK (subject IN ('math', 'chinese', 'english')),
    title TEXT NOT NULL DEFAULT '',
    group_type TEXT NOT NULL DEFAULT 'general'
      CHECK (group_type IN ('calculation_set', 'reading_set', 'general')),
    source_attachment_id INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE,
    FOREIGN KEY(source_attachment_id) REFERENCES attachments(id)
      ON DELETE SET NULL
  );

  CREATE TABLE question_group_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id INTEGER NOT NULL,
    question_id INTEGER NOT NULL,
    position INTEGER NOT NULL CHECK (position > 0),
    created_at TEXT NOT NULL,
    FOREIGN KEY(group_id) REFERENCES question_groups(id) ON DELETE CASCADE,
    FOREIGN KEY(question_id) REFERENCES mistakes(id) ON DELETE CASCADE,
    UNIQUE(group_id, question_id),
    UNIQUE(question_id)
  );

  CREATE INDEX idx_question_groups_student_subject
  ON question_groups(student_id, subject, created_at, id);

  CREATE INDEX idx_question_group_items_group_position
  ON question_group_items(group_id, position);
`;

const QUESTION_BASIC_TYPES_REQUIRED_COLUMNS = {
  mistakes: ["question_type", "calculation_layout"],
  question_groups: [
    "student_id",
    "subject",
    "title",
    "group_type",
    "source_attachment_id",
    "created_at",
    "updated_at"
  ],
  question_group_items: [
    "group_id",
    "question_id",
    "position",
    "created_at"
  ]
};

const QUESTION_BASIC_TYPES_CHECKSUM_SOURCE = JSON.stringify({
  schema: QUESTION_BASIC_TYPES_SCHEMA_SQL
});

const MULTI_FAMILY_TENANT_FOUNDATION_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS families (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active'
      CHECK (status IN ('active', 'disabled')),
    timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_families_status
  ON families(status, id);

  CREATE TABLE IF NOT EXISTS family_users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    family_id INTEGER NOT NULL,
    login_name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL CHECK (length(password_hash) >= 20),
    role TEXT NOT NULL DEFAULT 'owner'
      CHECK (role IN ('owner')),
    status TEXT NOT NULL DEFAULT 'active'
      CHECK (status IN ('active', 'disabled')),
    last_login_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_family_users_family
  ON family_users(family_id, status, id);

  CREATE TABLE IF NOT EXISTS family_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    family_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    last_seen_at TEXT,
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(user_id) REFERENCES family_users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_family_sessions_family
  ON family_sessions(family_id, expires_at, revoked_at);

  ALTER TABLE students ADD COLUMN family_id INTEGER
    REFERENCES families(id);

  CREATE INDEX IF NOT EXISTS idx_students_family
  ON students(family_id, id);
`;

const MULTI_FAMILY_TENANT_FOUNDATION_REQUIRED_COLUMNS = {
  families: [
    "id",
    "name",
    "status",
    "timezone",
    "created_at",
    "updated_at"
  ],
  family_users: [
    "id",
    "family_id",
    "login_name",
    "password_hash",
    "role",
    "status",
    "last_login_at",
    "created_at",
    "updated_at"
  ],
  family_sessions: [
    "id",
    "family_id",
    "user_id",
    "token_hash",
    "created_at",
    "expires_at",
    "revoked_at",
    "last_seen_at"
  ],
  students: ["family_id"]
};

const MULTI_FAMILY_TENANT_FOUNDATION_CHECKSUM_SOURCE = JSON.stringify({
  schema: MULTI_FAMILY_TENANT_FOUNDATION_SCHEMA_SQL,
  defaultFamilyName: "我的家庭"
});

const FAMILY_AUTH_MANAGEMENT_SCHEMA_SQL = `
  ALTER TABLE students ADD COLUMN status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'archived'));

  ALTER TABLE attachments ADD COLUMN family_id INTEGER
    REFERENCES families(id);

  ALTER TABLE mistakes ADD COLUMN question_id INTEGER;

  ALTER TABLE mistakes ADD COLUMN question_version_id INTEGER;

  CREATE TABLE IF NOT EXISTS family_quotas (
    family_id INTEGER PRIMARY KEY,
    max_children INTEGER NOT NULL DEFAULT 2 CHECK (max_children > 0),
    max_devices INTEGER NOT NULL DEFAULT 10 CHECK (max_devices > 0),
    updated_by_type TEXT NOT NULL DEFAULT 'system',
    updated_by_id INTEGER,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS family_invite_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code_hash TEXT NOT NULL UNIQUE,
    created_by_admin INTEGER NOT NULL,
    max_uses INTEGER NOT NULL DEFAULT 1 CHECK (max_uses > 0),
    used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
    expires_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active'
      CHECK (status IN ('active', 'revoked', 'exhausted')),
    used_by_family_id INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(created_by_admin) REFERENCES platform_admins(id),
    FOREIGN KEY(used_by_family_id) REFERENCES families(id)
  );

  CREATE INDEX IF NOT EXISTS idx_family_invite_codes_status
  ON family_invite_codes(status, expires_at, id);

  CREATE TABLE IF NOT EXISTS platform_admins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    login_name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL CHECK (length(password_hash) >= 20),
    role TEXT NOT NULL DEFAULT 'admin'
      CHECK (role IN ('admin', 'reviewer', 'ops')),
    status TEXT NOT NULL DEFAULT 'active'
      CHECK (status IN ('active', 'disabled')),
    last_login_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS platform_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_id INTEGER NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    last_seen_at TEXT,
    FOREIGN KEY(admin_id) REFERENCES platform_admins(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_platform_sessions_admin
  ON platform_sessions(admin_id, expires_at, revoked_at);

  CREATE TABLE IF NOT EXISTS audit_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    family_id INTEGER NOT NULL,
    actor_type TEXT NOT NULL
      CHECK (actor_type IN ('parent', 'system')),
    actor_id INTEGER,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id INTEGER,
    before_json TEXT NOT NULL DEFAULT '{}',
    after_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_audit_events_family
  ON audit_events(family_id, created_at, id);

  CREATE TABLE IF NOT EXISTS platform_audit_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_id INTEGER,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id INTEGER,
    before_json TEXT NOT NULL DEFAULT '{}',
    after_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    FOREIGN KEY(admin_id) REFERENCES platform_admins(id)
  );

  CREATE INDEX IF NOT EXISTS idx_platform_audit_events_created
  ON platform_audit_events(created_at, id);

  CREATE TRIGGER IF NOT EXISTS audit_events_immutable_update
  BEFORE UPDATE ON audit_events
  BEGIN
    SELECT RAISE(ABORT, '家庭审计日志不可修改');
  END;

  CREATE TRIGGER IF NOT EXISTS audit_events_immutable_delete
  BEFORE DELETE ON audit_events
  BEGIN
    SELECT RAISE(ABORT, '家庭审计日志不可删除');
  END;

  CREATE TRIGGER IF NOT EXISTS platform_audit_events_immutable_update
  BEFORE UPDATE ON platform_audit_events
  BEGIN
    SELECT RAISE(ABORT, '平台审计日志不可修改');
  END;

  CREATE TRIGGER IF NOT EXISTS platform_audit_events_immutable_delete
  BEFORE DELETE ON platform_audit_events
  BEGIN
    SELECT RAISE(ABORT, '平台审计日志不可删除');
  END;

  CREATE TABLE IF NOT EXISTS questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope TEXT NOT NULL CHECK (scope IN ('public', 'family')),
    owner_family_id INTEGER REFERENCES families(id),
    status TEXT NOT NULL DEFAULT 'published'
      CHECK (status IN ('draft', 'reviewing', 'published', 'retired')),
    current_version_id INTEGER,
    origin_question_id INTEGER REFERENCES questions(id),
    origin_version_id INTEGER,
    subject TEXT NOT NULL CHECK (subject IN ('math', 'chinese', 'english')),
    grade INTEGER,
    textbook_alignments_json TEXT NOT NULL DEFAULT '[]',
    content_tags_json TEXT NOT NULL DEFAULT '[]',
    created_by_type TEXT NOT NULL DEFAULT 'system',
    created_by_id INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (
      (scope = 'public' AND owner_family_id IS NULL)
      OR (scope = 'family' AND owner_family_id IS NOT NULL)
    )
  );

  CREATE INDEX IF NOT EXISTS idx_questions_scope_family
  ON questions(scope, owner_family_id, status, id);

  CREATE INDEX IF NOT EXISTS idx_questions_subject_grade
  ON questions(subject, grade, status, id);

  CREATE TABLE IF NOT EXISTS question_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE RESTRICT,
    version_no INTEGER NOT NULL CHECK (version_no > 0),
    content_json TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    published_at TEXT NOT NULL,
    published_by_type TEXT NOT NULL DEFAULT 'system',
    published_by_id INTEGER,
    created_at TEXT NOT NULL,
    UNIQUE(question_id, version_no)
  );

  CREATE INDEX IF NOT EXISTS idx_question_versions_question
  ON question_versions(question_id, version_no DESC);

  CREATE TABLE IF NOT EXISTS question_assets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE RESTRICT,
    version_id INTEGER REFERENCES question_versions(id) ON DELETE RESTRICT,
    scope TEXT NOT NULL CHECK (scope IN ('public', 'family')),
    owner_family_id INTEGER REFERENCES families(id),
    storage_key TEXT NOT NULL,
    visibility TEXT NOT NULL DEFAULT 'private'
      CHECK (visibility IN ('private', 'public')),
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_question_assets_question
  ON question_assets(question_id, version_id, id);

  CREATE TABLE IF NOT EXISTS student_question_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    family_id INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE RESTRICT,
    question_version_id INTEGER NOT NULL
      REFERENCES question_versions(id) ON DELETE RESTRICT,
    category_tags_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'new'
      CHECK (status IN ('new', 'practicing', 'mastered', 'relearning')),
    mastery INTEGER,
    added_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(student_id, question_id)
  );

  CREATE INDEX IF NOT EXISTS idx_student_question_items_student
  ON student_question_items(family_id, student_id, status, id);

  CREATE INDEX IF NOT EXISTS idx_attachments_family
  ON attachments(family_id, id);

  CREATE INDEX IF NOT EXISTS idx_mistakes_question
  ON mistakes(question_id, question_version_id);

  CREATE TRIGGER IF NOT EXISTS question_versions_immutable_update
  BEFORE UPDATE ON question_versions
  BEGIN
    SELECT RAISE(ABORT, '题目版本不可修改');
  END;

  CREATE TRIGGER IF NOT EXISTS question_versions_immutable_delete
  BEFORE DELETE ON question_versions
  BEGIN
    SELECT RAISE(ABORT, '题目版本不可删除');
  END;
`;

const FAMILY_AUTH_MANAGEMENT_REQUIRED_COLUMNS = {
  students: ["status"],
  attachments: ["family_id"],
  mistakes: ["question_id", "question_version_id"],
  family_quotas: [
    "family_id",
    "max_children",
    "max_devices",
    "updated_by_type",
    "updated_by_id",
    "updated_at"
  ],
  family_invite_codes: [
    "id",
    "code_hash",
    "created_by_admin",
    "max_uses",
    "used_count",
    "expires_at",
    "status",
    "used_by_family_id",
    "created_at",
    "updated_at"
  ],
  platform_admins: [
    "id",
    "login_name",
    "password_hash",
    "role",
    "status",
    "last_login_at",
    "created_at",
    "updated_at"
  ],
  platform_sessions: [
    "id",
    "admin_id",
    "token_hash",
    "created_at",
    "expires_at",
    "revoked_at",
    "last_seen_at"
  ],
  audit_events: [
    "id",
    "family_id",
    "actor_type",
    "actor_id",
    "action",
    "target_type",
    "target_id",
    "before_json",
    "after_json",
    "created_at"
  ],
  platform_audit_events: [
    "id",
    "admin_id",
    "action",
    "target_type",
    "target_id",
    "before_json",
    "after_json",
    "created_at"
  ],
  questions: [
    "id",
    "scope",
    "owner_family_id",
    "status",
    "current_version_id",
    "origin_question_id",
    "origin_version_id",
    "subject",
    "grade",
    "textbook_alignments_json",
    "content_tags_json",
    "created_by_type",
    "created_by_id",
    "created_at",
    "updated_at"
  ],
  question_versions: [
    "id",
    "question_id",
    "version_no",
    "content_json",
    "content_hash",
    "published_at",
    "published_by_type",
    "published_by_id",
    "created_at"
  ],
  question_assets: [
    "id",
    "question_id",
    "version_id",
    "scope",
    "owner_family_id",
    "storage_key",
    "visibility",
    "created_at"
  ],
  student_question_items: [
    "id",
    "family_id",
    "student_id",
    "question_id",
    "question_version_id",
    "category_tags_json",
    "status",
    "mastery",
    "added_at",
    "updated_at"
  ]
};

const FAMILY_AUTH_MANAGEMENT_CHECKSUM_SOURCE = JSON.stringify({
  schema: FAMILY_AUTH_MANAGEMENT_SCHEMA_SQL,
  defaultChildQuota: 2,
  questionLayering: "public-family-versioned"
});

const M11_ACCEPTANCE_FIXES_SCHEMA_SQL = `
  ALTER TABLE question_versions ADD COLUMN source_json TEXT NOT NULL DEFAULT '{}';

  DROP INDEX IF EXISTS idx_question_scan_tasks_idempotency;
  CREATE UNIQUE INDEX idx_question_scan_tasks_idempotency
  ON question_scan_tasks(student_id, idempotency_key)
  WHERE idempotency_key <> '';
`;

const M11_ACCEPTANCE_FIXES_CHECKSUM_SOURCE = JSON.stringify({
  schema: M11_ACCEPTANCE_FIXES_SCHEMA_SQL,
  scanIdempotencyScope: "student",
  questionSourceField: "source_json"
});

const M11_IMPORT_IDEMPOTENCY_SCOPE_SCHEMA_SQL = `
  CREATE TABLE question_scan_import_batches_v30 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scan_task_id INTEGER NOT NULL,
    family_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    idempotency_key TEXT NOT NULL,
    request_json TEXT NOT NULL DEFAULT '{}',
    response_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'in_progress'
      CHECK (status IN ('in_progress', 'completed', 'failed')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT,
    FOREIGN KEY(scan_task_id)
      REFERENCES question_scan_tasks(id) ON DELETE CASCADE,
    FOREIGN KEY(family_id)
      REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id)
      REFERENCES students(id) ON DELETE CASCADE,
    UNIQUE(student_id, idempotency_key)
  );

  INSERT INTO question_scan_import_batches_v30 (
    id, scan_task_id, family_id, student_id, idempotency_key,
    request_json, response_json, status, created_at, updated_at,
    completed_at
  )
  SELECT
    b.id, b.scan_task_id, s.family_id, t.student_id, b.idempotency_key,
    b.request_json, b.response_json, b.status, b.created_at, b.updated_at,
    b.completed_at
  FROM question_scan_import_batches b
  JOIN question_scan_tasks t ON t.id = b.scan_task_id
  JOIN students s ON s.id = t.student_id;

  DROP TABLE question_scan_import_batches;
  ALTER TABLE question_scan_import_batches_v30
  RENAME TO question_scan_import_batches;

  CREATE INDEX idx_question_scan_import_batches_student
  ON question_scan_import_batches(student_id, idempotency_key);
`;

const M11_IMPORT_IDEMPOTENCY_SCOPE_CHECKSUM_SOURCE = JSON.stringify({
  schema: M11_IMPORT_IDEMPOTENCY_SCOPE_SCHEMA_SQL,
  importIdempotencyScope: "student"
});

const M11_DEVICE_BINDING_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    family_id INTEGER NOT NULL,
    public_id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'eink'
      CHECK (kind IN ('eink', 'tablet', 'phone', 'other')),
    bound_student_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'active'
      CHECK (status IN ('active', 'revoked')),
    token_hash TEXT NOT NULL UNIQUE,
    paired_at TEXT NOT NULL,
    last_seen_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    revoked_at TEXT,
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(bound_student_id) REFERENCES students(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_devices_family
  ON devices(family_id, status, id);

  CREATE INDEX IF NOT EXISTS idx_devices_student
  ON devices(bound_student_id, status, id);

  CREATE TABLE IF NOT EXISTS device_pairing_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    family_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    code_hash TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'active'
      CHECK (status IN ('active', 'used', 'revoked')),
    expires_at TEXT NOT NULL,
    used_at TEXT,
    used_device_id INTEGER,
    created_by_user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE,
    FOREIGN KEY(used_device_id) REFERENCES devices(id) ON DELETE SET NULL,
    FOREIGN KEY(created_by_user_id) REFERENCES family_users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_device_pairing_codes_family
  ON device_pairing_codes(family_id, expires_at, status, id);
`;

const M11_DEVICE_BINDING_CHECKSUM_SOURCE = JSON.stringify({
  schema: M11_DEVICE_BINDING_SCHEMA_SQL,
  deviceToken: "sha256",
  pairingCode: "one_time"
});

const M11_CHILD_CONTEXT_SCHEMA_SQL = `
  ALTER TABLE family_sessions ADD COLUMN current_student_id INTEGER
    REFERENCES students(id);

  CREATE INDEX IF NOT EXISTS idx_family_sessions_current_student
  ON family_sessions(current_student_id);
`;

const M11_CHILD_CONTEXT_CHECKSUM_SOURCE = JSON.stringify({
  schema: M11_CHILD_CONTEXT_SCHEMA_SQL,
  currentStudent: "per_session"
});

const M1_LEARNING_CORE_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS learning_sessions (
    id TEXT PRIMARY KEY,
    family_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('math', 'dictation')),
    subject TEXT NOT NULL CHECK (subject IN ('math', 'chinese', 'english')),
    status TEXT NOT NULL DEFAULT 'active'
      CHECK (status IN ('active', 'paused', 'completed', 'expired', 'abandoned')),
    time_budget_seconds INTEGER NOT NULL DEFAULT 900
      CHECK (time_budget_seconds BETWEEN 300 AND 1800),
    current_task_id TEXT,
    policy_version TEXT NOT NULL,
    request_id TEXT,
    created_by_source TEXT NOT NULL,
    created_by_user_id INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    completed_at TEXT,
    CHECK (
      (kind = 'math' AND subject = 'math') OR
      (kind = 'dictation' AND subject IN ('chinese', 'english'))
    ),
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_learning_sessions_student
  ON learning_sessions(family_id, student_id, subject, status, created_at);

  CREATE UNIQUE INDEX IF NOT EXISTS idx_learning_sessions_request
  ON learning_sessions(family_id, student_id, request_id)
  WHERE request_id IS NOT NULL;

  CREATE TABLE IF NOT EXISTS learning_tasks (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    family_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    task_kind TEXT NOT NULL CHECK (
      task_kind IN (
        'math_repair', 'math_independent', 'math_transfer', 'math_retention',
        'dictation_new', 'dictation_review', 'dictation_repair',
        'dictation_retest'
      )
    ),
    content_type TEXT NOT NULL CHECK (content_type IN ('mistake', 'vocabulary')),
    content_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'presented', 'completed', 'skipped')),
    hint_level INTEGER NOT NULL DEFAULT 0 CHECK (hint_level BETWEEN 0 AND 5),
    answer_revealed INTEGER NOT NULL DEFAULT 0 CHECK (answer_revealed IN (0, 1)),
    attempts_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    presented_at TEXT,
    completed_at TEXT,
    UNIQUE(session_id, position),
    FOREIGN KEY(session_id) REFERENCES learning_sessions(id) ON DELETE CASCADE,
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_learning_tasks_session
  ON learning_tasks(session_id, status, position);

  CREATE TABLE IF NOT EXISTS learning_evidence (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    family_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    subject TEXT NOT NULL CHECK (subject IN ('math', 'chinese', 'english')),
    track_key TEXT NOT NULL,
    content_type TEXT NOT NULL CHECK (content_type IN ('mistake', 'vocabulary')),
    content_id INTEGER NOT NULL,
    evidence_kind TEXT NOT NULL,
    submitted_answer TEXT NOT NULL DEFAULT '',
    answer_mode TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('web', 'agent', 'device')),
    correct INTEGER NOT NULL CHECK (correct IN (0, 1)),
    independent INTEGER NOT NULL CHECK (independent IN (0, 1)),
    confidence TEXT NOT NULL CHECK (confidence IN ('verified', 'self_reported', 'none')),
    hint_level INTEGER NOT NULL DEFAULT 0,
    answer_revealed INTEGER NOT NULL DEFAULT 0 CHECK (answer_revealed IN (0, 1)),
    is_transfer INTEGER NOT NULL DEFAULT 0 CHECK (is_transfer IN (0, 1)),
    is_retention INTEGER NOT NULL DEFAULT 0 CHECK (is_retention IN (0, 1)),
    error_category TEXT NOT NULL DEFAULT '',
    previous_stage TEXT NOT NULL,
    next_stage TEXT NOT NULL,
    interval_days INTEGER NOT NULL,
    policy_version TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    received_at TEXT NOT NULL,
    FOREIGN KEY(session_id) REFERENCES learning_sessions(id) ON DELETE CASCADE,
    FOREIGN KEY(task_id) REFERENCES learning_tasks(id) ON DELETE CASCADE,
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_learning_evidence_student
  ON learning_evidence(family_id, student_id, subject, track_key, received_at);

  CREATE UNIQUE INDEX IF NOT EXISTS idx_learning_evidence_event
  ON learning_evidence(family_id, student_id, event_id);

  CREATE TABLE IF NOT EXISTS learning_event_receipts (
    event_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    task_id TEXT,
    family_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    event_kind TEXT NOT NULL,
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY(family_id, student_id, event_id),
    FOREIGN KEY(session_id) REFERENCES learning_sessions(id) ON DELETE CASCADE,
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_learning_event_receipts_owner
  ON learning_event_receipts(family_id, student_id, session_id);

  CREATE TABLE IF NOT EXISTS learning_mastery (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    family_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    subject TEXT NOT NULL CHECK (subject IN ('math', 'chinese', 'english')),
    track_key TEXT NOT NULL,
    content_type TEXT NOT NULL CHECK (content_type IN ('mistake', 'vocabulary')),
    content_id INTEGER NOT NULL,
    stage TEXT NOT NULL CHECK (
      stage IN ('NOT_STARTED', 'GUIDED', 'INDEPENDENT', 'TRANSFER', 'RETAINED')
    ),
    consecutive_trusted_correct INTEGER NOT NULL DEFAULT 0,
    review_count INTEGER NOT NULL DEFAULT 0,
    last_evidence_id INTEGER,
    last_correct_at TEXT,
    next_review_at TEXT,
    policy_version TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(family_id, student_id, subject, track_key),
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE,
    FOREIGN KEY(last_evidence_id) REFERENCES learning_evidence(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS learning_review_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    family_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    subject TEXT NOT NULL CHECK (subject IN ('math', 'chinese', 'english')),
    track_key TEXT NOT NULL,
    content_type TEXT NOT NULL CHECK (content_type IN ('mistake', 'vocabulary')),
    content_id INTEGER NOT NULL,
    due_at TEXT NOT NULL,
    interval_days INTEGER NOT NULL CHECK (interval_days > 0),
    review_count INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active'
      CHECK (status IN ('active', 'scheduled', 'completed', 'cancelled')),
    policy_version TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(family_id, student_id, subject, track_key),
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_learning_review_due
  ON learning_review_items(family_id, student_id, subject, status, due_at);

  CREATE TABLE IF NOT EXISTS learning_audio_grants (
    audio_id TEXT PRIMARY KEY,
    family_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    subject TEXT NOT NULL CHECK (subject IN ('chinese', 'english')),
    term TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE,
    FOREIGN KEY(session_id) REFERENCES learning_sessions(id) ON DELETE CASCADE,
    FOREIGN KEY(task_id) REFERENCES learning_tasks(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_learning_audio_grants_owner
  ON learning_audio_grants(family_id, student_id, session_id, task_id);
`;

const M1_LEARNING_CORE_CHECKSUM_SOURCE = JSON.stringify({
  schema: M1_LEARNING_CORE_SCHEMA_SQL,
  policy: "m1-v2.0",
  eventId: "student_scoped_unique",
  requestId: "student_scoped_idempotent",
  audioGrant: "opaque_owner_scoped"
});

const M1_LEARNING_PAGES_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS learning_page_grants (
    page_id TEXT PRIMARY KEY,
    family_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    device_id INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    page_type TEXT NOT NULL CHECK (
      page_type IN (
        'math_question', 'math_hint', 'math_retry', 'dictation_prompt'
      )
    ),
    state_key TEXT NOT NULL,
    hint_level INTEGER NOT NULL CHECK (hint_level BETWEEN 0 AND 5),
    answer_revealed INTEGER NOT NULL CHECK (answer_revealed IN (0, 1)),
    render_layout_version TEXT NOT NULL,
    render_payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    UNIQUE(session_id, task_id, page_type, state_key),
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE,
    FOREIGN KEY(device_id) REFERENCES devices(id) ON DELETE CASCADE,
    FOREIGN KEY(session_id) REFERENCES learning_sessions(id) ON DELETE CASCADE,
    FOREIGN KEY(task_id) REFERENCES learning_tasks(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_learning_page_grants_owner
  ON learning_page_grants(family_id, student_id, device_id, session_id);

  CREATE INDEX IF NOT EXISTS idx_learning_page_grants_response
  ON learning_page_grants(family_id, student_id, device_id, expires_at)
`;

const M1_LEARNING_PAGES_CHECKSUM_SOURCE = JSON.stringify({
  schema: M1_LEARNING_PAGES_SCHEMA_SQL,
  grant: "tenant_student_device_session_task_scoped",
  pageId: "opaque_random",
  payload: "safe_server_snapshot"
});

const M1_RESULT_PAGES_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS learning_result_page_grants (
    page_id TEXT PRIMARY KEY,
    family_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    device_id INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    page_type TEXT NOT NULL CHECK (page_type IN ('dictation_complete')),
    render_layout_version TEXT NOT NULL,
    render_payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    UNIQUE(session_id, page_type),
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE,
    FOREIGN KEY(device_id) REFERENCES devices(id) ON DELETE CASCADE,
    FOREIGN KEY(session_id) REFERENCES learning_sessions(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_learning_result_page_grants_owner
  ON learning_result_page_grants(family_id, student_id, device_id, session_id);

  CREATE INDEX IF NOT EXISTS idx_learning_result_page_grants_response
  ON learning_result_page_grants(family_id, student_id, device_id, expires_at)
`;

const M1_RESULT_PAGES_CHECKSUM_SOURCE = JSON.stringify({
  schema: M1_RESULT_PAGES_SCHEMA_SQL,
  grant: "tenant_student_device_session_scoped",
  pageId: "opaque_random",
  payload: "dictation_answer_snapshot"
});

const PLATFORM_FEATURE_FLAGS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS platform_feature_flags (
    key TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    updated_by_admin_id INTEGER,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(updated_by_admin_id) REFERENCES platform_admins(id)
  );

  INSERT OR IGNORE INTO platform_feature_flags (
    key, enabled, updated_by_admin_id, updated_at
  ) VALUES
    ('companion', 1, NULL, '2026-12-18T00:00:00.000Z'),
    ('legacy_eink_compat', 1, NULL, '2026-12-18T00:00:00.000Z');
`;

const PLATFORM_FEATURE_FLAGS_CHECKSUM_SOURCE = JSON.stringify({
  schema: PLATFORM_FEATURE_FLAGS_SCHEMA_SQL,
  optionalFlags: ["companion", "legacy_eink_compat"],
  coreFlagsMutable: false
});

const DEVICE_CACHE_EPOCH_SCHEMA_SQL = `
  ALTER TABLE devices
    ADD COLUMN cache_epoch INTEGER NOT NULL DEFAULT 1;
`;

const DEVICE_CACHE_EPOCH_CHECKSUM_SOURCE = JSON.stringify({
  schema: DEVICE_CACHE_EPOCH_SCHEMA_SQL,
  invalidation: ["rebind", "revoke", "family_learning_data_delete"]
});

const VOCAB_TRAINING_PLAN_MODES_SCHEMA_SQL = `
  ALTER TABLE vocab_training_plans
    ADD COLUMN plan_mode TEXT NOT NULL DEFAULT 'duration'
      CHECK (plan_mode IN ('duration', 'daily'));

  ALTER TABLE vocab_training_plans
    ADD COLUMN daily_new_count INTEGER
      CHECK (daily_new_count BETWEEN 1 AND 100);
`;

const VOCAB_TRAINING_PLAN_MODES_CHECKSUM_SOURCE = JSON.stringify({
  schema: VOCAB_TRAINING_PLAN_MODES_SCHEMA_SQL,
  defaultMode: "duration"
});

const M1_DICTATION_FLOW_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS learning_dictation_settings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    family_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    subject TEXT NOT NULL CHECK (subject IN ('chinese', 'english')),
    auto_wait_seconds INTEGER NOT NULL DEFAULT 10
      CHECK (auto_wait_seconds BETWEEN 3 AND 60),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(family_id, student_id, subject),
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_learning_dictation_settings_owner
  ON learning_dictation_settings(family_id, student_id, subject);
`;

const M1_DICTATION_FLOW_CHECKSUM_SOURCE = JSON.stringify({
  schema: M1_DICTATION_FLOW_SCHEMA_SQL,
  defaultAutoWaitSeconds: 10,
  allowedAutoWaitSeconds: "3-60-integer",
  sessionSnapshot: "focus_json.dictationFlow"
});

const M1_DAILY_LEARNING_DETAIL_SCHEMA_SQL = `
  ALTER TABLE learning_evidence
    ADD COLUMN verification TEXT NOT NULL DEFAULT 'legacy';

  ALTER TABLE learning_evidence
    ADD COLUMN assistance TEXT NOT NULL DEFAULT 'none';

  ALTER TABLE learning_evidence
    ADD COLUMN operator_role TEXT NOT NULL DEFAULT 'legacy_unknown';

  ALTER TABLE learning_evidence
    ADD COLUMN operator_user_id INTEGER;

  CREATE TABLE IF NOT EXISTS learning_task_snapshots (
    task_id TEXT PRIMARY KEY,
    family_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    subject TEXT NOT NULL CHECK (subject IN ('math', 'chinese', 'english')),
    task_kind TEXT NOT NULL,
    content_type TEXT NOT NULL CHECK (content_type IN ('mistake', 'vocabulary')),
    content_id INTEGER NOT NULL,
    learning_phase TEXT NOT NULL DEFAULT '',
    knowledge_point TEXT NOT NULL DEFAULT '',
    snapshot_status TEXT NOT NULL
      CHECK (snapshot_status IN ('available', 'unavailable')),
    snapshot_json TEXT NOT NULL DEFAULT '{}',
    content_version TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    FOREIGN KEY(task_id) REFERENCES learning_tasks(id) ON DELETE CASCADE,
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_learning_task_snapshots_owner
  ON learning_task_snapshots(family_id, student_id, session_id);

  CREATE TABLE IF NOT EXISTS learning_snapshot_assets (
    asset_ref TEXT PRIMARY KEY,
    family_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    snapshot_task_id TEXT NOT NULL,
    storage_key TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    alt_text TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    UNIQUE(snapshot_task_id, sort_order, storage_key),
    FOREIGN KEY(snapshot_task_id)
      REFERENCES learning_task_snapshots(task_id) ON DELETE CASCADE,
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_learning_snapshot_assets_snapshot
  ON learning_snapshot_assets(snapshot_task_id, sort_order);

  CREATE TABLE IF NOT EXISTS learning_submitted_records (
    created_seq INTEGER PRIMARY KEY AUTOINCREMENT,
    record_id TEXT NOT NULL UNIQUE,
    family_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    evidence_id INTEGER NOT NULL UNIQUE,
    snapshot_task_id TEXT,
    source_event_id TEXT NOT NULL,
    learning_date TEXT NOT NULL CHECK (length(learning_date) = 10),
    time_zone TEXT NOT NULL,
    submitted_at TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    received_at TEXT NOT NULL,
    subject TEXT NOT NULL CHECK (subject IN ('math', 'chinese', 'english')),
    session_kind TEXT NOT NULL,
    session_title TEXT NOT NULL DEFAULT '',
    task_kind TEXT NOT NULL,
    task_source TEXT NOT NULL DEFAULT '',
    learning_phase TEXT NOT NULL DEFAULT '',
    knowledge_point TEXT NOT NULL DEFAULT '',
    content_type TEXT NOT NULL,
    content_id INTEGER NOT NULL,
    submitted_answer TEXT NOT NULL DEFAULT '',
    result TEXT NOT NULL CHECK (result IN ('correct', 'incorrect')),
    correct INTEGER NOT NULL CHECK (correct IN (0, 1)),
    verification TEXT NOT NULL DEFAULT 'unknown',
    answer_mode TEXT NOT NULL,
    confidence TEXT NOT NULL,
    assistance TEXT NOT NULL DEFAULT 'none',
    operator_role TEXT NOT NULL DEFAULT 'unknown',
    operator_user_id INTEGER,
    hint_level INTEGER NOT NULL DEFAULT 0,
    hint_used INTEGER NOT NULL DEFAULT 0 CHECK (hint_used IN (0, 1)),
    answer_revealed INTEGER NOT NULL DEFAULT 0
      CHECK (answer_revealed IN (0, 1)),
    independent INTEGER NOT NULL DEFAULT 0 CHECK (independent IN (0, 1)),
    error_category TEXT NOT NULL DEFAULT '',
    previous_stage TEXT NOT NULL,
    next_stage TEXT NOT NULL,
    interval_days INTEGER NOT NULL,
    policy_version TEXT NOT NULL,
    snapshot_status TEXT NOT NULL DEFAULT 'unavailable'
      CHECK (snapshot_status IN ('available', 'unavailable')),
    created_at TEXT NOT NULL,
    UNIQUE(family_id, student_id, source_event_id),
    FOREIGN KEY(session_id) REFERENCES learning_sessions(id) ON DELETE CASCADE,
    FOREIGN KEY(task_id) REFERENCES learning_tasks(id) ON DELETE CASCADE,
    FOREIGN KEY(evidence_id) REFERENCES learning_evidence(id) ON DELETE CASCADE,
    FOREIGN KEY(snapshot_task_id) REFERENCES learning_task_snapshots(task_id)
      ON DELETE CASCADE,
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_learning_submitted_records_daily
  ON learning_submitted_records(
    family_id, student_id, learning_date, submitted_at, record_id
  );

  CREATE INDEX IF NOT EXISTS idx_learning_submitted_records_task
  ON learning_submitted_records(family_id, student_id, task_id);

  CREATE INDEX IF NOT EXISTS idx_learning_submitted_records_subject
  ON learning_submitted_records(
    family_id, student_id, learning_date, subject, submitted_at, record_id
  );

  CREATE TABLE IF NOT EXISTS learning_submitted_record_corrections (
    correction_id TEXT PRIMARY KEY,
    record_id TEXT NOT NULL,
    family_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    corrected_result TEXT NOT NULL
      CHECK (corrected_result IN ('correct', 'incorrect')),
    reason TEXT NOT NULL,
    actor_type TEXT NOT NULL,
    actor_id INTEGER,
    created_at TEXT NOT NULL,
    FOREIGN KEY(record_id)
      REFERENCES learning_submitted_records(record_id) ON DELETE CASCADE,
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_learning_record_corrections_record
  ON learning_submitted_record_corrections(record_id, created_at, correction_id);

  CREATE TABLE IF NOT EXISTS learning_review_instances (
    id TEXT PRIMARY KEY,
    family_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    subject TEXT NOT NULL CHECK (subject IN ('math', 'chinese', 'english')),
    track_key TEXT NOT NULL,
    content_type TEXT NOT NULL CHECK (content_type IN ('mistake', 'vocabulary')),
    content_id INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    task_id TEXT NOT NULL UNIQUE,
    due_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active'
      CHECK (status IN ('active', 'consumed', 'cancelled')),
    created_at TEXT NOT NULL,
    consumed_at TEXT,
    consumed_event_id TEXT,
    next_due_at TEXT,
    FOREIGN KEY(session_id) REFERENCES learning_sessions(id) ON DELETE CASCADE,
    FOREIGN KEY(task_id) REFERENCES learning_tasks(id) ON DELETE CASCADE,
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_learning_review_instances_one_active
  ON learning_review_instances(
    family_id, student_id, subject, track_key
  ) WHERE status = 'active';

  CREATE INDEX IF NOT EXISTS idx_learning_review_instances_session
  ON learning_review_instances(family_id, student_id, session_id, status);

  CREATE INDEX IF NOT EXISTS idx_learning_review_instances_due
  ON learning_review_instances(
    family_id, student_id, subject, status, due_at
  );

  CREATE TABLE IF NOT EXISTS learning_cursor_revisions (
    family_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(family_id, student_id),
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
  );

  CREATE TRIGGER IF NOT EXISTS trg_learning_task_snapshots_immutable
  BEFORE UPDATE ON learning_task_snapshots
  BEGIN
    SELECT RAISE(ABORT, 'learning task snapshots are immutable');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_learning_snapshot_assets_immutable
  BEFORE UPDATE ON learning_snapshot_assets
  BEGIN
    SELECT RAISE(ABORT, 'learning snapshot assets are immutable');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_learning_submitted_records_immutable
  BEFORE UPDATE ON learning_submitted_records
  BEGIN
    SELECT RAISE(ABORT, 'learning submitted records are immutable');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_learning_record_corrections_immutable
  BEFORE UPDATE ON learning_submitted_record_corrections
  BEGIN
    SELECT RAISE(ABORT, 'learning record corrections are immutable');
  END;
`;

const M1_DAILY_LEARNING_DETAIL_CHECKSUM_SOURCE = JSON.stringify({
  schema: M1_DAILY_LEARNING_DETAIL_SCHEMA_SQL,
  policy: "m1-v3.0",
  manualCheck: "operator_neutral",
  reviewInstance: "atomic_consume_and_reschedule",
  dailyDetail: "immutable_snapshot_and_submitted_fact",
  cursor: "hmac_scoped_revisioned"
});

const MISTAKE_PART_CALCULATION_LAYOUT_SCHEMA_SQL = `
  ALTER TABLE mistake_parts
    ADD COLUMN calculation_layout TEXT
    CHECK (
      calculation_layout IS NULL OR
      calculation_layout IN ('horizontal', 'vertical', 'stepwise')
    );
`;

const MISTAKE_PART_CALCULATION_LAYOUT_CHECKSUM_SOURCE = JSON.stringify({
  schema: MISTAKE_PART_CALCULATION_LAYOUT_SCHEMA_SQL,
  scope: "part_level_math_calculation_form",
  compatibility: "question_level_layout_is_legacy_fallback"
});

const VOCAB_ENGLISH_DICTATION_WAIT_SCHEMA_SQL = `
  ALTER TABLE vocab_settings
    ADD COLUMN english_auto_wait_seconds INTEGER NOT NULL DEFAULT 10
      CHECK (english_auto_wait_seconds BETWEEN 3 AND 60);
`;

const VOCAB_ENGLISH_DICTATION_WAIT_CHECKSUM_SOURCE = JSON.stringify({
  schema: VOCAB_ENGLISH_DICTATION_WAIT_SCHEMA_SQL,
  scope: "current_student",
  subject: "english",
  defaultSeconds: 10,
  allowedSeconds: "3-60-integer"
});

const VOCAB_CHINESE_DICTATION_WAIT_SCHEMA_SQL = `
  ALTER TABLE vocab_settings
    ADD COLUMN chinese_auto_wait_seconds INTEGER NOT NULL DEFAULT 10
      CHECK (chinese_auto_wait_seconds BETWEEN 3 AND 60);
`;

const VOCAB_CHINESE_DICTATION_WAIT_CHECKSUM_SOURCE = JSON.stringify({
  schema: VOCAB_CHINESE_DICTATION_WAIT_SCHEMA_SQL,
  scope: "current_student",
  subject: "chinese",
  defaultSeconds: 10,
  allowedSeconds: "3-60-integer"
});

const QUESTION_ATTACHMENT_ASSET_ROLES_SCHEMA_SQL = `
  ALTER TABLE attachments
    ADD COLUMN asset_role TEXT NOT NULL DEFAULT 'content'
      CHECK (asset_role IN ('content', 'ocr_evidence'));

  CREATE INDEX IF NOT EXISTS attachments_mistake_asset_role_idx
    ON attachments(mistake_id, asset_role, id);

  UPDATE attachments
  SET asset_role = 'ocr_evidence'
  WHERE mistake_id IS NOT NULL
    AND kind IN ('question', 'answer')
    AND original_name LIKE 'scan-%.png'
    AND EXISTS (
      SELECT 1
      FROM question_scan_candidates c
      JOIN question_scan_tasks t ON t.id = c.scan_task_id
      WHERE c.imported_question_id = attachments.mistake_id
        AND attachments.original_name =
          'scan-' || CAST(c.candidate_no AS TEXT) || '.png'
        AND attachments.created_at >= t.created_at
        AND attachments.created_at <= COALESCE(c.imported_at, t.updated_at)
    );

  DELETE FROM question_image_derivations
  WHERE attachment_id IN (
    SELECT id FROM attachments WHERE asset_role = 'ocr_evidence'
  );

  DELETE FROM question_content_units
  WHERE unit_type = 'image'
    AND attachment_id IN (
      SELECT id FROM attachments WHERE asset_role = 'ocr_evidence'
    );
`;

const QUESTION_ATTACHMENT_ASSET_ROLES_CHECKSUM_SOURCE = JSON.stringify({
  schema: QUESTION_ATTACHMENT_ASSET_ROLES_SCHEMA_SQL,
  roles: {
    content: "uploaded_or_user_confirmed_question_or_answer_image",
    ocr_evidence: "machine_generated_ocr_region_evidence_only"
  },
  legacyBackfill:
    "scan_<candidateNo>.png_bound_to_imported_candidate_becomes_ocr_evidence",
  immutableHistory: "existing_learning_snapshots_are_not_rewritten"
});

const M1_SESSION_RECORD_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS learning_session_records (
    session_id TEXT PRIMARY KEY,
    family_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('dictation')),
    subject TEXT NOT NULL CHECK (subject IN ('chinese', 'english')),
    source TEXT NOT NULL CHECK (source IN ('web', 'esp32_terminal')),
    status TEXT NOT NULL
      CHECK (status IN ('pending_verification', 'completed')),
    title TEXT NOT NULL DEFAULT '',
    learning_date TEXT NOT NULL CHECK (length(learning_date) = 10),
    time_zone TEXT NOT NULL,
    started_at TEXT NOT NULL,
    terminal_completed_at TEXT,
    completed_at TEXT,
    policy_version TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (
      (
        status = 'pending_verification' AND
        terminal_completed_at IS NOT NULL AND
        completed_at IS NULL
      ) OR (
        status = 'completed' AND
        completed_at IS NOT NULL
      )
    ),
    FOREIGN KEY(session_id) REFERENCES learning_sessions(id) ON DELETE CASCADE,
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_learning_session_records_status
  ON learning_session_records(
    family_id, student_id, status, terminal_completed_at, completed_at
  );

  CREATE INDEX IF NOT EXISTS idx_learning_session_records_date
  ON learning_session_records(
    family_id, student_id, learning_date, status, completed_at
  );

  CREATE TABLE IF NOT EXISTS learning_session_record_items (
    created_seq INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id TEXT NOT NULL UNIQUE,
    family_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    task_id TEXT NOT NULL UNIQUE,
    position INTEGER NOT NULL CHECK (position >= 0),
    item_type TEXT NOT NULL CHECK (item_type IN ('new', 'review')),
    task_kind TEXT NOT NULL,
    task_source TEXT NOT NULL,
    learning_phase TEXT NOT NULL DEFAULT '',
    knowledge_point TEXT NOT NULL DEFAULT '',
    content_type TEXT NOT NULL CHECK (content_type = 'vocabulary'),
    content_id INTEGER NOT NULL,
    snapshot_task_id TEXT,
    snapshot_status TEXT NOT NULL
      CHECK (snapshot_status IN ('available', 'unavailable')),
    track_key TEXT NOT NULL,
    policy_version TEXT NOT NULL,
    hint_level INTEGER NOT NULL DEFAULT 0 CHECK (hint_level BETWEEN 0 AND 5),
    answer_revealed INTEGER NOT NULL DEFAULT 0
      CHECK (answer_revealed IN (0, 1)),
    assistance TEXT NOT NULL DEFAULT 'none',
    result TEXT
      CHECK (result IS NULL OR result IN ('correct', 'incorrect', 'unchecked')),
    answer_mode TEXT,
    verification TEXT,
    operator_role TEXT,
    operator_user_id INTEGER,
    error_category TEXT NOT NULL DEFAULT '',
    submitted_record_id TEXT,
    submitted_at TEXT,
    committed_seq INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (
      (result IS NULL AND submitted_at IS NULL) OR
      (result IS NOT NULL AND submitted_at IS NOT NULL)
    ),
    FOREIGN KEY(session_id)
      REFERENCES learning_session_records(session_id) ON DELETE CASCADE,
    FOREIGN KEY(task_id) REFERENCES learning_tasks(id) ON DELETE CASCADE,
    FOREIGN KEY(snapshot_task_id)
      REFERENCES learning_task_snapshots(task_id) ON DELETE CASCADE,
    FOREIGN KEY(submitted_record_id)
      REFERENCES learning_submitted_records(record_id) ON DELETE SET NULL,
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_learning_session_record_items_owner
  ON learning_session_record_items(
    family_id, student_id, session_id, position
  );

  CREATE INDEX IF NOT EXISTS idx_learning_session_record_items_committed
  ON learning_session_record_items(
    family_id, student_id, result, committed_seq
  );

  CREATE TABLE IF NOT EXISTS learning_session_verification_receipts (
    family_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    event_id TEXT NOT NULL,
    session_id TEXT NOT NULL UNIQUE,
    request_hash TEXT NOT NULL CHECK (length(request_hash) = 64),
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (family_id, student_id, event_id),
    FOREIGN KEY(session_id)
      REFERENCES learning_session_records(session_id) ON DELETE CASCADE,
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_learning_session_verification_receipts_session
  ON learning_session_verification_receipts(
    family_id, student_id, session_id, created_at
  );

  CREATE VIEW IF NOT EXISTS learning_daily_visible_records AS
  SELECT
    r.record_id,
    r.family_id,
    r.student_id,
    r.session_id,
    r.task_id,
    r.evidence_id,
    r.snapshot_task_id,
    r.source_event_id,
    r.learning_date,
    r.time_zone,
    r.submitted_at,
    r.occurred_at,
    r.received_at,
    r.subject,
    r.session_kind,
    r.session_title,
    r.task_kind,
    r.task_source,
    r.learning_phase,
    r.knowledge_point,
    r.content_type,
    r.content_id,
    r.submitted_answer,
    r.result,
    r.correct,
    r.verification,
    r.answer_mode,
    r.confidence,
    r.assistance,
    r.operator_role,
    r.operator_user_id,
    r.hint_level,
    r.hint_used,
    r.answer_revealed,
    r.independent,
    r.error_category,
    r.previous_stage,
    r.next_stage,
    r.interval_days,
    r.policy_version,
    r.snapshot_status,
    r.created_at,
    r.created_seq AS visible_seq,
    sr.source AS session_source,
    COALESCE(sr.completed_at, ls.completed_at) AS session_completed_at
  FROM learning_submitted_records r
  LEFT JOIN learning_session_records sr
    ON sr.session_id = r.session_id
   AND sr.family_id = r.family_id
   AND sr.student_id = r.student_id
  LEFT JOIN learning_sessions ls
    ON ls.id = r.session_id
   AND ls.family_id = r.family_id
   AND ls.student_id = r.student_id
  UNION ALL
  SELECT
    i.item_id AS record_id,
    i.family_id,
    i.student_id,
    i.session_id,
    i.task_id,
    NULL AS evidence_id,
    i.snapshot_task_id,
    i.item_id AS source_event_id,
    sr.learning_date,
    sr.time_zone,
    i.submitted_at,
    i.submitted_at AS occurred_at,
    i.created_at AS received_at,
    sr.subject,
    sr.kind AS session_kind,
    sr.title AS session_title,
    i.task_kind,
    i.task_source,
    i.learning_phase,
    i.knowledge_point,
    i.content_type,
    i.content_id,
    '' AS submitted_answer,
    i.result,
    NULL AS correct,
    CASE
      WHEN i.result = 'unchecked' THEN NULL
      ELSE i.verification
    END AS verification,
    CASE
      WHEN i.result = 'unchecked' THEN 'unchecked'
      ELSE i.answer_mode
    END AS answer_mode,
    'none' AS confidence,
    i.assistance,
    CASE
      WHEN i.result = 'unchecked' THEN NULL
      ELSE i.operator_role
    END AS operator_role,
    CASE
      WHEN i.result = 'unchecked' THEN NULL
      ELSE i.operator_user_id
    END AS operator_user_id,
    i.hint_level,
    CASE WHEN i.hint_level > 0 THEN 1 ELSE 0 END AS hint_used,
    i.answer_revealed,
    0 AS independent,
    CASE
      WHEN i.result = 'unchecked' THEN ''
      ELSE i.error_category
    END AS error_category,
    'NOT_STARTED' AS previous_stage,
    'NOT_STARTED' AS next_stage,
    0 AS interval_days,
    i.policy_version,
    i.snapshot_status,
    i.created_at,
    i.committed_seq AS visible_seq,
    sr.source AS session_source,
    sr.completed_at AS session_completed_at
  FROM learning_session_record_items i
  JOIN learning_session_records sr
    ON sr.session_id = i.session_id
   AND sr.family_id = i.family_id
   AND sr.student_id = i.student_id
  WHERE sr.status = 'completed'
    AND i.result IS NOT NULL
    AND i.submitted_record_id IS NULL;
`;

const M1_SESSION_RECORD_TRIGGERS_SQL = `
  CREATE TRIGGER IF NOT EXISTS trg_learning_session_records_identity_immutable
  BEFORE UPDATE ON learning_session_records
  WHEN
    NEW.session_id != OLD.session_id OR
    NEW.family_id != OLD.family_id OR
    NEW.student_id != OLD.student_id OR
    NEW.kind != OLD.kind OR
    NEW.subject != OLD.subject OR
    NEW.source != OLD.source OR
    NEW.title != OLD.title OR
    NEW.learning_date != OLD.learning_date OR
    NEW.time_zone != OLD.time_zone OR
    NEW.started_at != OLD.started_at OR
    NEW.terminal_completed_at IS NOT OLD.terminal_completed_at OR
    NEW.policy_version != OLD.policy_version OR
    NEW.created_at != OLD.created_at
  BEGIN
    SELECT RAISE(ABORT, 'learning session record identity is immutable');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_learning_session_records_completed_immutable
  BEFORE UPDATE ON learning_session_records
  WHEN OLD.status = 'completed'
  BEGIN
    SELECT RAISE(ABORT, 'completed learning session records are immutable');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_learning_session_record_items_identity_immutable
  BEFORE UPDATE ON learning_session_record_items
  WHEN
    NEW.item_id != OLD.item_id OR
    NEW.family_id != OLD.family_id OR
    NEW.student_id != OLD.student_id OR
    NEW.session_id != OLD.session_id OR
    NEW.task_id != OLD.task_id OR
    NEW.position != OLD.position OR
    NEW.item_type != OLD.item_type OR
    NEW.task_kind != OLD.task_kind OR
    NEW.task_source != OLD.task_source OR
    NEW.learning_phase != OLD.learning_phase OR
    NEW.knowledge_point != OLD.knowledge_point OR
    NEW.content_type != OLD.content_type OR
    NEW.content_id != OLD.content_id OR
    NEW.snapshot_task_id IS NOT OLD.snapshot_task_id OR
    NEW.snapshot_status != OLD.snapshot_status OR
    NEW.track_key != OLD.track_key OR
    NEW.policy_version != OLD.policy_version OR
    NEW.hint_level != OLD.hint_level OR
    NEW.answer_revealed != OLD.answer_revealed OR
    NEW.assistance != OLD.assistance OR
    NEW.created_at != OLD.created_at
  BEGIN
    SELECT RAISE(ABORT, 'learning session record item identity is immutable');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_learning_session_record_items_final_immutable
  BEFORE UPDATE ON learning_session_record_items
  WHEN OLD.result IS NOT NULL
  BEGIN
    SELECT RAISE(
      ABORT,
      'learning session record item result is immutable'
    );
  END;

  CREATE TRIGGER IF NOT EXISTS trg_learning_session_verification_receipts_immutable
  BEFORE UPDATE ON learning_session_verification_receipts
  BEGIN
    SELECT RAISE(ABORT, 'learning session verification receipts are immutable');
  END;
`;

const M1_SESSION_RECORDS_CHECKSUM_SOURCE = JSON.stringify({
  schema: `${M1_SESSION_RECORD_TABLES_SQL}\n${M1_SESSION_RECORD_TRIGGERS_SQL}`,
  source: "web_or_esp32_terminal",
  statuses: "pending_verification,completed",
  results: "correct,incorrect,unchecked",
  manualCheck: "operator_neutral",
  unchecked: "no_evidence_no_scheduling",
  legacy: "backfill_from_submitted_records_only",
  verificationReceipt: "event_hash_and_session_unique"
});

const VOCAB_AUDIO_GENERATION_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS vocab_audio_assets (
    family_id INTEGER NOT NULL,
    textbook_id INTEGER NOT NULL,
    subject TEXT NOT NULL CHECK (subject IN ('english')),
    term_key TEXT NOT NULL,
    reading_text TEXT NOT NULL,
    mp3_storage_key TEXT NOT NULL,
    mp3_size INTEGER NOT NULL CHECK (mp3_size > 0),
    ogg_storage_key TEXT NOT NULL,
    ogg_size INTEGER NOT NULL CHECK (ogg_size > 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (family_id, textbook_id, subject, term_key),
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(textbook_id) REFERENCES textbooks(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_vocab_audio_assets_lookup
  ON vocab_audio_assets(family_id, subject, term_key, updated_at DESC);

  CREATE TABLE IF NOT EXISTS vocab_audio_jobs (
    id TEXT PRIMARY KEY,
    family_id INTEGER NOT NULL,
    textbook_id INTEGER NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('missing', 'all')),
    status TEXT NOT NULL CHECK (
      status IN ('queued', 'running', 'completed', 'partial_failed', 'failed')
    ),
    total INTEGER NOT NULL CHECK (total > 0),
    processed INTEGER NOT NULL DEFAULT 0 CHECK (processed >= 0),
    succeeded INTEGER NOT NULL DEFAULT 0 CHECK (succeeded >= 0),
    failed INTEGER NOT NULL DEFAULT 0 CHECK (failed >= 0),
    terms_json TEXT NOT NULL,
    error_code TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(textbook_id) REFERENCES textbooks(id) ON DELETE CASCADE
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_vocab_audio_jobs_active
  ON vocab_audio_jobs(family_id, textbook_id)
  WHERE status IN ('queued', 'running');

  CREATE INDEX IF NOT EXISTS idx_vocab_audio_jobs_book
  ON vocab_audio_jobs(family_id, textbook_id, created_at DESC, id DESC);
`;

const VOCAB_AUDIO_GENERATION_CHECKSUM_SOURCE = JSON.stringify({
  schema: VOCAB_AUDIO_GENERATION_SCHEMA_SQL,
  scope: "family_wordbook_english",
  modes: "missing,all",
  formats: "mp3+ogg_opus",
  activeJob: "one_per_family_book",
  source: "explicit_batch_generation_only"
});

const M2_COMPANION_MEMORY_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS companion_memories (
    id TEXT PRIMARY KEY,
    family_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    category TEXT NOT NULL CHECK (
      category IN ('interest', 'preference', 'goal', 'important_experience')
    ),
    content TEXT NOT NULL CHECK (length(content) BETWEEN 2 AND 200),
    status TEXT NOT NULL DEFAULT 'proposed' CHECK (
      status IN ('proposed', 'confirmed', 'archived')
    ),
    source TEXT NOT NULL CHECK (
      source IN ('student', 'guardian', 'agent')
    ),
    created_by_type TEXT NOT NULL CHECK (
      created_by_type IN ('student', 'guardian', 'agent')
    ),
    confirmed_by_type TEXT CHECK (
      confirmed_by_type IN ('student', 'guardian')
    ),
    confirmed_at TEXT,
    expires_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_companion_memories_owner
  ON companion_memories(family_id, student_id, status, updated_at);
`;

const ZH_DICTATION_GROUPS_SCHEMA_SQL = `
  ALTER TABLE zh_occurrences
    ADD COLUMN dictation_word TEXT NOT NULL DEFAULT '';

  ALTER TABLE zh_occurrences
    ADD COLUMN dictation_pinyin TEXT NOT NULL DEFAULT '';

  ALTER TABLE learning_audio_grants
    ADD COLUMN display_term TEXT NOT NULL DEFAULT '';

  ALTER TABLE learning_audio_grants
    ADD COLUMN phonetic TEXT NOT NULL DEFAULT '';
`;

const ZH_DICTATION_GROUPS_CHECKSUM_SOURCE = JSON.stringify({
  schema: ZH_DICTATION_GROUPS_SCHEMA_SQL,
  fixedGroupPerOccurrence: true,
  coverageScope: "textbook_unit",
  audioGrantSnapshot: "term_display_phonetic"
});

const M1_MATH_FLOW_AND_DEVICE_CLAIMS_SCHEMA_SQL = `
  ALTER TABLE learning_sessions
    ADD COLUMN focus_json TEXT NOT NULL DEFAULT '{}';

  ALTER TABLE learning_tasks
    ADD COLUMN learning_phase TEXT NOT NULL DEFAULT 'practice';

  ALTER TABLE learning_tasks
    ADD COLUMN knowledge_point TEXT NOT NULL DEFAULT '';

  CREATE TABLE IF NOT EXISTS device_pairing_claims (
    id TEXT PRIMARY KEY,
    poll_secret_hash TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'eink'
      CHECK (kind IN ('eink', 'tablet', 'phone', 'other')),
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'approved', 'claimed', 'expired', 'cancelled')),
    family_id INTEGER,
    student_id INTEGER,
    approved_by_user_id INTEGER,
    approved_at TEXT,
    claimed_at TEXT,
    claimed_device_id INTEGER,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE,
    FOREIGN KEY(claimed_device_id) REFERENCES devices(id) ON DELETE SET NULL
  );

  CREATE INDEX IF NOT EXISTS idx_device_pairing_claims_status
  ON device_pairing_claims(status, expires_at, created_at);
`;

const M1_MATH_FLOW_AND_DEVICE_CLAIMS_CHECKSUM_SOURCE = JSON.stringify({
  schema: M1_MATH_FLOW_AND_DEVICE_CLAIMS_SCHEMA_SQL,
  mathPhases: "diagnostic,repair,independent,transfer,retention",
  deviceClaim: "device_initiated_parent_approved_one_time"
});
export const SCHEMA_MIGRATIONS = [
  {
    version: 1,
    name: "baseline_learning_schema",
    checksumSource: BASELINE_MIGRATION_CHECKSUM_SOURCE,
    up(db) {
      db.exec(BASELINE_SCHEMA_SQL);
      seedBaselineData(db);

      for (const [table, columns] of Object.entries(
        BASELINE_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 2,
    name: "agent_learning_records",
    checksumSource: AGENT_MIGRATION_CHECKSUM_SOURCE,
    up(db) {
      db.exec(AGENT_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        AGENT_SCHEMA_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 3,
    name: "tooling_contract",
    checksumSource: TOOLING_MIGRATION_CHECKSUM_SOURCE,
    up(db) {
      db.exec(TOOLING_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        TOOLING_SCHEMA_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 4,
    name: "mistake_editing",
    checksumSource: MISTAKE_EDITING_MIGRATION_CHECKSUM_SOURCE,
    up(db) {
      db.exec(MISTAKE_EDITING_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        MISTAKE_EDITING_SCHEMA_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 5,
    name: "multi_part_questions",
    checksumSource: MULTI_PART_MIGRATION_CHECKSUM_SOURCE,
    up(db) {
      db.exec(MULTI_PART_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        MULTI_PART_SCHEMA_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 6,
    name: "attempt_evaluations",
    checksumSource: ATTEMPT_EVALUATION_MIGRATION_CHECKSUM_SOURCE,
    up(db) {
      db.exec(ATTEMPT_EVALUATION_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        ATTEMPT_EVALUATION_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 7,
    name: "knowledge_base",
    checksumSource: KNOWLEDGE_BASE_MIGRATION_CHECKSUM_SOURCE,
    up(db) {
      db.exec(KNOWLEDGE_BASE_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        KNOWLEDGE_BASE_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 8,
    name: "mastery_evidence_and_spaced_review",
    checksumSource: M6_LEARNING_EVIDENCE_MIGRATION_CHECKSUM_SOURCE,
    up(db) {
      db.exec(M6_LEARNING_EVIDENCE_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        M6_LEARNING_EVIDENCE_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 9,
    name: "legacy_mastery_evidence_backfill",
    checksumSource: LEGACY_MASTERY_EVIDENCE_BACKFILL_CHECKSUM_SOURCE,
    up(db) {
      db.exec(LEGACY_MASTERY_EVIDENCE_BACKFILL_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        LEGACY_MASTERY_EVIDENCE_BACKFILL_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 10,
    name: "image_attachments",
    checksumSource: IMAGE_ATTACHMENTS_MIGRATION_CHECKSUM_SOURCE,
    up(db) {
      db.exec(IMAGE_ATTACHMENTS_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        IMAGE_ATTACHMENTS_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 11,
    name: "image_crops",
    checksumSource: IMAGE_CROPS_MIGRATION_CHECKSUM_SOURCE,
    up(db) {
      db.exec(IMAGE_CROPS_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        IMAGE_CROPS_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 12,
    name: "textbook_switching",
    checksumSource: TEXTBOOK_SWITCHING_MIGRATION_CHECKSUM_SOURCE,
    up(db) {
      db.exec(TEXTBOOK_SWITCHING_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        TEXTBOOK_SWITCHING_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 13,
    name: "curriculum_unit_numbering",
    checksumSource: CURRICULUM_UNIT_NUMBERING_MIGRATION_CHECKSUM_SOURCE,
    up(db) {
      db.exec(CURRICULUM_UNIT_NUMBERING_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        CURRICULUM_UNIT_NUMBERING_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 14,
    name: "question_bank_compatibility",
    checksumSource: QUESTION_BANK_COMPAT_MIGRATION_CHECKSUM_SOURCE,
    up(db) {
      db.exec(QUESTION_BANK_COMPAT_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        QUESTION_BANK_COMPAT_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 15,
    name: "ocr_scan_candidates",
    checksumSource: OCR_SCAN_MIGRATION_CHECKSUM_SOURCE,
    up(db) {
      db.exec(OCR_SCAN_MIGRATION_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        OCR_SCAN_MIGRATION_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 16,
    name: "multi_question_scan",
    checksumSource: MULTI_QUESTION_SCAN_MIGRATION_CHECKSUM_SOURCE,
    up(db) {
      db.exec(MULTI_QUESTION_SCAN_MIGRATION_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        MULTI_QUESTION_SCAN_MIGRATION_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 17,
    name: "vocab_dictation_schedule",
    checksumSource: VOCAB_MIGRATION_CHECKSUM_SOURCE,
    up(db) {
      db.exec(VOCAB_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        VOCAB_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 18,
    name: "vocab_textbook_settings",
    checksumSource: VOCAB_TEXTBOOK_SETTINGS_CHECKSUM_SOURCE,
    up(db) {
      db.exec(VOCAB_TEXTBOOK_SETTINGS_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        VOCAB_TEXTBOOK_SETTINGS_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 19,
    name: "vocab_wordbook_import",
    checksumSource: VOCAB_WORDBOOK_IMPORT_CHECKSUM_SOURCE,
    up(db) {
      db.exec(VOCAB_WORDBOOK_IMPORT_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        VOCAB_WORDBOOK_IMPORT_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 20,
    name: "vocab_wordbook_training_plan",
    checksumSource: VOCAB_TRAINING_PLAN_CHECKSUM_SOURCE,
    up(db) {
      db.exec(VOCAB_TRAINING_PLAN_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        VOCAB_TRAINING_PLAN_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 21,
    name: "vocab_item_unknown_status",
    checksumSource: VOCAB_UNKNOWN_STATUS_CHECKSUM_SOURCE,
    up(db) {
      db.exec(VOCAB_UNKNOWN_STATUS_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        VOCAB_UNKNOWN_STATUS_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 22,
    name: "question_tags_normalized_index",
    checksumSource: QUESTION_TAGS_NORMALIZED_INDEX_CHECKSUM_SOURCE,
    up(db) {
      db.exec(QUESTION_TAGS_NORMALIZED_INDEX_SCHEMA_SQL);
    }
  },
  {
    version: 23,
    name: "question_multisubject_subject",
    checksumSource: QUESTION_MULTISUBJECT_CHECKSUM_SOURCE,
    disableForeignKeys: true,
    up(db) {
      db.exec(QUESTION_MULTISUBJECT_SCHEMA_SQL);
      assertRequiredColumnWithoutDefault(db, "mistakes", "subject");
      assertRequiredColumnWithoutDefault(db, "question_scan_tasks", "subject");
    }
  },
  {
    version: 24,
    name: "question_intake_ocr_agent",
    checksumSource: QUESTION_INTAKE_OCR_AGENT_CHECKSUM_SOURCE,
    up(db) {
      db.exec(QUESTION_INTAKE_OCR_AGENT_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        QUESTION_INTAKE_OCR_AGENT_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 25,
    name: "question_scan_async",
    checksumSource: QUESTION_SCAN_ASYNC_CHECKSUM_SOURCE,
    disableForeignKeys: true,
    up(db) {
      db.exec(QUESTION_SCAN_ASYNC_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        QUESTION_SCAN_ASYNC_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 26,
    name: "question_basic_types_and_groups",
    checksumSource: QUESTION_BASIC_TYPES_CHECKSUM_SOURCE,
    disableForeignKeys: true,
    up(db) {
      db.exec(QUESTION_BASIC_TYPES_SCHEMA_SQL);
      for (const [table, columns] of Object.entries(
        QUESTION_BASIC_TYPES_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 27,
    name: "multi_family_tenant_foundation",
    checksumSource: MULTI_FAMILY_TENANT_FOUNDATION_CHECKSUM_SOURCE,
    disableForeignKeys: true,
    up(db) {
      db.exec(MULTI_FAMILY_TENANT_FOUNDATION_SCHEMA_SQL);

      const timestamp = new Date().toISOString();
      let defaultFamily = db
        .prepare("SELECT id FROM families ORDER BY id LIMIT 1")
        .get();
      if (!defaultFamily) {
        const inserted = db
          .prepare(
            `INSERT INTO families (name, status, timezone, created_at, updated_at)
             VALUES (?, 'active', 'Asia/Shanghai', ?, ?)`
          )
          .run("我的家庭", timestamp, timestamp);
        defaultFamily = { id: Number(inserted.lastInsertRowid) };
      }

      db.prepare(
        "UPDATE students SET family_id = ? WHERE family_id IS NULL"
      ).run(defaultFamily.id);

      const studentCount = db
        .prepare("SELECT COUNT(*) AS count FROM students")
        .get().count;
      if (!studentCount) {
        db.prepare(
          `INSERT INTO students (family_id, name, grade, created_at)
           VALUES (?, ?, ?, ?)`
        ).run(defaultFamily.id, BASELINE_STUDENT.name, BASELINE_STUDENT.grade, timestamp);
      }

      for (const [table, columns] of Object.entries(
        MULTI_FAMILY_TENANT_FOUNDATION_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 28,
    name: "family_auth_management",
    checksumSource: FAMILY_AUTH_MANAGEMENT_CHECKSUM_SOURCE,
    disableForeignKeys: true,
    up(db) {
      db.exec(FAMILY_AUTH_MANAGEMENT_SCHEMA_SQL);

      const timestamp = new Date().toISOString();
      const defaultFamily = db
        .prepare("SELECT id FROM families ORDER BY id LIMIT 1")
        .get();

      const mistakeRows = db
        .prepare(
          `SELECT m.*, s.family_id AS student_family_id,
                  s.grade AS student_grade
           FROM mistakes m
           JOIN students s ON s.id = m.student_id
           WHERE m.question_id IS NULL`
        )
        .all();
      const categoryStatement = db.prepare(
        "SELECT category FROM question_categories WHERE question_id = ? ORDER BY id"
      );
      const insertQuestion = db.prepare(
        `INSERT INTO questions (
          scope, owner_family_id, status, current_version_id,
          origin_question_id, origin_version_id, subject, grade,
          textbook_alignments_json, content_tags_json,
          created_by_type, created_by_id, created_at, updated_at
        ) VALUES ('family', ?, 'published', NULL, NULL, NULL, ?, ?, ?, ?, 'migration', NULL, ?, ?)`
      );
      const insertVersion = db.prepare(
        `INSERT INTO question_versions (
          question_id, version_no, content_json, content_hash, published_at,
          published_by_type, published_by_id, created_at
        ) VALUES (?, 1, ?, ?, ?, 'migration', NULL, ?)`
      );
      const insertStudentItem = db.prepare(
        `INSERT INTO student_question_items (
          family_id, student_id, question_id, question_version_id,
          category_tags_json, status, mastery, added_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`
      );

      for (const row of mistakeRows) {
        const familyId = row.student_family_id || defaultFamily?.id;
        if (!familyId) continue;
        const content = {
          question: row.question,
          studentAnswer: row.student_answer,
          correctAnswer: row.correct_answer,
          analysis: row.analysis,
          knowledgePoint: row.knowledge_point,
          errorType: row.error_type,
          hint: row.hint,
          methodSteps: parseJsonArray(row.method_steps),
          commonErrors: parseJsonArray(row.common_errors),
          diagnosis: row.diagnosis,
          questionType: row.question_type,
          calculationLayout: row.calculation_layout,
          subject: row.subject,
          textbookId: row.textbook_id,
          curriculumPointId: row.curriculum_point_id,
          legacyMistakeId: Number(row.id)
        };
        const contentJson = JSON.stringify(content);
        const contentHash = createHash("sha256")
          .update(contentJson)
          .digest("hex");
        const question = insertQuestion.run(
          Number(familyId),
          row.subject,
          row.student_grade,
          JSON.stringify(
            row.textbook_id ? [{ textbookId: Number(row.textbook_id) }] : []
          ),
          JSON.stringify(
            categoryStatement
              .all(row.id)
              .map((item) => item.category)
          ),
          row.created_at || timestamp,
          row.updated_at || timestamp
        );
        const questionId = Number(question.lastInsertRowid);
        const version = insertVersion.run(
          questionId,
          contentJson,
          contentHash,
          row.created_at || timestamp,
          row.created_at || timestamp
        );
        const versionId = Number(version.lastInsertRowid);
        db.prepare(
          "UPDATE questions SET current_version_id = ? WHERE id = ?"
        ).run(versionId, questionId);
        db.prepare(
          "UPDATE mistakes SET question_id = ?, question_version_id = ? WHERE id = ?"
        ).run(questionId, versionId, row.id);
        insertStudentItem.run(
          Number(familyId),
          Number(row.student_id),
          questionId,
          versionId,
          JSON.stringify(
            categoryStatement
              .all(row.id)
              .map((item) => item.category)
          ),
          row.status || "new",
          row.created_at || timestamp,
          row.updated_at || timestamp
        );
      }

      db.prepare(
        `UPDATE attachments
         SET family_id = COALESCE(
           (
             SELECT s.family_id
             FROM mistakes m
             JOIN students s ON s.id = m.student_id
             WHERE m.id = attachments.mistake_id
           ),
           ?
         )
         WHERE family_id IS NULL`
      ).run(defaultFamily?.id ?? null);

      db.prepare(
        `INSERT OR IGNORE INTO family_quotas (
          family_id, max_children, max_devices, updated_by_type,
          updated_by_id, updated_at
        )
        SELECT
          f.id,
          MAX(2, (
            SELECT COUNT(*) FROM students s
            WHERE s.family_id = f.id AND s.status = 'active'
          )),
          10,
          'system',
          NULL,
          ?
        FROM families f`
      ).run(timestamp);

      for (const [table, columns] of Object.entries(
        FAMILY_AUTH_MANAGEMENT_REQUIRED_COLUMNS
      )) {
        assertRequiredColumns(db, table, columns);
      }
    }
  },
  {
    version: 29,
    name: "m11_acceptance_fixes",
    checksumSource: M11_ACCEPTANCE_FIXES_CHECKSUM_SOURCE,
    up(db) {
      db.exec(M11_ACCEPTANCE_FIXES_SCHEMA_SQL);
      assertRequiredColumns(db, "question_versions", ["source_json"]);
    }
  },
  {
    version: 30,
    name: "m11_import_idempotency_scope",
    checksumSource: M11_IMPORT_IDEMPOTENCY_SCOPE_CHECKSUM_SOURCE,
    disableForeignKeys: true,
    up(db) {
      db.exec(M11_IMPORT_IDEMPOTENCY_SCOPE_SCHEMA_SQL);
      assertRequiredColumns(db, "question_scan_import_batches", [
        "family_id",
        "student_id"
      ]);
    }
  },
  {
    version: 31,
    name: "m11_device_binding",
    checksumSource: M11_DEVICE_BINDING_CHECKSUM_SOURCE,
    up(db) {
      db.exec(M11_DEVICE_BINDING_SCHEMA_SQL);
      assertRequiredColumns(db, "devices", [
        "family_id",
        "public_id",
        "bound_student_id",
        "status",
        "token_hash",
        "revoked_at"
      ]);
      assertRequiredColumns(db, "device_pairing_codes", [
        "family_id",
        "student_id",
        "code_hash",
        "expires_at",
        "used_at"
      ]);
    }
  },
  {
    version: 32,
    name: "m11_child_context",
    checksumSource: M11_CHILD_CONTEXT_CHECKSUM_SOURCE,
    up(db) {
      db.exec(M11_CHILD_CONTEXT_SCHEMA_SQL);
      assertRequiredColumns(db, "family_sessions", ["current_student_id"]);
    }
  },
  {
    version: 33,
    name: "m1_learning_core",
    checksumSource: M1_LEARNING_CORE_CHECKSUM_SOURCE,
    up(db) {
      db.exec(M1_LEARNING_CORE_SCHEMA_SQL);
      assertRequiredColumns(db, "learning_sessions", [
        "id",
        "family_id",
        "student_id",
        "kind",
        "subject",
        "current_task_id",
        "request_id"
      ]);
      assertRequiredColumns(db, "learning_tasks", [
        "id",
        "session_id",
        "task_kind",
        "content_type",
        "content_id"
      ]);
      assertRequiredColumns(db, "learning_evidence", [
        "event_id",
        "confidence",
        "independent",
        "previous_stage",
        "next_stage"
      ]);
      assertRequiredColumns(db, "learning_mastery", [
        "family_id",
        "student_id",
        "track_key",
        "stage"
      ]);
      assertRequiredColumns(db, "learning_review_items", [
        "due_at",
        "interval_days",
        "status"
      ]);
      assertRequiredColumns(db, "learning_audio_grants", [
        "audio_id",
        "family_id",
        "student_id",
        "term"
      ]);
    }
  },
  {
    version: 34,
    name: "m1_learning_pages",
    checksumSource: M1_LEARNING_PAGES_CHECKSUM_SOURCE,
    up(db) {
      db.exec(M1_LEARNING_PAGES_SCHEMA_SQL);
      assertRequiredColumns(db, "learning_page_grants", [
        "page_id",
        "family_id",
        "student_id",
        "device_id",
        "session_id",
        "task_id",
        "page_type",
        "state_key",
        "render_layout_version",
        "render_payload_json",
        "expires_at"
      ]);
    }
  },
  {
    version: 35,
    name: "m2_companion_memories",
    checksumSource: M2_COMPANION_MEMORY_SCHEMA_SQL,
    up(db) {
      db.exec(M2_COMPANION_MEMORY_SCHEMA_SQL);
      assertRequiredColumns(db, "companion_memories", [
        "id",
        "family_id",
        "student_id",
        "category",
        "content",
        "status",
        "source",
        "confirmed_by_type",
        "created_at",
        "updated_at"
      ]);
    }
  },
  {
    version: 36,
    name: "zh_dictation_groups",
    checksumSource: ZH_DICTATION_GROUPS_CHECKSUM_SOURCE,
    up(db) {
      db.exec(ZH_DICTATION_GROUPS_SCHEMA_SQL);
      assertRequiredColumns(db, "zh_occurrences", [
        "dictation_word",
        "dictation_pinyin"
      ]);
      assertRequiredColumns(db, "learning_audio_grants", [
        "display_term",
        "phonetic"
      ]);
    }
  },
  {
    version: 37,
    name: "m1_math_flow_and_device_claims",
    checksumSource: M1_MATH_FLOW_AND_DEVICE_CLAIMS_CHECKSUM_SOURCE,
    up(db) {
      db.exec(M1_MATH_FLOW_AND_DEVICE_CLAIMS_SCHEMA_SQL);
      assertRequiredColumns(db, "learning_sessions", ["focus_json"]);
      assertRequiredColumns(db, "learning_tasks", [
        "learning_phase",
        "knowledge_point"
      ]);
      assertRequiredColumns(db, "device_pairing_claims", [
        "id",
        "poll_secret_hash",
        "status",
        "family_id",
        "student_id",
        "expires_at"
      ]);
    }
  },
  {
    version: 38,
    name: "m1_result_pages",
    checksumSource: M1_RESULT_PAGES_CHECKSUM_SOURCE,
    up(db) {
      db.exec(M1_RESULT_PAGES_SCHEMA_SQL);
      assertRequiredColumns(db, "learning_result_page_grants", [
        "page_id",
        "family_id",
        "student_id",
        "device_id",
        "session_id",
        "page_type",
        "render_layout_version",
        "render_payload_json",
        "expires_at"
      ]);
    }
  },
  {
    version: 39,
    name: "platform_operator_controls",
    checksumSource: PLATFORM_FEATURE_FLAGS_CHECKSUM_SOURCE,
    up(db) {
      db.exec(PLATFORM_FEATURE_FLAGS_SCHEMA_SQL);
      assertRequiredColumns(db, "platform_feature_flags", [
        "key",
        "enabled",
        "updated_by_admin_id",
        "updated_at"
      ]);
    }
  },
  {
    version: 40,
    name: "device_cache_epoch",
    checksumSource: DEVICE_CACHE_EPOCH_CHECKSUM_SOURCE,
    up(db) {
      db.exec(DEVICE_CACHE_EPOCH_SCHEMA_SQL);
      assertRequiredColumns(db, "devices", ["cache_epoch"]);
    }
  },
  {
    version: 41,
    name: "vocab_training_plan_modes",
    checksumSource: VOCAB_TRAINING_PLAN_MODES_CHECKSUM_SOURCE,
    up(db) {
      db.exec(VOCAB_TRAINING_PLAN_MODES_SCHEMA_SQL);
      assertRequiredColumns(db, "vocab_training_plans", [
        "plan_mode",
        "daily_new_count"
      ]);
    }
  },
  {
    version: 42,
    name: "m1_dictation_flow",
    checksumSource: M1_DICTATION_FLOW_CHECKSUM_SOURCE,
    up(db) {
      db.exec(M1_DICTATION_FLOW_SCHEMA_SQL);
      assertRequiredColumns(db, "learning_dictation_settings", [
        "id",
        "family_id",
        "student_id",
        "subject",
        "auto_wait_seconds",
        "created_at",
        "updated_at"
      ]);
    }
  },
  {
    version: 43,
    name: "m1_daily_learning_detail",
    checksumSource: M1_DAILY_LEARNING_DETAIL_CHECKSUM_SOURCE,
    up(db) {
      db.exec(M1_DAILY_LEARNING_DETAIL_SCHEMA_SQL);
      backfillLegacySubmittedRecords(db);
      assertRequiredColumns(db, "learning_evidence", [
        "verification",
        "assistance",
        "operator_role",
        "operator_user_id"
      ]);
      assertRequiredColumns(db, "learning_task_snapshots", [
        "task_id",
        "family_id",
        "student_id",
        "snapshot_status",
        "snapshot_json",
        "content_version"
      ]);
      assertRequiredColumns(db, "learning_snapshot_assets", [
        "asset_ref",
        "family_id",
        "student_id",
        "snapshot_task_id",
        "storage_key",
        "mime_type"
      ]);
      assertRequiredColumns(db, "learning_submitted_records", [
        "created_seq",
        "record_id",
        "family_id",
        "student_id",
        "session_id",
        "task_id",
        "evidence_id",
        "learning_date",
        "time_zone",
        "submitted_at",
        "snapshot_status"
      ]);
      assertRequiredColumns(db, "learning_submitted_record_corrections", [
        "correction_id",
        "record_id",
        "corrected_result",
        "reason",
        "actor_type"
      ]);
      assertRequiredColumns(db, "learning_review_instances", [
        "id",
        "family_id",
        "student_id",
        "track_key",
        "task_id",
        "due_at",
        "status",
        "next_due_at"
      ]);
      assertRequiredColumns(db, "learning_cursor_revisions", [
        "family_id",
        "student_id",
        "revision"
      ]);
    }
  },
  {
    version: 44,
    name: "mistake_part_calculation_layout",
    checksumSource: MISTAKE_PART_CALCULATION_LAYOUT_CHECKSUM_SOURCE,
    up(db) {
      db.exec(MISTAKE_PART_CALCULATION_LAYOUT_SCHEMA_SQL);
      assertRequiredColumns(db, "mistake_parts", ["calculation_layout"]);
    }
  },
  {
    version: 45,
    name: "vocab_english_auto_wait_seconds",
    checksumSource: VOCAB_ENGLISH_DICTATION_WAIT_CHECKSUM_SOURCE,
    up(db) {
      db.exec(VOCAB_ENGLISH_DICTATION_WAIT_SCHEMA_SQL);
      assertRequiredColumns(db, "vocab_settings", [
        "english_auto_wait_seconds"
      ]);
    }
  },
  {
    version: 46,
    name: "vocab_chinese_auto_wait_seconds",
    checksumSource: VOCAB_CHINESE_DICTATION_WAIT_CHECKSUM_SOURCE,
    up(db) {
      db.exec(VOCAB_CHINESE_DICTATION_WAIT_SCHEMA_SQL);
      assertRequiredColumns(db, "vocab_settings", [
        "chinese_auto_wait_seconds"
      ]);
    }
  },
  {
    version: 47,
    name: "question_attachment_asset_roles",
    checksumSource: QUESTION_ATTACHMENT_ASSET_ROLES_CHECKSUM_SOURCE,
    up(db) {
      db.exec(QUESTION_ATTACHMENT_ASSET_ROLES_SCHEMA_SQL);
      assertRequiredColumns(db, "attachments", ["asset_role"]);
    }
  },
  {
    version: 48,
    name: "m1_session_records_and_verification",
    checksumSource: M1_SESSION_RECORDS_CHECKSUM_SOURCE,
    up(db) {
      db.exec(M1_SESSION_RECORD_TABLES_SQL);
      db.exec(M1_SESSION_RECORD_TRIGGERS_SQL);
      backfillLegacySessionRecords(db);
      assertRequiredColumns(db, "learning_session_records", [
        "session_id",
        "family_id",
        "student_id",
        "kind",
        "subject",
        "source",
        "status",
        "title",
        "learning_date",
        "time_zone",
        "started_at",
        "terminal_completed_at",
        "completed_at",
        "policy_version"
      ]);
      assertRequiredColumns(db, "learning_session_record_items", [
        "created_seq",
        "item_id",
        "family_id",
        "student_id",
        "session_id",
        "task_id",
        "position",
        "item_type",
        "snapshot_task_id",
        "snapshot_status",
        "track_key",
        "result",
        "answer_mode",
        "verification",
        "operator_role",
        "submitted_record_id",
        "submitted_at",
        "committed_seq"
      ]);
      assertRequiredColumns(db, "learning_session_verification_receipts", [
        "family_id",
        "student_id",
        "event_id",
        "session_id",
        "request_hash",
        "result_json",
        "created_at"
      ]);
      assertRequiredColumns(db, "learning_daily_visible_records", [
        "record_id",
        "result",
        "visible_seq",
        "session_source",
        "session_completed_at"
      ]);
    }
  },
  {
    version: 49,
    name: "vocab_audio_generation",
    checksumSource: VOCAB_AUDIO_GENERATION_CHECKSUM_SOURCE,
    up(db) {
      db.exec(VOCAB_AUDIO_GENERATION_SCHEMA_SQL);
      assertRequiredColumns(db, "vocab_audio_assets", [
        "family_id",
        "textbook_id",
        "subject",
        "term_key",
        "reading_text",
        "mp3_storage_key",
        "mp3_size",
        "ogg_storage_key",
        "ogg_size",
        "updated_at"
      ]);
      assertRequiredColumns(db, "vocab_audio_jobs", [
        "id",
        "family_id",
        "textbook_id",
        "mode",
        "status",
        "total",
        "processed",
        "succeeded",
        "failed",
        "terms_json",
        "error_code",
        "created_at"
      ]);
    }
  }
];

function legacyVerification(row) {
  const answerMode = String(row.answer_mode || "").trim();
  if (answerMode === "paper_self_check") return "legacy_paper_self_check";
  if (answerMode === "trusted_review") return "legacy_trusted_review";
  if (answerMode === "typed" && row.subject === "english") {
    return "system_check";
  }
  if (answerMode === "typed" && row.subject === "chinese") {
    return "legacy_self_reported";
  }
  return row.subject === "math" ? "system_check" : "legacy_unknown";
}

function legacyTaskSource(taskKind, learningPhase) {
  if (taskKind === "dictation_new") return "new";
  if (taskKind === "dictation_review") return "review";
  if (taskKind === "dictation_repair") return "repair";
  if (taskKind === "dictation_retest") return "retest";
  if (taskKind === "math_repair") return "repair";
  if (taskKind === "math_transfer") return "transfer";
  if (taskKind === "math_retention") return "retention";
  if (taskKind === "math_independent") {
    return learningPhase === "diagnostic" ? "diagnostic" : "independent";
  }
  return learningPhase || taskKind || "unknown";
}

function legacySessionTitle(row) {
  if (row.subject === "english") return "英语听写";
  if (row.subject === "chinese") return "语文听写";
  if (row.subject === "math") return "数学";
  return "学习";
}

function legacyOperatorRole(row) {
  if (row.session_created_by_source === "parent_session") return "parent";
  if (row.session_created_by_source === "internal_service") return "student";
  return "legacy_unknown";
}

function backfillLegacySubmittedRecords(db) {
  const rows = db
    .prepare(
      `SELECT e.id, e.event_id, e.session_id, e.task_id, e.family_id,
              e.student_id, e.subject, e.content_type, e.content_id,
              e.submitted_answer, e.answer_mode, e.correct, e.confidence,
              e.hint_level, e.answer_revealed, e.independent, e.error_category,
              e.previous_stage, e.next_stage, e.interval_days,
              e.policy_version, e.occurred_at, e.received_at,
              t.task_kind, t.learning_phase, t.knowledge_point,
              s.kind AS session_kind, s.subject AS session_subject,
              s.created_by_source AS session_created_by_source,
              s.created_by_user_id AS session_created_by_user_id,
              f.timezone
       FROM learning_evidence e
       JOIN learning_sessions s ON s.id = e.session_id
       JOIN learning_tasks t ON t.id = e.task_id
       JOIN families f ON f.id = e.family_id
       ORDER BY e.id`
    )
    .all();
  if (!rows.length) return;

  const columns = [
    "record_id",
    "family_id",
    "student_id",
    "session_id",
    "task_id",
    "evidence_id",
    "snapshot_task_id",
    "source_event_id",
    "learning_date",
    "time_zone",
    "submitted_at",
    "occurred_at",
    "received_at",
    "subject",
    "session_kind",
    "session_title",
    "task_kind",
    "task_source",
    "learning_phase",
    "knowledge_point",
    "content_type",
    "content_id",
    "submitted_answer",
    "result",
    "correct",
    "verification",
    "answer_mode",
    "confidence",
    "assistance",
    "operator_role",
    "operator_user_id",
    "hint_level",
    "hint_used",
    "answer_revealed",
    "independent",
    "error_category",
    "previous_stage",
    "next_stage",
    "interval_days",
    "policy_version",
    "snapshot_status",
    "created_at"
  ];
  const insert = db.prepare(
    `INSERT OR IGNORE INTO learning_submitted_records (
       ${columns.join(", ")}
     ) VALUES (${columns.map(() => "?").join(", ")})`
  );
  const timestamp = new Date().toISOString();
  for (const row of rows) {
    const timeZone = normalizeTimeZone(row.timezone);
    const receivedAt = row.received_at || row.occurred_at || timestamp;
    const receivedDate = new Date(receivedAt);
    const learningDate = Number.isNaN(receivedDate.getTime())
      ? localDateKey(new Date(timestamp), timeZone)
      : localDateKey(receivedDate, timeZone);
    const hintLevel = Number(row.hint_level || 0);
    insert.run(
      `lrec_legacy_${row.id}`,
      Number(row.family_id),
      Number(row.student_id),
      row.session_id,
      row.task_id,
      Number(row.id),
      null,
      row.event_id,
      learningDate,
      timeZone,
      receivedAt,
      row.occurred_at || receivedAt,
      receivedAt,
      row.subject,
      row.session_kind ||
        (row.subject === "math" ? "math" : "dictation"),
      legacySessionTitle(row),
      row.task_kind || "",
      legacyTaskSource(row.task_kind, row.learning_phase),
      row.learning_phase || "",
      row.knowledge_point || "",
      row.content_type,
      Number(row.content_id),
      row.submitted_answer || "",
      row.correct ? "correct" : "incorrect",
      row.correct ? 1 : 0,
      legacyVerification(row),
      row.answer_mode || "",
      row.confidence || "none",
      "none",
      legacyOperatorRole(row),
      row.session_created_by_user_id === null ||
      row.session_created_by_user_id === undefined
        ? null
        : Number(row.session_created_by_user_id),
      hintLevel,
      hintLevel > 0 ? 1 : 0,
      Number(row.answer_revealed) === 1 ? 1 : 0,
      Number(row.independent) === 1 ? 1 : 0,
      row.error_category || "",
      row.previous_stage || "NOT_STARTED",
      row.next_stage || "NOT_STARTED",
      Number(row.interval_days || 1),
      row.policy_version || "m1-v2.0",
      "unavailable",
      timestamp
    );
  }
}

function backfillLegacySessionRecords(db) {
  const sessions = db
    .prepare(
      `SELECT s.id, s.family_id, s.student_id, s.kind, s.subject,
              s.policy_version, s.created_by_source, s.created_at,
              s.completed_at AS session_completed_at, s.updated_at,
              r.learning_date, r.time_zone, r.submitted_at
       FROM learning_sessions s
       JOIN learning_submitted_records r
         ON r.session_id = s.id
        AND r.family_id = s.family_id
        AND r.student_id = s.student_id
       WHERE s.kind = 'dictation'
         AND r.created_seq = (
           SELECT MIN(r2.created_seq)
           FROM learning_submitted_records r2
           WHERE r2.session_id = s.id
             AND r2.family_id = s.family_id
             AND r2.student_id = s.student_id
         )
       ORDER BY s.created_at ASC, s.id ASC`
    )
    .all();
  const insertRecord = db.prepare(
    `INSERT OR IGNORE INTO learning_session_records (
       session_id, family_id, student_id, kind, subject, source, status,
       title, learning_date, time_zone, started_at, terminal_completed_at,
       completed_at, policy_version, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, NULL, ?, ?, ?, ?)`
  );
  const timestamp = new Date().toISOString();
  for (const row of sessions) {
    const source =
      row.created_by_source === "internal_service"
        ? "esp32_terminal"
        : "web";
    insertRecord.run(
      row.id,
      Number(row.family_id),
      Number(row.student_id),
      row.kind,
      row.subject,
      source,
      legacySessionTitle(row),
      row.learning_date,
      row.time_zone,
      row.created_at || row.submitted_at || timestamp,
      row.session_completed_at || row.submitted_at || timestamp,
      row.policy_version || "m1-v2.0",
      row.created_at || timestamp,
      row.updated_at || row.submitted_at || timestamp
    );
  }

  const records = db
    .prepare(
      `SELECT r.record_id, r.family_id, r.student_id, r.session_id,
              r.task_id, r.created_seq, r.task_kind, r.task_source,
              r.learning_phase, r.knowledge_point, r.content_type,
              r.content_id, r.snapshot_task_id, r.snapshot_status,
              r.policy_version, r.hint_level, r.answer_revealed,
              r.assistance, r.result, r.answer_mode, r.verification,
              r.operator_role, r.operator_user_id, r.error_category,
              r.submitted_at, r.created_at, t.position, e.track_key
       FROM learning_submitted_records r
       JOIN learning_session_records sr
         ON sr.session_id = r.session_id
        AND sr.family_id = r.family_id
        AND sr.student_id = r.student_id
       JOIN learning_tasks t ON t.id = r.task_id
       LEFT JOIN learning_evidence e ON e.id = r.evidence_id
       WHERE sr.kind = 'dictation'
       ORDER BY r.created_seq ASC`
    )
    .all();
  const insertItem = db.prepare(
    `INSERT OR IGNORE INTO learning_session_record_items (
       item_id, family_id, student_id, session_id, task_id, position,
       item_type, task_kind, task_source, learning_phase, knowledge_point,
       content_type, content_id, snapshot_task_id, snapshot_status,
       track_key, policy_version, hint_level, answer_revealed, assistance,
       result, answer_mode, verification, operator_role, operator_user_id,
       error_category, submitted_record_id, submitted_at, committed_seq,
       created_at, updated_at
     ) VALUES (
       ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
       ?, ?, ?, ?, ?, ?, ?, ?
     )`
  );
  for (const row of records) {
    insertItem.run(
      `lsri_legacy_${row.record_id}`,
      Number(row.family_id),
      Number(row.student_id),
      row.session_id,
      row.task_id,
      Number(row.position || 0),
      row.task_source === "new" ? "new" : "review",
      row.task_kind,
      row.task_source || "",
      row.learning_phase || "",
      row.knowledge_point || "",
      row.content_type,
      Number(row.content_id),
      row.snapshot_status === "available" ? row.snapshot_task_id : null,
      row.snapshot_status === "available" ? "available" : "unavailable",
      row.track_key || `legacy:${row.task_id}`,
      row.policy_version || "m1-v2.0",
      Number(row.hint_level || 0),
      row.answer_revealed ? 1 : 0,
      row.assistance || "none",
      row.result,
      row.answer_mode || "",
      row.verification || null,
      row.operator_role || "legacy_unknown",
      row.operator_user_id === null || row.operator_user_id === undefined
        ? null
        : Number(row.operator_user_id),
      row.error_category || "",
      row.record_id,
      row.submitted_at,
      Number(row.created_seq),
      row.created_at || row.submitted_at || timestamp,
      row.submitted_at || row.created_at || timestamp
    );
  }
}

function parseJsonArray(text) {
  if (!text) return [];
  try {
    const value = JSON.parse(text);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function migrationChecksum(migration) {
  return createHash("sha256")
    .update(
      `${migration.version}\n${migration.name}\n${migration.checksumSource}`
    )
    .digest("hex");
}

function validateMigrationDefinitions(migrations) {
  if (!Array.isArray(migrations) || migrations.length === 0) {
    throw new Error("至少需要定义一个数据库迁移");
  }

  migrations.forEach((migration, index) => {
    const expectedVersion = index + 1;
    if (
      !Number.isInteger(migration.version) ||
      migration.version !== expectedVersion
    ) {
      throw new Error(
        `数据库迁移版本必须从 1 开始连续编号，期望 ${expectedVersion}`
      );
    }
    if (
      !migration.name ||
      typeof migration.up !== "function" ||
      !migration.checksumSource
    ) {
      throw new Error(
        `数据库迁移 v${migration.version} 缺少名称、校验内容或执行函数`
      );
    }
  });
}

function ensureMigrationTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);
}

export function getSchemaVersion(db) {
  const table = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
    )
    .get("schema_migrations");
  if (!table) return 0;

  const row = db
    .prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations")
    .get();
  return Number(row.version || 0);
}

export function migrateDatabase(
  db,
  { migrations = SCHEMA_MIGRATIONS, beforeMigration } = {}
) {
  validateMigrationDefinitions(migrations);
  const latestVersion = migrations.length;
  const userVersion = Number(
    db.prepare("PRAGMA user_version").get().user_version || 0
  );
  if (userVersion > latestVersion) {
    throw new Error(
      `数据库版本 ${userVersion} 高于当前程序支持的版本 ${latestVersion}`
    );
  }

  ensureMigrationTable(db);
  const appliedRows = db
    .prepare(
      "SELECT version, name, checksum FROM schema_migrations ORDER BY version"
    )
    .all();

  const unknownMigration = appliedRows.find(
    (row) => row.version < 1 || row.version > latestVersion
  );
  if (unknownMigration) {
    throw new Error(
      `数据库包含当前程序无法识别的迁移版本 ${unknownMigration.version}`
    );
  }

  appliedRows.forEach((row, index) => {
    const expectedVersion = index + 1;
    if (Number(row.version) !== expectedVersion) {
      throw new Error("数据库迁移历史不连续");
    }

    const migration = migrations[expectedVersion - 1];
    if (row.name !== migration.name) {
      throw new Error(
        `数据库迁移 v${expectedVersion} 名称与当前程序不一致`
      );
    }
    if (row.checksum !== migrationChecksum(migration)) {
      throw new Error(
        `数据库迁移 v${expectedVersion} 已执行内容被修改，请创建新的迁移`
      );
    }
  });

  const currentVersion = appliedRows.length;
  const pendingMigrations = migrations.slice(currentVersion);
  const appliedVersions = [];
  if (pendingMigrations.length && typeof beforeMigration === "function") {
    beforeMigration({
      currentVersion,
      targetVersion: latestVersion,
      pendingVersions: pendingMigrations.map((migration) => migration.version)
    });
  }

  for (const migration of pendingMigrations) {
    const restoreForeignKeys = migration.disableForeignKeys === true;
    let foreignKeysWereEnabled = null;
    if (restoreForeignKeys) {
      foreignKeysWereEnabled =
        Number(
          db.prepare("PRAGMA foreign_keys").get().foreign_keys || 0
        ) === 1;
      db.exec("PRAGMA foreign_keys = OFF");
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      migration.up(db);
      if (restoreForeignKeys) {
        const violations = db.prepare("PRAGMA foreign_key_check").all();
        if (violations.length) {
          throw new Error(
            `外键完整性检查失败：${JSON.stringify(violations.slice(0, 5))}`
          );
        }
      }
      db.prepare(
        `INSERT INTO schema_migrations
         (version, name, checksum, applied_at)
         VALUES (?, ?, ?, ?)`
      ).run(
        migration.version,
        migration.name,
        migrationChecksum(migration),
        new Date().toISOString()
      );
      db.exec("COMMIT");
      appliedVersions.push(migration.version);
    } catch (error) {
      db.exec("ROLLBACK");
      throw new Error(
        `数据库迁移 v${migration.version}（${migration.name}）执行失败`,
        { cause: error }
      );
    } finally {
      if (restoreForeignKeys) {
        db.exec(
          `PRAGMA foreign_keys = ${foreignKeysWereEnabled ? "ON" : "OFF"}`
        );
      }
    }
  }

  const finalVersion = getSchemaVersion(db);
  db.exec(`PRAGMA user_version = ${finalVersion}`);
  return {
    fromVersion: currentVersion,
    toVersion: finalVersion,
    appliedVersions
  };
}
