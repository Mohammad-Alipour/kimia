export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'core_projects_agents_chat_approvals',
    sql: `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  rules TEXT NOT NULL DEFAULT '',
  policy_json TEXT NOT NULL,
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS repositories (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  canonical_path TEXT NOT NULL,
  remote_url TEXT,
  default_ref TEXT,
  branch TEXT,
  is_git INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(project_id, canonical_path)
);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  avatar_seed TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  model_pref TEXT,
  thinking_pref TEXT,
  mode_pref TEXT,
  scope_json TEXT NOT NULL,
  tool_settings_json TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agents_project ON agents(project_id);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  primary_agent_id TEXT,
  task_id TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT,
  updated_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conversations_project ON conversations(project_id, archived_at, updated_at DESC);

CREATE TABLE IF NOT EXISTS conversation_agents (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL,
  PRIMARY KEY(conversation_id, agent_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_type TEXT NOT NULL,
  sender_id TEXT,
  agent_name TEXT,
  content TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'text',
  thread_id TEXT,
  turn_id TEXT,
  external_message_id TEXT,
  client_request_id TEXT,
  metadata_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_ext ON messages(conversation_id, external_message_id) WHERE external_message_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_req ON messages(conversation_id, client_request_id) WHERE client_request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_messages_conv_created ON messages(conversation_id, created_at);

CREATE TABLE IF NOT EXISTS activities (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  external_id TEXT,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_activities_ext ON activities(conversation_id, kind, external_id) WHERE external_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS engine_sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  external_session_id TEXT,
  cwd TEXT NOT NULL,
  additional_dirs_json TEXT NOT NULL DEFAULT '[]',
  engine_version TEXT,
  capabilities_json TEXT,
  config_options_json TEXT,
  current_mode_id TEXT,
  state TEXT NOT NULL DEFAULT 'idle',
  context_initialized INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(conversation_id, agent_id)
);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  conversation_id TEXT,
  task_id TEXT,
  run_id TEXT,
  engine_session_key TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'permission',
  tool_title TEXT NOT NULL,
  tool_kind TEXT,
  action_class TEXT NOT NULL,
  description TEXT NOT NULL,
  command TEXT,
  locations_json TEXT NOT NULL DEFAULT '[]',
  arguments_summary TEXT NOT NULL,
  raw_input_json TEXT,
  options_json TEXT NOT NULL DEFAULT '[]',
  questions_json TEXT,
  scope TEXT NOT NULL,
  status TEXT NOT NULL,
  decision_option_id TEXT,
  decision_data_json TEXT,
  digest TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status, project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  agent_id TEXT,
  action_class TEXT NOT NULL,
  target TEXT NOT NULL,
  outcome TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_events(created_at DESC);

CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  project_id TEXT,
  conversation_id TEXT,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`,
  },
  {
    version: 2,
    name: 'tasks_runs_worktrees_artifacts',
    sql: `
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  conversation_id TEXT,
  parent_id TEXT,
  root_id TEXT NOT NULL,
  brief TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 50,
  status TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1,
  repo_id TEXT,
  worktree_id TEXT,
  depth INTEGER NOT NULL DEFAULT 0,
  client_request_id TEXT,
  result_summary TEXT,
  error TEXT,
  blocked_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_req ON tasks(client_request_id) WHERE client_request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(project_id, status, priority DESC, created_at);
CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_id);

CREATE TABLE IF NOT EXISTS task_dependencies (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  depends_on_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  PRIMARY KEY(task_id, depends_on_id)
);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  task_id TEXT,
  engine_session_id TEXT NOT NULL,
  conversation_id TEXT,
  attempt INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL,
  stop_reason TEXT,
  side_effect_state TEXT NOT NULL DEFAULT 'unknown',
  started_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_runs_task ON runs(task_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status);

CREATE TABLE IF NOT EXISTS worktrees (
  id TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  task_id TEXT,
  path TEXT NOT NULL UNIQUE,
  branch TEXT NOT NULL,
  base_commit TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  conversation_id TEXT,
  task_id TEXT,
  name TEXT NOT NULL,
  canonical_path TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  provenance TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`,
  },
  {
    version: 3,
    name: 'memory_routines_mcp_skills_browser',
    sql: `
CREATE TABLE IF NOT EXISTS memory_entries (
  id TEXT PRIMARY KEY,
  owner_type TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  body TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  source_ref TEXT,
  visibility TEXT NOT NULL DEFAULT 'private',
  state TEXT NOT NULL DEFAULT 'confirmed',
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memory_scope ON memory_entries(project_id, state, owner_type, owner_id);

CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
  body, title, memory_id UNINDEXED, project_id UNINDEXED, owner_type UNINDEXED, owner_id UNINDEXED,
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TABLE IF NOT EXISTS routines (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  cron TEXT NOT NULL,
  timezone TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  missed_policy TEXT NOT NULL DEFAULT 'skip',
  cooldown_minutes INTEGER NOT NULL DEFAULT 5,
  max_run_minutes INTEGER NOT NULL DEFAULT 30,
  max_cost_tokens INTEGER,
  next_at TEXT,
  last_run_at TEXT,
  last_status TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS routine_runs (
  id TEXT PRIMARY KEY,
  routine_id TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
  scheduled_at TEXT NOT NULL,
  task_id TEXT,
  status TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(routine_id, scheduled_at)
);

CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  scope TEXT NOT NULL,
  project_id TEXT,
  transport_json TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  trusted INTEGER NOT NULL DEFAULT 0,
  last_status TEXT NOT NULL DEFAULT 'never-tested',
  last_error TEXT,
  tools_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skill_installs (
  id TEXT PRIMARY KEY,
  skill_name TEXT NOT NULL,
  scope TEXT NOT NULL,
  project_id TEXT,
  target_path TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS browser_history (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  tab_id TEXT,
  url TEXT NOT NULL,
  title TEXT,
  visited_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_browser_history_time ON browser_history(visited_at DESC);
`,
  },
  {
    version: 4,
    name: 'encrypted_secret_blobs',
    sql: `
CREATE TABLE IF NOT EXISTS secret_blobs (
  ref TEXT PRIMARY KEY,
  ciphertext TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`,
  },
  {
    version: 5,
    name: 'ai_insights_v06',
    sql: `
CREATE TABLE IF NOT EXISTS usage_attempts (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  turn_id TEXT,
  session_id TEXT,
  conversation_id TEXT,
  project_id TEXT,
  agent_id TEXT,
  provider_id TEXT NOT NULL,
  connection_id TEXT,
  account_id TEXT,
  requested_model TEXT,
  served_model TEXT,
  timestamp TEXT NOT NULL,
  input_tokens INTEGER,
  output_tokens INTEGER,
  cached_input_tokens INTEGER,
  cache_write_tokens INTEGER,
  reasoning_tokens INTEGER,
  total_tokens INTEGER,
  tool_calls INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER,
  ttft_ms INTEGER,
  tokens_per_second REAL,
  status TEXT NOT NULL,
  retry_count INTEGER NOT NULL DEFAULT 0,
  actual_reported_cost_nusd TEXT,
  estimated_api_cost_nusd TEXT,
  cost_kind TEXT NOT NULL DEFAULT 'unknown',
  currency TEXT NOT NULL DEFAULT 'USD',
  pricing_version TEXT,
  usage_source TEXT NOT NULL,
  verification_level TEXT NOT NULL,
  is_final INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(request_id, attempt_id)
);
CREATE INDEX IF NOT EXISTS idx_usage_time ON usage_attempts(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_usage_provider_model ON usage_attempts(provider_id, served_model, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_usage_agent ON usage_attempts(agent_id, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_usage_project ON usage_attempts(project_id, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_usage_session ON usage_attempts(session_id, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_usage_connection ON usage_attempts(connection_id, timestamp DESC);

CREATE TABLE IF NOT EXISTS account_quota_snapshots (
  connection_id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  last_synced_at TEXT,
  last_error TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pricing_versions (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  rule_json TEXT NOT NULL,
  effective_from TEXT NOT NULL,
  last_verified TEXT NOT NULL,
  UNIQUE(provider_id, model_id, version)
);
CREATE INDEX IF NOT EXISTS idx_pricing_lookup ON pricing_versions(provider_id, model_id, effective_from DESC);

CREATE TABLE IF NOT EXISTS insights_budgets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  scope_type TEXT NOT NULL,
  scope_id TEXT,
  period TEXT NOT NULL,
  limit_nusd TEXT NOT NULL,
  warning_threshold_pct INTEGER NOT NULL DEFAULT 80,
  hard_limit INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  currency TEXT NOT NULL DEFAULT 'USD',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS benchmark_results_external (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  benchmark_name TEXT NOT NULL,
  benchmark_version TEXT,
  provider_id TEXT,
  model_version TEXT NOT NULL,
  score REAL NOT NULL,
  score_unit TEXT NOT NULL DEFAULT '%',
  evaluation_date TEXT,
  evaluation_config TEXT,
  source_url TEXT NOT NULL,
  last_updated TEXT NOT NULL,
  verification_status TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ext_bench_model ON benchmark_results_external(model_version, benchmark_name);

CREATE TABLE IF NOT EXISTS benchmark_runs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  suite_version TEXT NOT NULL,
  status TEXT NOT NULL,
  config_json TEXT NOT NULL,
  total_cases INTEGER NOT NULL DEFAULT 0,
  completed_cases INTEGER NOT NULL DEFAULT 0,
  passed_cases INTEGER NOT NULL DEFAULT 0,
  failed_cases INTEGER NOT NULL DEFAULT 0,
  blocked_cases INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER,
  total_cost_nusd TEXT,
  environment_note TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  finished_at TEXT,
  error TEXT
);

CREATE TABLE IF NOT EXISTS benchmark_case_results (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES benchmark_runs(id) ON DELETE CASCADE,
  case_id TEXT NOT NULL,
  category TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  trial_index INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  passed INTEGER,
  quality_score REAL,
  input_tokens INTEGER,
  output_tokens INTEGER,
  reasoning_tokens INTEGER,
  cost_nusd TEXT,
  duration_ms INTEGER,
  ttft_ms INTEGER,
  tokens_per_second REAL,
  failure_reason TEXT,
  eval_method TEXT NOT NULL,
  eval_note TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bench_case_run ON benchmark_case_results(run_id, category, model_id);
`,
  },
  {
    version: 6,
    name: 'benchmark_review_response_rubric',
    sql: `
ALTER TABLE benchmark_case_results ADD COLUMN response_text TEXT;
ALTER TABLE benchmark_case_results ADD COLUMN rubric TEXT;
`,
  },
  {
    version: 7,
    name: 'universal_plugins_v07',
    sql: `
CREATE TABLE IF NOT EXISTS universal_plugins (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_url TEXT NOT NULL,
  trust_level TEXT NOT NULL,
  integrity_status TEXT NOT NULL,
  sha256 TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  install_state TEXT NOT NULL DEFAULT 'installed',
  config_json TEXT NOT NULL DEFAULT '{}',
  secret_refs_json TEXT NOT NULL DEFAULT '{}',
  allowed_agent_ids_json TEXT,
  allowed_project_ids_json TEXT,
  owned_mcp_ids_json TEXT NOT NULL DEFAULT '[]',
  owned_skills_json TEXT NOT NULL DEFAULT '[]',
  metadata_json TEXT NOT NULL,
  last_tested_at TEXT,
  last_test_status TEXT NOT NULL DEFAULT 'never',
  last_error TEXT,
  installed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_universal_plugins_state ON universal_plugins(install_state, enabled);
`,
  },
  {
    version: 8,
    name: 'task_client_request_scope_and_routine_link_idx',
    sql: `
DROP INDEX IF EXISTS idx_tasks_req;
CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_req ON tasks(project_id, client_request_id) WHERE client_request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_routine_runs_task ON routine_runs(task_id);
`,
  },
];
