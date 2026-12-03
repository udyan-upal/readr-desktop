CREATE TABLE pdfs (
	path TEXT PRIMARY KEY,          -- "<ts>-<safe-name>.pdf", also the file name under library/
	name TEXT NOT NULL,             -- original display name
	size INTEGER NOT NULL,
	created_at TEXT NOT NULL
);

CREATE TABLE reading_sessions (
	pdf_path TEXT PRIMARY KEY REFERENCES pdfs(path) ON DELETE CASCADE,
	pdf_name TEXT NOT NULL,
	current_page INTEGER NOT NULL,
	word_index INTEGER NOT NULL,
	voice TEXT,
	rate TEXT,
	updated_at TEXT NOT NULL
);

CREATE TABLE pdf_notes (
	id TEXT PRIMARY KEY,
	pdf_path TEXT NOT NULL REFERENCES pdfs(path) ON DELETE CASCADE,
	page_number INTEGER NOT NULL,
	note_text TEXT NOT NULL,
	line_y INTEGER NOT NULL,
	word_index INTEGER NOT NULL,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX idx_pdf_notes_lookup ON pdf_notes (pdf_path, page_number, line_y);
