export type CurrencyCode = string & { readonly __brand: 'CurrencyCode' };
export type MinorUnit = bigint & { readonly __brand: 'MinorUnit' };

export class CurrencyMismatchError extends Error {
  constructor(expected: string, actual: string) {
    super(`Currency mismatch: expected ${expected}, got ${actual}`);
    this.name = 'CurrencyMismatchError';
  }
}

export class InvalidCurrencyError extends Error {
  constructor(code: string) {
    super(`Invalid ISO-4217 currency code: ${code}`);
    this.name = 'InvalidCurrencyError';
  }
}

/**
 * In-memory cache of ISO-4217 currency minor exponents loaded from the `iso_currencies` table
 * (or registered by test fixtures). No hardcoded production currency list.
 */
const currencyExponentCache = new Map<string, number>();

export function registerCurrencyExponents(
  rows: ReadonlyArray<{ code: string; minorExponent: number }>,
): void {
  for (const row of rows) {
    const upper = row.code.trim().toUpperCase();
    if (/^[A-Z]{3}$/.test(upper) && row.minorExponent >= 0 && row.minorExponent <= 4) {
      currencyExponentCache.set(upper, row.minorExponent);
    }
  }
}

export function clearCurrencyCache(): void {
  currencyExponentCache.clear();
}

export function hasRegisteredCurrencies(): boolean {
  return currencyExponentCache.size > 0;
}

export function asCurrencyCode(code: string): CurrencyCode {
  const upper = code.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(upper)) {
    throw new InvalidCurrencyError(code);
  }
  if (currencyExponentCache.size > 0 && !currencyExponentCache.has(upper)) {
    throw new InvalidCurrencyError(code);
  }
  return upper as CurrencyCode;
}

export function currencyExponent(code: CurrencyCode): number {
  const exp = currencyExponentCache.get(code);
  if (exp === undefined) {
    throw new InvalidCurrencyError(code);
  }
  return exp;
}

/**
 * Computes round(qtyMicro * unitPriceMinor / 1_000_000) using half-up integer arithmetic.
 */
export function multiplyMicroByMinor(qtyMicro: bigint, unitPriceMinor: bigint): bigint {
  const product = qtyMicro * unitPriceMinor;
  const sign = product < 0n ? -1n : 1n;
  const absProd = product < 0n ? -product : product;
  return sign * ((absProd + 500_000n) / 1_000_000n);
}

/**
 * Pure bigint minor-unit money value object.
 * Never uses IEEE-754 floating point arithmetic.
 */
export class Money {
  private constructor(
    readonly minor: MinorUnit,
    readonly currency: CurrencyCode,
  ) {}

  static of(minor: bigint, currency: CurrencyCode): Money {
    return new Money(minor as MinorUnit, currency);
  }

  static zero(currency: CurrencyCode): Money {
    return Money.of(0n, currency);
  }

  add(other: Money): Money {
    if (other.currency !== this.currency) {
      throw new CurrencyMismatchError(this.currency, other.currency);
    }
    return Money.of(this.minor + other.minor, this.currency);
  }

  subtract(other: Money): Money {
    if (other.currency !== this.currency) {
      throw new CurrencyMismatchError(this.currency, other.currency);
    }
    return Money.of(this.minor - other.minor, this.currency);
  }

  abs(): Money {
    return Money.of(this.minor < 0n ? -this.minor : this.minor, this.currency);
  }

  equals(other: Money): boolean {
    return this.currency === other.currency && this.minor === other.minor;
  }
}
