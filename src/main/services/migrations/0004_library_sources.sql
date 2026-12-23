ALTER TABLE pdfs ADD COLUMN kind TEXT NOT NULL DEFAULT 'pdf';
ALTER TABLE pdfs ADD COLUMN source_url TEXT;

-- Older imported articles were saved without a .pdf suffix on their display name.
UPDATE pdfs SET kind = 'link' WHERE lower(name) NOT LIKE '%.pdf';
