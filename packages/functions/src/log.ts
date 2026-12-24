/** One JSON object per line: CloudWatch Logs Insights can query every field. */
export function log(level: 'info' | 'warn' | 'error', message: string, fields: object = {}): void {
  console[level](JSON.stringify({ level, message, ...fields }));
}
