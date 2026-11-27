export interface TelegramConfig {
  bot_token: string;
  allowed_chat_id: string;        // String numerik untuk menghindari presisi integer JS
  poll_timeout_sec: number;       // Default: 30
}

export interface DefaultsConfig {
  approval_timeout_sec: number;   // Default: 300
  ask_timeout_sec: number;        // Default: 300
  log_tail_lines: number;         // Default: 25
  min_duration_sec: number;       // Default: 0
}

export interface RedactionConfig {
  enabled: boolean;               // Default: true
  harvest_dotenv: boolean;        // Default: true
  min_env_secret_length: number;  // Default: 8
  entropy_threshold: number;      // Default: 3.8
  custom_patterns: string[];      // Regex tambahan opsional dari pengguna
}

export interface PresetCommandConfig {
  cmd: string;
  cwd?: string;
  timeout_sec: number;            // Default: 60
}

export interface DevgateConfig {
  host_label: string;             // Default: os.hostname()
  channel: "telegram";
  telegram: TelegramConfig;
  defaults: DefaultsConfig;
  redaction: RedactionConfig;
  commands: Record<string, PresetCommandConfig>;
}
