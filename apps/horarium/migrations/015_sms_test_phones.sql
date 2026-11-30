-- Test mode for SMS reminders: while this list is not empty, reminders go only to these numbers (E.164).
-- Other visits are left untouched and get their reminder normally once the list is cleared.
ALTER TABLE sms_reminder_settings ADD COLUMN IF NOT EXISTS test_phones text[] NOT NULL DEFAULT '{}';
