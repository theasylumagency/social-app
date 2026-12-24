-- Immutable quote for an in-place change of a cardless test subscription.
-- No gateway identifiers, saved payment method or payment claim.
CREATE TABLE sandbox_pilot_annual (
  checkout_id text NOT NULL REFERENCES sandbox_checkouts(id) ON DELETE CASCADE,
  old_start timestamptz NOT NULL,
  old_end timestamptz NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  plan text NOT NULL CHECK (plan IN ('solo','studio','agency')),
  monthly integer NOT NULL CHECK (monthly > 0),
  annual integer NOT NULL CHECK (annual > monthly),
  days integer NOT NULL CHECK (days BETWEEN 28 AND 31),
  remaining integer NOT NULL CHECK (remaining BETWEEN 1 AND days),
  credit integer NOT NULL CHECK (credit BETWEEN 0 AND monthly),
  amount integer NOT NULL CHECK (amount = annual - credit),
  renew boolean NOT NULL,
  PRIMARY KEY(checkout_id,old_start),
  UNIQUE(checkout_id,starts_at),
  CHECK (checkout_id LIKE 'pilot-%' AND old_start<=starts_at AND starts_at<old_end AND ends_at>starts_at)
);
