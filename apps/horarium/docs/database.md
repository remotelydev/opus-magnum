# Database schema

Source of truth: `migrations/` (`001_init.sql` onwards). PostgreSQL 16.

```mermaid
erDiagram
    sites ||--o{ staff_sites : "has"
    staff ||--o{ staff_sites : "works at"
    staff ||--o{ schedules : "working hours / absences"
    sites ||--o{ schedules : "at"
    staff ||--o{ appointments : "sees"
    sites ||--o{ appointments : "at"
    patients ||--o{ appointments : "books"
    patients |o--o{ patients : "referred"
    patients ||--o{ patient_dental_entries : "dental diagram"
    patients ||--o{ patient_attachments : "photos and files"
    services ||--o{ appointments : "for"
    users ||--o{ appointments : "created by"
    users ||--o{ sessions : "logged in"
    staff |o--o| users : "login of"
    users ||--o{ audit_log : "did"
    sites ||--o{ opening_hours : "open"
    sites ||--o{ opening_exceptions : "holidays"
    staff ||--o{ work_patterns : "weekly pattern"

    sites {
        text id PK "turek, poddebice"
        text name
    }
    staff {
        serial id PK
        text name
        text kind "person | calendar"
        text title "stanowisko"
        text phone
        text email
        bool active
        int sort_order
    }
    staff_sites {
        int staff_id PK, FK
        text site_id PK, FK
    }
    users {
        serial id PK
        text login UK
        text name
        text role "admin | reception | doctor"
        text password_hash "scrypt"
        int staff_id FK "optional"
        bool active
    }
    sessions {
        text token_hash PK "sha256 of the token"
        int user_id FK
        timestamptz expires_at
    }
    services {
        serial id PK
        text category
        text name
        text description
        int duration_minutes
        numeric price_min
        numeric price_max
        text price_note
        bool show_online "on the website"
        int sort_order
        bool active
    }
    patients {
        serial id PK
        text first_name
        text last_name
        text phone "E.164"
        text email
        date birth_date
        text_array medical_flags
        text notes
        bool sms_consent
        bool no_reminders "Brak przypomnienia"
        text description "Notatka o pacjencie (Opis w Versum)"
        text gender "female | male"
        text pesel
        text card_number
        text tax_id "NIP"
        text street
        text house_number
        text unit_number
        text postal_code
        text city
        text province
        text country "ISO 3166-1, e.g. PL"
        text name_day "MM-DD"
        text_array patient_groups
        text origin
        int referred_by_patient_id FK
        bool email_consent
        bool marketing_consent
        jsonb import_data "source record"
    }
    schedules {
        serial id PK
        int staff_id FK
        text site_id FK
        timestamptz starts_at
        timestamptz ends_at
        text kind "work | absence"
    }
    appointments {
        serial id PK
        text site_id FK
        int staff_id FK
        int patient_id FK "null = block"
        int service_id FK "null = off price list"
        text title
        timestamptz starts_at
        timestamptz ends_at
        text status "booked | confirmed | arrived | cancelled | no_show | done | deleted"
        text source "desk | bot | import"
        text notes
        bool no_sms "Nie wysyłaj SMS o tej wizycie"
        int created_by FK
    }
    audit_log {
        bigserial id PK
        timestamptz at
        int user_id FK
        text action
        text entity
        text entity_id
        jsonb changes
    }
    opening_hours {
        text site_id PK, FK
        smallint weekday PK "1 = Monday ... 7 = Sunday"
        time opens "clinic time"
        time closes
    }
    opening_exceptions {
        text site_id PK, FK
        date day PK
        time opens "null = closed"
        time closes
        text note
    }
    work_patterns {
        serial id PK
        int staff_id FK
        smallint weekday
        text site_id FK
        time starts
        time ends
    }
    patient_dental_entries {
        serial id PK
        int patient_id FK
        smallint tooth "FDI, e.g. 16"
        text surface "Versum code, e.g. 16kor, 26P1"
        text diagnosis
        text treatment
        text doctor_name
        text description
        text color
        timestamptz recorded_at
        jsonb import_data
        text kind "pathology | existing | planned; null = Versum"
        text code "see src/dental-chart.ts"
        text_arr surfaces "M O D B L; empty = whole tooth"
        timestamptz done_at
        timestamptz resolved_at
        timestamptz removed_at
        int plan_item_id
    }
    patient_attachments {
        serial id PK
        int patient_id FK
        text kind "photo | file"
        text name
        text content_type
        int size
        bytea data
        bytea thumbnail "small JPEG for the card; null = none"
        text description
        timestamptz added_at
    }
    import_refs {
        text source PK
        text entity PK
        text source_id PK
        int entity_id
    }
```

Rules the database enforces:
- `appointments_no_overlap`: one staff member cannot have two live appointments at once (cancelled and no-show do not count).
- `price_max >= price_min`, `ends_at > starts_at`, durations above zero.
- Opening hours and work patterns are clinic-local times (Europe/Warsaw); a weekday without an `opening_hours` row is closed.
- `work_patterns` is the template; `schedules` holds the actual blocks the calendar shows. Generating from the pattern rewrites only `work` blocks, never absences.
- `import_refs` is used only by a one-off data import, so it can run again without duplicates. The app never reads it; it can be dropped after the move. Versum patients are `('versum', 'patient', <Versum customer id>)`, dental entries `('versum', 'dental_entry', <id>)`, photos and files `('versum', 'attachment', <asset id>)`.
- `patients.import_data` keeps the whole Versum record of an imported card; the app only reports that the card came from Versum.
- `patient_attachments.data` holds the file itself, so a database backup holds everything. Opening one is logged (`patient.attachment_view`); only images and PDFs open in the browser, anything else downloads. `thumbnail` is a small JPEG made by the browser at upload (null for Versum photos, older ones, GIFs and small ones: the card shows the original); it never replaces `data`.
- Treatment plans ("Plan leczenia", migration `024_treatment_plans.sql`): `treatment_plans` (one per plan, `status` active/completed/cancelled) → `treatment_plan_stages` (in `position` order; `kind = 'break'` is a planned therapeutic pause with `break_days` and an optional `break_started_on`) → `treatment_plan_items` (procedures, `teeth` as FDI numbers, `done_at`, optional `appointment_id` of the visit where it was done). `treatment_plan_contacts` records reception's calls and reminder texts, with `next_contact_on` to try again. Where a plan stands (stalled, on break, booked…) is worked out on read in `src/treatment-plans.ts`, not stored.
- `patient_merges` records each "Scal karty": the ids of the rows that moved from `merged_id` to `kept_id` per table (`moved`) and the kept card's columns before and after (`changed`), so an undo puts back exactly that. A merged card keeps its row with `merged_into_id` set and `archived_at` filled; the app opens the kept card instead. `patients.previous_phones` holds the numbers of merged cards, found by the patient list's search. `patient_duplicate_dismissals` are pairs marked "To różne osoby" in "Do scalenia".
