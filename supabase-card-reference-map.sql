begin;

create table if not exists public.card_reference_map (
  card_id bigint primary key references public.cards(id) on delete cascade,
  code text not null,
  article_id text not null,
  article_name text,
  ref_seg1 text not null check (ref_seg1 ~ '^[A-Z0-9]{4}$'),
  ref_seg2 text not null check (ref_seg2 ~ '^[A-Z0-9]{4}$'),
  ref_seg3 text not null check (ref_seg3 ~ '^[A-Z0-9]{4}$'),
  ref_doi text not null check (ref_doi ~ '^[0-9]{12}$'),
  ref_vol integer not null check (ref_vol between 1 and 99),
  ref_issue integer not null check (ref_issue between 1 and 99),
  ref_pp_start integer not null check (ref_pp_start between 1 and 999),
  ref_pp_end integer not null check (ref_pp_end between ref_pp_start and 999),
  seed text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_card_reference_map_code_article
  on public.card_reference_map(code, article_id);

create unique index if not exists idx_card_reference_map_ref_segments
  on public.card_reference_map(ref_seg1, ref_seg2, ref_seg3);

create index if not exists idx_card_reference_map_doi
  on public.card_reference_map(ref_doi);

create index if not exists idx_card_reference_map_article
  on public.card_reference_map(article_id);

create or replace function public.build_card_reference_fields(
  p_code text,
  p_article_id text
)
returns table (
  ref_seg1 text,
  ref_seg2 text,
  ref_seg3 text,
  ref_doi text,
  ref_vol integer,
  ref_issue integer,
  ref_pp_start integer,
  ref_pp_end integer,
  seed text
)
language plpgsql
as $$
declare
  v_seed text;
  v_digits text;
  v_pp_start integer;
  v_pp_span integer;
begin
  v_seed := md5(lower(coalesce(p_code, '')) || '|' || coalesce(p_article_id, '') || '|jackal-ref-v1');
  v_digits := translate(substr(v_seed, 9, 24), 'abcdef', '123456');

  ref_seg1 := upper(substr(v_seed, 1, 4));
  ref_seg2 := upper(substr(v_seed, 5, 4));
  ref_seg3 := upper(substr(v_seed, 9, 4));
  ref_doi := '2026' || substr(v_digits, 1, 8);
  ref_vol := ((substr(v_digits, 9, 2))::integer % 40) + 1;
  ref_issue := ((substr(v_digits, 11, 2))::integer % 12) + 1;

  v_pp_start := ((substr(v_digits, 13, 3))::integer % 280) + 1;
  v_pp_span := ((substr(v_digits, 16, 2))::integer % 18) + 4;
  ref_pp_start := v_pp_start;
  ref_pp_end := least(999, v_pp_start + v_pp_span);
  seed := v_seed;

  return next;
end;
$$;

create or replace function public.touch_card_reference_map_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_card_reference_map_updated_at on public.card_reference_map;
create trigger trg_card_reference_map_updated_at
before update on public.card_reference_map
for each row
execute function public.touch_card_reference_map_updated_at();

create or replace function public.sync_card_reference_map_from_cards()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.card_reference_map (
    card_id,
    code,
    article_id,
    article_name,
    ref_seg1,
    ref_seg2,
    ref_seg3,
    ref_doi,
    ref_vol,
    ref_issue,
    ref_pp_start,
    ref_pp_end,
    seed
  )
  select
    new.id,
    new.code,
    new.article_id,
    new.article_name,
    ref.ref_seg1,
    ref.ref_seg2,
    ref.ref_seg3,
    ref.ref_doi,
    ref.ref_vol,
    ref.ref_issue,
    ref.ref_pp_start,
    ref.ref_pp_end,
    ref.seed
  from public.build_card_reference_fields(new.code, new.article_id) ref
  on conflict (card_id) do update
  set
    code = excluded.code,
    article_id = excluded.article_id,
    article_name = excluded.article_name,
    ref_seg1 = excluded.ref_seg1,
    ref_seg2 = excluded.ref_seg2,
    ref_seg3 = excluded.ref_seg3,
    ref_doi = excluded.ref_doi,
    ref_vol = excluded.ref_vol,
    ref_issue = excluded.ref_issue,
    ref_pp_start = excluded.ref_pp_start,
    ref_pp_end = excluded.ref_pp_end,
    seed = excluded.seed,
    updated_at = now();

  return new;
end;
$$;

drop trigger if exists trg_sync_card_reference_map_from_cards on public.cards;
create trigger trg_sync_card_reference_map_from_cards
after insert or update of code, article_id, article_name on public.cards
for each row
execute function public.sync_card_reference_map_from_cards();

insert into public.card_reference_map (
  card_id,
  code,
  article_id,
  article_name,
  ref_seg1,
  ref_seg2,
  ref_seg3,
  ref_doi,
  ref_vol,
  ref_issue,
  ref_pp_start,
  ref_pp_end,
  seed
)
select
  c.id,
  c.code,
  c.article_id,
  c.article_name,
  ref.ref_seg1,
  ref.ref_seg2,
  ref.ref_seg3,
  ref.ref_doi,
  ref.ref_vol,
  ref.ref_issue,
  ref.ref_pp_start,
  ref.ref_pp_end,
  ref.seed
from public.cards c
cross join lateral public.build_card_reference_fields(c.code, c.article_id) ref
on conflict (card_id) do update
set
  code = excluded.code,
  article_id = excluded.article_id,
  article_name = excluded.article_name,
  ref_seg1 = excluded.ref_seg1,
  ref_seg2 = excluded.ref_seg2,
  ref_seg3 = excluded.ref_seg3,
  ref_doi = excluded.ref_doi,
  ref_vol = excluded.ref_vol,
  ref_issue = excluded.ref_issue,
  ref_pp_start = excluded.ref_pp_start,
  ref_pp_end = excluded.ref_pp_end,
  seed = excluded.seed,
  updated_at = now();

commit;
