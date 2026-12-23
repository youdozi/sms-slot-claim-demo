// Every SQL statement in this project lives here. The browser demo (PGlite) and
// the concurrency test (PostgreSQL server) both import these exact strings.

export const SCHEMA_SQL = `
CREATE TABLE patients (
  id        int PRIMARY KEY,
  name      text NOT NULL,
  phone     text NOT NULL,
  category  text NOT NULL,
  status    text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'paused'))
);
CREATE TABLE slots (
  id         int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slot_date  date NOT NULL,
  slot_time  time NOT NULL,
  category   text NOT NULL,
  claimed_by int REFERENCES patients (id),
  claimed_at timestamptz,
  CHECK ((claimed_by IS NULL) = (claimed_at IS NULL))
);
CREATE TABLE offers (
  token      text PRIMARY KEY DEFAULT replace(gen_random_uuid()::text, '-', ''),
  slot_id    int NOT NULL REFERENCES slots (id),
  patient_id int NOT NULL REFERENCES patients (id),
  UNIQUE (slot_id, patient_id)
);
`;

// Invented people. 555-0100 to 555-0199 is reserved for fictional use.
export const SEED_SQL = `
INSERT INTO patients (id, name, phone, category) VALUES
  (1, 'Ava Sample',    '(202) 555-0101', 'Cleaning'),
  (2, 'Ben Example',   '(202) 555-0102', 'Cleaning'),
  (3, 'Cleo Mockford', '(202) 555-0103', 'Filling'),
  (4, 'Dan Placeholt', '(202) 555-0104', 'Cleaning'),
  (5, 'Eli Testerman', '(202) 555-0105', 'Filling'),
  (6, 'Fay Demoson',   '(202) 555-0106', 'Whitening'),
  (7, 'Gus Fakely',    '(202) 555-0107', 'Whitening');
`;

export const RESET_SQL = `
TRUNCATE offers, slots, patients RESTART IDENTITY;
${SEED_SQL}`;

export const WAITLIST_SQL = `
SELECT id, name, phone, category, status FROM patients ORDER BY id`;

/** $1 date, $2 time, $3 category. One offer per waiting patient in that category. */
export const SEND_OFFERS_SQL = `
WITH slot AS (
  INSERT INTO slots (slot_date, slot_time, category)
  VALUES ($1::date, $2::time, $3)
  RETURNING id, category
), sent AS (
  INSERT INTO offers (slot_id, patient_id)
  SELECT slot.id, p.id
  FROM slot JOIN patients p ON p.category = slot.category
  WHERE p.status = 'waiting'
  RETURNING token, slot_id, patient_id
)
SELECT sent.token, sent.slot_id, p.id AS patient_id, p.name, p.phone
FROM sent JOIN patients p ON p.id = sent.patient_id
ORDER BY p.id`;

/**
 * $1 token. Returns one row for the winner and no rows for everyone else.
 * The row lock taken by UPDATE makes rivals wait, then re-check
 * "claimed_by IS NULL" against the committed row, which no longer matches.
 */
export const CLAIM_SQL = `
WITH claimed AS (
  UPDATE slots s
  SET claimed_by = o.patient_id, claimed_at = now()
  FROM offers o
  WHERE o.token = $1
    AND s.id = o.slot_id
    AND s.claimed_by IS NULL
  RETURNING s.claimed_by
)
UPDATE patients p
SET status = 'paused'
FROM claimed
WHERE p.id = claimed.claimed_by
RETURNING p.id, p.name`;

/** $1 token. What the page behind a patient's link should show. */
export const OFFER_STATE_SQL = `
SELECT CASE
         WHEN s.claimed_by IS NULL THEN 'open'
         WHEN s.claimed_by = o.patient_id THEN 'confirmed'
         ELSE 'taken'
       END AS state
FROM offers o JOIN slots s ON s.id = o.slot_id
WHERE o.token = $1`;
