export const LIMITS = {
  commits: 500,
  files: 5000,
  blob: 2 * 1024 * 1024,
  output: 4 * 1024 * 1024,
  timeout: 15000,
  deadline: 45000
} as const;
