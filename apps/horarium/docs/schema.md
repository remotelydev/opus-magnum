# Tables and columns

Generated from `migrations/`, do not edit. After adding a migration:
`TEST_DATABASE_URL=postgres://... pnpm --filter horarium schema:doc` (the database is wiped).
Relations between tables: [database.md](database.md).

- **appointment_payments**: id integer, appointment_id integer, method text, method_label text, amount numeric(10,2), source text, paid_at timestamp with time zone, user_id integer
- **appointment_services**: id integer, appointment_id integer, service_id integer, name text, price numeric(10,2), position smallint
- **appointments**: id integer, site_id text, staff_id integer, patient_id integer, service_id integer, title text, starts_at timestamp with time zone, ends_at timestamp with time zone, status text, source text, notes text, created_by integer, created_at timestamp with time zone, updated_at timestamp with time zone, treatment_notes text, tags text[], overlap_allowed boolean, kind text, deleted_at timestamp with time zone, deleted_by integer, deleted_from_status text, no_sms boolean, sms_hold_until timestamp with time zone, booked_sms_by integer, note_patient_id integer
- **audit_log**: id bigint, at timestamp with time zone, user_id integer, action text, entity text, entity_id text, changes jsonb
- **backup_codes**: id integer, user_id integer, code_hash text, used_at timestamp with time zone
- **bot_requests**: id integer, site_id text, category text, urgent boolean, returning_patient boolean, name text, phone text, preferred text, patient_id integer, appointment_id integer, call_id text, created_at timestamp with time zone, handled_at timestamp with time zone, handled_by integer, outcome text
- **call_checks**: id integer, appointment_id integer, starts_at timestamp with time zone, phone text, call_id text, status text, sent_at timestamp with time zone, replied_at timestamp with time zone, bot_request_id integer, updated_at timestamp with time zone
- **cash_operations**: id integer, site_id text, kind text, amount numeric(10,2), note text, user_id integer, at timestamp with time zone
- **desk_exceptions**: site_id text, day date, opens time without time zone, closes time without time zone, note text
- **desk_hours**: site_id text, weekday smallint, opens time without time zone, closes time without time zone
- **feedback_attachments**: id integer, post_id integer, kind text, name text, content_type text, size integer, data bytea, added_by integer, added_at timestamp with time zone
- **feedback_comments**: id integer, post_id integer, author_id integer, body text, created_at timestamp with time zone
- **feedback_posts**: id integer, kind text, body text, author_id integer, created_at timestamp with time zone, status text, answer text, answered_by integer, answered_at timestamp with time zone
- **import_raw**: source text, entity text, source_id text, data jsonb, imported_at timestamp with time zone
- **import_refs**: source text, entity text, source_id text, entity_id integer
- **intake_submissions**: id integer, device_id integer, site_id text, form_version text, first_name text, last_name text, phone text, birth_date date, answers jsonb, status text, patient_id integer, reviewed_by integer, reviewed_at timestamp with time zone, created_at timestamp with time zone
- **kiosk_devices**: id integer, name text, site_id text, token_hash text, created_by integer, created_at timestamp with time zone, last_seen_at timestamp with time zone, revoked_at timestamp with time zone
- **opening_exceptions**: site_id text, day date, opens time without time zone, closes time without time zone, note text
- **opening_hours**: site_id text, weekday smallint, opens time without time zone, closes time without time zone
- **patient_attachments**: id integer, patient_id integer, kind text, name text, content_type text, size integer, data bytea, description text, added_at timestamp with time zone, added_by integer, thumbnail bytea
- **patient_dental_entries**: id integer, patient_id integer, tooth smallint, surface text, diagnosis text, treatment text, doctor_name text, description text, color text, recorded_at timestamp with time zone, import_data jsonb, kind text, code text, surfaces text[], created_by integer, done_at timestamp with time zone, done_by integer, resolved_at timestamp with time zone, resolved_by integer, removed_at timestamp with time zone, removed_by integer, plan_item_id integer
- **patient_duplicate_dismissals**: low_id integer, high_id integer, dismissed_by integer, dismissed_at timestamp with time zone
- **patient_merges**: id integer, kept_id integer, merged_id integer, merged_by integer, merged_at timestamp with time zone, moved jsonb, changed jsonb, was_archived_at timestamp with time zone, was_archived_by integer, undone_at timestamp with time zone, undone_by integer
- **patient_phone_consultations**: id integer, patient_id integer, called_at timestamp with time zone, staff_id integer, description text, created_by integer, created_at timestamp with time zone, updated_by integer, updated_at timestamp with time zone, removed_at timestamp with time zone, removed_by integer
- **patients**: id integer, first_name text, last_name text, phone text, email text, birth_date date, medical_flags text[], notes text, sms_consent boolean, created_at timestamp with time zone, updated_at timestamp with time zone, description text, gender text, pesel text, card_number text, tax_id text, street text, house_number text, unit_number text, postal_code text, city text, province text, country text, name_day text, patient_groups text[], origin text, referred_by_patient_id integer, email_consent boolean, marketing_consent boolean, import_data jsonb, no_reminders boolean, general_diseases text, medications text, anticoagulants text, allergies text, medical_other text, last_cbct_on date, last_opg_on date, attention text[], attention_note text, archived_at timestamp with time zone, archived_by integer, merged_into_id integer, previous_phones text[]
- **push_keys**: id boolean, public_key text, private_key text, created_at timestamp with time zone
- **push_subscriptions**: id integer, user_id integer, endpoint text, p256dh text, auth text, device text, created_at timestamp with time zone, last_sent_at timestamp with time zone
- **schedules**: id integer, staff_id integer, site_id text, starts_at timestamp with time zone, ends_at timestamp with time zone, kind text
- **schema_migrations**: name text, applied_at timestamp with time zone
- **services**: id integer, category text, name text, description text, duration_minutes integer, price_min numeric(10,2), price_max numeric(10,2), price_note text, show_online boolean, sort_order integer, active boolean, updated_at timestamp with time zone, priced boolean
- **sessions**: token_hash text, user_id integer, expires_at timestamp with time zone, pending boolean
- **sites**: id text, name text, phone text
- **sms_inbox**: id integer, phone text, body text, received_at timestamp with time zone, reminder_id integer, outcome text, handled_by integer, handled_at timestamp with time zone
- **sms_outbox**: id integer, phone text, body text, kind text, sent boolean, reason text, appointment_id integer, patient_id integer, user_id integer, created_at timestamp with time zone, sending boolean, needs_attention boolean, handled_by integer, handled_at timestamp with time zone
- **sms_reminder_settings**: id boolean, enabled boolean, window_start time without time zone, window_end time without time zone, no_reply text, updated_at timestamp with time zone, test_phones text[], remind_at time without time zone, cancel_at time without time zone
- **sms_reminders**: id integer, appointment_id integer, starts_at timestamp with time zone, phone text, status text, reason text, attempts smallint, sent_at timestamp with time zone, replied_at timestamp with time zone, handled_by integer, handled_at timestamp with time zone, created_at timestamp with time zone, updated_at timestamp with time zone
- **sms_texts**: key text, body text, updated_at timestamp with time zone
- **staff**: id integer, name text, kind text, active boolean, sort_order integer, title text, phone text, email text, color text, bot_offers boolean, specialties text, bot_specialist_only boolean
- **staff_commissions**: staff_id integer, rate numeric(5,2), updated_by integer, updated_at timestamp with time zone
- **staff_sites**: staff_id integer, site_id text
- **treatment_plan_contacts**: id integer, plan_id integer, at timestamp with time zone, user_id integer, channel text, outcome text, note text, next_contact_on date
- **treatment_plan_items**: id integer, stage_id integer, position integer, name text, service_id integer, teeth text[], notes text, done_at timestamp with time zone, done_by integer, appointment_id integer
- **treatment_plan_stages**: id integer, plan_id integer, position integer, name text, kind text, break_days integer, break_started_on date, done_at timestamp with time zone, done_by integer
- **treatment_plans**: id integer, patient_id integer, title text, staff_id integer, status text, notes text, status_note text, created_by integer, created_at timestamp with time zone, updated_at timestamp with time zone, closed_at timestamp with time zone
- **trusted_devices**: token_hash text, user_id integer, ip text, created_at timestamp with time zone, expires_at timestamp with time zone
- **users**: id integer, login text, name text, role text, password_hash text, staff_id integer, active boolean, created_at timestamp with time zone, features text[], totp_secret text, totp_pending_secret text, totp_enabled_at timestamp with time zone, totp_last_step bigint, requested_at timestamp with time zone, approved_at timestamp with time zone, approved_by integer, last_login_at timestamp with time zone, must_change_password boolean, feedback_seen_at timestamp with time zone, feedback_read_at timestamp with time zone
- **work_patterns**: id integer, staff_id integer, weekday smallint, site_id text, starts time without time zone, ends time without time zone, every_weeks smallint, valid_from date
