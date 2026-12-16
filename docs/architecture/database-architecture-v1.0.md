# SmartTask Database Architecture v1.0 Specification

- **Document Version:** `1.0`
- **Status:** Ready for Final Review and Sign-Off *(Design / Documentation Only — SQL Not Yet Executed or Tested)*
- **Target Database Engine:** MySQL `8.0.46` (`InnoDB`, `utf8mb4`, `utf8mb4_unicode_ci`)
- **Backend Persistence Stack:** `mysql2` (`^3.24.6`) + `knex` (`^3.3.0`)
- **Authoritative Diagrams:** [00-smarttask-erd-v1.mmd](file:///c:/Users/USER/OneDrive/Finalproject/docs/diagrams/database-architecture-v1/00-smarttask-erd-v1.mmd), [00-smarttask-erd-v1.svg](file:///c:/Users/USER/OneDrive/Finalproject/docs/diagrams/database-architecture-v1/00-smarttask-erd-v1.svg), and workflow sequences `01`–`11` under `docs/diagrams/database-architecture-v1/`

---

## Change History

| Version | Date | Summary of Approved Changes |
| :--- | :--- | :--- |
| `v1.0-draft-1` | 2026-11-28 | Initial 25-table relational design, `mysql2` + Knex selection, episode-based Co-Leader delegations (`active_delegation_key`), explicit member-removal handover, archived-prerequisite handling, encrypted `email_outbox`. |
| `v1.0-draft-2` | 2026-11-28 | Removed redundant `tasks.current_assignee_id`, `projects.project_leader_user_id`, `urgent` priority, and `task_edit` request type; added `task_assignments.task_scope_type`, `task_audit_logs.task_request_id`, `email_outbox.team_ownership_transfer_id`, `project_memberships.active_project_leader_key`, and external-only `user_auth_identities` (`users.password_hash` as sole local credential store). |
| `v1.0-draft-3` | 2026-11-28 | Applied **Proposed Option A** (`task_assignments.task_scope_type` aligned to `ENUM('solo','team','project')` with `CHECK (task_scope_type IN ('team','project'))`) and **MySQL 8.0 Error 3823 adjustments** (omitted explicit `ON DELETE` / `ON UPDATE` action clauses on FK child columns that also appear in `CHECK` constraints). |
| `v1.0` | 2026-11-28 | Incorporated approved **Task Deletion** soft-archival (`is_archived = 1`), **Co-Leader** `workload_redistribution` request-approval scope, standardized `pk_`/`fk_`/`uq_`/`chk_`/`idx_` constraint naming across Markdown and DDL, and reclassified Section 7 runtime configuration notes. |
| `v1.0-consolidated` | 2026-11-30 | Applied Phase 3 consolidation: `task_requests.requester_reason TEXT NOT NULL` + `chk_tr_requester_reason_valid` + `idx_task_requests_task_type_status`; `notifications.idempotency_key VARCHAR(128) NOT NULL` + `uq_notifications_recipient_idempotency` + `chk_notifications_read_state`; `chk_tasks_archive_consistency` + `fk_tasks_archived_by` Error `3823` update (`16` FKs across `7` tables); archival pending-request cancellation; authorized idempotent no-ops; effective-timezone overdue rule; `400`–`500` incl. `422` mappings; append-only vs. lifecycle/operational table scope; `smarttask_dev` isolation. |

---

## 1. Overview, Scope, Conventions, and MySQL 8.0.46 Compatibility

### 1.1 Scope
This document specifies the canonical 25-table relational database schema for SmartTask v1.0 across:
1. Identity, Local & Google OIDC Authentication, Sessions, and Encrypted Transactional Email Outbox (`4 + 1` tables)
2. Solo Workspaces, Teams, Ownership Transfers, Membership History, Co-Leader Delegation Episodes, and Invitations (`8` tables)
3. Projects and Project Membership History (`3` tables)
4. Tasks, Collaborative Task Assignments, Dependencies, Completion Events, and Reopen Events (`5` tables)
5. Task Requests, Approval Decisions, Task & Request Audit Logs, and Notifications (`4` tables)

*(This specification does not create migrations or connect to MySQL; live DDL execution is strictly isolated to `smarttask_dev` — never touching pre-existing local databases such as `campusdw`, `learning_platform_db`, `sakila`, or `scott-balubal` — and requires separate Product Owner authorization.)*

### 1.2 Global Database Conventions
- **Storage Engine & Charset:** Every table uses `ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`.
- **Primary Keys:** Surrogate `BIGINT UNSIGNED NOT NULL AUTO_INCREMENT` (`id`) on every table. Parent and child FK columns match signedness (`BIGINT UNSIGNED`) uniformly.
- **Timestamps:** Stored in UTC using `DATETIME(3)` (`DEFAULT CURRENT_TIMESTAMP(3)`), aligned with `mysql2` / Knex connection `timezone: 'Z'`.
- **Single-Active Uniqueness Pattern:** Implemented via MySQL 8 `GENERATED ALWAYS AS (IF(...)) STORED` nullable columns backed by `UNIQUE KEY` constraints (leveraging SQL `UNIQUE` allowance for multiple `NULL` rows so historical inactive/revoked/removed rows coexist cleanly).
- **History Preservation:** Audit, completion, reopen, membership event, delegation event, request, approval, and assignment tables preserve historical rows rather than deleting records or cascade-wiping work history.

### 1.3 MySQL 8.0.46 Compatibility Rules
1. **`CHECK` Constraints (`>= 8.0.16`):** Natively parsed and enforced by InnoDB in MySQL `8.0.46`.
2. **Stored Generated Columns + `UNIQUE` Indexes:** Supported in MySQL `8.0.46`. Stored generated columns are never declared as targets of `ON UPDATE CASCADE`, `ON DELETE SET NULL`, or `ON UPDATE SET NULL` FK actions.
3. **`FOR UPDATE SKIP LOCKED`:** Supported in MySQL `8.0.46` for concurrent `email_outbox` batch claiming.
4. **Option A Composite FK `ENUM` Alignment (`Error 3780` Resolution):**
   - In InnoDB, FK column pairs must match exact data type definitions. `tasks.scope_type` (`ENUM('solo','team','project')`) and `task_assignments.task_scope_type` cannot use mismatched `ENUM` lists (`ENUM('team','project')` vs. `ENUM('solo','team','project')`).
   - **Approved Fix (Option A):** Both `tasks.scope_type` and `task_assignments.task_scope_type` use `ENUM('solo','team','project') NOT NULL` (`utf8mb4` / `utf8mb4_unicode_ci`), and `task_assignments` adds `CHECK (task_scope_type IN ('team','project'))` to reject `'solo'`.
5. **MySQL Error `3823` (`ER_CHECK_CONSTRAINT_CLAUSE_USING_FK_REFER_ACTION_COLUMN`) Adjustments:**
   - MySQL `8.0.16+` (including `8.0.46`) forbids declaring explicit `ON DELETE` or `ON UPDATE` referential-action clauses (including explicit `ON DELETE RESTRICT`) on a child FK column that is referenced in a table `CHECK` constraint.
   - **Approved Adjustment:** On all **16 FK definitions across 7 tables** whose child columns appear in a `CHECK` constraint (Section 3), explicit `ON DELETE` / `ON UPDATE` clauses are omitted. Under InnoDB, omitting `ON DELETE` / `ON UPDATE` defaults to `NO ACTION`, which behaves identically to `RESTRICT` in MySQL (since MySQL checks FKs immediately rather than deferring) while avoiding Error `3823`.
   - All unaffected FKs preserve their approved explicit referential actions (`ON DELETE RESTRICT`, `ON DELETE CASCADE`, or `ON DELETE SET NULL`).
   - **Standardized Constraint & Index Naming Convention:** Every primary key, foreign key, unique constraint, check constraint, and secondary index in Section 2 and future Knex migrations uses exact, deterministic names following `pk_` (Primary Key), `fk_` (Foreign Key), `uq_` (Unique Constraint), `chk_` (Check Constraint), and `idx_` (Secondary Index).

---

## 2. Complete Column-by-Column Specifications & DDL (25 Tables)

### Group A — Identity, Authentication, and Sessions

#### 1. `users`
Stores SmartTask user accounts and local credential hashes (sole local authentication store).

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_users` | User primary key |
| `email` | `VARCHAR(255)` | NO | — | `UK uq_users_email` | Normalized lowercase email |
| `username` | `VARCHAR(64)` | NO | — | `UK uq_users_username` | Unique handle |
| `display_name` | `VARCHAR(120)` | NO | — | — | Display name |
| `password_hash` | `VARCHAR(255)` | YES | `NULL` | — | Sole local credential store (`NULL` for Google-only users) |
| `account_role` | `ENUM('system_admin','standard_user')` | NO | `'standard_user'` | — | Platform account role |
| `account_status` | `ENUM('pending_verification','active','suspended','disabled')` | NO | `'pending_verification'` | `IDX idx_users_status` | Account lifecycle state |
| `email_verified` | `TINYINT(1)` | NO | `0` | `CHK chk_users_email_verified` | Email verification flag (`0` or `1`) |
| `email_verified_at` | `DATETIME(3)` | YES | `NULL` | — | Verification timestamp (UTC) |
| `timezone` | `VARCHAR(64)` | NO | `'UTC'` | — | User IANA timezone |
| `created_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | — | Creation timestamp |
| `updated_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)` | — | Last update timestamp |

```sql
CREATE TABLE users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  email VARCHAR(255) NOT NULL,
  username VARCHAR(64) NOT NULL,
  display_name VARCHAR(120) NOT NULL,
  password_hash VARCHAR(255) NULL,
  account_role ENUM('system_admin', 'standard_user') NOT NULL DEFAULT 'standard_user',
  account_status ENUM('pending_verification', 'active', 'suspended', 'disabled') NOT NULL DEFAULT 'pending_verification',
  email_verified TINYINT(1) NOT NULL DEFAULT 0,
  email_verified_at DATETIME(3) NULL,
  timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT pk_users PRIMARY KEY (id),
  CONSTRAINT uq_users_email UNIQUE (email),
  CONSTRAINT uq_users_username UNIQUE (username),
  CONSTRAINT chk_users_email_verified CHECK (email_verified IN (0, 1)),
  INDEX idx_users_status (account_status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

#### 2. `user_auth_identities`
External federated OIDC identities only (no local duplicate rows; no automatic email merging).

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_user_auth_identities` | Identity record key |
| `user_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_user_auth_identities_user -> users(id) ON DELETE CASCADE`, `UK uq_identity_user_provider` | Linked user account |
| `provider` | `ENUM('google')` | NO | — | `UK uq_identity_provider_sub`, `UK uq_identity_user_provider` | External OIDC provider |
| `provider_subject` | `VARCHAR(255)` | NO | — | `UK uq_identity_provider_sub` | Immutable OIDC `sub` |
| `provider_email` | `VARCHAR(255)` | NO | — | — | Verified email from provider |
| `linked_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | — | Explicit link timestamp |
| `last_login_at` | `DATETIME(3)` | YES | `NULL` | — | Last external login timestamp |

```sql
CREATE TABLE user_auth_identities (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  provider ENUM('google') NOT NULL,
  provider_subject VARCHAR(255) NOT NULL,
  provider_email VARCHAR(255) NOT NULL,
  linked_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_login_at DATETIME(3) NULL,
  CONSTRAINT pk_user_auth_identities PRIMARY KEY (id),
  CONSTRAINT uq_identity_provider_sub UNIQUE (provider, provider_subject),
  CONSTRAINT uq_identity_user_provider UNIQUE (user_id, provider),
  CONSTRAINT fk_user_auth_identities_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

#### 3. `sessions`
Opaque hashed HTTP-only cookie sessions.

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_sessions` | Session ID |
| `user_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_sessions_user -> users(id) ON DELETE CASCADE`, `IDX idx_sessions_user_active` | Session owner |
| `token_hash` | `CHAR(64)` | NO | — | `UK uq_sessions_token_hash` | SHA-256 session token digest |
| `ip_address` | `VARCHAR(45)` | YES | `NULL` | — | Client IPv4/IPv6 address |
| `user_agent` | `VARCHAR(512)` | YES | `NULL` | — | Client User-Agent |
| `expires_at` | `DATETIME(3)` | NO | — | `IDX idx_sessions_user_active` | Session expiration |
| `revoked_at` | `DATETIME(3)` | YES | `NULL` | `IDX idx_sessions_user_active` | Explicit logout/revocation |
| `created_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | — | Session creation timestamp |

```sql
CREATE TABLE sessions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  token_hash CHAR(64) NOT NULL,
  ip_address VARCHAR(45) NULL,
  user_agent VARCHAR(512) NULL,
  expires_at DATETIME(3) NOT NULL,
  revoked_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT pk_sessions PRIMARY KEY (id),
  CONSTRAINT uq_sessions_token_hash UNIQUE (token_hash),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE CASCADE,
  INDEX idx_sessions_user_active (user_id, revoked_at, expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

#### 4. `auth_tokens`
Single-use hashed tokens for email verification and password reset.

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_auth_tokens` | Token record ID |
| `user_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_auth_tokens_user -> users(id) ON DELETE CASCADE`, `IDX idx_auth_tokens_user_type` | Target user |
| `token_type` | `ENUM('email_verify','password_reset')` | NO | — | `IDX idx_auth_tokens_user_type` | Token purpose |
| `token_hash` | `CHAR(64)` | NO | — | `UK uq_auth_tokens_hash` | SHA-256 token digest |
| `expires_at` | `DATETIME(3)` | NO | — | `IDX idx_auth_tokens_user_type` | Expiration timestamp |
| `consumed_at` | `DATETIME(3)` | YES | `NULL` | — | Single-use consumption timestamp |
| `invalidated_at` | `DATETIME(3)` | YES | `NULL` | — | Superseded/revoked timestamp |
| `created_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | — | Token creation timestamp |

```sql
CREATE TABLE auth_tokens (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  token_type ENUM('email_verify', 'password_reset') NOT NULL,
  token_hash CHAR(64) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  consumed_at DATETIME(3) NULL,
  invalidated_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT pk_auth_tokens PRIMARY KEY (id),
  CONSTRAINT uq_auth_tokens_hash UNIQUE (token_hash),
  CONSTRAINT fk_auth_tokens_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE CASCADE,
  INDEX idx_auth_tokens_user_type (user_id, token_type, expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

---

### Group B — Workspaces, Teams, Ownership Transfers, Delegations, Invitations, and Outbox

#### 5. `solo_workspaces`
One personal workspace per user; serves as authoritative ownership source for Solo tasks.

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_solo_workspaces` | Workspace ID |
| `owner_user_id` | `BIGINT UNSIGNED` | NO | — | `UK uq_solo_workspace_owner`, `FK fk_solo_workspaces_owner -> users(id) ON DELETE RESTRICT` | Strictly 1:1 with user |
| `name` | `VARCHAR(120)` | NO | `'Personal Workspace'` | — | Workspace display name |
| `timezone` | `VARCHAR(64)` | NO | `'UTC'` | — | Workspace timezone |
| `created_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | — | Creation timestamp |
| `updated_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)` | — | Last update timestamp |

```sql
CREATE TABLE solo_workspaces (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  owner_user_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(120) NOT NULL DEFAULT 'Personal Workspace',
  timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT pk_solo_workspaces PRIMARY KEY (id),
  CONSTRAINT uq_solo_workspace_owner UNIQUE (owner_user_id),
  CONSTRAINT fk_solo_workspaces_owner FOREIGN KEY (owner_user_id)
    REFERENCES users (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

#### 6. `teams`
Team entities, authoritative parent timezone for Projects (`COALESCE(projects.timezone, teams.timezone)`), and current owner pointer.

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_teams` | Team ID |
| `name` | `VARCHAR(150)` | NO | — | — | Team name |
| `slug` | `VARCHAR(160)` | NO | — | `UK uq_teams_slug` | Unique URL slug |
| `owner_user_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_teams_owner -> users(id) ON DELETE RESTRICT`, `IDX idx_teams_owner` | Current team owner |
| `timezone` | `VARCHAR(64)` | NO | `'UTC'` | — | Default team timezone |
| `status` | `ENUM('active','archived')` | NO | `'active'` | `IDX idx_teams_status` | Team lifecycle state |
| `created_by` | `BIGINT UNSIGNED` | NO | — | `FK fk_teams_created_by -> users(id) ON DELETE RESTRICT` | Creator user |
| `created_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | — | Creation timestamp |
| `updated_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)` | — | Last update timestamp |
| `archived_at` | `DATETIME(3)` | YES | `NULL` | — | Archival timestamp |

```sql
CREATE TABLE teams (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(150) NOT NULL,
  slug VARCHAR(160) NOT NULL,
  owner_user_id BIGINT UNSIGNED NOT NULL,
  timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
  status ENUM('active', 'archived') NOT NULL DEFAULT 'active',
  created_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  archived_at DATETIME(3) NULL,
  CONSTRAINT pk_teams PRIMARY KEY (id),
  CONSTRAINT uq_teams_slug UNIQUE (slug),
  CONSTRAINT fk_teams_owner FOREIGN KEY (owner_user_id)
    REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT fk_teams_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE RESTRICT,
  INDEX idx_teams_owner (owner_user_id),
  INDEX idx_teams_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

#### 7. `team_ownership_transfers`
Tracks pending, accepted, declined, cancelled, and expired team ownership transfers.
*(Error 3823 Adjustment: `from_owner_user_id` and `to_owner_user_id` appear in `CHECK (from_owner_user_id <> to_owner_user_id)`, so their FK definitions omit explicit `ON DELETE` clauses and use InnoDB default `NO ACTION`/`RESTRICT`.)*

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_team_ownership_transfers` | Transfer request ID |
| `team_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_team_transfers_team -> teams(id) ON DELETE RESTRICT`, `IDX idx_team_transfers_team_time` | Target team |
| `from_owner_user_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_team_transfers_from_owner -> users(id)` *(default RESTRICT)*, `CHK chk_team_transfers_distinct_owners` | Outgoing owner |
| `to_owner_user_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_team_transfers_to_owner -> users(id)` *(default RESTRICT)*, `CHK chk_team_transfers_distinct_owners` | Incoming nominee |
| `initiated_by` | `BIGINT UNSIGNED` | NO | — | `FK fk_team_transfers_initiated_by -> users(id) ON DELETE RESTRICT` | Initiator |
| `status` | `ENUM('pending','accepted','declined','cancelled','expired')` | NO | `'pending'` | — | Transfer state |
| `active_pending_team_id` | `BIGINT UNSIGNED` *(Generated)* | YES | `STORED` | `UK uq_team_pending_ownership_transfer` | `IF(status = 'pending', team_id, NULL)` (max 1 pending per team) |
| `transfer_reason` | `VARCHAR(500)` | YES | `NULL` | — | Optional reason |
| `expires_at` | `DATETIME(3)` | NO | — | — | Transfer expiration |
| `responded_at` | `DATETIME(3)` | YES | `NULL` | — | Response timestamp |
| `responded_by` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_team_transfers_responded_by -> users(id) ON DELETE RESTRICT` | Responding user |
| `created_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | `IDX idx_team_transfers_team_time` | Initiation timestamp |

```sql
CREATE TABLE team_ownership_transfers (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  team_id BIGINT UNSIGNED NOT NULL,
  from_owner_user_id BIGINT UNSIGNED NOT NULL,
  to_owner_user_id BIGINT UNSIGNED NOT NULL,
  initiated_by BIGINT UNSIGNED NOT NULL,
  status ENUM('pending', 'accepted', 'declined', 'cancelled', 'expired') NOT NULL DEFAULT 'pending',
  active_pending_team_id BIGINT UNSIGNED GENERATED ALWAYS AS (
    IF(status = 'pending', team_id, NULL)
  ) STORED,
  transfer_reason VARCHAR(500) NULL,
  expires_at DATETIME(3) NOT NULL,
  responded_at DATETIME(3) NULL,
  responded_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT pk_team_ownership_transfers PRIMARY KEY (id),
  CONSTRAINT uq_team_pending_ownership_transfer UNIQUE (active_pending_team_id),
  CONSTRAINT chk_team_transfers_distinct_owners CHECK (from_owner_user_id <> to_owner_user_id),
  CONSTRAINT fk_team_transfers_team FOREIGN KEY (team_id)
    REFERENCES teams (id) ON DELETE RESTRICT,
  CONSTRAINT fk_team_transfers_from_owner FOREIGN KEY (from_owner_user_id)
    REFERENCES users (id),
  CONSTRAINT fk_team_transfers_to_owner FOREIGN KEY (to_owner_user_id)
    REFERENCES users (id),
  CONSTRAINT fk_team_transfers_initiated_by FOREIGN KEY (initiated_by)
    REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT fk_team_transfers_responded_by FOREIGN KEY (responded_by)
    REFERENCES users (id) ON DELETE RESTRICT,
  INDEX idx_team_transfers_team_time (team_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

#### 8. `team_memberships`
Active and historical team membership episodes; exposes composite `(id, team_id, user_id)` for `project_memberships` integrity.

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_team_memberships`, `UK uq_tm_id_team_user` | Membership episode ID |
| `team_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_tm_team -> teams(id) ON DELETE RESTRICT`, `UK uq_tm_id_team_user`, `IDX idx_tm_team_status` | Team reference |
| `user_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_tm_user -> users(id) ON DELETE RESTRICT`, `UK uq_tm_id_team_user`, `IDX idx_tm_user_status` | Member user |
| `team_role` | `ENUM('team_leader','team_member')` | NO | — | `IDX idx_tm_team_status` | Team role |
| `status` | `ENUM('active','removed','left')` | NO | `'active'` | `CHK chk_tm_status_removed_at`, `IDX idx_tm_team_status`, `IDX idx_tm_user_status` | Membership state |
| `active_membership_key` | `VARCHAR(64)` *(Generated)* | YES | `STORED` | `UK uq_tm_active_key` | `IF(status = 'active', CONCAT(team_id, ':', user_id), NULL)` |
| `added_by` | `BIGINT UNSIGNED` | NO | — | `FK fk_tm_added_by -> users(id) ON DELETE RESTRICT` | Inviter/adder |
| `joined_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | — | Join timestamp |
| `removed_at` | `DATETIME(3)` | YES | `NULL` | `CHK chk_tm_status_removed_at` | Removal/departure timestamp |
| `removed_by` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_tm_removed_by -> users(id) ON DELETE RESTRICT` | Removing actor |
| `removal_reason` | `VARCHAR(500)` | YES | `NULL` | — | Reason for removal/departure |
| `updated_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)` | — | Last update timestamp |

```sql
CREATE TABLE team_memberships (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  team_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  team_role ENUM('team_leader', 'team_member') NOT NULL,
  status ENUM('active', 'removed', 'left') NOT NULL DEFAULT 'active',
  active_membership_key VARCHAR(64) GENERATED ALWAYS AS (
    IF(status = 'active', CONCAT(team_id, ':', user_id), NULL)
  ) STORED,
  added_by BIGINT UNSIGNED NOT NULL,
  joined_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  removed_at DATETIME(3) NULL,
  removed_by BIGINT UNSIGNED NULL,
  removal_reason VARCHAR(500) NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT pk_team_memberships PRIMARY KEY (id),
  CONSTRAINT uq_tm_active_key UNIQUE (active_membership_key),
  CONSTRAINT uq_tm_id_team_user UNIQUE (id, team_id, user_id),
  CONSTRAINT chk_tm_status_removed_at CHECK (
    (status = 'active' AND removed_at IS NULL)
    OR (status IN ('removed', 'left') AND removed_at IS NOT NULL)
  ),
  CONSTRAINT fk_tm_team FOREIGN KEY (team_id)
    REFERENCES teams (id) ON DELETE RESTRICT,
  CONSTRAINT fk_tm_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT fk_tm_added_by FOREIGN KEY (added_by)
    REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT fk_tm_removed_by FOREIGN KEY (removed_by)
    REFERENCES users (id) ON DELETE RESTRICT,
  INDEX idx_tm_team_status (team_id, status, team_role),
  INDEX idx_tm_user_status (user_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

#### 9. `team_membership_events`
Append-only audit log of team membership lifecycle events.

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_team_membership_events` | Event ID |
| `team_membership_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_tm_events_membership -> team_memberships(id) ON DELETE RESTRICT`, `IDX idx_tm_events_membership_time` | Membership episode |
| `team_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_tm_events_team -> teams(id) ON DELETE RESTRICT`, `IDX idx_tm_events_team_time` | Team |
| `user_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_tm_events_user -> users(id) ON DELETE RESTRICT` | Affected user |
| `event_type` | `ENUM('added','role_changed','removed','left','rejoined')` | NO | — | — | Event type |
| `previous_role` | `ENUM('team_leader','team_member')` | YES | `NULL` | — | Prior role |
| `new_role` | `ENUM('team_leader','team_member')` | YES | `NULL` | — | Resulting role |
| `previous_status` | `ENUM('active','removed','left')` | YES | `NULL` | — | Prior status |
| `new_status` | `ENUM('active','removed','left')` | YES | `NULL` | — | Resulting status |
| `actor_user_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_tm_events_actor -> users(id) ON DELETE RESTRICT` | Acting user |
| `reason` | `VARCHAR(500)` | YES | `NULL` | — | Optional reason |
| `created_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | `IDX idx_tm_events_membership_time`, `IDX idx_tm_events_team_time` | Event timestamp |

```sql
CREATE TABLE team_membership_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  team_membership_id BIGINT UNSIGNED NOT NULL,
  team_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  event_type ENUM('added', 'role_changed', 'removed', 'left', 'rejoined') NOT NULL,
  previous_role ENUM('team_leader', 'team_member') NULL,
  new_role ENUM('team_leader', 'team_member') NULL,
  previous_status ENUM('active', 'removed', 'left') NULL,
  new_status ENUM('active', 'removed', 'left') NULL,
  actor_user_id BIGINT UNSIGNED NOT NULL,
  reason VARCHAR(500) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT pk_team_membership_events PRIMARY KEY (id),
  CONSTRAINT fk_tm_events_membership FOREIGN KEY (team_membership_id)
    REFERENCES team_memberships (id) ON DELETE RESTRICT,
  CONSTRAINT fk_tm_events_team FOREIGN KEY (team_id)
    REFERENCES teams (id) ON DELETE RESTRICT,
  CONSTRAINT fk_tm_events_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT fk_tm_events_actor FOREIGN KEY (actor_user_id)
    REFERENCES users (id) ON DELETE RESTRICT,
  INDEX idx_tm_events_membership_time (team_membership_id, created_at),
  INDEX idx_tm_events_team_time (team_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

#### 10. `co_leader_delegations`
Episode-based Co-Leader delegation grants supporting multiple historical grant/revoke/regrant cycles with at most one active grant per `(team_membership_id, category)`.
*(Error 3823 Adjustment: `revoked_by` appears in `chk_co_leader_delegations_state`, so `fk_co_leader_delegations_revoked_by` omits explicit `ON DELETE` and defaults to `NO ACTION`/`RESTRICT`.)*

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_co_leader_delegations` | Grant episode ID |
| `team_membership_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_co_leader_delegations_tm -> team_memberships(id) ON DELETE RESTRICT`, `IDX idx_co_leader_delegations_lookup` | Target team membership |
| `category` | `ENUM('task_creation','deadline_priority_change','task_deletion','workload_redistribution')` | NO | — | `IDX idx_co_leader_delegations_lookup` | Delegated category |
| `status` | `ENUM('active','revoked')` | NO | `'active'` | `CHK chk_co_leader_delegations_state`, `IDX idx_co_leader_delegations_lookup` | Episode state |
| `active_delegation_key` | `VARCHAR(80)` *(Generated)* | YES | `STORED` | `UK uq_co_leader_active_delegation` | `IF(status = 'active', CONCAT(team_membership_id, ':', category), NULL)` |
| `granted_by` | `BIGINT UNSIGNED` | NO | — | `FK fk_co_leader_delegations_granted_by -> users(id) ON DELETE RESTRICT` | Granting Team Leader |
| `granted_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | — | Grant timestamp |
| `revoked_by` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_co_leader_delegations_revoked_by -> users(id)` *(default RESTRICT)*, `CHK chk_co_leader_delegations_state` | Revoking actor |
| `revoked_at` | `DATETIME(3)` | YES | `NULL` | `CHK chk_co_leader_delegations_state` | Revocation timestamp |
| `revoke_reason` | `VARCHAR(500)` | YES | `NULL` | — | Revocation reason |

```sql
CREATE TABLE co_leader_delegations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  team_membership_id BIGINT UNSIGNED NOT NULL,
  category ENUM('task_creation', 'deadline_priority_change', 'task_deletion', 'workload_redistribution') NOT NULL,
  status ENUM('active', 'revoked') NOT NULL DEFAULT 'active',
  active_delegation_key VARCHAR(80) GENERATED ALWAYS AS (
    IF(status = 'active', CONCAT(team_membership_id, ':', category), NULL)
  ) STORED,
  granted_by BIGINT UNSIGNED NOT NULL,
  granted_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  revoked_by BIGINT UNSIGNED NULL,
  revoked_at DATETIME(3) NULL,
  revoke_reason VARCHAR(500) NULL,
  CONSTRAINT pk_co_leader_delegations PRIMARY KEY (id),
  CONSTRAINT uq_co_leader_active_delegation UNIQUE (active_delegation_key),
  CONSTRAINT chk_co_leader_delegations_state CHECK (
    (status = 'active' AND revoked_at IS NULL AND revoked_by IS NULL)
    OR (status = 'revoked' AND revoked_at IS NOT NULL AND revoked_by IS NOT NULL)
  ),
  CONSTRAINT fk_co_leader_delegations_tm FOREIGN KEY (team_membership_id)
    REFERENCES team_memberships (id) ON DELETE RESTRICT,
  CONSTRAINT fk_co_leader_delegations_granted_by FOREIGN KEY (granted_by)
    REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT fk_co_leader_delegations_revoked_by FOREIGN KEY (revoked_by)
    REFERENCES users (id),
  INDEX idx_co_leader_delegations_lookup (team_membership_id, category, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

#### 11. `co_leader_delegation_events`
Append-only ledger of every delegation grant and revocation event.

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_co_leader_delegation_events` | Event ID |
| `co_leader_delegation_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_co_leader_del_events_delegation -> co_leader_delegations(id) ON DELETE RESTRICT`, `IDX idx_co_leader_del_events_del_time` | Episode row |
| `team_membership_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_co_leader_del_events_tm -> team_memberships(id) ON DELETE RESTRICT` | Membership row |
| `team_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_co_leader_del_events_team -> teams(id) ON DELETE RESTRICT`, `IDX idx_co_leader_del_events_team_time` | Team |
| `user_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_co_leader_del_events_user -> users(id) ON DELETE RESTRICT` | Co-Leader user |
| `category` | `ENUM('task_creation','deadline_priority_change','task_deletion','workload_redistribution')` | NO | — | — | Delegated category |
| `event_type` | `ENUM('granted','revoked')` | NO | — | — | Event action |
| `actor_user_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_co_leader_del_events_actor -> users(id) ON DELETE RESTRICT` | Acting user |
| `reason` | `VARCHAR(500)` | YES | `NULL` | — | Optional reason |
| `created_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | `IDX idx_co_leader_del_events_del_time`, `IDX idx_co_leader_del_events_team_time` | Event timestamp |

```sql
CREATE TABLE co_leader_delegation_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  co_leader_delegation_id BIGINT UNSIGNED NOT NULL,
  team_membership_id BIGINT UNSIGNED NOT NULL,
  team_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  category ENUM('task_creation', 'deadline_priority_change', 'task_deletion', 'workload_redistribution') NOT NULL,
  event_type ENUM('granted', 'revoked') NOT NULL,
  actor_user_id BIGINT UNSIGNED NOT NULL,
  reason VARCHAR(500) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT pk_co_leader_delegation_events PRIMARY KEY (id),
  CONSTRAINT fk_co_leader_del_events_delegation FOREIGN KEY (co_leader_delegation_id)
    REFERENCES co_leader_delegations (id) ON DELETE RESTRICT,
  CONSTRAINT fk_co_leader_del_events_tm FOREIGN KEY (team_membership_id)
    REFERENCES team_memberships (id) ON DELETE RESTRICT,
  CONSTRAINT fk_co_leader_del_events_team FOREIGN KEY (team_id)
    REFERENCES teams (id) ON DELETE RESTRICT,
  CONSTRAINT fk_co_leader_del_events_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT fk_co_leader_del_events_actor FOREIGN KEY (actor_user_id)
    REFERENCES users (id) ON DELETE RESTRICT,
  INDEX idx_co_leader_del_events_del_time (co_leader_delegation_id, created_at),
  INDEX idx_co_leader_del_events_team_time (team_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

#### 12. `team_invitations`
Pending and historical email-based team invitations (at most 1 pending invitation per `(team_id, LOWER(invitee_email))`).

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_team_invitations` | Invitation ID |
| `team_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_team_invitations_team -> teams(id) ON DELETE RESTRICT` | Target team |
| `invitee_email` | `VARCHAR(255)` | NO | — | `IDX idx_team_invitations_email_status` | Recipient email |
| `invitee_user_id` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_team_invitations_invitee_user -> users(id) ON DELETE SET NULL` | Matched/accepted user |
| `invited_by` | `BIGINT UNSIGNED` | NO | — | `FK fk_team_invitations_invited_by -> users(id) ON DELETE RESTRICT` | Inviting leader |
| `proposed_team_role` | `ENUM('team_leader','team_member')` | NO | `'team_member'` | — | Role upon acceptance |
| `token_hash` | `CHAR(64)` | NO | — | `UK uq_team_invitations_token` | SHA-256 invite token digest |
| `status` | `ENUM('pending','accepted','declined','revoked','expired')` | NO | `'pending'` | `IDX idx_team_invitations_email_status` | Invitation state |
| `active_invite_key` | `VARCHAR(300)` *(Generated)* | YES | `STORED` | `UK uq_team_invitations_active` | `IF(status = 'pending', CONCAT(team_id, ':', LOWER(invitee_email)), NULL)` |
| `expires_at` | `DATETIME(3)` | NO | — | — | Expiration timestamp |
| `responded_at` | `DATETIME(3)` | YES | `NULL` | — | Response timestamp |
| `created_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | — | Creation timestamp |

```sql
CREATE TABLE team_invitations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  team_id BIGINT UNSIGNED NOT NULL,
  invitee_email VARCHAR(255) NOT NULL,
  invitee_user_id BIGINT UNSIGNED NULL,
  invited_by BIGINT UNSIGNED NOT NULL,
  proposed_team_role ENUM('team_leader', 'team_member') NOT NULL DEFAULT 'team_member',
  token_hash CHAR(64) NOT NULL,
  status ENUM('pending', 'accepted', 'declined', 'revoked', 'expired') NOT NULL DEFAULT 'pending',
  active_invite_key VARCHAR(300) GENERATED ALWAYS AS (
    IF(status = 'pending', CONCAT(team_id, ':', LOWER(invitee_email)), NULL)
  ) STORED,
  expires_at DATETIME(3) NOT NULL,
  responded_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT pk_team_invitations PRIMARY KEY (id),
  CONSTRAINT uq_team_invitations_token UNIQUE (token_hash),
  CONSTRAINT uq_team_invitations_active UNIQUE (active_invite_key),
  CONSTRAINT fk_team_invitations_team FOREIGN KEY (team_id)
    REFERENCES teams (id) ON DELETE RESTRICT,
  CONSTRAINT fk_team_invitations_invitee_user FOREIGN KEY (invitee_user_id)
    REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_team_invitations_invited_by FOREIGN KEY (invited_by)
    REFERENCES users (id) ON DELETE RESTRICT,
  INDEX idx_team_invitations_email_status (invitee_email, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

#### 13. `email_outbox`
Transactional email queue with AES-256-GCM encrypted payload, backoff retries, `FOR UPDATE SKIP LOCKED` polling, stale lease recovery, and terminal payload scrubbing.

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_email_outbox` | Outbox item ID |
| `recipient_user_id` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_email_outbox_recipient_user -> users(id) ON DELETE SET NULL` | Target user if registered |
| `auth_token_id` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_email_outbox_auth_token -> auth_tokens(id) ON DELETE SET NULL` | Linked auth token |
| `team_invitation_id` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_email_outbox_team_invitation -> team_invitations(id) ON DELETE SET NULL` | Linked team invitation |
| `team_ownership_transfer_id` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_email_outbox_ownership_transfer -> team_ownership_transfers(id) ON DELETE SET NULL`, `IDX idx_email_outbox_transfer` | Linked ownership transfer |
| `email_type` | `ENUM('email_verify','password_reset','team_invitation','ownership_transfer','system_alert')` | NO | — | — | Email template category |
| `recipient_email` | `VARCHAR(255)` | NO | — | — | Destination email address |
| `encrypted_payload` | `TEXT` | NO | — | — | AES-256-GCM payload; overwritten with `'[SCRUBBED]'` on terminal state |
| `status` | `ENUM('pending','processing','sent','dead_letter')` | NO | `'pending'` | `IDX idx_email_outbox_poll`, `IDX idx_email_outbox_lease` | Dispatch state |
| `attempt_count` | `INT UNSIGNED` | NO | `0` | — | Delivery attempt counter |
| `next_attempt_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | `IDX idx_email_outbox_poll` | Next eligible retry timestamp |
| `locked_at` | `DATETIME(3)` | YES | `NULL` | `IDX idx_email_outbox_lease` | Worker claim timestamp for lease recovery |
| `last_error` | `VARCHAR(500)` | YES | `NULL` | — | Last SMTP/provider error |
| `sent_at` | `DATETIME(3)` | YES | `NULL` | — | Successful send timestamp |
| `scrubbed_at` | `DATETIME(3)` | YES | `NULL` | — | Payload scrub timestamp |
| `created_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | `IDX idx_email_outbox_poll` | Enqueue timestamp |

```sql
CREATE TABLE email_outbox (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  recipient_user_id BIGINT UNSIGNED NULL,
  auth_token_id BIGINT UNSIGNED NULL,
  team_invitation_id BIGINT UNSIGNED NULL,
  team_ownership_transfer_id BIGINT UNSIGNED NULL,
  email_type ENUM('email_verify', 'password_reset', 'team_invitation', 'ownership_transfer', 'system_alert') NOT NULL,
  recipient_email VARCHAR(255) NOT NULL,
  encrypted_payload TEXT NOT NULL,
  status ENUM('pending', 'processing', 'sent', 'dead_letter') NOT NULL DEFAULT 'pending',
  attempt_count INT UNSIGNED NOT NULL DEFAULT 0,
  next_attempt_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  locked_at DATETIME(3) NULL,
  last_error VARCHAR(500) NULL,
  sent_at DATETIME(3) NULL,
  scrubbed_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT pk_email_outbox PRIMARY KEY (id),
  CONSTRAINT fk_email_outbox_recipient_user FOREIGN KEY (recipient_user_id)
    REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_email_outbox_auth_token FOREIGN KEY (auth_token_id)
    REFERENCES auth_tokens (id) ON DELETE SET NULL,
  CONSTRAINT fk_email_outbox_team_invitation FOREIGN KEY (team_invitation_id)
    REFERENCES team_invitations (id) ON DELETE SET NULL,
  CONSTRAINT fk_email_outbox_ownership_transfer FOREIGN KEY (team_ownership_transfer_id)
    REFERENCES team_ownership_transfers (id) ON DELETE SET NULL,
  INDEX idx_email_outbox_poll (status, next_attempt_at, created_at),
  INDEX idx_email_outbox_lease (status, locked_at),
  INDEX idx_email_outbox_transfer (team_ownership_transfer_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

---

### Group C — Projects and Project Membership History

#### 14. `projects`
Team-owned projects. Primary Project Leader is derived exclusively from `project_memberships` (`status='active' AND project_role='project_leader'`); project timezone inherits `teams.timezone` when `NULL`.

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_projects`, `UK uq_projects_id_team` | Project ID |
| `team_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_projects_team -> teams(id) ON DELETE RESTRICT`, `UK uq_projects_id_team`, `IDX idx_projects_team_status` | Owning team |
| `name` | `VARCHAR(160)` | NO | — | — | Project name |
| `description` | `TEXT` | YES | `NULL` | — | Project summary |
| `timezone` | `VARCHAR(64)` | YES | `NULL` | — | Optional override; inherits `teams.timezone` via `COALESCE` |
| `status` | `ENUM('active','archived')` | NO | `'active'` | `IDX idx_projects_team_status` | Project lifecycle state |
| `created_by` | `BIGINT UNSIGNED` | NO | — | `FK fk_projects_created_by -> users(id) ON DELETE RESTRICT` | Creator |
| `created_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | — | Creation timestamp |
| `updated_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)` | — | Last update timestamp |
| `archived_at` | `DATETIME(3)` | YES | `NULL` | — | Archival timestamp |

```sql
CREATE TABLE projects (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  team_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(160) NOT NULL,
  description TEXT NULL,
  timezone VARCHAR(64) NULL,
  status ENUM('active', 'archived') NOT NULL DEFAULT 'active',
  created_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  archived_at DATETIME(3) NULL,
  CONSTRAINT pk_projects PRIMARY KEY (id),
  CONSTRAINT uq_projects_id_team UNIQUE (id, team_id),
  CONSTRAINT fk_projects_team FOREIGN KEY (team_id)
    REFERENCES teams (id) ON DELETE RESTRICT,
  CONSTRAINT fk_projects_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE RESTRICT,
  INDEX idx_projects_team_status (team_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

#### 15. `project_memberships`
Restricts project assignments to members of the same parent Team via composite FKs, and guarantees at most one active primary `project_leader` per project.

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_project_memberships` | Project membership ID |
| `project_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_pm_project_team`, `IDX idx_pm_project_status` | Target project |
| `team_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_pm_project_team`, `FK fk_pm_team_membership` | Owning team |
| `team_membership_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_pm_team_membership`, `IDX idx_pm_tm` | Parent team membership |
| `user_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_pm_team_membership` | Assigned user |
| `project_role` | `ENUM('project_leader','project_member')` | NO | `'project_member'` | `IDX idx_pm_project_status` | Authoritative project role |
| `status` | `ENUM('active','removed')` | NO | `'active'` | `CHK chk_pm_status_removed_at`, `IDX idx_pm_project_status`, `IDX idx_pm_tm` | Membership state |
| `active_project_member_key` | `VARCHAR(64)` *(Generated)* | YES | `STORED` | `UK uq_pm_active_member` | `IF(status = 'active', CONCAT(project_id, ':', user_id), NULL)` |
| `active_project_leader_key` | `BIGINT UNSIGNED` *(Generated)* | YES | `STORED` | `UK uq_pm_active_leader` | `IF(status = 'active' AND project_role = 'project_leader', project_id, NULL)` |
| `added_by` | `BIGINT UNSIGNED` | NO | — | `FK fk_pm_added_by -> users(id) ON DELETE RESTRICT` | Assigning leader |
| `joined_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | — | Join timestamp |
| `removed_at` | `DATETIME(3)` | YES | `NULL` | `CHK chk_pm_status_removed_at` | Removal timestamp |
| `removed_by` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_pm_removed_by -> users(id) ON DELETE RESTRICT` | Removing actor |
| `removal_reason` | `VARCHAR(500)` | YES | `NULL` | — | Optional removal reason |

```sql
CREATE TABLE project_memberships (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  project_id BIGINT UNSIGNED NOT NULL,
  team_id BIGINT UNSIGNED NOT NULL,
  team_membership_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  project_role ENUM('project_leader', 'project_member') NOT NULL DEFAULT 'project_member',
  status ENUM('active', 'removed') NOT NULL DEFAULT 'active',
  active_project_member_key VARCHAR(64) GENERATED ALWAYS AS (
    IF(status = 'active', CONCAT(project_id, ':', user_id), NULL)
  ) STORED,
  active_project_leader_key BIGINT UNSIGNED GENERATED ALWAYS AS (
    IF(status = 'active' AND project_role = 'project_leader', project_id, NULL)
  ) STORED,
  added_by BIGINT UNSIGNED NOT NULL,
  joined_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  removed_at DATETIME(3) NULL,
  removed_by BIGINT UNSIGNED NULL,
  removal_reason VARCHAR(500) NULL,
  CONSTRAINT pk_project_memberships PRIMARY KEY (id),
  CONSTRAINT uq_pm_active_member UNIQUE (active_project_member_key),
  CONSTRAINT uq_pm_active_leader UNIQUE (active_project_leader_key),
  CONSTRAINT chk_pm_status_removed_at CHECK (
    (status = 'active' AND removed_at IS NULL)
    OR (status = 'removed' AND removed_at IS NOT NULL)
  ),
  CONSTRAINT fk_pm_project_team FOREIGN KEY (project_id, team_id)
    REFERENCES projects (id, team_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pm_team_membership FOREIGN KEY (team_membership_id, team_id, user_id)
    REFERENCES team_memberships (id, team_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pm_added_by FOREIGN KEY (added_by)
    REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT fk_pm_removed_by FOREIGN KEY (removed_by)
    REFERENCES users (id) ON DELETE RESTRICT,
  INDEX idx_pm_project_status (project_id, status, project_role),
  INDEX idx_pm_tm (team_membership_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

#### 16. `project_membership_events`
Append-only audit trail of project membership additions, role changes, removals, and re-additions.

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_project_membership_events` | Event ID |
| `project_membership_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_pm_events_pm -> project_memberships(id) ON DELETE RESTRICT`, `IDX idx_pm_events_pm_time` | Membership row |
| `project_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_pm_events_project -> projects(id) ON DELETE RESTRICT`, `IDX idx_pm_events_project_time` | Project |
| `team_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_pm_events_team -> teams(id) ON DELETE RESTRICT` | Parent team |
| `user_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_pm_events_user -> users(id) ON DELETE RESTRICT` | Affected user |
| `event_type` | `ENUM('added','role_changed','removed','readded')` | NO | — | — | Event type |
| `previous_role` | `ENUM('project_leader','project_member')` | YES | `NULL` | — | Prior project role |
| `new_role` | `ENUM('project_leader','project_member')` | YES | `NULL` | — | New project role |
| `previous_status` | `ENUM('active','removed')` | YES | `NULL` | — | Prior status |
| `new_status` | `ENUM('active','removed')` | YES | `NULL` | — | New status |
| `actor_user_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_pm_events_actor -> users(id) ON DELETE RESTRICT` | Acting user |
| `reason` | `VARCHAR(500)` | YES | `NULL` | — | Optional reason |
| `created_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | `IDX idx_pm_events_pm_time`, `IDX idx_pm_events_project_time` | Event timestamp |

```sql
CREATE TABLE project_membership_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  project_membership_id BIGINT UNSIGNED NOT NULL,
  project_id BIGINT UNSIGNED NOT NULL,
  team_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  event_type ENUM('added', 'role_changed', 'removed', 'readded') NOT NULL,
  previous_role ENUM('project_leader', 'project_member') NULL,
  new_role ENUM('project_leader', 'project_member') NULL,
  previous_status ENUM('active', 'removed') NULL,
  new_status ENUM('active', 'removed') NULL,
  actor_user_id BIGINT UNSIGNED NOT NULL,
  reason VARCHAR(500) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT pk_project_membership_events PRIMARY KEY (id),
  CONSTRAINT fk_pm_events_pm FOREIGN KEY (project_membership_id)
    REFERENCES project_memberships (id) ON DELETE RESTRICT,
  CONSTRAINT fk_pm_events_project FOREIGN KEY (project_id)
    REFERENCES projects (id) ON DELETE RESTRICT,
  CONSTRAINT fk_pm_events_team FOREIGN KEY (team_id)
    REFERENCES teams (id) ON DELETE RESTRICT,
  CONSTRAINT fk_pm_events_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT fk_pm_events_actor FOREIGN KEY (actor_user_id)
    REFERENCES users (id) ON DELETE RESTRICT,
  INDEX idx_pm_events_pm_time (project_membership_id, created_at),
  INDEX idx_pm_events_project_time (project_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

---

### Group D — Tasks, Collaborative Assignments, Dependencies, Completion, and Reopening

#### 17. `tasks`
Canonical task definitions across `solo`, `team`, and `project` scopes. Removes redundant `current_assignee_id`; exposes `UNIQUE (id, scope_type)` for composite FK integrity with `task_assignments`.
*(Error 3823 Adjustment: `solo_workspace_id`, `team_id`, `(project_id, team_id)`, and `archived_by` participate in `chk_tasks_scope_boundaries` or `chk_tasks_archive_consistency`, so those four FKs omit explicit `ON DELETE` clauses and default to `NO ACTION`/`RESTRICT`.)*

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_tasks`, `UK uq_tasks_id_scope` | Task ID |
| `scope_type` | `ENUM('solo','team','project')` | NO | — | `UK uq_tasks_id_scope`, `CHK chk_tasks_scope_boundaries` | Task workspace scope (immutable after creation) |
| `solo_workspace_id` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_tasks_solo_workspace -> solo_workspaces(id)` *(default RESTRICT)*, `CHK chk_tasks_scope_boundaries`, `IDX idx_tasks_solo` | Solo scope parent |
| `team_id` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_tasks_team -> teams(id)` *(default RESTRICT)*, `FK fk_tasks_project_team`, `CHK chk_tasks_scope_boundaries`, `IDX idx_tasks_scope_team` | Team/Project scope parent |
| `project_id` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_tasks_project_team`, `CHK chk_tasks_scope_boundaries`, `IDX idx_tasks_scope_team` | Project scope parent |
| `title` | `VARCHAR(255)` | NO | — | — | Task title |
| `description` | `TEXT` | YES | `NULL` | — | Task details |
| `priority` | `ENUM('low','medium','high')` | NO | `'medium'` | — | Priority (`urgent` removed) |
| `workflow_status` | `ENUM('pending','in_progress','completed')` | NO | `'pending'` | `CHK chk_tasks_status_progress_sync`, `IDX idx_tasks_scope_team`, `IDX idx_tasks_solo` | Derived from `progress_percent` |
| `progress_percent` | `TINYINT UNSIGNED` | NO | `0` | `CHK chk_tasks_progress_bounds`, `CHK chk_tasks_status_progress_sync` | `0`=pending, `1..99`=in_progress, `100`=completed |
| `due_date` | `DATE` | YES | `NULL` | — | Optional target due date |
| `created_by` | `BIGINT UNSIGNED` | NO | — | `FK fk_tasks_created_by -> users(id) ON DELETE RESTRICT`, `IDX idx_tasks_created_by` | Creator / approving leader |
| `source_request_id` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_tasks_source_request -> task_requests(id) ON DELETE RESTRICT` *(added in Migration `005`)*, `IDX idx_tasks_source_request` | Linked creation request |
| `is_archived` | `TINYINT(1)` | NO | `0` | `CHK chk_tasks_is_archived`, `CHK chk_tasks_archive_consistency`, `IDX idx_tasks_scope_team`, `IDX idx_tasks_solo`, `IDX idx_tasks_created_by` | Archive flag (`1` = archived/soft-deleted; excluded from normal active task lists) |
| `archived_at` | `DATETIME(3)` | YES | `NULL` | `CHK chk_tasks_archive_consistency` | Archival timestamp |
| `archived_by` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_tasks_archived_by -> users(id)` *(default RESTRICT)*, `CHK chk_tasks_archive_consistency` | Archiving actor |
| `completed_at` | `DATETIME(3)` | YES | `NULL` | — | Latest completion timestamp |
| `completed_by` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_tasks_completed_by -> users(id) ON DELETE RESTRICT` | Actual acting completing user |
| `created_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | — | Creation timestamp |
| `updated_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)` | — | Last update timestamp |

```sql
CREATE TABLE tasks (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  scope_type ENUM('solo', 'team', 'project') NOT NULL,
  solo_workspace_id BIGINT UNSIGNED NULL,
  team_id BIGINT UNSIGNED NULL,
  project_id BIGINT UNSIGNED NULL,
  title VARCHAR(255) NOT NULL,
  description TEXT NULL,
  priority ENUM('low', 'medium', 'high') NOT NULL DEFAULT 'medium',
  workflow_status ENUM('pending', 'in_progress', 'completed') NOT NULL DEFAULT 'pending',
  progress_percent TINYINT UNSIGNED NOT NULL DEFAULT 0,
  due_date DATE NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  source_request_id BIGINT UNSIGNED NULL,
  is_archived TINYINT(1) NOT NULL DEFAULT 0,
  archived_at DATETIME(3) NULL,
  archived_by BIGINT UNSIGNED NULL,
  completed_at DATETIME(3) NULL,
  completed_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT pk_tasks PRIMARY KEY (id),
  CONSTRAINT uq_tasks_id_scope UNIQUE (id, scope_type),
  CONSTRAINT chk_tasks_progress_bounds CHECK (progress_percent <= 100),
  CONSTRAINT chk_tasks_status_progress_sync CHECK (
    (progress_percent = 0 AND workflow_status = 'pending')
    OR (progress_percent BETWEEN 1 AND 99 AND workflow_status = 'in_progress')
    OR (progress_percent = 100 AND workflow_status = 'completed')
  ),
  CONSTRAINT chk_tasks_scope_boundaries CHECK (
    (scope_type = 'solo' AND solo_workspace_id IS NOT NULL AND team_id IS NULL AND project_id IS NULL)
    OR (scope_type = 'team' AND solo_workspace_id IS NULL AND team_id IS NOT NULL AND project_id IS NULL)
    OR (scope_type = 'project' AND solo_workspace_id IS NULL AND team_id IS NOT NULL AND project_id IS NOT NULL)
  ),
  CONSTRAINT chk_tasks_is_archived CHECK (is_archived IN (0, 1)),
  CONSTRAINT chk_tasks_archive_consistency CHECK (
    (is_archived = 0 AND archived_at IS NULL AND archived_by IS NULL)
    OR (is_archived = 1 AND archived_at IS NOT NULL AND archived_by IS NOT NULL)
  ),
  CONSTRAINT fk_tasks_solo_workspace FOREIGN KEY (solo_workspace_id)
    REFERENCES solo_workspaces (id),
  CONSTRAINT fk_tasks_team FOREIGN KEY (team_id)
    REFERENCES teams (id),
  CONSTRAINT fk_tasks_project_team FOREIGN KEY (project_id, team_id)
    REFERENCES projects (id, team_id),
  CONSTRAINT fk_tasks_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT fk_tasks_archived_by FOREIGN KEY (archived_by)
    REFERENCES users (id),
  CONSTRAINT fk_tasks_completed_by FOREIGN KEY (completed_by)
    REFERENCES users (id) ON DELETE RESTRICT,
  INDEX idx_tasks_scope_team (team_id, project_id, is_archived, workflow_status),
  INDEX idx_tasks_solo (solo_workspace_id, is_archived, workflow_status),
  INDEX idx_tasks_created_by (created_by, is_archived),
  INDEX idx_tasks_source_request (source_request_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

*(Migration `005` adds `CONSTRAINT fk_tasks_source_request FOREIGN KEY (source_request_id) REFERENCES task_requests (id) ON DELETE RESTRICT` once `task_requests` exists.)*

#### 18. `task_assignments`
Collaborative task assignment episodes (`team` and `project` scopes only). Uses **Option A**: matching `ENUM('solo','team','project')` with `CHECK (task_scope_type IN ('team','project'))` and composite FK `(task_id, task_scope_type) -> tasks(id, scope_type)`.
*(Error 3823 Adjustment: `task_scope_type` appears in `chk_ta_collaborative_scope_only` and `unassigned_by` appears in `chk_ta_current_unassigned_consistency`, so `fk_ta_task_scope` and `fk_ta_unassigned_by` omit explicit `ON DELETE` clauses and default to `NO ACTION`/`RESTRICT`.)*

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_task_assignments` | Assignment record ID |
| `task_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_ta_task_scope`, `IDX idx_task_assignments_task_time` | Parent task |
| `task_scope_type` | `ENUM('solo','team','project')` | NO | — | `FK fk_ta_task_scope`, `CHK chk_ta_collaborative_scope_only` | Option A aligned ENUM; `'solo'` blocked |
| `assignee_user_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_ta_assignee -> users(id) ON DELETE RESTRICT`, `IDX idx_task_assignments_assignee_current` | Assigned collaborator |
| `assigned_by` | `BIGINT UNSIGNED` | NO | — | `FK fk_ta_assigned_by -> users(id) ON DELETE RESTRICT` | Assigning actor |
| `is_current` | `TINYINT(1)` | NO | `1` | `CHK chk_ta_is_current_flag`, `CHK chk_ta_current_unassigned_consistency`, `IDX idx_task_assignments_assignee_current` | `1`=active, `0`=historical |
| `active_task_assignment_key` | `BIGINT UNSIGNED` *(Generated)* | YES | `STORED` | `UK uq_task_current_assignment` | `IF(is_current = 1, task_id, NULL)` (max 1 active per task) |
| `assignment_reason` | `VARCHAR(120)` | YES | `NULL` | — | Handover/creation reason |
| `assigned_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | `IDX idx_task_assignments_task_time` | Assignment timestamp |
| `unassigned_at` | `DATETIME(3)` | YES | `NULL` | `CHK chk_ta_current_unassigned_consistency` | Handover timestamp |
| `unassigned_by` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_ta_unassigned_by -> users(id)` *(default RESTRICT)*, `CHK chk_ta_current_unassigned_consistency` | Unassigning actor |

```sql
CREATE TABLE task_assignments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  task_id BIGINT UNSIGNED NOT NULL,
  task_scope_type ENUM('solo', 'team', 'project') NOT NULL,
  assignee_user_id BIGINT UNSIGNED NOT NULL,
  assigned_by BIGINT UNSIGNED NOT NULL,
  is_current TINYINT(1) NOT NULL DEFAULT 1,
  active_task_assignment_key BIGINT UNSIGNED GENERATED ALWAYS AS (
    IF(is_current = 1, task_id, NULL)
  ) STORED,
  assignment_reason VARCHAR(120) NULL,
  assigned_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  unassigned_at DATETIME(3) NULL,
  unassigned_by BIGINT UNSIGNED NULL,
  CONSTRAINT pk_task_assignments PRIMARY KEY (id),
  CONSTRAINT uq_task_current_assignment UNIQUE (active_task_assignment_key),
  CONSTRAINT chk_ta_collaborative_scope_only CHECK (task_scope_type IN ('team', 'project')),
  CONSTRAINT chk_ta_is_current_flag CHECK (is_current IN (0, 1)),
  CONSTRAINT chk_ta_current_unassigned_consistency CHECK (
    (is_current = 1 AND unassigned_at IS NULL AND unassigned_by IS NULL)
    OR (is_current = 0 AND unassigned_at IS NOT NULL AND unassigned_by IS NOT NULL)
  ),
  CONSTRAINT fk_ta_task_scope FOREIGN KEY (task_id, task_scope_type)
    REFERENCES tasks (id, scope_type),
  CONSTRAINT fk_ta_assignee FOREIGN KEY (assignee_user_id)
    REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT fk_ta_assigned_by FOREIGN KEY (assigned_by)
    REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT fk_ta_unassigned_by FOREIGN KEY (unassigned_by)
    REFERENCES users (id),
  INDEX idx_task_assignments_task_time (task_id, assigned_at),
  INDEX idx_task_assignments_assignee_current (assignee_user_id, is_current, task_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

#### 19. `task_dependencies`
Prerequisite links (`task_id` depends on `prerequisite_task_id`). Archived prerequisites (`is_archived = 1`) preserve rows here while dynamically excluding them from active blocker evaluation.
*(Error 3823 Adjustment: `task_id` and `prerequisite_task_id` appear in `CHECK (task_id <> prerequisite_task_id)`, so their FKs omit explicit `ON DELETE` clauses and default to `NO ACTION`/`RESTRICT`.)*

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_task_dependencies` | Dependency ID |
| `task_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_task_dependencies_task -> tasks(id)` *(default RESTRICT)*, `UK uq_task_dependency_pair`, `CHK chk_task_dependencies_no_self` | Dependent task |
| `prerequisite_task_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_task_dependencies_prereq -> tasks(id)` *(default RESTRICT)*, `UK uq_task_dependency_pair`, `CHK chk_task_dependencies_no_self`, `IDX idx_task_dependencies_prereq` | Blocker task |
| `created_by` | `BIGINT UNSIGNED` | NO | — | `FK fk_task_dependencies_created_by -> users(id) ON DELETE RESTRICT` | Link creator |
| `created_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | — | Creation timestamp |

```sql
CREATE TABLE task_dependencies (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  task_id BIGINT UNSIGNED NOT NULL,
  prerequisite_task_id BIGINT UNSIGNED NOT NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT pk_task_dependencies PRIMARY KEY (id),
  CONSTRAINT uq_task_dependency_pair UNIQUE (task_id, prerequisite_task_id),
  CONSTRAINT chk_task_dependencies_no_self CHECK (task_id <> prerequisite_task_id),
  CONSTRAINT fk_task_dependencies_task FOREIGN KEY (task_id)
    REFERENCES tasks (id),
  CONSTRAINT fk_task_dependencies_prereq FOREIGN KEY (prerequisite_task_id)
    REFERENCES tasks (id),
  CONSTRAINT fk_task_dependencies_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE RESTRICT,
  INDEX idx_task_dependencies_prereq (prerequisite_task_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

#### 20. `task_completion_events`
Append-only completion history (1 entry per transition to `100%`, recording the actual acting `completed_by` user separately from assignee).

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_task_completion_events` | Completion event ID |
| `task_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_task_completion_task -> tasks(id) ON DELETE RESTRICT`, `IDX idx_task_completion_task_time` | Completed task |
| `completed_by` | `BIGINT UNSIGNED` | NO | — | `FK fk_task_completion_actor -> users(id) ON DELETE RESTRICT` | Actual acting user |
| `assignee_user_id_at_completion` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_task_completion_assignee -> users(id) ON DELETE RESTRICT` | Active `task_assignments.assignee_user_id` (`NULL` for Solo) |
| `previous_progress` | `TINYINT UNSIGNED` | NO | — | `CHK chk_task_completion_prev_progress` | Progress before reaching `100%` |
| `completed_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | `IDX idx_task_completion_task_time` | Completion timestamp |

```sql
CREATE TABLE task_completion_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  task_id BIGINT UNSIGNED NOT NULL,
  completed_by BIGINT UNSIGNED NOT NULL,
  assignee_user_id_at_completion BIGINT UNSIGNED NULL,
  previous_progress TINYINT UNSIGNED NOT NULL,
  completed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT pk_task_completion_events PRIMARY KEY (id),
  CONSTRAINT chk_task_completion_prev_progress CHECK (previous_progress BETWEEN 0 AND 99),
  CONSTRAINT fk_task_completion_task FOREIGN KEY (task_id)
    REFERENCES tasks (id) ON DELETE RESTRICT,
  CONSTRAINT fk_task_completion_actor FOREIGN KEY (completed_by)
    REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT fk_task_completion_assignee FOREIGN KEY (assignee_user_id_at_completion)
    REFERENCES users (id) ON DELETE RESTRICT,
  INDEX idx_task_completion_task_time (task_id, completed_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

#### 21. `task_reopen_events`
Append-only reopening history preserving original `tasks.due_date` and recording mandatory reason and selected `1..99` reopening progress (default `90` in application layer).

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_task_reopen_events` | Reopen event ID |
| `task_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_task_reopen_task -> tasks(id) ON DELETE RESTRICT`, `IDX idx_task_reopen_task_time` | Reopened task |
| `reopened_by` | `BIGINT UNSIGNED` | NO | — | `FK fk_task_reopen_actor -> users(id) ON DELETE RESTRICT` | Reopening actor |
| `selected_progress` | `TINYINT UNSIGNED` | NO | — | `CHK chk_task_reopen_selected_progress` | Selected restart percentage |
| `reason` | `TEXT` | NO | — | — | Required non-empty reason (enforced in backend) |
| `reopened_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | `IDX idx_task_reopen_task_time` | Reopen timestamp |

```sql
CREATE TABLE task_reopen_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  task_id BIGINT UNSIGNED NOT NULL,
  reopened_by BIGINT UNSIGNED NOT NULL,
  selected_progress TINYINT UNSIGNED NOT NULL,
  reason TEXT NOT NULL,
  reopened_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT pk_task_reopen_events PRIMARY KEY (id),
  CONSTRAINT chk_task_reopen_selected_progress CHECK (selected_progress BETWEEN 1 AND 99),
  CONSTRAINT fk_task_reopen_task FOREIGN KEY (task_id)
    REFERENCES tasks (id) ON DELETE RESTRICT,
  CONSTRAINT fk_task_reopen_actor FOREIGN KEY (reopened_by)
    REFERENCES users (id) ON DELETE RESTRICT,
  INDEX idx_task_reopen_task_time (task_id, reopened_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

---

### Group E — Task Requests, Approval Decisions, Audit Logs, and Notifications

#### 22. `task_requests`
Governance workflow requests for `task_creation`, `deadline_priority_change`, `task_deletion`, and `task_reassignment`. Distinct `task_id` (existing target) vs. `resulting_task_id` (newly created task upon `task_creation` approval).
*(Error 3823 Adjustment: `project_id`, `task_id`, and `resulting_task_id` appear in table `CHECK` constraints, so `fk_tr_project_team`, `fk_tr_task`, and `fk_tr_resulting_task` omit explicit `ON DELETE` clauses and default to `NO ACTION`/`RESTRICT`.)*

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_task_requests` | Request ID |
| `request_type` | `ENUM('task_creation','deadline_priority_change','task_deletion','task_reassignment')` | NO | — | `CHK chk_tr_type_target_task`, `CHK chk_tr_resulting_task_approved_creation` | Approved request types (`task_edit` removed) |
| `scope_type` | `ENUM('team','project')` | NO | — | `CHK chk_tr_scope_project_consistency` | Governance scope |
| `team_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_tr_team -> teams(id) ON DELETE RESTRICT`, `FK fk_tr_project_team`, `IDX idx_task_requests_scope_status` | Owning team |
| `project_id` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_tr_project_team`, `CHK chk_tr_scope_project_consistency`, `IDX idx_task_requests_scope_status` | Target project (`NULL` for team scope) |
| `task_id` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_tr_task -> tasks(id)` *(default RESTRICT)*, `CHK chk_tr_type_target_task`, `IDX idx_task_requests_task_type_status` | Existing target task (`NULL` for `task_creation`) |
| `resulting_task_id` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_tr_resulting_task -> tasks(id)` *(default RESTRICT)*, `UK uq_task_requests_resulting_task`, `CHK chk_tr_type_target_task`, `CHK chk_tr_resulting_task_approved_creation` | Newly created official task when `task_creation` is approved |
| `requester_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_tr_requester -> users(id) ON DELETE RESTRICT`, `IDX idx_task_requests_requester` | Requesting member |
| `status` | `ENUM('pending','approved','rejected','cancelled')` | NO | `'pending'` | `CHK chk_tr_resulting_task_approved_creation`, `IDX idx_task_requests_scope_status`, `IDX idx_task_requests_requester`, `IDX idx_task_requests_task_type_status` | Workflow state |
| `payload_json` | `JSON` | NO | — | — | Structured requested payload |
| `requester_reason` | `TEXT` | NO | — | `CHK chk_tr_requester_reason_valid` | Mandatory non-whitespace rationale (`1–1,000` trimmed chars) |
| `created_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | `IDX idx_task_requests_scope_status` | Submission timestamp |
| `resolved_at` | `DATETIME(3)` | YES | `NULL` | — | Resolution timestamp |

```sql
CREATE TABLE task_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  request_type ENUM('task_creation', 'deadline_priority_change', 'task_deletion', 'task_reassignment') NOT NULL,
  scope_type ENUM('team', 'project') NOT NULL,
  team_id BIGINT UNSIGNED NOT NULL,
  project_id BIGINT UNSIGNED NULL,
  task_id BIGINT UNSIGNED NULL,
  resulting_task_id BIGINT UNSIGNED NULL,
  requester_id BIGINT UNSIGNED NOT NULL,
  status ENUM('pending', 'approved', 'rejected', 'cancelled') NOT NULL DEFAULT 'pending',
  payload_json JSON NOT NULL,
  requester_reason TEXT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  resolved_at DATETIME(3) NULL,
  CONSTRAINT pk_task_requests PRIMARY KEY (id),
  CONSTRAINT uq_task_requests_resulting_task UNIQUE (resulting_task_id),
  CONSTRAINT chk_tr_scope_project_consistency CHECK (
    (scope_type = 'team' AND project_id IS NULL)
    OR (scope_type = 'project' AND project_id IS NOT NULL)
  ),
  CONSTRAINT chk_tr_type_target_task CHECK (
    (request_type = 'task_creation' AND task_id IS NULL)
    OR (
      request_type IN ('deadline_priority_change', 'task_deletion', 'task_reassignment')
      AND task_id IS NOT NULL
      AND resulting_task_id IS NULL
    )
  ),
  CONSTRAINT chk_tr_resulting_task_approved_creation CHECK (
    resulting_task_id IS NULL
    OR (request_type = 'task_creation' AND status = 'approved')
  ),
  CONSTRAINT chk_tr_requester_reason_valid CHECK (
    CHAR_LENGTH(TRIM(requester_reason)) BETWEEN 1 AND 1000
  ),
  CONSTRAINT fk_tr_team FOREIGN KEY (team_id)
    REFERENCES teams (id) ON DELETE RESTRICT,
  CONSTRAINT fk_tr_project_team FOREIGN KEY (project_id, team_id)
    REFERENCES projects (id, team_id),
  CONSTRAINT fk_tr_task FOREIGN KEY (task_id)
    REFERENCES tasks (id),
  CONSTRAINT fk_tr_resulting_task FOREIGN KEY (resulting_task_id)
    REFERENCES tasks (id),
  CONSTRAINT fk_tr_requester FOREIGN KEY (requester_id)
    REFERENCES users (id) ON DELETE RESTRICT,
  INDEX idx_task_requests_scope_status (team_id, project_id, status, created_at),
  INDEX idx_task_requests_requester (requester_id, status),
  INDEX idx_task_requests_task_type_status (task_id, request_type, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

#### 23. `approval_decisions`
One-to-one authoritative approval/rejection record per resolved `task_requests` entry.

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_approval_decisions` | Decision ID |
| `task_request_id` | `BIGINT UNSIGNED` | NO | — | `UK uq_approval_task_request`, `FK fk_approval_decisions_request -> task_requests(id) ON DELETE RESTRICT` | Resolved request |
| `decided_by` | `BIGINT UNSIGNED` | NO | — | `FK fk_approval_decisions_actor -> users(id) ON DELETE RESTRICT`, `IDX idx_approval_decisions_actor` | Approving/rejecting actor |
| `authority_source` | `ENUM('team_leader','co_leader_delegation','project_leader')` | NO | — | — | Authority basis |
| `decision` | `ENUM('approved','rejected')` | NO | — | — | Decision outcome |
| `decision_notes` | `TEXT` | YES | `NULL` | — | Optional notes |
| `decided_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | `IDX idx_approval_decisions_actor` | Decision timestamp |

```sql
CREATE TABLE approval_decisions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  task_request_id BIGINT UNSIGNED NOT NULL,
  decided_by BIGINT UNSIGNED NOT NULL,
  authority_source ENUM('team_leader', 'co_leader_delegation', 'project_leader') NOT NULL,
  decision ENUM('approved', 'rejected') NOT NULL,
  decision_notes TEXT NULL,
  decided_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT pk_approval_decisions PRIMARY KEY (id),
  CONSTRAINT uq_approval_task_request UNIQUE (task_request_id),
  CONSTRAINT fk_approval_decisions_request FOREIGN KEY (task_request_id)
    REFERENCES task_requests (id) ON DELETE RESTRICT,
  CONSTRAINT fk_approval_decisions_actor FOREIGN KEY (decided_by)
    REFERENCES users (id) ON DELETE RESTRICT,
  INDEX idx_approval_decisions_actor (decided_by, decided_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

#### 24. `task_audit_logs`
Supports task-only events, request-only events (such as submitted/rejected `task_creation`), and dual task + request audit records.
*(Error 3823 Adjustment: `task_id` and `task_request_id` appear in `CHECK (task_id IS NOT NULL OR task_request_id IS NOT NULL)`, so both FKs omit explicit `ON DELETE` clauses and default to `NO ACTION`/`RESTRICT`.)*

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_task_audit_logs` | Audit entry ID |
| `task_id` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_task_audit_task -> tasks(id)` *(default RESTRICT)*, `CHK chk_task_audit_target_present`, `IDX idx_task_audit_task_time` | Audited task |
| `task_request_id` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_task_audit_request -> task_requests(id)` *(default RESTRICT)*, `CHK chk_task_audit_target_present`, `IDX idx_task_audit_request_time` | Audited request |
| `actor_user_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_task_audit_actor -> users(id) ON DELETE RESTRICT`, `IDX idx_task_audit_actor_time` | Acting user |
| `action_type` | `VARCHAR(64)` | NO | — | — | Canonical action label |
| `before_json` | `JSON` | YES | `NULL` | — | Pre-change snapshot |
| `after_json` | `JSON` | YES | `NULL` | — | Post-change snapshot |
| `created_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | `IDX idx_task_audit_task_time`, `IDX idx_task_audit_request_time`, `IDX idx_task_audit_actor_time` | Audit timestamp |

```sql
CREATE TABLE task_audit_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  task_id BIGINT UNSIGNED NULL,
  task_request_id BIGINT UNSIGNED NULL,
  actor_user_id BIGINT UNSIGNED NOT NULL,
  action_type VARCHAR(64) NOT NULL,
  before_json JSON NULL,
  after_json JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT pk_task_audit_logs PRIMARY KEY (id),
  CONSTRAINT chk_task_audit_target_present CHECK (
    task_id IS NOT NULL OR task_request_id IS NOT NULL
  ),
  CONSTRAINT fk_task_audit_task FOREIGN KEY (task_id)
    REFERENCES tasks (id),
  CONSTRAINT fk_task_audit_request FOREIGN KEY (task_request_id)
    REFERENCES task_requests (id),
  CONSTRAINT fk_task_audit_actor FOREIGN KEY (actor_user_id)
    REFERENCES users (id) ON DELETE RESTRICT,
  INDEX idx_task_audit_task_time (task_id, created_at),
  INDEX idx_task_audit_request_time (task_request_id, created_at),
  INDEX idx_task_audit_actor_time (actor_user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

#### 25. `notifications`
Recipient-scoped in-app notifications with per-recipient idempotency enforcement.

| Column | Type | Null | Default | Key / Constraint | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `id` | `BIGINT UNSIGNED` | NO | `AUTO_INCREMENT` | `PK pk_notifications` | Notification ID |
| `recipient_user_id` | `BIGINT UNSIGNED` | NO | — | `FK fk_notifications_recipient -> users(id) ON DELETE CASCADE`, `UK uq_notifications_recipient_idempotency`, `IDX idx_notifications_recipient_unread` | Target user |
| `actor_user_id` | `BIGINT UNSIGNED` | YES | `NULL` | `FK fk_notifications_actor -> users(id) ON DELETE SET NULL` | Triggering user |
| `notification_type` | `VARCHAR(64)` | NO | — | — | Event key |
| `entity_type` | `VARCHAR(64)` | NO | — | — | Polymorphic entity tag |
| `entity_id` | `BIGINT UNSIGNED` | NO | — | — | Polymorphic target ID |
| `idempotency_key` | `VARCHAR(128)` | NO | — | `UK uq_notifications_recipient_idempotency` | Per-recipient deduplication key |
| `title` | `VARCHAR(200)` | NO | — | — | Short notification title |
| `body` | `TEXT` | NO | — | — | Notification message |
| `is_read` | `TINYINT(1)` | NO | `0` | `CHK chk_notifications_is_read`, `CHK chk_notifications_read_state`, `IDX idx_notifications_recipient_unread` | Read status |
| `read_at` | `DATETIME(3)` | YES | `NULL` | `CHK chk_notifications_read_state` | Read timestamp |
| `created_at` | `DATETIME(3)` | NO | `CURRENT_TIMESTAMP(3)` | `IDX idx_notifications_recipient_unread` | Creation timestamp |

```sql
CREATE TABLE notifications (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  recipient_user_id BIGINT UNSIGNED NOT NULL,
  actor_user_id BIGINT UNSIGNED NULL,
  notification_type VARCHAR(64) NOT NULL,
  entity_type VARCHAR(64) NOT NULL,
  entity_id BIGINT UNSIGNED NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  title VARCHAR(200) NOT NULL,
  body TEXT NOT NULL,
  is_read TINYINT(1) NOT NULL DEFAULT 0,
  read_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT pk_notifications PRIMARY KEY (id),
  CONSTRAINT uq_notifications_recipient_idempotency UNIQUE (recipient_user_id, idempotency_key),
  CONSTRAINT chk_notifications_is_read CHECK (is_read IN (0, 1)),
  CONSTRAINT chk_notifications_read_state CHECK (
    (is_read = 0 AND read_at IS NULL)
    OR (is_read = 1 AND read_at IS NOT NULL)
  ),
  CONSTRAINT fk_notifications_recipient FOREIGN KEY (recipient_user_id)
    REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_notifications_actor FOREIGN KEY (actor_user_id)
    REFERENCES users (id) ON DELETE SET NULL,
  INDEX idx_notifications_recipient_unread (recipient_user_id, is_read, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

---

## 3. Summary of MySQL Error `3823` Referential-Action Adjustments (16 FKs Across 7 Tables)

| Table | Foreign Key | Child Column(s) in `CHECK` | DDL Clause Used | Behavior |
| :--- | :--- | :--- | :--- | :--- |
| `team_ownership_transfers` | `fk_team_transfers_from_owner` | `from_owner_user_id` | `REFERENCES users (id)` *(omitted `ON DELETE`)* | InnoDB default `NO ACTION` (`RESTRICT`) |
| `team_ownership_transfers` | `fk_team_transfers_to_owner` | `to_owner_user_id` | `REFERENCES users (id)` *(omitted `ON DELETE`)* | InnoDB default `NO ACTION` (`RESTRICT`) |
| `co_leader_delegations` | `fk_co_leader_delegations_revoked_by` | `revoked_by` | `REFERENCES users (id)` *(omitted `ON DELETE`)* | InnoDB default `NO ACTION` (`RESTRICT`) |
| `tasks` | `fk_tasks_solo_workspace` | `solo_workspace_id` | `REFERENCES solo_workspaces (id)` *(omitted `ON DELETE`)* | InnoDB default `NO ACTION` (`RESTRICT`) |
| `tasks` | `fk_tasks_team` | `team_id` | `REFERENCES teams (id)` *(omitted `ON DELETE`)* | InnoDB default `NO ACTION` (`RESTRICT`) |
| `tasks` | `fk_tasks_project_team` | `project_id`, `team_id` | `REFERENCES projects (id, team_id)` *(omitted `ON DELETE`)* | InnoDB default `NO ACTION` (`RESTRICT`) |
| `tasks` | `fk_tasks_archived_by` | `archived_by` | `REFERENCES users (id)` *(omitted `ON DELETE`)* | InnoDB default `NO ACTION` (`RESTRICT`) |
| `task_assignments` | `fk_ta_task_scope` | `task_scope_type` | `REFERENCES tasks (id, scope_type)` *(omitted `ON DELETE`)* | InnoDB default `NO ACTION` (`RESTRICT`) |
| `task_assignments` | `fk_ta_unassigned_by` | `unassigned_by` | `REFERENCES users (id)` *(omitted `ON DELETE`)* | InnoDB default `NO ACTION` (`RESTRICT`) |
| `task_dependencies` | `fk_task_dependencies_task` | `task_id` | `REFERENCES tasks (id)` *(omitted `ON DELETE`)* | InnoDB default `NO ACTION` (`RESTRICT`) |
| `task_dependencies` | `fk_task_dependencies_prereq` | `prerequisite_task_id` | `REFERENCES tasks (id)` *(omitted `ON DELETE`)* | InnoDB default `NO ACTION` (`RESTRICT`) |
| `task_requests` | `fk_tr_project_team` | `project_id` | `REFERENCES projects (id, team_id)` *(omitted `ON DELETE`)* | InnoDB default `NO ACTION` (`RESTRICT`) |
| `task_requests` | `fk_tr_task` | `task_id` | `REFERENCES tasks (id)` *(omitted `ON DELETE`)* | InnoDB default `NO ACTION` (`RESTRICT`) |
| `task_requests` | `fk_tr_resulting_task` | `resulting_task_id` | `REFERENCES tasks (id)` *(omitted `ON DELETE`)* | InnoDB default `NO ACTION` (`RESTRICT`) |
| `task_audit_logs` | `fk_task_audit_task` | `task_id` | `REFERENCES tasks (id)` *(omitted `ON DELETE`)* | InnoDB default `NO ACTION` (`RESTRICT`) |
| `task_audit_logs` | `fk_task_audit_request` | `task_request_id` | `REFERENCES task_requests (id)` *(omitted `ON DELETE`)* | InnoDB default `NO ACTION` (`RESTRICT`) |

---

## 4. Scope Integrity & Task Assignment Architecture

| Requirement | Database-Enforced Constraint | Backend-Enforced Transaction Invariant |
| :--- | :--- | :--- |
| Solo tasks have **no** `task_assignments` rows | `task_assignments.task_scope_type` matches `tasks.scope_type` (`ENUM('solo','team','project')`) + `chk_ta_collaborative_scope_only` (`IN ('team','project')`) + `fk_ta_task_scope (task_id, task_scope_type) -> tasks(id, scope_type)`. | Solo task endpoints create only `tasks` (`scope_type='solo'`) and derive ownership exclusively from `solo_workspaces.owner_user_id`. |
| Team & Project tasks have **exactly 1** active assignment | `uq_task_current_assignment` on `active_task_assignment_key` enforces **at most 1** (`0` or `1`) `is_current = 1` row per task. | Direct creation, approved creation, reassignment, restoration handover, and member removal execute inside `knex.transaction` to guarantee **at least 1** (`= 1`) active assignment exists at all times. |
| Task scope matches workspace/team/project boundary & stays immutable | `chk_tasks_scope_boundaries` + `fk_tasks_project_team (project_id, team_id) -> projects(id, team_id)`. | Creator/assignee membership validated against active `teams`/`projects` before insert/update; `scope_type`, `solo_workspace_id`, `team_id`, and `project_id` are immutable after task creation. |

---

## 5. Backend Transactional Invariants & Authorization Boundaries

All write workflows execute inside `knex.transaction` under MySQL `REPEATABLE READ` with top-down `SELECT ... FOR UPDATE` locking (`teams` → `team_memberships` → `co_leader_delegations` → `projects` → `project_memberships` → `tasks ORDER BY id ASC` → `task_assignments` → `task_requests`):

1. **Authentication & Identity Safety:**
   - Local passwords reside only in `users.password_hash`.
   - Google OIDC login authenticates solely via `(provider='google', provider_subject=claims.sub)`. If `users.email` already exists without a linked Google `sub`, login **must not** merge accounts automatically (`409` requiring explicit authenticated `/api/auth/link-google`).
2. **Solo Workspace Auto-Provisioning:** Every verified local registration or new Google activation atomically creates its `solo_workspaces` row (`1:1`).
3. **Team Member Removal:** Blocked (`409`) if the user is `teams.owner_user_id`, the last active `team_leader`, or has any non-completed unarchived task without an explicit eligible replacement (`active` team member for team tasks; `active` project member for project tasks). Atomically executes `UPDATE task_assignments SET is_current = 0 ...` strictly before `INSERT task_assignments (... is_current = 1)`, revokes active `co_leader_delegations` episodes (never deleting rows), revokes `project_memberships`, revokes `team_memberships`, and logs all events/notifications.
4. **Co-Leader Delegation Regranting:** Granting checks no active episode exists for `(team_membership_id, category)` and inserts a new row (`status='active'`). Revoking updates the active row to `status='revoked'`, `revoked_at`, `revoked_by`, freeing `active_delegation_key` to `NULL` for future regranting. Both write append-only rows to `co_leader_delegation_events`.
5. **Project Leadership:** Determined strictly by `project_memberships` (`status='active' AND project_role='project_leader'`, max 1 enforced by `uq_pm_active_leader`). Reassigning leader demotes/removes the existing leader before setting the new leader in one transaction.
6. **Task Creation, Progress, Overdue Evaluation, Reopening, Soft-Archive, Restoration & Dependencies:**
   - **Task Creation & Initial Assignee Eligibility:** `solo` creation requires `created_by == solo_workspaces.owner_user_id` and creates zero `task_assignments` rows. `team` and `project` creation require `teams.status = 'active'` (and `projects.status = 'active'` for project scope), active scope membership for the initial assignee, and atomic creation of `tasks`, initial `task_assignments` (`is_current = 1`), and `task_audit_logs`.
   - **Progress, Completion & Reopening:** Progress `0` → `'pending'`, `1..99` → `'in_progress'`, `100` → `'completed'` (synchronized via `chk_tasks_status_progress_sync`). Transition to `100%` is blocked (`409`) if any `task_dependencies` prerequisite has `is_archived = 0 AND workflow_status <> 'completed'`. Completion records the actual acting user in `tasks.completed_by` and `task_completion_events.completed_by` (never defaulting blindly to assignee). Reopening resets `workflow_status='in_progress'`, defaults progress to `90%` (adjustable `1–99%`), requires non-empty `reason`, keeps `due_date` unchanged, and preserves prior completion/reopen rows.
   - **Priority, Optional Due Dates & Partial Updates:** `priority` permits only `'low'`, `'medium'`, or `'high'`. `due_date` is optional (`DATE NULL`). `deadline_priority_change` payloads require at least one valid changed field (`due_date` or `priority`), updating only supplied fields and preserving untouched fields.
   - **Derived Overdue Evaluation (Effective Workspace Timezone):** Keep all `DATETIME(3)` timestamps in UTC (`timezone: 'Z'`) and introduce no new schema columns. Never assume MySQL `CURRENT_DATE` uses the workspace timezone. The backend resolves the validated IANA timezone (`solo_workspaces.timezone` for Solo, `teams.timezone` for Team, `COALESCE(projects.timezone, teams.timezone)` for Project), computes the current local calendar date (`YYYY-MM-DD`) in that effective timezone, and evaluates overdue only when `due_date IS NOT NULL AND workflow_status <> 'completed' AND is_archived = 0 AND due_date < effectiveLocalDate`.
   - **Authorization Before Idempotent No-Op:** Authenticate the actor and validate authorization, resource access, and applicable membership **before** returning HTTP `200 OK` for redundant archive (`is_archived === 1`), redundant restore (`is_archived === 0`), or same-assignee reassignment (`newAssigneeId === currentAssigneeId`). No-op checks must never bypass permissions or expose inaccessible task details, and must not create `task_assignments` records, `task_audit_logs` events, or duplicate `notifications`.
   - **Approved Task Deletion & Archival Pending-Request Cancellation:** Approving a `task_deletion` request (or authorized archival) transitions `is_archived: 0 -> 1` with `archived_at = NOW()` and `archived_by = actor_user_id` within the transaction. Tasks are **never** permanently deleted through the normal task deletion workflow, and normal active task list queries exclude `is_archived = 1`. Whenever a task is archived (`is_archived = 1`), atomically lock and cancel all other `status = 'pending'` `task_requests` targeting that `task_id` (`status = 'cancelled'`, `resolved_at = NOW()`), inserting a `task_audit_logs` record (`task_id`, `task_request_id`, `action_type = 'request_cancelled_task_archived'` via `VARCHAR(64)`, `before_json`, `after_json`) without inserting `approval_decisions` rows.
   - **Task Restoration & Dependencies:** Restoring `is_archived: 1 -> 0` sets `archived_at = NULL` and `archived_by = NULL` (`chk_tasks_archive_consistency`). On `team`/`project` tasks, verify the active `task_assignments.assignee_user_id` remains an active member in target scope; if ineligible, require a Team Leader-supplied eligible replacement handover in the same transaction (`409` if missing/ineligible). Dependency creation locks both tasks in ascending `id` order and verifies acyclicity within the same workspace/team/project scope. Archiving a prerequisite excludes it from active blockers without deleting `task_dependencies` or auto-completing dependents; restoring an unfinished prerequisite re-activates `Blocked` state on dependents.
7. **Task Request Governance, Concurrency, Reassignment & Resubmission:**
   - **Mandatory `requester_reason` & Concurrent Request Protection:** Backend trims `requester_reason` and enforces `1–1,000` characters (`400`/`422`), backed by `TEXT NOT NULL` + `chk_tr_requester_reason_valid`. When submitting a request targeting an existing task (`deadline_priority_change`, `task_deletion`, `task_reassignment`), lock `tasks WHERE id = ? FOR UPDATE`, verify `is_archived = 0`, check `task_requests` via `idx_task_requests_task_type_status` (`task_id`, `request_type`, `status = 'pending'`) `FOR UPDATE`, and return HTTP `409` (`PENDING_REQUEST_EXISTS`) if a matching pending request already exists. `task_creation` requests (`task_id IS NULL`) are **not** subject to same-task duplicate protection (no payload-based duplicate restrictions).
   - **Immutable Decisions & Rejected Request Resubmission:** Only `status = 'pending'` requests can be decided (`409` if already `'approved'`, `'rejected'`, or `'cancelled'`). Never create another `approval_decisions` row for an already-decided request (`uq_approval_task_request` enforces 1:1 uniqueness at the DB layer). Rejected and cancelled requests are terminal and immutable; resubmitting after rejection must `INSERT` a new `task_requests` row.
   - **Authority Matrix & `authority_source`:** Approvers must hold active `team_memberships` in an active `teams` (`status = 'active'`) record (plus `projects.status = 'active'` for project scope). `approval_decisions.authority_source` must record the exact verified authority (`'team_leader'`, `'co_leader_delegation'` with active `co_leader_delegations` row matching `request_type` — `'workload_redistribution'` authorizes approving/rejecting `task_reassignment` requests only — or `'project_leader'` active on that project for non-reassignment project requests). Direct reassignment authority belongs exclusively to the **Team Leader**; Project Leaders and Co-Leaders never receive permissions beyond their explicitly defined scope.
   - **Task Creation Fallback & Real Reassignment Ordering:** Approving `task_creation` defaults the assignee to `task_requests.requester_id` if still active in target scope; otherwise Team Leader authority must supply an eligible assignee (never creating an unassigned collaborative task). Real reassignment (direct or approved `task_reassignment`, where `is_archived = 0` and target != current assignee) validates active target-scope membership, executes `UPDATE task_assignments SET is_current = 0, unassigned_at = NOW(), unassigned_by = actor WHERE task_id = ? AND is_current = 1` strictly before `INSERT task_assignments (... is_current = 1)`, writes `task_audit_logs`, and emits notification.
8. **Notifications & Transactional Outbox:**
   - **Notifications:** `notifications.idempotency_key` (`VARCHAR(128) NOT NULL`) + `uq_notifications_recipient_idempotency` (`recipient_user_id, idempotency_key`) guarantees per-recipient deduplication; marking read sets `is_read = 1, read_at = COALESCE(read_at, NOW())` (`chk_notifications_read_state`). Universal self-notification suppression is not imposed without separate approval.
   - **Outbox Dispatch:** Auth tokens, invitations, and ownership transfers enqueue `email_outbox` rows in the same DB transaction. Workers claim rows with `FOR UPDATE SKIP LOCKED`, recover stale `processing` leases (`locked_at`), retry with backoff, and upon terminal `'sent'` or `'dead_letter'` overwrite `encrypted_payload` with `'[SCRUBBED]'` and set `scrubbed_at = NOW()` (`status` remains `'sent'` or `'dead_letter'`; `recipient_email` stays preserved).
9. **Strictly Append-Only Scope vs. Mutable Lifecycle & Operational Tables:**
   - **Strictly Append-Only (`7` tables — `UPDATE` and `DELETE` forbidden in application code):** `team_membership_events`, `co_leader_delegation_events`, `project_membership_events`, `task_completion_events`, `task_reopen_events`, `approval_decisions`, and `task_audit_logs` (with `before_json`/`after_json` snapshots on all task and request mutations, including archival cancellation).
   - **Row-Preserving Lifecycle Tables (`7` tables — `DELETE` forbidden; controlled state-transition `UPDATE`s only):** `team_memberships`, `co_leader_delegations`, `project_memberships`, `task_assignments`, `team_ownership_transfers`, `team_invitations`, and `task_requests`.
   - **Mutable Operational / Core Entity Tables (`11` tables — authorized `UPDATE`s permitted within business rules):** `users`, `user_auth_identities`, `sessions`, `auth_tokens`, `solo_workspaces`, `teams`, `projects`, `tasks`, `task_dependencies`, `email_outbox`, and `notifications`.
10. **Transaction Guarantees & API Error Handling Rules:**
    - Standard JSON error envelope `{ ok: false, code, message }`.
    - Preserve only these five established fixed error-code names: `PENDING_REQUEST_EXISTS`, `NOT_FOUND`, `INVALID_JSON`, `CORS_ORIGIN_DENIED`, and `INTERNAL_SERVER_ERROR` (additional stable codes to be centrally defined during backend implementation).
    - HTTP status mappings: `400` (invalid input / malformed syntax / `INVALID_JSON`), `401` (unauthenticated), `403` (unauthorized / `CORS_ORIGIN_DENIED` / insufficient role, membership, delegation, or scope access), `404` (not found / `NOT_FOUND`), `409` (conflict or duplicate / `PENDING_REQUEST_EXISTS` / `ER_DUP_ENTRY` on active `uq_*` keys / blocked completion / already-decided request / missing or ineligible handover replacement), `422` (syntactically valid input violating business rules or `chk_*` domain constraints), and `500` (unexpected server error / `INTERNAL_SERVER_ERROR` without exposing SQL internals or stack traces in production; bounded deadlock handling on `ER_LOCK_DEADLOCK`).

---

## 6. Migration Creation Order, Safety & `smarttask_dev` Isolation

All Knex migrations under future `backend/src/database/migrations/` target **only** the isolated `smarttask_dev` schema (configured via `DB_NAME`; never touching `campusdw`, `learning_platform_db`, `sakila`, `scott-balubal`, or any other existing database), use `mysql2` (`charset: 'utf8mb4'`, `timezone: 'Z'`), respect MySQL's implicit-commit behavior on DDL statements (keeping each migration cohesive and cleanly reversible), and use the standardized `pk_`, `fk_`, `uq_`, `chk_`, `idx_` names defined in Section 2:

1. **`001_create_identity_and_auth.js`**
   - `up`: `users` → `user_auth_identities` → `sessions` → `auth_tokens`
   - `down`: `auth_tokens` → `sessions` → `user_auth_identities` → `users`
2. **`002_create_workspaces_teams_delegations_and_outbox.js`**
   - `up`: `solo_workspaces` → `teams` → `team_ownership_transfers` → `team_memberships` → `team_membership_events` → `co_leader_delegations` → `co_leader_delegation_events` → `team_invitations` → `email_outbox`
   - `down`: `email_outbox` → `team_invitations` → `co_leader_delegation_events` → `co_leader_delegations` → `team_membership_events` → `team_memberships` → `team_ownership_transfers` → `teams` → `solo_workspaces`
3. **`003_create_projects_and_membership_history.js`**
   - `up`: `projects` → `project_memberships` → `project_membership_events`
   - `down`: `project_membership_events` → `project_memberships` → `projects`
4. **`004_create_tasks_assignments_dependencies_and_events.js`**
   - `up`: `tasks` *(without `fk_tasks_source_request`)* → `task_assignments` → `task_dependencies` → `task_completion_events` → `task_reopen_events`
   - `down`: `task_reopen_events` → `task_completion_events` → `task_dependencies` → `task_assignments` → `tasks`
5. **`005_create_requests_approvals_and_audit.js`**
   - `up`: `task_requests` → `ALTER TABLE tasks ADD CONSTRAINT fk_tasks_source_request FOREIGN KEY (source_request_id) REFERENCES task_requests (id) ON DELETE RESTRICT` → `approval_decisions` → `task_audit_logs`
   - `down`: `task_audit_logs` → `approval_decisions` → `ALTER TABLE tasks DROP FOREIGN KEY fk_tasks_source_request` → `task_requests`
6. **`006_create_notifications.js`**
   - `up`: `notifications`
   - `down`: `notifications`

---

## 7. Runtime Configuration Notes & Resolved Policy Reference

All database schema and authorization policy decisions are resolved across Sections 1–6:
- **Constraint Naming (`pk_`, `fk_`, `uq_`, `chk_`, `idx_`):** Standardized across all 25 tables and migrations `001`–`006`.
- **Task Deletion (`task_deletion`) & Restoration:** Resolved to soft-archive (`is_archived = 1`) with archival pending-request cancellation and collaborative restoration handover checks (Section 5, Item 6).
- **Co-Leader Authority (`workload_redistribution`):** Resolved to permit approving/rejecting `task_reassignment` requests while keeping direct reassignment exclusively with the Team Leader (Section 5, Item 7).

The following items remain **runtime/application configuration details** rather than database schema blockers:
1. **Runtime TTL & Outbox Retry Constants:** Expiration intervals (`auth_tokens.expires_at`, `sessions.expires_at`, `team_invitations.expires_at`, `team_ownership_transfers.expires_at`) and `email_outbox` `max_attempts` / stale lease timeout values are configured in backend runtime settings rather than hardcoded SQL defaults.
2. **Application-Managed String Identifiers & Error Codes:** `task_audit_logs.action_type` (`VARCHAR(64)`, including `'request_cancelled_task_archived'`), `notifications.notification_type` / `entity_type` (`VARCHAR(64)`), deterministic `notifications.idempotency_key` (`VARCHAR(128) NOT NULL`) formats, and additional stable API error `code` constants beyond `PENDING_REQUEST_EXISTS`, `NOT_FOUND`, `INVALID_JSON`, `CORS_ORIGIN_DENIED`, and `INTERNAL_SERVER_ERROR` are centrally governed in backend constants.
3. **Live MySQL `8.0.46` DDL Check on Deterministic String `CHECK`:** `chk_tr_requester_reason_valid` (`CHAR_LENGTH(TRIM(requester_reason)) BETWEEN 1 AND 1000`) and all `16` Error `3823`-adjusted FKs will be verified on live `smarttask_dev` once migration execution is authorized.

---

## 8. Technical Verification Checklist

- [x] **25 tables documented** column-by-column with aligned Markdown tables and SQL `CREATE TABLE` DDL.
- [x] **Option A applied:** `tasks.scope_type` and `task_assignments.task_scope_type` share identical `ENUM('solo', 'team', 'project')`, with `chk_ta_collaborative_scope_only` rejecting `'solo'` and `fk_ta_task_scope` pairing `(task_id, task_scope_type) -> tasks(id, scope_type)`.
- [x] **Error `3823` audit completed:** All **16 FKs across 7 tables** whose child columns participate in `CHECK` constraints omit explicit `ON DELETE` / `ON UPDATE` clauses; all unaffected FKs keep explicit actions.
- [x] **Signedness verified:** All PK/FK `BIGINT` columns and generated key IDs are uniformly `BIGINT UNSIGNED`.
- [x] **Constraint naming verified:** All `pk_`, `fk_`, `uq_`, `chk_`, and `idx_` identifiers match deterministically between Markdown summaries and SQL DDL blocks.
- [x] **Consolidated policies documented:** Mandatory `task_requests.requester_reason` (`TEXT NOT NULL`, trimmed `1..1000`), `idx_task_requests_task_type_status` + `409 PENDING_REQUEST_EXISTS`, `notifications.idempotency_key` (`NOT NULL`) + `uq_notifications_recipient_idempotency` + `chk_notifications_read_state`, `chk_tasks_archive_consistency`, archival pending-request cancellation, authorized idempotent no-op (`200 OK`), effective-timezone overdue derivation, `400`–`500` incl. `422` mappings, and strictly append-only (`7` tables) vs. lifecycle (`7`) vs. mutable (`11`) table classifications.
- [ ] **ERD SVG regeneration:** [00-smarttask-erd-v1.svg](file:///c:/Users/USER/OneDrive/Finalproject/docs/diagrams/database-architecture-v1/00-smarttask-erd-v1.svg) requires regeneration from updated [00-smarttask-erd-v1.mmd](file:///c:/Users/USER/OneDrive/Finalproject/docs/diagrams/database-architecture-v1/00-smarttask-erd-v1.mmd) (`notifications.idempotency_key`).
- [ ] **Live MySQL `8.0.46` DDL verification:** Not yet executed or tested against MySQL (awaiting Product Owner approval to proceed to Knex configuration and `smarttask_dev` migrations).
