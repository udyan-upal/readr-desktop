CREATE TABLE pdf_annotations (
	id TEXT PRIMARY KEY,
	pdf_path TEXT NOT NULL REFERENCES pdfs(path) ON DELETE CASCADE,
	page_number INTEGER NOT NULL,
	start_word INTEGER NOT NULL,
	end_word INTEGER NOT NULL,
	type TEXT NOT NULL CHECK (type IN ('highlight', 'strikethrough', 'comment')),
	color TEXT,
	text TEXT NOT NULL,
	comment TEXT,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	CHECK (page_number >= 1),
	CHECK (start_word >= 0),
	CHECK (end_word >= start_word)
);

CREATE INDEX idx_pdf_annotations_lookup ON pdf_annotations (pdf_path, page_number, start_word);
