alter table chat_attachment
  add column ocr_failed_pages integer not null default 0
    check (ocr_failed_pages >= 0);
