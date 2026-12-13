-- When the person first opened "Pomysły i uwagi": until then the menu item carries a green "NEW". Kept per
-- login, not per browser, so it shows once on whichever clinic computer they use.
ALTER TABLE users ADD COLUMN IF NOT EXISTS feedback_seen_at timestamptz;
