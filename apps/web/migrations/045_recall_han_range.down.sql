create or replace function chat_recall_terms(value text) returns text[] language sql immutable strict parallel safe as $$
  with words as (
    select part[1] as word from regexp_matches(lower(normalize(value, NFKC)), '[a-z0-9_-]{2,64}|[一-鿿㐀-䶿]{2,}', 'g') part
  ), tokens as (
    select left(word,64) as term from words
    union all
    select substring(word from n for 2) from words cross join lateral generate_series(1,length(word)-1) n where word ~ '[一-鿿㐀-䶿]'
  ) select coalesce(array_agg(distinct term), '{}'::text[]) from tokens
$$;

update chat_message set content = content
where status = 'completed' and active and length(trim(content)) > 0;
