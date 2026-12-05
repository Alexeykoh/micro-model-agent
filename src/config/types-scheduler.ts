/** Настройки планировщика заданий плагинов (дефолты — в defaults.ts). */
export interface PluginSchedulerConfig {
  enabled?: boolean;
  maxJobs?: number;
  minIntervalMs?: number;
  maxModelCallsPerRun?: number;
  maxModelCallsPerHour?: number;
  lockStaleMs?: number;
}
