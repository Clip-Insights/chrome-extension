export function pollFor<T>(
  getter: () => T | null,
  { maxAttempts = 20, interval = 500 }: { maxAttempts?: number; interval?: number } = {},
): Promise<T | null> {
  return new Promise((resolve) => {
    let attempts = 0;
    const check = () => {
      const value = getter();
      if (value != null) return resolve(value);
      attempts += 1;
      if (attempts >= maxAttempts) return resolve(null);
      setTimeout(check, interval);
    };
    check();
  });
}
