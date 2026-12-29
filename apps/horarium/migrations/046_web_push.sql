-- Notifications on staff phones (Horarium added to the home screen, "Włącz powiadomienia"): first for a doctor
-- whose calendar gets a visit the phone bot proposed. Standard Web Push, no app store and no Apple account.

-- One row per device and browser that said yes. The endpoint is the push service's address for that device
-- (Apple, Google, Mozilla); p256dh and auth encrypt what is sent, so the push service cannot read it.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id          serial PRIMARY KEY,
  user_id     integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint    text NOT NULL UNIQUE,
  p256dh      text NOT NULL,
  auth        text NOT NULL,
  device      text,                         -- e.g. "iPhone", "Android", for the person's own list
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_sent_at timestamptz
);
CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx ON push_subscriptions (user_id);

-- The server's own VAPID key pair, made at the first start: push services know Horarium by its public half. One row.
-- Losing it only means every phone has to switch notifications on again.
CREATE TABLE IF NOT EXISTS push_keys (
  id          boolean PRIMARY KEY DEFAULT true CHECK (id),
  public_key  text NOT NULL,
  private_key text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
