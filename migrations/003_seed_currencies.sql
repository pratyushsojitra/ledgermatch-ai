-- ISO-4217 Currency Seed (003_seed_currencies.sql)
INSERT INTO iso_currencies (code, name, minor_exponent) VALUES
  ('USD', 'US Dollar', 2),
  ('CAD', 'Canadian Dollar', 2),
  ('GBP', 'British Pound Sterling', 2),
  ('EUR', 'Euro', 2),
  ('AUD', 'Australian Dollar', 2),
  ('INR', 'Indian Rupee', 2),
  ('JPY', 'Japanese Yen', 0),
  ('KWD', 'Kuwaiti Dinar', 3),
  ('SGD', 'Singapore Dollar', 2),
  ('CHF', 'Swiss Franc', 2),
  ('NZD', 'New Zealand Dollar', 2),
  ('MXN', 'Mexican Peso', 2)
ON CONFLICT (code) DO NOTHING;
