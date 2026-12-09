-- 扫描页改由远端 DeepSeek OCR 识别：旧引擎缓存不再可用，置信度不再产生。
delete from chat_pdf_page_cache where engine_version <> 'deepseek-ocr-v1';

alter table chat_attachment_page drop column confidence;
alter table chat_pdf_page_cache drop column confidence;
