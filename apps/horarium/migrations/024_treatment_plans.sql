-- "Plan leczenia": the doctor's plan for a patient, kept apart from the visit history and ticked off as
-- it is carried out. A plan has stages in order (e.g. "Leczenie zachowawcze", "Implantacja", "Przerwa na
-- osteointegrację", "Odbudowa protetyczna"); a stage holds procedures, each optionally tied to teeth
-- (FDI numbers, as the odontogram uses) and to the visit where it was done. A stage of kind 'break' is a
-- planned therapeutic pause with no procedures: while it runs, the patient is not counted as having
-- dropped out. Reception records every contact with the patient about the plan (calls, reminder texts),
-- with the date to try again, which also keeps the patient off the "przerwali leczenie" list until then.
CREATE TABLE IF NOT EXISTS treatment_plans (
  id               serial PRIMARY KEY,
  patient_id       integer NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  title            text NOT NULL,
  -- The doctor leading the plan (staff card); may be empty for plans written by reception.
  staff_id         integer REFERENCES staff(id) ON DELETE SET NULL,
  -- active: being carried out; completed: everything done (set when the last procedure is ticked, or by
  -- hand); cancelled: the patient resigned or the plan was replaced. Only active plans are monitored.
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'cancelled')),
  notes            text,
  status_note      text,
  created_by       integer REFERENCES users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  closed_at        timestamptz
);
CREATE INDEX IF NOT EXISTS treatment_plans_patient ON treatment_plans (patient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS treatment_plans_active ON treatment_plans (status) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS treatment_plan_stages (
  id               serial PRIMARY KEY,
  plan_id          integer NOT NULL REFERENCES treatment_plans(id) ON DELETE CASCADE,
  position         integer NOT NULL DEFAULT 0,
  name             text NOT NULL,
  kind             text NOT NULL DEFAULT 'treatment' CHECK (kind IN ('treatment', 'break')),
  -- Breaks only: how long the pause lasts, and when it started (by default when the stage before it was
  -- finished; reception or the doctor may set it by hand, e.g. the day of the implant surgery).
  break_days       integer CHECK (break_days IS NULL OR break_days BETWEEN 1 AND 730),
  break_started_on date,
  -- A stage is done when all its procedures are; a break or a stage with no procedures is ticked by hand.
  done_at          timestamptz,
  done_by          integer REFERENCES users(id) ON DELETE SET NULL,
  CHECK (kind = 'break' OR (break_days IS NULL AND break_started_on IS NULL)),
  CHECK (kind = 'treatment' OR break_days IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS treatment_plan_stages_plan ON treatment_plan_stages (plan_id, position);

CREATE TABLE IF NOT EXISTS treatment_plan_items (
  id               serial PRIMARY KEY,
  stage_id         integer NOT NULL REFERENCES treatment_plan_stages(id) ON DELETE CASCADE,
  position         integer NOT NULL DEFAULT 0,
  name             text NOT NULL,
  -- The price list entry it comes from, if any (the name is kept as written).
  service_id       integer REFERENCES services(id) ON DELETE SET NULL,
  -- FDI tooth numbers ('11'..'48', milk teeth '51'..'85'); empty for procedures not tied to a tooth.
  teeth            text[] NOT NULL DEFAULT '{}',
  notes            text,
  done_at          timestamptz,
  done_by          integer REFERENCES users(id) ON DELETE SET NULL,
  -- The visit at which it was done, when chosen.
  appointment_id   integer REFERENCES appointments(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS treatment_plan_items_stage ON treatment_plan_items (stage_id, position);

CREATE TABLE IF NOT EXISTS treatment_plan_contacts (
  id               serial PRIMARY KEY,
  plan_id          integer NOT NULL REFERENCES treatment_plans(id) ON DELETE CASCADE,
  at               timestamptz NOT NULL DEFAULT now(),
  user_id          integer REFERENCES users(id) ON DELETE SET NULL,
  -- phone: a call; sms: a text (a reminder sent from Horarium is recorded here by itself); visit: spoke
  -- in the clinic; other: e-mail, letter…
  channel          text NOT NULL CHECK (channel IN ('phone', 'sms', 'visit', 'other')),
  -- reached: spoke with the patient; no_answer: did not pick up; booked: a visit was booked;
  -- declined: the patient does not want to continue; sent: a text went out (no answer expected).
  outcome          text NOT NULL CHECK (outcome IN ('reached', 'no_answer', 'booked', 'declined', 'sent')),
  note             text,
  -- Try again on this day: until then the plan is off the "przerwali leczenie" list.
  next_contact_on  date
);
CREATE INDEX IF NOT EXISTS treatment_plan_contacts_plan ON treatment_plan_contacts (plan_id, at DESC);
