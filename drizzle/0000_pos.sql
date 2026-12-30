CREATE TABLE pos_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL,
  body TEXT NOT NULL,
  last_request_id TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE request_log (
  id TEXT PRIMARY KEY,
  body TEXT NOT NULL
);
