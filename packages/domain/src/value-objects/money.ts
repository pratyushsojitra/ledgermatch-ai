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

const ISO_EXPONENTS: Record<string, number> = {
  USD: 2,
  CAD: 2,
  GBP: 2,
  EUR: 2,
  AUD: 2,
  INR: 2,
  SGD: 2,
  CHF: 2,
  NZD: 2,
  MXN: 2,
  JPY: 0,
  KWD: 3,
};

export function asCurrencyCode(code: string): CurrencyCode {
  const upper = code.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(upper) || !(upper in ISO_EXPONENTS)) {
    throw new InvalidCurrencyError(code);
  }
  return upper as CurrencyCode;
}

export function currencyExponent(code: CurrencyCode): number {
  return ISO_EXPONENTS[code] ?? 2;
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
