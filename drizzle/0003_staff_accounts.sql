CREATE TABLE staff_accounts (
  username TEXT PRIMARY KEY CHECK (username <> 'admin'),
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','supervisor','kasir','pelayan','dapur','bar')),
  verifier TEXT NOT NULL,
  active INTEGER NOT NULL CHECK (active IN (0,1)),
  must_change_password INTEGER NOT NULL CHECK (must_change_password IN (0,1)),
  revision INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
ALTER TABLE pos_sessions ADD COLUMN staff_username TEXT REFERENCES staff_accounts(username);
--> statement-breakpoint
CREATE INDEX pos_sessions_staff ON pos_sessions(staff_username);
