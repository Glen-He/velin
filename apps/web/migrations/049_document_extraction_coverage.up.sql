alter table chat_attachment add column extraction_status text not null default 'unknown'
  check (extraction_status in ('complete', 'partial', 'unknown'));
-- 原始 OCR 页用于追溯，去除重复页眉后的检索文字独立保存。
alter table chat_attachment_page add column retrieval_text text;
alter table chat_attachment_page add column retrieval_included boolean not null default true;

-- 已选 OCR 页码仍是当前资料范围；缓存中其他已识别页不能悄悄进入本轮问答。
update chat_attachment_page p set retrieval_included = false
from chat_attachment a
where a.id = p.attachment_id and p.source = 'ocr' and a.ocr_page_range is not null
  and not exists (
    select 1 from regexp_matches(a.ocr_page_range, '(\d+)(?:-(\d+))?', 'g') bounds
    where p.page_number between bounds[1]::int and coalesce(nullif(bounds[2], '')::int, bounds[1]::int)
  );

-- 既有 PDF 的逐页原文仍可复用；缺失原文的历史附件保守标记为未知。
update chat_attachment a set extraction_status = case
  when a.page_count is not null and (
    select count(*) from chat_attachment_page p
    where p.attachment_id = a.id and p.page_number <= a.page_count and p.retrieval_included
  ) = a.page_count then 'complete'
  when exists (select 1 from chat_attachment_page p where p.attachment_id = a.id) then 'partial'
  else 'unknown' end
where a.mime_type = 'application/pdf' and a.status = 'ready';

-- 旧解析器只有文本提示，不能据此推断未标记的旧文件一定完整。
update chat_attachment set extraction_status = 'partial'
where kind = 'file' and mime_type <> 'application/pdf'
  and text_content ~ '\[(内容过长，已截断|文档内容已截断|Excel 内容已截断)\]$';

-- 索引改为结构化页码和完整逐页内容；缓存重新按新规则懒构建。
delete from chat_document_chunk;
delete from chat_document_index;

update chat_message set context_metadata = context_metadata || jsonb_build_object(
  'documentCoverage', case when context_metadata->'sources' = '[]'::jsonb then 'complete' else 'unknown' end
) where jsonb_typeof(context_metadata) = 'object';
update chat_branch_message set context_metadata = context_metadata || jsonb_build_object(
  'documentCoverage', case when context_metadata->'sources' = '[]'::jsonb then 'complete' else 'unknown' end
) where jsonb_typeof(context_metadata) = 'object';
