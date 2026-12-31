CREATE TABLE pos_sessions (
  token_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX pos_sessions_expiry ON pos_sessions(expires_at);
--> statement-breakpoint
CREATE TABLE pos_login_limits (
  bucket INTEGER NOT NULL,
  client TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  PRIMARY KEY (bucket, client)
);
