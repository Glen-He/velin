-- 与 TypeScript 的 \p{Script=Han} 对齐：补齐部首、兼容表意文字与扩展 B–I 区。
create or replace function chat_recall_terms(value text) returns text[] language sql immutable strict parallel safe as $$
  with han as (
    select U&'[\+002E80-\+002EFF\+002F00-\+002FDF\+003005\+003007\+00303B\+003400-\+004DBF\+004E00-\+009FFF\+00F900-\+00FAFF\+020000-\+02A6DF\+02A700-\+02B73F\+02B740-\+02B81F\+02B820-\+02CEAF\+02CEB0-\+02EBEF\+02EBF0-\+02EE5F\+02F800-\+02FA1F\+030000-\+03134F\+031350-\+0323AF]' as class
  ), words as (
    select part[1] as word, part[1] ~ han.class as has_han
    from han
    cross join lateral regexp_matches(
      lower(normalize(value, NFKC)),
      '[a-z0-9_-]{2,64}|' || han.class || '{2,}',
      'g'
    ) part
  ), tokens as (
    select left(word, 64) as term from words
    union all
    select substring(word from n for 2)
    from words
    cross join lateral generate_series(1, length(word) - 1) n
    where has_han
  ) select coalesce(array_agg(distinct term), '{}'::text[]) from tokens
$$;

-- 已建索引的词项使用旧范围，重新触发一次以补齐扩展区汉字。
update chat_message set content = content
where status = 'completed' and active and length(trim(content)) > 0;
