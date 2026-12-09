-- 不能丢弃条目类型后把可编辑知识伪装成上传文件；先导出并迁移条目，再回退。
do $$ begin
  if exists(select 1 from knowledge_document where kind='note') then
    raise exception 'Export and migrate knowledge notes before rolling back 053.';
  end if;
end $$;
alter table knowledge_version alter column staging_id set not null;
alter table knowledge_document drop column kind;
