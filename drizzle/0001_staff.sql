CREATE TABLE staff (
  email TEXT PRIMARY KEY,
  user_id TEXT UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','supervisor','kasir','pelayan','dapur','bar')),
  active INTEGER NOT NULL CHECK (active IN (0,1))
);
--> statement-breakpoint
CREATE TABLE audit_events (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  action TEXT NOT NULL,
  details TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX audit_events_recent ON audit_events(at DESC, id DESC);
