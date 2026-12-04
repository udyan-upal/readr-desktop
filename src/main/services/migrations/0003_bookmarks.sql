CREATE TABLE pdf_bookmarks (
	id TEXT PRIMARY KEY,
	pdf_path TEXT NOT NULL REFERENCES pdfs(path) ON DELETE CASCADE,
	page_number INTEGER NOT NULL,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	CHECK (page_number >= 1)
);

CREATE UNIQUE INDEX idx_pdf_bookmarks_page ON pdf_bookmarks (pdf_path, page_number);
