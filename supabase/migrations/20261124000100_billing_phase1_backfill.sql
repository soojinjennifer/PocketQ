-- 결제·구독 Phase 1 (2/2): 기존 회원 체험 백필 (L1 §3.3, Q15·Q22)
-- 적용 방법: 20261124000000_billing_phase1_schema.sql을 먼저 적용한 뒤, 이 파일 내용을 SQL Editor에 그대로 붙여넣어 실행한다
-- (오너만 적용한다). 한 트랜잭션(begin … commit)이며, 아래 검증 중 하나라도 실패하면 예외로 전체가 롤백된다.
--
-- 규칙(모든 auth.users 행, 오너 계정 예외 없음):
--   rule_end = created_at < trial_7d_effective_at ? created_at + 720시간(30일, terms_v1_30d)
--                                                  : created_at + 168시간(7일,  signup_7d)
--   new_end  = greatest(기존 trial_ends_at, rule_end)  — 이미 약속한 만료일은 줄이지 않는다.
--   trial_started_at = auth.users.created_at
--   Q22(10/29 이후 가입자에 15일 값이 있는 행): greatest로 15일 값이 유지되고 trial_source는 'signup_7d'로 둔다.
--     이전 값은 감사 테이블(billing_trial_backfill_audit)에 행별로 남는다.
--   profiles 행이 없는 회원(profiles 마이그레이션 전 가입자)은 행을 새로 만든다(plan은 기본값 'trial').
--
-- 재실행: 다시 실행해도 만료일은 줄지 않는다(greatest). 감사 테이블에는 실행할 때마다 행이 더 쌓인다(backfilled_at으로 구분).

begin;

create table if not exists billing_trial_backfill_audit (
  id bigserial primary key,
  user_id uuid not null,
  user_created_at timestamptz not null,
  old_trial_ends_at timestamptz,
  new_trial_ends_at timestamptz not null,
  trial_source text not null,
  row_inserted boolean not null,
  backfilled_at timestamptz not null default now()
);

alter table billing_trial_backfill_audit enable row level security;
revoke all on table billing_trial_backfill_audit from anon, authenticated;
grant all on table billing_trial_backfill_audit to service_role;
revoke all on sequence billing_trial_backfill_audit_id_seq from anon, authenticated;
grant all on sequence billing_trial_backfill_audit_id_seq to service_role;

create temporary table billing_backfill_plan on commit drop as
with settings as (
  select coalesce(
           (select s.trial_7d_effective_at from public.billing_settings s where s.id limit 1),
           '2026-10-29 00:00+09'::timestamptz
         ) as effective_at
),
base as (
  select
    u.id as user_id,
    u.created_at as user_created_at,
    p.trial_ends_at as old_trial_ends_at,
    (p.id is null) as row_inserted,
    case when u.created_at < s.effective_at then u.created_at + make_interval(hours => 720)
         else u.created_at + make_interval(hours => 168) end as rule_end,
    case when u.created_at < s.effective_at then 'terms_v1_30d' else 'signup_7d' end as trial_source
  from auth.users u
  cross join settings s
  left join public.profiles p on p.id = u.id
)
select
  user_id,
  user_created_at,
  old_trial_ends_at,
  row_inserted,
  -- greatest는 null을 무시한다 — 행이 없으면 규칙값이 된다.
  greatest(old_trial_ends_at, rule_end) as new_trial_ends_at,
  trial_source
from base;

insert into billing_trial_backfill_audit
  (user_id, user_created_at, old_trial_ends_at, new_trial_ends_at, trial_source, row_inserted)
select user_id, user_created_at, old_trial_ends_at, new_trial_ends_at, trial_source, row_inserted
from billing_backfill_plan;

insert into public.profiles (id, trial_ends_at, trial_started_at, trial_source)
select user_id, new_trial_ends_at, user_created_at, trial_source
from billing_backfill_plan
where row_inserted
on conflict (id) do nothing;

update public.profiles p
set trial_ends_at = b.new_trial_ends_at,
    trial_started_at = b.user_created_at,
    trial_source = b.trial_source
from billing_backfill_plan b
where p.id = b.user_id
  and not b.row_inserted;

-- 검증: 하나라도 어긋나면 예외 → 전체 롤백
do $$
declare
  v_shrunk int;
  v_users int;
  v_profiles int;
  v_missing int;
  v_nulls int;
begin
  select count(*) into v_shrunk
    from billing_backfill_plan b
    join public.profiles p on p.id = b.user_id
    where b.old_trial_ends_at is not null and p.trial_ends_at < b.old_trial_ends_at;
  if v_shrunk > 0 then
    raise exception 'billing backfill: 만료일이 줄어든 회원 %명 — 롤백', v_shrunk;
  end if;

  select count(*) into v_users from auth.users;
  select count(*) into v_profiles from public.profiles;
  select count(*) into v_missing
    from auth.users u left join public.profiles p on p.id = u.id
    where p.id is null;
  if v_missing > 0 or v_users <> v_profiles then
    raise exception 'billing backfill: auth.users %행 / profiles %행 / profiles 없는 회원 %명 — 롤백',
      v_users, v_profiles, v_missing;
  end if;

  select count(*) into v_nulls
    from public.profiles
    where trial_started_at is null or trial_source is null or trial_ends_at is null;
  if v_nulls > 0 then
    raise exception 'billing backfill: 체험 값이 비어 있는 행 %개 — 롤백', v_nulls;
  end if;
end;
$$;

alter table public.profiles alter column trial_started_at set not null;
alter table public.profiles alter column trial_source set not null;

commit;
