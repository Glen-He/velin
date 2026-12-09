alter table chat_attachment_page
  add column confidence double precision
    check (confidence is null or (confidence >= 0 and confidence <= 100));
alter table chat_pdf_page_cache
  add column confidence double precision
    check (confidence is null or (confidence >= 0 and confidence <= 100));
