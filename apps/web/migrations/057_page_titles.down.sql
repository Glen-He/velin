-- 页面标题已不再表示文件名，禁止给现有页面补回扩展名。
do $$ begin
  if exists(select 1 from knowledge_note_content) then
    raise exception 'Export pages before rolling back page titles';
  end if;
end $$;
