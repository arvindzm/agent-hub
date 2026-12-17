const SENSITIVE_KEY_PATTERN =
  /(password|passwd|secret|token|cookie|authorization|api[_-]?key|credential|otp|passphrase)/i;

const BEARER_PATTERN = /(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi;

export function redactString(value: string): string {
  return value.replace(BEARER_PATTERN, '$1[REDACTED]');
}

export function redactSensitive<T>(input: T, depth = 0): T {
  if (depth > 8 || input === null || input === undefined) {
    return input;
  }

  if (typeof input === 'string') {
    return redactString(input) as T;
  }

  if (Array.isArray(input)) {
    return input.map((item) => redactSensitive(item, depth + 1)) as T;
  }

  if (typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(input as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactSensitive(val, depth + 1);
      }
    }
    return out as T;
  }

  return input;
}
